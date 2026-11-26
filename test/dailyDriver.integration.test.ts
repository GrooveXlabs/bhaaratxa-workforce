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
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcRendererEvent } from 'electron';
import type { AgentActivityEvent } from '@shared/events';
import { IPC_CHANNELS } from '@shared/ipc';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { WorktreeManager } from '../src/main/bus/worktreeManager';
import { ApprovalGate } from '../src/main/runtime/approvalGate';
import type { ProviderAdapter, ProviderTurnRequest } from '../src/main/runtime/native/providers/types';
import type { PtyHandleLike } from '../src/main/runtime/pty/openCodePtyRunner';
import { UnifiedAgentRuntime, LicenseAgentLimitError } from '../src/main/runtime/unifiedRuntime';
import { KeyVault, type SafeStorageBackend } from '../src/main/security/keyVault';
import { runSystemPreflight } from '../src/main/system/preflight';
import { createPreloadApi, type IpcRendererAdapter } from '../src/preload/index';

function createMockSafeStorage(): SafeStorageBackend {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => Buffer.from(buf.toString('utf8').slice(4), 'base64').toString('utf8'),
  };
}

function initTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-daily-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'app.ts'), 'export const version = 1;\n', 'utf8');
  execFileSync('git', ['add', 'app.ts'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('Daily-Driver Upgrades: Merge/Discard Worktree, Remove/Delete, Follow-Up, AGY CLI, PTY Steer & Preflight', () => {
  const tempDirs: string[] = [];
  const runtimes: UnifiedAgentRuntime[] = [];

  afterEach(async () => {
    for (const rt of runtimes.splice(0)) {
      await rt.shutdown().catch(() => undefined);
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('auto-commits dirty agent edits, merges --no-ff into main, aborts conflicts cleanly, and supports discardWorktree', async () => {
    const repo = initTempGitRepo();
    const udata = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-udata-'));
    tempDirs.push(repo, udata);

    const keyVault = new KeyVault(udata, createMockSafeStorage());
    await keyVault.setProviderKey('gemini', 'AIzaSyFakeKeyForDailyDriverTests');

    const capturedPrompts: string[] = [];
    const adapter: ProviderAdapter = {
      id: 'gemini',
      async *streamTurn(req: ProviderTurnRequest) {
        const lastMsg = req.messages[req.messages.length - 1];
        if (lastMsg?.role === 'user') {
          capturedPrompts.push(lastMsg.content);
        }
        if (lastMsg?.role !== 'tool') {
          const isFollowUp = req.messages.some((m) => m.role === 'user' && m.content.includes('JSDoc'));
          yield {
            toolCalls: [
              {
                id: isFollowUp ? 'call_write_2' : 'call_write_1',
                name: 'write_file',
                argumentsJson: JSON.stringify({
                  path: 'feature.ts',
                  content: isFollowUp
                    ? '/** Verified feature flag */\nexport const featureReady = true;\n'
                    : 'export const featureReady = true;\n',
                }),
              },
            ],
            usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 0 },
            finishReason: 'tool_calls',
          };
          return;
        }
        yield {
          textDelta: 'Implemented featureReady cleanly.',
          usage: { inputTokens: 80, outputTokens: 20, cacheReadTokens: 0 },
          finishReason: 'stop',
        };
      },
    };

    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 40 } });
    const runtime = new UnifiedAgentRuntime({
      bus,
      keyVault,
      approvalGate: new ApprovalGate({ headlessAutoApprove: true }),
      adapters: new Map([['gemini', adapter]]),
    });
    runtimes.push(runtime);
    await runtime.start();

    await runtime.hireAgent({
      agentId: 'arjun',
      displayName: 'Arjun',
      roleId: 'architect-lead',
      executionMode: 'native_byok',
      provider: 'gemini',
      avatar: BHAARATXA_ROLE_TEMPLATES[0]!.defaultAvatar,
    });

    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-201',
      title: 'Create feature module',
      description: 'Write feature.ts inside task worktree',
      column: 'todo',
      priority: 'P0',
      assigneeId: 'arjun',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });

    await runtime.dispatchTask({ taskId: 'BW-201' });
    await vi.waitFor(async () => {
      const b = await bus.loadBoard();
      expect(b.tasks.find((t) => t.id === 'BW-201')?.column).toBe('review');
    }, { timeout: 5_000 });

    // Before merge, feature.ts does NOT exist on main checkout
    expect(fs.existsSync(path.join(repo, 'feature.ts'))).toBe(false);

    // Follow-up steer prompt injects prior worktree diff & re-runs on the retained branch
    await runtime.dispatchTask({
      taskId: 'BW-201',
      agentId: 'arjun',
      promptOverride: 'Add JSDoc header comment above featureReady',
    });
    await vi.waitFor(async () => {
      const b = await bus.loadBoard();
      expect(b.tasks.find((t) => t.id === 'BW-201')?.column).toBe('review');
    }, { timeout: 5_000 });

    // Follow-up user prompt receives prior worktree status/diff context cleanly
    expect(capturedPrompts[1]).toContain('Add JSDoc header comment above featureReady');
    expect(capturedPrompts[1]).toContain('feature.ts');

    const mergeRes = await runtime.mergeWorktree('BW-201');
    expect(mergeRes.merged).toBe(true);
    expect(mergeRes.autoCommitted).toBe(true);
    expect(mergeRes.conflict).toBe(false);
    expect(fs.existsSync(path.join(repo, 'feature.ts'))).toBe(true);
    expect(fs.readFileSync(path.join(repo, 'feature.ts'), 'utf8')).toContain('Verified feature flag');

    const postBoard = await bus.loadBoard();
    expect(postBoard.tasks.find((t) => t.id === 'BW-201')?.column).toBe('done');
    expect(postBoard.tasks.find((t) => t.id === 'BW-201')?.worktreeRetained).toBe(false);

    // Conflict scenario: branch & main diverge on app.ts -> mergeWorktree aborts cleanly
    const wm = new WorktreeManager(repo);
    const conflictWt = await wm.ensureWorktree('arjun', 'BW-202', 'main');
    fs.writeFileSync(path.join(conflictWt.worktreePath, 'app.ts'), 'export const version = 999;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'app.ts'), 'export const version = 2;\n', 'utf8');
    execFileSync('git', ['add', 'app.ts'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'Mainline bump'], { cwd: repo, stdio: 'ignore' });

    const conflictMerge = await wm.mergeWorktreeToBase('arjun', 'BW-202', 'main');
    expect(conflictMerge.merged).toBe(false);
    expect(conflictMerge.conflict).toBe(true);
    expect(fs.readFileSync(path.join(repo, 'app.ts'), 'utf8')).toContain('version = 2');

    // Operator can then cleanly discard the conflicting branch
    const discardRes = await wm.discardWorktree('arjun', 'BW-202');
    expect(discardRes.removed).toBe(true);
    expect(fs.existsSync(conflictWt.worktreePath)).toBe(false);
  });

  it('reclaims Starter 3/3 license slots on removeAgent and strips dangling blockers on deleteTask', async () => {
    const repo = initTempGitRepo();
    tempDirs.push(repo);

    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 40 } });
    const runtime = new UnifiedAgentRuntime({ bus });
    runtimes.push(runtime);
    await runtime.start();

    const avatar = BHAARATXA_ROLE_TEMPLATES[0]!.defaultAvatar;
    for (const id of ['a1', 'a2', 'a3']) {
      await runtime.hireAgent({
        agentId: id,
        displayName: id.toUpperCase(),
        roleId: 'backend-api',
        executionMode: 'opencode_pty',
        avatar,
      });
    }

    await expect(
      runtime.hireAgent({
        agentId: 'a4',
        displayName: 'A4',
        roleId: 'qa-verifier',
        executionMode: 'opencode_pty',
        avatar,
      }),
    ).rejects.toBeInstanceOf(LicenseAgentLimitError);

    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-10',
      title: 'Step 1',
      description: '',
      column: 'todo',
      priority: 'P1',
      assigneeId: 'a2',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });
    await bus.upsertTask({
      id: 'BW-11',
      title: 'Step 2',
      description: '',
      column: 'todo',
      priority: 'P1',
      assigneeId: 'a3',
      reviewerId: null,
      dependsOn: ['BW-10'],
      createdAt: now,
      updatedAt: now,
    });

    const removed = await runtime.removeAgent('a2');
    expect(removed).toBe(true);

    // Slot reclaimed: hiring a4 succeeds inside Starter 3/3 limit
    const a4 = await runtime.hireAgent({
      agentId: 'a4',
      displayName: 'A4 Replacement',
      roleId: 'qa-verifier',
      executionMode: 'opencode_pty',
      avatar,
    });
    expect(a4.agentId).toBe('a4');

    // Open task assigned to removed agent was unassigned safely
    const boardMid = await bus.loadBoard();
    expect(boardMid.tasks.find((t) => t.id === 'BW-10')?.assigneeId).toBeNull();

    // Deleting BW-10 strips BW-10 from BW-11's dependsOn
    expect(await runtime.deleteTask('BW-10')).toBe(true);
    const boardAfter = await bus.loadBoard();
    expect(boardAfter.tasks.find((t) => t.id === 'BW-10')).toBeUndefined();
    expect(boardAfter.tasks.find((t) => t.id === 'BW-11')?.dependsOn).toEqual([]);
  });

  it('parses local agy_cli stream-json events, forwards Mode B interactive PTY input/resize, and seeds guided demo cleanly', async () => {
    const repo = initTempGitRepo();
    tempDirs.push(repo);

    const ptyWrites: string[] = [];
    const ptyResizes: Array<{ cols: number; rows: number }> = [];
    const fakePty: PtyHandleLike = {
      pid: 41234,
      write: (data) => ptyWrites.push(data),
      resize: (cols, rows) => ptyResizes.push({ cols, rows }),
      kill: () => undefined,
      onData: () => ({ dispose: () => undefined }),
      onExit: () => ({ dispose: () => undefined }),
    };

    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 40 } });
    const runtime = new UnifiedAgentRuntime({
      bus,
      ptyOptions: {
        resolveBinaryDeps: {
          platform: 'win32',
          execLookup: async () => ['C:\\opencode.exe'],
          existsSync: (p) => p === 'C:\\opencode.exe',
        },
        spawnPty: () => fakePty,
        identitySettleMs: 5,
      },
      agyOptions: {
        resolveBinaryDeps: {
          platform: 'win32',
          execLookup: async () => ['C:\\Users\\test\\AppData\\Local\\agy\\bin\\agy.exe'],
          existsSync: () => true,
        },
        spawnProcess: () => {
          const proc = new EventEmitter() as unknown as ChildProcess;
          const stdout = new PassThrough();
          const stderr = new PassThrough();
          Object.assign(proc, { pid: 55110, stdout, stderr, kill: () => true });

          queueMicrotask(() => {
            stdout.write(
              '{"event":"init","conversation_id":"conv-999","init":{"permission_mode":"accept-edits","tools":[]}}\n',
            );
            stdout.write(
              '{"event":"step_update","step_update":{"conversation_id":"conv-999","step_index":1,"state":"ACTIVE","step_type":"write_to_file","summary":"Writing summary.md"}}\n',
            );
            stdout.write(
              '{"event":"step_update","step_update":{"conversation_id":"conv-999","step_index":1,"state":"DONE","step_type":"write_to_file","duration_seconds":0.25}}\n',
            );
            stdout.write(
              '{"event":"step_update","step_update":{"conversation_id":"conv-999","step_index":2,"state":"DONE","step_type":"agent_response","text_delta":"Audited repo OK\\n"}}\n',
            );
            stdout.write(
              '{"event":"result","result":{"conversation_id":"conv-999","status":"SUCCESS","response":"Audited repo OK\\n","usage":{"input_tokens":500,"output_tokens":45,"thinking_tokens":15,"cache_read_tokens":100}}}\n',
            );
            stdout.end();
            stderr.end();
            proc.emit('close', 0);
          });
          return proc;
        },
      },
    });
    runtimes.push(runtime);
    await runtime.start();

    const events: AgentActivityEvent[] = [];
    runtime.onEvent((ev) => events.push(ev));

    const avatar = BHAARATXA_ROLE_TEMPLATES[0]!.defaultAvatar;
    await runtime.hireAgent({
      agentId: 'vikram-agy',
      displayName: 'Vikram (AGY)',
      roleId: 'architect-lead',
      executionMode: 'agy_cli',
      avatar,
    });
    await runtime.hireAgent({
      agentId: 'kabir-pty',
      displayName: 'Kabir (PTY)',
      roleId: 'backend-api',
      executionMode: 'opencode_pty',
      avatar,
    });

    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-301',
      title: 'Run AGY inspection',
      description: 'Inspect and report',
      column: 'todo',
      priority: 'P0',
      assigneeId: 'vikram-agy',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });
    await bus.upsertTask({
      id: 'BW-302',
      title: 'OpenCode interactive steering',
      description: 'Interactive PTY task',
      column: 'todo',
      priority: 'P1',
      assigneeId: 'kabir-pty',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });

    const agyRes = await runtime.dispatchTask({ taskId: 'BW-301' });
    expect(agyRes.mode).toBe('agy_cli');

    await vi.waitFor(async () => {
      const b = await bus.loadBoard();
      expect(b.tasks.find((t) => t.id === 'BW-301')?.column).toBe('review');
    }, { timeout: 5_000 });

    expect(events.some((e) => e.type === 'tool.started' && e.toolName === 'write_to_file')).toBe(true);
    expect(events.some((e) => e.type === 'tool.finished' && e.ok && e.toolName === 'write_to_file')).toBe(true);
    expect(events.some((e) => e.type === 'agent.thought' && e.text.includes('Audited repo OK'))).toBe(true);
    expect(events.some((e) => e.type === 'telemetry.usage' && e.provider === 'agy_cli' && e.inputTokens === 515)).toBe(true);

    // Interactive PTY steering & resize
    await runtime.dispatchTask({ taskId: 'BW-302' });
    runtime.resizePty('kabir-pty', 120, 36);
    runtime.writePtyInput('kabir-pty', 'y\r');
    expect(ptyResizes).toEqual([{ cols: 120, rows: 36 }]);
    expect(ptyWrites.some((w) => w.includes('y\r'))).toBe(true);

    // Preload API parity check & seedGuidedDemo
    const invoked: Array<{ ch: string; args: unknown[] }> = [];
    const mockIpc: IpcRendererAdapter = {
      invoke: async (ch, ...args) => {
        invoked.push({ ch, args });
        return null;
      },
      on: () => undefined,
      removeListener: () => undefined,
    };
    const api = createPreloadApi(mockIpc);
    await api.getPreflight();
    await api.removeAgent('kabir-pty');
    await api.deleteTask('BW-302');
    await api.mergeWorktree({ taskId: 'BW-301', targetBranch: 'main' });
    await api.discardWorktree('BW-301');
    await api.sendPtyInput('kabir-pty', 'yes\n');
    await api.resizePty('kabir-pty', 100, 30);
    await api.seedGuidedDemo();

    expect(invoked.map((i) => i.ch)).toEqual([
      IPC_CHANNELS.SYSTEM_PREFLIGHT,
      IPC_CHANNELS.RUNTIME_REMOVE_AGENT,
      IPC_CHANNELS.BOARD_DELETE_TASK,
      IPC_CHANNELS.RUNTIME_MERGE_WORKTREE,
      IPC_CHANNELS.RUNTIME_DISCARD_WORKTREE,
      IPC_CHANNELS.RUNTIME_PTY_WRITE,
      IPC_CHANNELS.RUNTIME_PTY_RESIZE,
      IPC_CHANNELS.RUNTIME_SEED_DEMO,
    ]);

    // Preflight returns structured report without throwing
    const preflight = await runSystemPreflight({ safeStorageAvailable: true });
    expect(preflight.git.available).toBe(true);
    expect(preflight.safeStorageAvailable).toBe(true);

    // Guided demo seeds remaining Starter slots + BW-101..BW-103 safely
    const seedRes = await runtime.seedGuidedDemo();
    expect(seedRes.agentsCreated).toBe(1); // 2 already hired -> 1 remaining under Starter 3/3
    expect(seedRes.tasksCreated).toBe(3);
  });
});
