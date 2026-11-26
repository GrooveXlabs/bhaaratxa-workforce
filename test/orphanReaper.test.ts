/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import {
  isMatchingProcessIdentity,
  parseWin32CimDate,
  reapOrphanedPtyProcesses,
} from '../src/main/runtime/pty/orphanReaper';

function setupTempWorkspace(): { dir: string; bus: WorkspaceBus } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-reaper-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  const bus = new WorkspaceBus(dir, {
    committerOptions: { coalesceMs: 10, maxWaitMs: 30 },
  });
  return { dir, bus };
}

describe('Phase 3 Startup Orphan Process Reaper (Win32/CIM & POSIX Identity Proof)', () => {
  const cleanups: Array<{ dir: string; bus: WorkspaceBus }> = [];

  afterEach(async () => {
    for (const item of cleanups.splice(0)) {
      await item.bus.shutdown().catch(() => undefined);
      fs.rmSync(item.dir, { recursive: true, force: true });
    }
  });

  it('parses WMI /Date(ms)/ and ISO timestamps and verifies strict creation-time + executable-path parity', () => {
    const tsMs = Date.parse('2026-11-25T10:00:00.000Z');
    expect(parseWin32CimDate(`/Date(${tsMs})/`)).toBe(tsMs);
    expect(parseWin32CimDate('2026-11-25T10:00:00.000Z')).toBe(tsMs);
    expect(parseWin32CimDate('invalid')).toBeNull();

    const identity = {
      agentId: 'kabir',
      pid: 43210,
      startedAt: '2026-11-25T10:00:00.000Z',
      executablePath: 'C:\\Users\\Dev\\AppData\\Roaming\\npm\\opencode.exe',
    };

    expect(
      isMatchingProcessIdentity(
        identity,
        {
          pid: 43210,
          startedAtMs: tsMs + 400,
          executablePath: 'c:\\users\\dev\\appdata\\roaming\\npm\\opencode.exe',
        },
        'win32',
      ),
    ).toBe(true);

    // PID reused by an unrelated process with different executable path -> MUST NOT MATCH
    expect(
      isMatchingProcessIdentity(
        identity,
        {
          pid: 43210,
          startedAtMs: tsMs + 400,
          executablePath: 'C:\\Windows\\System32\\notepad.exe',
        },
        'win32',
      ),
    ).toBe(false);

    // Same executable launched later after PID reuse -> timestamp outside tolerance MUST NOT MATCH
    expect(
      isMatchingProcessIdentity(
        identity,
        {
          pid: 43210,
          startedAtMs: tsMs + 12_000,
          executablePath: identity.executablePath,
        },
        'win32',
      ),
    ).toBe(false);
  });

  it('reaps verified survivors, clears dead entries, and refuses to kill PID-reused processes', async () => {
    const { dir, bus } = setupTempWorkspace();
    cleanups.push({ dir, bus });
    await bus.init();

    const now = new Date().toISOString();
    const role = BHAARATXA_ROLE_TEMPLATES[2]!;
    for (const id of ['orphan-real', 'pid-reused', 'already-gone']) {
      await bus.registerAgent({
        agentId: id,
        displayName: id,
        roleId: role.roleId,
        executionMode: 'opencode_pty',
        avatar: role.defaultAvatar,
        hiredAt: now,
      });
    }

    const realStart = '2026-11-25T09:30:00.000Z';
    const execExe = 'C:\\Tools\\opencode.exe';

    await bus.updateCursor('orphan-real', {
      ptyIdentity: { agentId: 'orphan-real', pid: 1001, startedAt: realStart, executablePath: execExe },
    });
    await bus.updateCursor('pid-reused', {
      ptyIdentity: { agentId: 'pid-reused', pid: 1002, startedAt: realStart, executablePath: execExe },
    });
    await bus.updateCursor('already-gone', {
      ptyIdentity: { agentId: 'already-gone', pid: 1003, startedAt: realStart, executablePath: execExe },
    });

    const killedPids: number[] = [];
    const outcomes = await reapOrphanedPtyProcesses(bus, {
      platform: 'win32',
      probeProcess: async (pid) => {
        if (pid === 1001) {
          return { pid: 1001, startedAtMs: Date.parse(realStart), executablePath: execExe };
        }
        if (pid === 1002) {
          return {
            pid: 1002,
            startedAtMs: Date.parse('2026-11-25T10:15:00.000Z'),
            executablePath: 'C:\\Windows\\explorer.exe',
          };
        }
        return null;
      },
      terminateProcessTree: async (pid) => {
        killedPids.push(pid);
      },
    });

    expect(killedPids).toEqual([1001]);
    expect(outcomes.find((o) => o.agentId === 'orphan-real')?.action).toBe('reaped');
    expect(outcomes.find((o) => o.agentId === 'pid-reused')?.action).toBe('skipped_pid_reused');
    expect(outcomes.find((o) => o.agentId === 'already-gone')?.action).toBe('already_dead');

    expect((await bus.getCursor('orphan-real')).ptyIdentity).toBeNull();
    expect((await bus.getCursor('pid-reused')).ptyIdentity).toBeNull();
    expect((await bus.getCursor('already-gone')).ptyIdentity).toBeNull();
  });
});
