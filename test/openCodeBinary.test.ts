/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { describe, expect, it } from 'vitest';
import {
  buildOpenCodeSpawnSpec,
  extractExeFromCmdShim,
  quoteWin32Arg,
  resolveOpenCodeBinary,
} from '../src/main/runtime/pty/openCodeBinary';

describe('Phase 3 Mode B Windows-Hardened OpenCode Binary Resolver', () => {
  it('filters extensionless POSIX #!/bin/sh shims returned first by where.exe and extracts direct .exe from .cmd shim', async () => {
    const posixShim = 'C:\\Users\\Dev\\AppData\\Roaming\\npm\\opencode';
    const cmdShim = 'C:\\Users\\Dev\\AppData\\Roaming\\npm\\opencode.cmd';
    const nativeExe = 'C:\\Users\\Dev\\AppData\\Roaming\\npm\\node_modules\\@opencode\\cli\\bin\\opencode.exe';

    const existing = new Set([posixShim, cmdShim, nativeExe]);
    const cmdBody = [
      '@ECHO off',
      'GOTO start',
      ':start',
      '"%dp0%\\node_modules\\@opencode\\cli\\bin\\opencode.exe" %*',
    ].join('\r\n');

    const resolved = await resolveOpenCodeBinary({
      platform: 'win32',
      env: { COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
      fallbackDirs: [],
      execLookup: async () => [posixShim, cmdShim],
      existsSync: (p) => existing.has(p),
      readFileSync: () => cmdBody,
    });

    expect(resolved.wrapperKind).toBe('exe');
    expect(resolved.command).toBe(nativeExe);
    expect(resolved.resolvedBinaryPath).toBe(nativeExe);
  });

  it('prefers direct opencode.exe over .cmd/.ps1 shims when both are present', async () => {
    const posixShim = 'C:\\Tools\\opencode';
    const ps1Shim = 'C:\\Tools\\opencode.ps1';
    const directExe = 'C:\\Tools\\opencode.exe';
    const existing = new Set([posixShim, ps1Shim, directExe]);

    const resolved = await resolveOpenCodeBinary({
      platform: 'win32',
      fallbackDirs: [],
      execLookup: async () => [posixShim, ps1Shim, directExe],
      existsSync: (p) => existing.has(p),
    });

    expect(resolved.wrapperKind).toBe('exe');
    expect(resolved.command).toBe(directExe);
  });

  it('falls back to COMSPEC quoting paths with spaces cleanly when .cmd invokes node rather than direct .exe', async () => {
    const cmdWithSpaces = 'C:\\Users\\Arjun Dev\\AppData\\Roaming\\npm\\opencode.cmd';
    const nodeCmdBody = '@"%~dp0\\node.exe" "%~dp0\\node_modules\\opencode\\bin\\cli.js" %*\r\n';
    const existing = new Set([cmdWithSpaces]);

    expect(extractExeFromCmdShim(cmdWithSpaces, '"%dp0%\\missing.exe"', (p) => existing.has(p))).toBeNull();

    const resolved = await resolveOpenCodeBinary({
      platform: 'win32',
      env: { COMSPEC: 'C:\\Windows\\System32\\cmd.exe' },
      fallbackDirs: [],
      execLookup: async () => ['C:\\Users\\Arjun Dev\\AppData\\Roaming\\npm\\opencode', cmdWithSpaces],
      existsSync: (p) => existing.has(p),
      readFileSync: () => nodeCmdBody,
    });

    expect(resolved.wrapperKind).toBe('cmd');
    expect(resolved.command).toBe('C:\\Windows\\System32\\cmd.exe');
    const spawnSpec = buildOpenCodeSpawnSpec(resolved, ['run', '--dir', 'C:\\repo with spaces']);
    expect(spawnSpec.args.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(spawnSpec.args[3]).toContain('"C:\\Users\\Arjun Dev\\AppData\\Roaming\\npm\\opencode.cmd"');
    expect(spawnSpec.args[3]).toContain('"C:\\repo with spaces"');
  });

  it('supports .ps1 wrapper fallback and POSIX lookup cleanly', async () => {
    const ps1Path = 'C:\\Users\\Priya\\bin\\opencode.ps1';
    const winRes = await resolveOpenCodeBinary({
      platform: 'win32',
      fallbackDirs: [],
      execLookup: async () => [ps1Path],
      existsSync: (p) => p === ps1Path,
    });
    expect(winRes.wrapperKind).toBe('ps1');
    expect(winRes.command).toBe('powershell.exe');
    expect(buildOpenCodeSpawnSpec(winRes, ['--version']).args).toContain(ps1Path);

    const posixPath = '/home/arjun/.opencode/bin/opencode';
    const posixRes = await resolveOpenCodeBinary({
      platform: 'linux',
      fallbackDirs: ['/home/arjun/.opencode/bin'],
      execLookup: async () => [],
      existsSync: (p) => p === posixPath,
    });
    expect(posixRes.wrapperKind).toBe('posix');
    expect(posixRes.command).toBe(posixPath);
    expect(quoteWin32Arg('simple')).toBe('simple');
    expect(quoteWin32Arg('two words')).toBe('"two words"');
  });
});
