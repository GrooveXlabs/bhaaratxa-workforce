/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { SafeEntityIdSchema } from '@shared/busTypes';
import {
  MergeWorktreeInputSchema,
  PtyResizeInputSchema,
  PtyWriteInputSchema,
} from '@shared/ipc';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { CircuitBreaker } from '../src/main/bus/circuitBreaker';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { WorktreeManager } from '../src/main/bus/worktreeManager';
import { AgyRunner, buildAgyScopedSettingsJson } from '../src/main/runtime/pty/agyRunner';
import { UnifiedAgentRuntime } from '../src/main/runtime/unifiedRuntime';
import { KeyVault } from '../src/main/security/keyVault';
import { WorkspaceController } from '../src/main/workspaceController';
import { vi } from 'vitest';

vi.mock('electron', () => ({
  app: {},
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showErrorBox: () => undefined },
  ipcMain: { handle: () => undefined, on: () => undefined },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (s: string) => Buffer.from(s, 'utf8'),
    decryptString: (b: Buffer) => b.toString('utf8'),
  },
  session: { defaultSession: { webRequest: { onHeadersReceived: () => undefined } } },
  shell: { openExternal: async () => undefined },
}));

import { registerIpcHandlers } from '../src/main/index';

function initGitRepo(prefix = 'bw-edge-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Edge'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'edge@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'file.txt'), 'line1\n', 'utf8');
  execFileSync('git', ['add', 'file.txt'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('Edge Cases: IPC Security Bounds, Merge Guards, AGY Framing & Concurrency', () => {
  const tempDirs: string[] = [];
  const runtimes: UnifiedAgentRuntime[] = [];
  const controllers: WorkspaceController[] = [];

  afterEach(async () => {
    for (const c of controllers.splice(0)) {
      await c.shutdown().catch(() => undefined);
    }
    for (const rt of runtimes.splice(0)) {
      await rt.shutdown().catch(() => undefined);
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('rejects path-traversal identifiers, oversized PTY payloads, and invalid terminal dimensions at Zod IPC boundary', () => {
    expect(() => SafeEntityIdSchema.parse('../evil')).toThrow();
    expect(() => SafeEntityIdSchema.parse('agent/sub')).toThrow();
    expect(() => SafeEntityIdSchema.parse('agent\0null')).toThrow();
    expect(() => MergeWorktreeInputSchema.parse({ taskId: '..\\escape' })).toThrow();

    expect(() => PtyWriteInputSchema.parse({ agentId: 'arjun', data: '' })).toThrow();
    expect(() => PtyWriteInputSchema.parse({ agentId: 'arjun', data: 'x'.repeat(16_385) })).toThrow();
    expect(PtyWriteInputSchema.parse({ agentId: 'arjun', data: 'yes\r' }).agentId).toBe('arjun');

    expect(() => PtyResizeInputSchema.parse({ agentId: 'arjun', cols: 5, rows: 24 })).toThrow();
    expect(() => PtyResizeInputSchema.parse({ agentId: 'arjun', cols: 80, rows: 999 })).toThrow();
    expect(PtyResizeInputSchema.parse({ agentId: 'arjun', cols: 120, rows: 32 })).toEqual({
      agentId: 'arjun',
      cols: 120,
      rows: 32,
    });
  });

  it('protects pre-existing MERGE_HEAD, handles zero-change branch merge cleanly, and prunes clean worktree on deleteTask', async () => {
    const repo = initGitRepo('bw-merge-edge-');
    tempDirs.push(repo);

    // Zero-change branch merge cleans up worktree & branch with zero empty merge errors
    const wm = new WorktreeManager(repo);
    const wt = await wm.ensureWorktree('arjun', 'BW-901', 'main');
    expect(fs.existsSync(wt.worktreePath)).toBe(true);

    const zeroChangeMerge = await wm.mergeWorktreeToBase('arjun', 'BW-901', 'main');
    expect(zeroChangeMerge.merged).toBe(true);
    expect(zeroChangeMerge.autoCommitted).toBe(false);
    expect(zeroChangeMerge.removed).toBe(true);
    expect(fs.existsSync(wt.worktreePath)).toBe(false);

    // Pre-existing user conflict (MERGE_HEAD) must NEVER be aborted by mergeWorktreeToBase
    const wt2 = await wm.ensureWorktree('arjun', 'BW-902', 'main');
    fs.writeFileSync(path.join(wt2.worktreePath, 'new-agent.txt'), 'agent change\n', 'utf8');

    execFileSync('git', ['checkout', '-b', 'user-branch'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'file.txt'), 'user-branch line\n', 'utf8');
    execFileSync('git', ['add', 'file.txt'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'user branch edit'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['checkout', 'main'], { cwd: repo, stdio: 'ignore' });
    fs.writeFileSync(path.join(repo, 'file.txt'), 'mainline line\n', 'utf8');
    execFileSync('git', ['add', 'file.txt'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'mainline edit'], { cwd: repo, stdio: 'ignore' });
    try {
      execFileSync('git', ['merge', 'user-branch'], { cwd: repo, stdio: 'ignore' });
    } catch {
      // Expected conflict leaving MERGE_HEAD active on main
    }
    const mergeHeadPath = path.join(repo, '.git', 'MERGE_HEAD');
    expect(fs.existsSync(mergeHeadPath)).toBe(true);

    const blockedMerge = await wm.mergeWorktreeToBase('arjun', 'BW-902', 'main');
    expect(blockedMerge.merged).toBe(false);
    expect(blockedMerge.reason).toMatch(/MERGE_HEAD/i);
    // Crucial: User's own MERGE_HEAD is still intact!
    expect(fs.existsSync(mergeHeadPath)).toBe(true);

    execFileSync('git', ['merge', '--abort'], { cwd: repo, stdio: 'ignore' });
    await wm.discardWorktree('arjun', 'BW-902');

    // deleteTask prunes a clean unused worktree automatically
    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    const runtime = new UnifiedAgentRuntime({ bus });
    runtimes.push(runtime);
    await runtime.start();

    const wtClean = await runtime.worktrees.ensureWorktree('arjun', 'BW-903', 'main');
    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-903',
      title: 'Clean unused worktree task',
      description: '',
      column: 'todo',
      priority: 'P2',
      assigneeId: 'arjun',
      reviewerId: null,
      dependsOn: [],
      worktreeBranch: wtClean.branchName,
      worktreePath: wtClean.worktreePath,
      createdAt: now,
      updatedAt: now,
    });
    expect(fs.existsSync(wtClean.worktreePath)).toBe(true);
    expect(await runtime.deleteTask('BW-903')).toBe(true);
    expect(fs.existsSync(wtClean.worktreePath)).toBe(false);
  });

  it('handles AgyRunner pre-aborted signals, split-chunk NDJSON framing, malformed lines, and ERROR status on exit 0', async () => {
    const repo = initGitRepo('bw-agy-edge-');
    tempDirs.push(repo);
    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    await bus.init();
    await bus.registerAgent({
      agentId: 'arjun',
      displayName: 'Arjun',
      roleId: 'engineering-lead',
      executionMode: 'agy_cli',
      avatar: BHAARATXA_ROLE_TEMPLATES[0]!.defaultAvatar,
      hiredAt: new Date().toISOString(),
    });

    const events: unknown[] = [];
    let spawnCount = 0;

    // 1. Pre-aborted AbortSignal must fail before spawning child process
    const preAbortRunner = new AgyRunner({
      bus,
      breaker: new CircuitBreaker(),
      emitEvent: (e) => events.push(e),
      resolveBinaryDeps: {
        platform: 'win32',
        execLookup: async () => ['C:\\agy.exe'],
        existsSync: () => true,
      },
      spawnProcess: () => {
        spawnCount += 1;
        throw new Error('Should not have spawned');
      },
    });
    const ac = new AbortController();
    ac.abort();
    await expect(
      preAbortRunner.runTask({
        agentId: 'arjun',
        taskId: 'BW-1',
        worktreeRoot: repo,
        prompt: 'test',
        signal: ac.signal,
      }),
    ).rejects.toThrow(/aborted prior to spawn/i);
    expect(spawnCount).toBe(0);

    // 2. Split NDJSON across chunks, plain-text warning lines, and status ERROR even with code 0
    const runner = new AgyRunner({
      bus,
      breaker: new CircuitBreaker(),
      emitEvent: (e) => events.push(e),
      resolveBinaryDeps: {
        platform: 'win32',
        execLookup: async () => ['C:\\agy.exe'],
        existsSync: () => true,
      },
      spawnProcess: () => {
        const proc = new EventEmitter() as unknown as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        Object.assign(proc, { pid: 61234, stdout, stderr, kill: () => true });

        queueMicrotask(() => {
          stdout.write('[agy] warming up workspace\n');
          stdout.write('{"event":"init","conver');
          stdout.write('sation_id":"conv-split-1","init":{"permission_mode":"accept-edits"}}\n');
          stdout.write('{"event":"result","result":{"status":"ERROR","error":"rate limit exceeded"}}\n');
          stderr.write('non-fatal stderr note\n');
          stdout.end();
          stderr.end();
          proc.emit('close', 0);
        });
        return proc;
      },
    });

    const res = await runner.runTask({
      agentId: 'arjun',
      taskId: 'BW-2',
      worktreeRoot: repo,
      prompt: 'test framing',
    });
    expect(res.completed).toBe(false);
    expect(res.conversationId).toBe('conv-split-1');
    expect(res.error).toBe('rate limit exceeded');
    expect(events.length).toBeGreaterThan(0);

    // 3. Extracts tool_name + tool_info summaries/errors, emits result.response, passes scoped --settings,
    //    and fails closed when AGY returns empty response + denied_actions on exit 0
    const scopedSettings = JSON.parse(buildAgyScopedSettingsJson()) as {
      permissions: { allow: string[]; deny: string[] };
    };
    expect(scopedSettings.permissions.deny).toContain('command(curl *)');
    expect(scopedSettings.permissions.deny).toContain('command(curl:*)');
    expect(scopedSettings.permissions.deny).toContain('command(Remove-Item:*)');
    expect(scopedSettings.permissions.deny).toContain('write_file(.bhaaratxa/)');
    expect(scopedSettings.permissions.deny).toContain('write_to_file(.bhaaratxa/)');
    expect(scopedSettings.permissions.allow).toContain('command(git status)');
    expect(scopedSettings.permissions.allow).toContain('command(git status:*)');
    expect(scopedSettings.permissions.allow).toContain('command(Get-ChildItem:*)');
    expect(scopedSettings.permissions.allow).toContain('write_to_file(*)');
    expect(scopedSettings.permissions.allow).toContain('replace_file_content(*)');

    let capturedArgs: string[] = [];
    const richEvents: Array<{ type: string; toolName?: string; summary?: string; ok?: boolean; text?: string }> = [];
    const richRunner = new AgyRunner({
      bus,
      breaker: new CircuitBreaker(),
      emitEvent: (e) => richEvents.push(e as (typeof richEvents)[number]),
      resolveBinaryDeps: {
        platform: 'win32',
        execLookup: async () => ['C:\\agy.exe'],
        existsSync: () => true,
      },
      spawnProcess: (_cmd, args) => {
        capturedArgs = args;
        const proc = new EventEmitter() as unknown as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        Object.assign(proc, { pid: 61235, stdout, stderr, kill: () => true });

        queueMicrotask(() => {
          stdout.write(
            '{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"git status"}}}}\n',
          );
          stdout.write(
            '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"run_command","duration_seconds":0.4,"tool_info":{"name":"run_command","parameters":{"CommandLine":"git status"},"output":"On branch main"}}}\n',
          );
          stdout.write(
            '{"event":"step_update","step_update":{"step_index":3,"state":"ERROR","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"missing.txt"},"error":{"message":"file does not exist"}}}}\n',
          );
          stdout.write(
            '{"event":"result","result":{"status":"SUCCESS","response":"Audited worktree status.","denied_actions":[]}}\n',
          );
          stdout.end();
          stderr.end();
          proc.emit('close', 0);
        });
        return proc;
      },
    });

    const richRes = await richRunner.runTask({
      agentId: 'arjun',
      taskId: 'BW-3',
      worktreeRoot: repo,
      prompt: 'test rich schema',
    });
    expect(richRes.completed).toBe(true);
    const settingsFlagIdx = capturedArgs.indexOf('--settings');
    expect(settingsFlagIdx).toBeGreaterThan(-1);
    expect(capturedArgs[settingsFlagIdx + 1]).toBe(buildAgyScopedSettingsJson());
    expect(richEvents.some((e) => e.type === 'tool.started' && e.toolName === 'run_command' && e.summary === 'git status')).toBe(true);
    expect(richEvents.some((e) => e.type === 'tool.finished' && e.toolName === 'read_file' && e.ok === false && e.summary?.includes('file does not exist'))).toBe(true);
    expect(richEvents.some((e) => e.type === 'agent.thought' && e.text === 'Audited worktree status.')).toBe(true);

    // 4. Denied-only turn must NOT pretend SUCCESS
    const deniedRunner = new AgyRunner({
      bus,
      breaker: new CircuitBreaker(),
      emitEvent: () => undefined,
      resolveBinaryDeps: {
        platform: 'win32',
        execLookup: async () => ['C:\\agy.exe'],
        existsSync: () => true,
      },
      spawnProcess: () => {
        const proc = new EventEmitter() as unknown as ChildProcess;
        const stdout = new PassThrough();
        const stderr = new PassThrough();
        Object.assign(proc, { pid: 61236, stdout, stderr, kill: () => true });
        queueMicrotask(() => {
          stdout.write(
            '{"event":"result","result":{"status":"SUCCESS","response":"","denied_actions":[{"action":"command","display_name":"Bash"}]}}\n',
          );
          stdout.end();
          stderr.end();
          proc.emit('close', 0);
        });
        return proc;
      },
    });
    const deniedRes = await deniedRunner.runTask({
      agentId: 'arjun',
      taskId: 'BW-4',
      worktreeRoot: repo,
      prompt: 'test denied fail-closed',
    });
    expect(deniedRes.completed).toBe(false);
    expect(deniedRes.error).toMatch(/permission was denied.*Bash/i);

    await bus.shutdown();
  });

  it('keeps concurrent seedGuidedDemo calls and rapid overlapping WorkspaceController switches idempotent and race-free', async () => {
    const repoA = initGitRepo('bw-conc-a-');
    const repoB = initGitRepo('bw-conc-b-');
    const udata = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-conc-u-'));
    tempDirs.push(repoA, repoB, udata);

    // Concurrent seedGuidedDemo calls serialize cleanly without hitting LicenseAgentLimitError or duplicating tasks
    const busA = new WorkspaceBus(repoA, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    const runtime = new UnifiedAgentRuntime({ bus: busA });
    runtimes.push(runtime);
    await runtime.start();

    const [s1, s2] = await Promise.all([runtime.seedGuidedDemo(), runtime.seedGuidedDemo()]);
    expect(s1).toEqual({ agentsCreated: 3, tasksCreated: 3 });
    expect(s2).toEqual(s1);

    const s3 = await runtime.seedGuidedDemo();
    expect(s3).toEqual({ agentsCreated: 0, tasksCreated: 0 });

    const roster = await busA.loadRoster();
    expect(roster.agents).toHaveLength(3);
    expect(roster.agents[0]?.roleId).toBe('engineering-lead');
    const board = await busA.loadBoard();
    expect(board.tasks).toHaveLength(3);

    // Rapid overlapping workspace switches resolve deterministically in order
    const ctrl = new WorkspaceController({
      userDataDir: udata,
      committerOptions: { coalesceMs: 10, maxWaitMs: 30 },
      prewarmPty: false,
    });
    controllers.push(ctrl);

    const [info1, info2] = await Promise.all([ctrl.switchWorkspace(repoA), ctrl.switchWorkspace(repoB)]);
    expect(info1.workspaceRoot).toBe(fs.realpathSync(repoA));
    expect(info2.workspaceRoot).toBe(fs.realpathSync(repoB));
    expect((await ctrl.getWorkspaceInfo()).workspaceRoot).toBe(fs.realpathSync(repoB));
  });

  it('registers every Main IPC handler once with zero duplicate channel collisions', () => {
    const udata = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-ipc-ud-'));
    tempDirs.push(udata);

    const handleChannels = new Set<string>();
    const onChannels = new Set<string>();

    const ctrl = new WorkspaceController({ userDataDir: udata, prewarmPty: false });
    controllers.push(ctrl);
    const kv = new KeyVault(udata, {
      isEncryptionAvailable: () => false,
      encryptString: (s: string) => Buffer.from(s, 'utf8'),
      decryptString: (b: Buffer) => b.toString('utf8'),
    });

    registerIpcHandlers(ctrl, kv, () => null, {
      handle: (channel) => {
        if (handleChannels.has(channel)) {
          throw new Error(`Duplicate ipcMain.handle registration detected: ${channel}`);
        }
        handleChannels.add(channel);
      },
      on: (channel) => {
        if (onChannels.has(channel)) {
          throw new Error(`Duplicate ipcMain.on registration detected: ${channel}`);
        }
        onChannels.add(channel);
      },
    });

    expect(handleChannels.size).toBeGreaterThanOrEqual(24);
    expect(handleChannels.has('bus:deleteTask')).toBe(true);
    expect(handleChannels.has('system:preflight')).toBe(true);
    expect(onChannels.has('terminal:probeReply')).toBe(true);
  });
});
