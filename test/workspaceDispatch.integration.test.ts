/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { IpcRendererEvent } from 'electron';
import { formatIpcError, IPC_CHANNELS } from '@shared/ipc';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { isUnsafeGitInitDirectory, probeGitWorkspace } from '../src/main/bus/worktreeManager';
import type { ProviderAdapter, ProviderTurnRequest } from '../src/main/runtime/native/providers/types';
import type { PtyHandleLike } from '../src/main/runtime/pty/openCodePtyRunner';
import { UnifiedAgentRuntime } from '../src/main/runtime/unifiedRuntime';
import { KeyVault, type SafeStorageBackend } from '../src/main/security/keyVault';
import {
  resolveInitialWorkspace,
  validateWorkspaceDirectory,
  WorkspaceController,
} from '../src/main/workspaceController';
import { createPreloadApi, type IpcRendererAdapter } from '../src/preload/index';

function createMockSafeStorage(): SafeStorageBackend {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => {
      const str = buf.toString('utf8');
      if (!str.startsWith('enc:')) throw new Error('Corrupt mock ciphertext');
      return Buffer.from(str.slice(4), 'base64').toString('utf8');
    },
  };
}

function initTempGitRepo(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Repo Baseline\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial baseline'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('Workspace Switcher, Preload IPC Bridge & End-to-End Task Dispatch', () => {
  const tempDirs: string[] = [];
  const controllers: WorkspaceController[] = [];
  const runtimes: UnifiedAgentRuntime[] = [];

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

  it('resolves safe packaged fallback dirs, rejects FS root, and switches workspaces while keeping KeyVault keys', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-udata-'));
    const repoA = initTempGitRepo('bw-repo-a-');
    const repoB = initTempGitRepo('bw-repo-b-');
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-plain-'));
    tempDirs.push(userDataDir, repoA, repoB, plainDir);

    const fsRoot = path.parse(repoA).root;
    expect(() => validateWorkspaceDirectory(fsRoot)).toThrow(/filesystem root/i);

    const packagedDir = resolveInitialWorkspace({
      userDataDir,
      isPackaged: true,
      fallbackCwd: 'C:\\Program Files\\ReadOnlyApp',
    });
    expect(packagedDir.startsWith(fs.realpathSync(userDataDir))).toBe(true);

    const keyVault = new KeyVault(userDataDir, createMockSafeStorage());
    await keyVault.setProviderKey('openai', 'sk-proj-test-9999');

    const workspaceEvents: string[] = [];
    const ctrl = new WorkspaceController({
      userDataDir,
      keyVault,
      committerOptions: { coalesceMs: 10, maxWaitMs: 30 },
      prewarmPty: false,
      onWorkspaceChanged: (info) => workspaceEvents.push(info.workspaceRoot),
    });
    controllers.push(ctrl);

    const infoPlain = await ctrl.init(plainDir);
    expect(infoPlain.isGitRepo).toBe(false);
    expect(infoPlain.hasHeadCommit).toBe(false);

    const infoA = await ctrl.switchWorkspace(repoA);
    expect(infoA.workspaceRoot).toBe(fs.realpathSync(repoA));
    expect(infoA.isGitRepo).toBe(true);
    expect(infoA.hasHeadCommit).toBe(true);
    expect(infoA.defaultBranch).toBe('main');

    const infoB = await ctrl.switchWorkspace(repoB);
    expect(infoB.workspaceRoot).toBe(fs.realpathSync(repoB));
    expect(workspaceEvents).toHaveLength(2);
    expect(await keyVault.hasProviderKey('openai')).toBe(true);

    // Persisted workspace choice wins over CWD on next start when env var is absent
    const restoredDir = resolveInitialWorkspace({
      userDataDir,
      isPackaged: true,
      fallbackCwd: plainDir,
    });
    expect(restoredDir).toBe(fs.realpathSync(repoB));
  });

  it('validates dispatch prerequisites and runs both Mode A BYOK & Mode B PTY tasks to review + live diff', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-disp-udata-'));
    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-disp-plain-'));
    const repoDir = initTempGitRepo('bw-disp-repo-');
    tempDirs.push(userDataDir, plainDir, repoDir);

    // 1. Plain non-Git folder refuses dispatch cleanly
    const plainBus = new WorkspaceBus(plainDir, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    const plainRuntime = new UnifiedAgentRuntime({ bus: plainBus, hookPort: 0 });
    runtimes.push(plainRuntime);
    await plainRuntime.start();
    await expect(plainRuntime.dispatchTask({ taskId: 'BW-101' })).rejects.toThrow(/not a Git repository/i);

    // 2. Git repo dispatch Mode A & Mode B
    const keyVault = new KeyVault(userDataDir, createMockSafeStorage());
    const bus = new WorkspaceBus(repoDir, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });

    let modeATurn = 0;
    const mockedGemini: ProviderAdapter = {
      id: 'gemini',
      async *streamTurn(_req: ProviderTurnRequest) {
        modeATurn += 1;
        if (modeATurn === 1) {
          yield {
            textDelta: 'Modifying README and creating module...',
            toolCalls: [
              {
                id: 'tc_edit',
                name: 'edit_file',
                argumentsJson: JSON.stringify({
                  path: 'README.md',
                  target: '# Repo Baseline',
                  replacement: '# Repo Baseline — Updated by Agent',
                }),
              },
            ],
            usage: { inputTokens: 60, outputTokens: 25 },
            finishReason: 'tool_calls',
          };
          return;
        }
        yield {
          textDelta: 'Completed BW-501.',
          usage: { inputTokens: 40, outputTokens: 10 },
          finishReason: 'stop',
        };
      },
    };

    const ptyExitRef: { current: ((info: { exitCode: number }) => void) | null } = { current: null };
    const fakePty: PtyHandleLike = {
      pid: 44123,
      write: () => undefined,
      resize: () => undefined,
      kill: () => undefined,
      onData: () => undefined,
      onExit: (cb) => {
        ptyExitRef.current = cb;
      },
    };

    const runtime = new UnifiedAgentRuntime({
      bus,
      keyVault,
      hookPort: 0,
      adapters: new Map([['gemini', mockedGemini]]),
      ptyOptions: {
        resolveBinaryDeps: {
          platform: 'win32',
          execLookup: async () => ['C:\\bin\\opencode.exe'],
          existsSync: (p) => p === 'C:\\bin\\opencode.exe',
        },
        spawnPty: () => fakePty,
        identitySettleMs: 50,
      },
    });
    runtimes.push(runtime);
    await runtime.start();

    const tplA = BHAARATXA_ROLE_TEMPLATES[2]!;
    const tplB = BHAARATXA_ROLE_TEMPLATES[4]!;
    await runtime.hireAgent({
      agentId: 'kabir',
      displayName: tplA.defaultPersona,
      roleId: tplA.roleId,
      executionMode: 'native_byok',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      avatar: tplA.defaultAvatar,
    });
    await runtime.hireAgent({
      agentId: 'ananya',
      displayName: tplB.defaultPersona,
      roleId: tplB.roleId,
      executionMode: 'opencode_pty',
      avatar: tplB.defaultAvatar,
    });

    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-501',
      title: 'Update README header',
      description: 'Update markdown header via Mode A',
      column: 'todo',
      priority: 'P0',
      assigneeId: 'kabir',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });
    await bus.upsertTask({
      id: 'BW-502',
      title: 'Run verification pass',
      description: 'Blocked by BW-501 until done',
      column: 'todo',
      priority: 'P1',
      assigneeId: 'ananya',
      reviewerId: null,
      dependsOn: ['BW-501'],
      createdAt: now,
      updatedAt: now,
    });

    // Missing API key fails fast before worktree provisioning
    await expect(runtime.dispatchTask({ taskId: 'BW-501' })).rejects.toThrow(/No API key saved/i);

    await keyVault.setProviderKey('gemini', 'mock-key-1234');
    const modeAResult = await runtime.dispatchTask({ taskId: 'BW-501' });
    expect(modeAResult.mode).toBe('native_byok');
    expect(modeAResult.branchName).toBe('bw/kabir/BW-501');

    // Wait for async Mode A run to finish and transition BW-501 -> review
    await expect.poll(async () => {
      const b = await bus.loadBoard();
      return b.tasks.find((t) => t.id === 'BW-501')?.column;
    }, { timeout: 10_000 }).toBe('review');

    const diffSummary = await runtime.getWorktreeDiff('BW-501');
    expect(diffSummary.exists).toBe(true);
    expect(diffSummary.diffText).toContain('Updated by Agent');

    // BW-502 cannot dispatch while BW-501 is in 'review' (not 'done')
    await expect(runtime.dispatchTask({ taskId: 'BW-502' })).rejects.toThrow(/unfinished dependencies/i);

    // Mark BW-501 done -> dispatch Mode B BW-502
    const bw501 = (await bus.loadBoard()).tasks.find((t) => t.id === 'BW-501')!;
    await bus.upsertTask({ ...bw501, column: 'done', updatedAt: new Date().toISOString() });

    const modeBResult = await runtime.dispatchTask({ taskId: 'BW-502' });
    expect(modeBResult.mode).toBe('opencode_pty');
    expect(runtime.getRunningTaskIds()).toContain('BW-502');

    const ananyaInbox = await bus.listPendingInbox('ananya');
    expect(ananyaInbox).toHaveLength(1);
    expect(ananyaInbox[0]!.mail.taskId).toBe('BW-502');

    // Simulate Mode B clean PTY exit -> moves BW-502 -> review and clears runningTaskIds
    ptyExitRef.current?.({ exitCode: 0 });
    await expect.poll(async () => {
      const b = await bus.loadBoard();
      return b.tasks.find((t) => t.id === 'BW-502')?.column;
    }, { timeout: 10_000 }).toBe('review');
    expect(runtime.getRunningTaskIds()).not.toContain('BW-502');
  });

  it('wires new workspace/dispatch/diff IPC methods cleanly in preload bridge', async () => {
    const invoked: Array<{ channel: string; args: unknown[] }> = [];
    const listeners = new Map<string, Set<(event: IpcRendererEvent, ...args: unknown[]) => void>>();

    const fakeIpc: IpcRendererAdapter = {
      invoke: async (channel, ...args) => {
        invoked.push({ channel, args });
        return null;
      },
      on: (channel, listener) => {
        let set = listeners.get(channel);
        if (!set) {
          set = new Set();
          listeners.set(channel, set);
        }
        set.add(listener);
      },
      removeListener: (channel, listener) => {
        listeners.get(channel)?.delete(listener);
      },
    };

    const api = createPreloadApi(fakeIpc);
    await api.getWorkspaceInfo();
    await api.pickWorkspace();
    await api.dispatchTask({ taskId: 'BW-101' });
    await api.getWorktreeDiff('BW-101');

    let changedSeen = false;
    const unsub = api.onWorkspaceChanged(() => {
      changedSeen = true;
    });
    for (const cb of listeners.get(IPC_CHANNELS.EVENT_WORKSPACE_CHANGED) ?? []) {
      cb({} as IpcRendererEvent, { workspaceRoot: 'C:/repo', projectName: 'repo', isGitRepo: true, hasHeadCommit: true, defaultBranch: 'main', runningTaskIds: [] });
    }
    unsub();

    expect(invoked.map((x) => x.channel)).toEqual([
      IPC_CHANNELS.WORKSPACE_GET_INFO,
      IPC_CHANNELS.WORKSPACE_PICK,
      IPC_CHANNELS.RUNTIME_DISPATCH_TASK,
      IPC_CHANNELS.RUNTIME_GET_WORKTREE_DIFF,
    ]);
    expect(changedSeen).toBe(true);
  });

  it('guards unsafe system roots, initializes Git safely on subfolders, and cleans Electron IPC errors', async () => {
    // 1. Refuse OS/home/top-level personal folders while allowing project subfolders inside Downloads
    const home = os.homedir();
    expect(isUnsafeGitInitDirectory(path.parse(home).root)).toMatch(/root/i);
    expect(isUnsafeGitInitDirectory(home)).toMatch(/home/i);
    expect(isUnsafeGitInitDirectory(path.join(home, 'Downloads'))).toMatch(/top-level user folder/i);
    expect(isUnsafeGitInitDirectory(path.join(home, 'Desktop'))).toMatch(/top-level user folder/i);
    expect(isUnsafeGitInitDirectory(path.join(home, 'Downloads', 'CH341SER (1)'))).toBeNull();

    // 2. Initialize Git via WorkspaceController on an ordinary non-Git project subfolder
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-init-udata-'));
    const plainProject = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-plain-proj-'));
    tempDirs.push(userDataDir, plainProject);
    fs.writeFileSync(path.join(plainProject, 'driver.inf'), '; sample project file\n', 'utf8');

    const keyVault = new KeyVault(userDataDir, createMockSafeStorage());
    const workspaceEvents: Array<{ isGitRepo: boolean; hasHeadCommit: boolean }> = [];
    const ctrl = new WorkspaceController({
      userDataDir,
      keyVault,
      committerOptions: { coalesceMs: 10, maxWaitMs: 30 },
      prewarmPty: false,
      onWorkspaceChanged: (info) => workspaceEvents.push({ isGitRepo: info.isGitRepo, hasHeadCommit: info.hasHeadCommit }),
    });
    controllers.push(ctrl);

    const before = await ctrl.init(plainProject);
    expect(before.isGitRepo).toBe(false);
    expect(before.hasHeadCommit).toBe(false);

    const after = await ctrl.initializeGitRepo();
    expect(after.isGitRepo).toBe(true);
    expect(after.hasHeadCommit).toBe(true);
    expect(after.defaultBranch).toBe('main');
    expect(workspaceEvents).toHaveLength(1);

    // .bhaaratxa/ must stay untracked while user files are part of the baseline commit
    const trackedFiles = execFileSync('git', ['ls-files'], { cwd: plainProject, encoding: 'utf8' });
    expect(trackedFiles).toContain('driver.inf');
    expect(trackedFiles).not.toContain('.bhaaratxa');

    // Re-running initializeGitRepo is safely idempotent
    const afterRepeat = await ctrl.initializeGitRepo();
    expect(afterRepeat.isGitRepo).toBe(true);
    expect(afterRepeat.hasHeadCommit).toBe(true);
    const probe = await probeGitWorkspace(plainProject);
    expect(probe).toEqual({ isGitRepo: true, hasHeadCommit: true, defaultBranch: 'main' });

    // 3. Preload bridge wiring + friendly IPC error formatting
    const invoked: string[] = [];
    const api = createPreloadApi({
      invoke: async (channel) => {
        invoked.push(channel);
        return null;
      },
      on: () => undefined,
      removeListener: () => undefined,
    });
    await api.initGitWorkspace();
    expect(invoked).toEqual([IPC_CHANNELS.WORKSPACE_INIT_GIT]);

    expect(
      formatIpcError(
        new Error(
          "Error invoking remote method 'runtime:dispatchTask': Error: Current workspace folder is not a Git repository.",
        ),
      ),
    ).toBe('Current workspace folder is not a Git repository.');
  });
});
