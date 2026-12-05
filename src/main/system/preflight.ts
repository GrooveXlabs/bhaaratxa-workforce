// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CliPathStatus, PreflightBinaryStatus, PreflightReport } from '@shared/ipc';
import { resolveOpenCodeBinary } from '../runtime/pty/openCodeBinary';

export interface AgyBinaryDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execLookup?: (tool: string, args: string[], timeoutMs: number) => Promise<string[]>;
  existsSync?: (p: string) => boolean;
}

const PROBE_TIMEOUT_MS = 3_500;

function execText(command: string, args: string[], timeoutMs = PROBE_TIMEOUT_MS): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const isWinCmd = process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
    const bin = isWinCmd ? process.env.COMSPEC || 'cmd.exe' : command;
    const binArgs = isWinCmd ? ['/d', '/s', '/c', command, ...args] : args;
    execFile(bin, binArgs, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, stdout: stdout ?? '', stderr: stderr || err.message });
        return;
      }
      resolve({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' });
    });
  });
}

function defaultLookup(tool: string, args: string[], timeoutMs: number): Promise<string[]> {
  return execText(tool, args, timeoutMs).then((res) => {
    if (!res.ok || !res.stdout) return [];
    return res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  });
}

/**
 * Resolves the local Google Antigravity (`agy` / `agy.exe`) CLI binary on PATH
 * or standard Windows/POSIX user install locations.
 */
export async function resolveAgyBinary(deps: AgyBinaryDeps = {}): Promise<string> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const lookup = deps.execLookup ?? defaultLookup;
  const exists = deps.existsSync ?? fs.existsSync;

  const discovered = await lookup(platform === 'win32' ? 'where.exe' : 'which', platform === 'win32' ? ['agy'] : ['-a', 'agy'], PROBE_TIMEOUT_MS);
  const candidates: string[] = [...discovered];

  if (platform === 'win32') {
    if (env.LOCALAPPDATA) {
      candidates.push(path.win32.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
      candidates.push(path.win32.join(env.LOCALAPPDATA, 'Programs', 'agy', 'agy.exe'));
    }
    if (env.USERPROFILE) {
      candidates.push(path.win32.join(env.USERPROFILE, '.agy', 'bin', 'agy.exe'));
    }
    const validWin = candidates.filter((c) => /\.(?:exe|cmd|bat)$/i.test(c) && exists(c));
    const exeFirst = validWin.find((c) => c.toLowerCase().endsWith('.exe')) ?? validWin[0];
    if (!exeFirst) {
      throw new Error('Could not locate agy.exe on PATH or %LOCALAPPDATA%\\agy\\bin.');
    }
    return exeFirst;
  }

  if (env.HOME) {
    candidates.push(path.posix.join(env.HOME, '.local', 'bin', 'agy'));
  }
  candidates.push('/usr/local/bin/agy', '/opt/homebrew/bin/agy');
  const posixBin = candidates.find((c) => exists(c));
  if (!posixBin) {
    throw new Error('Could not locate agy CLI binary on PATH or standard bin directories.');
  }
  return posixBin;
}

async function probeGitStatus(): Promise<PreflightBinaryStatus> {
  const res = await execText('git', ['--version']);
  if (!res.ok) {
    return {
      available: false,
      path: null,
      version: null,
      detail: 'Git is required for isolated task worktrees. Install Git for Windows / Xcode CLI Tools.',
    };
  }
  const whereRes = await defaultLookup(process.platform === 'win32' ? 'where.exe' : 'which', ['git'], PROBE_TIMEOUT_MS);
  return {
    available: true,
    path: whereRes[0] ?? 'git',
    version: res.stdout.trim() || 'git',
    detail: 'Git ready for per-task worktree branching.',
  };
}

async function probeOpenCodeStatus(): Promise<PreflightBinaryStatus> {
  try {
    const resolved = await resolveOpenCodeBinary();
    const ver = await execText(resolved.command, [...resolved.argsPrefix, '--version']);
    return {
      available: true,
      path: resolved.resolvedBinaryPath,
      version: ver.ok ? ver.stdout.trim() : resolved.wrapperKind,
      detail: 'OpenCode PTY mode ready.',
    };
  } catch (err) {
    return {
      available: false,
      path: null,
      version: null,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

async function probeAgyStatus(): Promise<PreflightBinaryStatus> {
  try {
    const binPath = await resolveAgyBinary();
    const ver = await execText(binPath, ['--version']);
    return {
      available: true,
      path: binPath,
      version: ver.ok ? ver.stdout.trim() : null,
      detail: 'Antigravity (agy) CLI authenticated runtime ready.',
    };
  } catch (err) {
    return {
      available: false,
      path: null,
      version: null,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Runs non-fatal startup environment checks for Git, OpenCode, AGY CLI, and OS safeStorage. */
export async function runSystemPreflight(options: {
  safeStorageAvailable: boolean;
  startupError?: string | null;
}): Promise<PreflightReport> {
  const [git, opencode, agy] = await Promise.all([
    probeGitStatus(),
    probeOpenCodeStatus(),
    probeAgyStatus(),
  ]);

  return {
    platform: process.platform,
    git,
    opencode,
    agy,
    safeStorageAvailable: options.safeStorageAvailable,
    startupError: options.startupError ?? null,
  };
}

export function normalizePathEntry(entry: string): string {
  return entry.trim().replace(/^"(.*)"$/, '$1').replace(/[\\/]+$/, '');
}

/** Merges `targetDir` into a `;`-delimited Windows PATH string without length truncation. */
export function mergeUserPathEntries(
  currentPathRaw: string,
  targetDir: string,
): { nextPath: string; alreadyPresent: boolean } {
  const normalizedTarget = normalizePathEntry(targetDir);
  const targetLower = normalizedTarget.toLowerCase();
  const entries = currentPathRaw
    .split(';')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  const alreadyPresent = entries.some((segment) => normalizePathEntry(segment).toLowerCase() === targetLower);
  if (alreadyPresent) {
    return { nextPath: entries.join(';'), alreadyPresent: true };
  }
  return { nextPath: [...entries, normalizedTarget].join(';'), alreadyPresent: false };
}

export function resolveCliBinDirectory(options: {
  isPackaged?: boolean;
  resourcesPath?: string;
  cwd?: string;
} = {}): { binDir: string; cliEntryExists: boolean } {
  const packaged = Boolean(options.isPackaged);
  const resourcesPath = options.resourcesPath ?? process.resourcesPath ?? '';
  if (packaged && resourcesPath) {
    const binDir = path.join(resourcesPath, 'bin');
    const cmdExists = fs.existsSync(path.join(binDir, 'bw.cmd'));
    const entryExists = fs.existsSync(path.join(resourcesPath, 'cli', 'index.js'));
    return { binDir, cliEntryExists: cmdExists && entryExists };
  }
  const baseCwd = options.cwd ?? process.cwd();
  const binDir = path.join(baseCwd, 'scripts');
  const cmdExists = fs.existsSync(path.join(binDir, 'bw.cmd'));
  const entryExists = fs.existsSync(path.join(baseCwd, 'out', 'cli', 'index.js'));
  return { binDir, cliEntryExists: cmdExists && entryExists };
}

async function readWindowsUserPath(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', '[Environment]::GetEnvironmentVariable("Path","User")'],
      { timeout: 5_000, windowsHide: true, env },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        resolve(stdout.replace(/[\r\n]+$/, ''));
      },
    );
  });
}

async function writeWindowsUserPath(nextPath: string, env: NodeJS.ProcessEnv = process.env): Promise<{ ok: boolean; detail?: string }> {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Environment]::SetEnvironmentVariable("Path", $env:BW_NEXT_USER_PATH, "User")',
      ],
      { timeout: 5_000, windowsHide: true, env: { ...env, BW_NEXT_USER_PATH: nextPath } },
      (err, _stdout, stderr) => {
        if (err) {
          resolve({ ok: false, detail: (stderr || err.message).trim() });
          return;
        }
        resolve({ ok: true });
      },
    );
  });
}

export async function getCliPathStatus(options: {
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  resourcesPath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
} = {}): Promise<CliPathStatus> {
  const platform = options.platform ?? process.platform;
  const { binDir, cliEntryExists } = resolveCliBinDirectory(options);
  if (platform !== 'win32') {
    return {
      supported: false,
      binDir,
      cliEntryExists,
      onPath: false,
      updated: false,
      detail: 'Automatic User PATH registration runs on Windows x64; link or run out/cli/index.js with Node >=22.',
    };
  }
  const userPath = (await readWindowsUserPath(options.env)) ?? (options.env?.PATH ?? process.env.PATH ?? '');
  const merged = mergeUserPathEntries(userPath, binDir);
  return {
    supported: true,
    binDir,
    cliEntryExists,
    onPath: merged.alreadyPresent,
    updated: false,
    detail: !cliEntryExists
      ? `Build or install CLI payload first (expected under ${binDir}).`
      : merged.alreadyPresent
        ? `bw CLI directory registered on Windows User PATH (${binDir}).`
        : `Ready to register ${binDir} on Windows User PATH via safe .NET API.`,
  };
}

export async function installCliToUserPath(options: {
  platform?: NodeJS.Platform;
  isPackaged?: boolean;
  resourcesPath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
} = {}): Promise<CliPathStatus> {
  const platform = options.platform ?? process.platform;
  const { binDir, cliEntryExists } = resolveCliBinDirectory(options);
  if (platform !== 'win32') {
    return getCliPathStatus(options);
  }
  if (!cliEntryExists) {
    return {
      supported: true,
      binDir,
      cliEntryExists: false,
      onPath: false,
      updated: false,
      detail: `Cannot register PATH: CLI runtime files not found under ${binDir}. Run npm run build:cli first.`,
    };
  }
  const currentUserPath = (await readWindowsUserPath(options.env)) ?? '';
  const merged = mergeUserPathEntries(currentUserPath, binDir);
  if (merged.alreadyPresent) {
    return {
      supported: true,
      binDir,
      cliEntryExists: true,
      onPath: true,
      updated: false,
      detail: `bw CLI is already registered on Windows User PATH (${binDir}). Open a new terminal and run bw --version.`,
    };
  }
  const writeRes = await writeWindowsUserPath(merged.nextPath, options.env);
  if (!writeRes.ok) {
    return {
      supported: true,
      binDir,
      cliEntryExists: true,
      onPath: false,
      updated: false,
      detail: `Failed to update Windows User PATH: ${writeRes.detail ?? 'unknown error'}`,
    };
  }
  return {
    supported: true,
    binDir,
    cliEntryExists: true,
    onPath: true,
    updated: true,
    detail: `Added ${binDir} to Windows User PATH cleanly. Open a new terminal and run bw --version.`,
  };
}
