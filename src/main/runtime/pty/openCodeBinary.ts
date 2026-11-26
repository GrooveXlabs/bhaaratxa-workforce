/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type BinaryWrapperKind = 'exe' | 'cmd' | 'ps1' | 'posix';

export interface ResolvedBinary {
  resolvedBinaryPath: string;
  wrapperKind: BinaryWrapperKind;
  command: string;
  argsPrefix: string[];
}

export interface ResolveBinaryDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execLookup?: (tool: string, args: string[], timeoutMs: number) => Promise<string[]>;
  existsSync?: (p: string) => boolean;
  readFileSync?: (p: string) => string;
  fallbackDirs?: string[];
}

const LOOKUP_TIMEOUT_MS = 3_000;
const WIN32_ALLOWED_EXTS = new Set(['.exe', '.cmd', '.bat', '.ps1']);

function defaultExecLookup(tool: string, args: string[], timeoutMs: number): Promise<string[]> {
  return new Promise((resolve) => {
    execFile(tool, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      resolve(
        stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0),
      );
    });
  });
}

/** Quotes a Windows CLI argument safely for `cmd.exe` when spaces or special characters are present. */
export function quoteWin32Arg(arg: string): string {
  if (arg.length === 0) {
    return '""';
  }
  if (!/[\s"&|<>^()%!]/.test(arg)) {
    return arg;
  }
  const escaped = arg.replace(/"/g, '""');
  return `"${escaped}"`;
}

/** Extracts an embedded direct `.exe` binary target from an npm/WinGet `.cmd` or `.bat` shim if present. */
export function extractExeFromCmdShim(shimPath: string, shimContent: string, existsSyncFn: (p: string) => boolean): string | null {
  const shimDir = path.win32.dirname(shimPath);
  const exeRegex = /["']?((?:%~?dp0%|%dp0%)[^"'\r\n]*?\.exe|[a-zA-Z]:\\[^"'\r\n]*?\.exe)["']?/gi;

  for (const match of shimContent.matchAll(exeRegex)) {
    const rawTarget = match[1];
    if (!rawTarget) {
      continue;
    }
    const expanded = rawTarget
      .replace(/^%~?dp0%\\?/i, `${shimDir}\\`)
      .replace(/^%dp0%\\?/i, `${shimDir}\\`);
    const normalized = path.win32.normalize(expanded);
    if (existsSyncFn(normalized)) {
      return normalized;
    }
  }
  return null;
}

function buildDefaultFallbackDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') {
    const dirs: string[] = [];
    if (env.APPDATA) dirs.push(path.win32.join(env.APPDATA, 'npm'));
    if (env.LOCALAPPDATA) dirs.push(path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    if (env.USERPROFILE) dirs.push(path.win32.join(env.USERPROFILE, '.opencode', 'bin'));
    return dirs;
  }
  const dirs = ['/usr/local/bin', '/opt/homebrew/bin'];
  if (env.HOME) {
    dirs.unshift(path.posix.join(env.HOME, '.opencode', 'bin'), path.posix.join(env.HOME, '.local', 'bin'));
  }
  return dirs;
}

/**
 * Windows-hardened `opencode` binary resolver filtering out extensionless POSIX `#!/bin/sh` shims,
 * extracting native `.exe` targets from `.cmd` shims, and quoting spaces cleanly via `COMSPEC`.
 */
export async function resolveOpenCodeBinary(deps: ResolveBinaryDeps = {}): Promise<ResolvedBinary> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const execLookup = deps.execLookup ?? defaultExecLookup;
  const existsFn = deps.existsSync ?? fs.existsSync;
  const readFn = deps.readFileSync ?? ((p: string) => fs.readFileSync(p, 'utf8'));

  const lookupCmd = platform === 'win32' ? 'where.exe' : 'which';
  const lookupArgs = platform === 'win32' ? ['opencode'] : ['-a', 'opencode'];
  const discovered = await execLookup(lookupCmd, lookupArgs, LOOKUP_TIMEOUT_MS);

  const fallbacks = deps.fallbackDirs ?? buildDefaultFallbackDirs(platform, env);
  const candidateNames = platform === 'win32'
    ? ['opencode.exe', 'opencode.cmd', 'opencode.bat', 'opencode.ps1']
    : ['opencode'];

  const allCandidates = [...discovered];
  for (const dir of fallbacks) {
    for (const name of candidateNames) {
      const joined = platform === 'win32' ? path.win32.join(dir, name) : path.posix.join(dir, name);
      if (existsFn(joined) && !allCandidates.includes(joined)) {
        allCandidates.push(joined);
      }
    }
  }

  if (platform !== 'win32') {
    const posixBin = allCandidates.find((c) => existsFn(c));
    if (!posixBin) {
      throw new Error('Could not locate opencode binary on PATH or standard user bin directories.');
    }
    return {
      resolvedBinaryPath: posixBin,
      wrapperKind: 'posix',
      command: posixBin,
      argsPrefix: [],
    };
  }

  // On win32, discard extensionless POSIX #!/bin/sh shims that fail under ConPTY CreateProcess.
  const validWinCandidates = allCandidates.filter((candidate) => {
    const ext = path.win32.extname(candidate).toLowerCase();
    return WIN32_ALLOWED_EXTS.has(ext) && existsFn(candidate);
  });

  if (validWinCandidates.length === 0) {
    throw new Error('Could not locate a valid Windows opencode executable (.exe, .cmd, .bat, or .ps1).');
  }

  const directExe = validWinCandidates.find((c) => path.win32.extname(c).toLowerCase() === '.exe');
  if (directExe) {
    return {
      resolvedBinaryPath: directExe,
      wrapperKind: 'exe',
      command: directExe,
      argsPrefix: [],
    };
  }

  const cmdShim = validWinCandidates.find((c) => {
    const ext = path.win32.extname(c).toLowerCase();
    return ext === '.cmd' || ext === '.bat';
  });

  if (cmdShim) {
    const shimText = readFn(cmdShim);
    const extractedExe = extractExeFromCmdShim(cmdShim, shimText, existsFn);
    if (extractedExe) {
      return {
        resolvedBinaryPath: extractedExe,
        wrapperKind: 'exe',
        command: extractedExe,
        argsPrefix: [],
      };
    }

    const comspec = env.COMSPEC && env.COMSPEC.trim().length > 0 ? env.COMSPEC : 'cmd.exe';
    return {
      resolvedBinaryPath: cmdShim,
      wrapperKind: 'cmd',
      command: comspec,
      argsPrefix: ['/d', '/s', '/c', quoteWin32Arg(cmdShim)],
    };
  }

  const ps1Shim = validWinCandidates.find((c) => path.win32.extname(c).toLowerCase() === '.ps1');
  if (ps1Shim) {
    return {
      resolvedBinaryPath: ps1Shim,
      wrapperKind: 'ps1',
      command: 'powershell.exe',
      argsPrefix: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Shim],
    };
  }

  throw new Error('No supported Windows opencode launcher found.');
}

/** Combines resolved binary spec with runtime arguments cleanly (quoting `.cmd` arguments safely). */
export function buildOpenCodeSpawnSpec(
  resolved: ResolvedBinary,
  subArgs: readonly string[],
): { command: string; args: string[] } {
  if (resolved.wrapperKind === 'cmd') {
    const [dFlag, sFlag, cFlag, quotedShim] = resolved.argsPrefix;
    const quotedTail = subArgs.map((a) => quoteWin32Arg(a)).join(' ');
    const fullCommandLine = quotedTail.length > 0 ? `"${quotedShim} ${quotedTail}"` : quotedShim!;
    return {
      command: resolved.command,
      args: [dFlag!, sFlag!, cFlag!, fullCommandLine],
    };
  }
  return {
    command: resolved.command,
    args: [...resolved.argsPrefix, ...subArgs],
  };
}
