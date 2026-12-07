// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as ed from '@noble/ed25519';
import type { BoardTask, ProviderId } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import { bytesToBase64, verifyLicenseEnvelope } from '@shared/licensing';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { CircuitBreaker } from '../src/main/bus/circuitBreaker';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { registerGitInfoExclude, WorktreeManager } from '../src/main/bus/worktreeManager';
import { ApprovalGate } from '../src/main/runtime/approvalGate';
import { NativeApiRunner } from '../src/main/runtime/native/nativeApiRunner';
import { AnthropicProviderAdapter } from '../src/main/runtime/native/providers/anthropic';
import { GeminiProviderAdapter } from '../src/main/runtime/native/providers/gemini';
import { OpenAiCompatProviderAdapter } from '../src/main/runtime/native/providers/openaiCompat';
import type { ProviderAdapter, ProviderTurnRequest } from '../src/main/runtime/native/providers/types';
import { executeNativeTool } from '../src/main/runtime/native/toolExecutor';
import { SprintBudgetLedger } from '../src/main/runtime/sprintBudget';
import { UnifiedAgentRuntime } from '../src/main/runtime/unifiedRuntime';
import { OsConfigStore } from '../src/main/security/osConfig';

function initRepo(prefix = 'bw-v03-rt-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# v0.3 Runtime Test\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('v0.3 Runtime, Concurrency, Stacking, Budgets & Adapter Resilience', () => {
  const runtimes: UnifiedAgentRuntime[] = [];
  const buses: WorkspaceBus[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const rt of runtimes.splice(0)) {
      await rt.shutdown().catch(() => undefined);
    }
    for (const bus of buses.splice(0)) {
      await bus.shutdown().catch(() => undefined);
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it('prevents TOCTOU double-dispatch on same task or agent (#1) and preserves newer AbortController on fast stop/restart (#2)', async () => {
    const repo = initRepo();
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cfg-race-'));
    tempDirs.push(repo, cfgDir);

    let releaseTurn!: () => void;
    let gateTurn = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    const abortedSignals: boolean[] = [];

    const slowAdapter: ProviderAdapter = {
      id: 'airouter',
      async *streamTurn(_req: ProviderTurnRequest, _apiKey: string | null, signal: AbortSignal) {
        await new Promise<void>((resolve) => {
          const onAbort = (): void => {
            abortedSignals.push(true);
            resolve();
          };
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener('abort', onAbort, { once: true });
          void gateTurn.then(() => resolve());
        });
        yield { textDelta: 'finished turn', finishReason: 'stop' };
      },
    };

    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    buses.push(bus);
    await bus.init();

    const rt = new UnifiedAgentRuntime({
      bus,
      configDir: cfgDir,
      hookPort: 0,
      resolveApiKey: () => 'sk-race-key',
      adapters: new Map([['airouter' as ProviderId, slowAdapter]]),
    });
    runtimes.push(rt);
    await rt.start();

    const tpl = BHAARATXA_ROLE_TEMPLATES[2]!;
    await rt.hireAgent({
      agentId: 'kabir',
      displayName: tpl.defaultPersona,
      roleId: tpl.roleId,
      executionMode: 'native_byok',
      provider: 'airouter',
      avatar: tpl.defaultAvatar,
    });

    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-101',
      title: 'Race task 1',
      description: 'First race task',
      column: 'todo',
      priority: 'P0',
      assigneeId: 'kabir',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });
    await bus.upsertTask({
      id: 'BW-102',
      title: 'Race task 2',
      description: 'Second task on same agent',
      column: 'todo',
      priority: 'P1',
      assigneeId: 'kabir',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });

    const doubleSameTask = await Promise.allSettled([
      rt.dispatchTask({ taskId: 'BW-101' }),
      rt.dispatchTask({ taskId: 'BW-101' }),
    ]);
    expect(doubleSameTask.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(doubleSameTask.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // Simultaneous second task against same busy agent rejects cleanly
    await expect(rt.dispatchTask({ taskId: 'BW-102' })).rejects.toThrow(/already executing/i);

    // Stop kabir on BW-101 and immediately dispatch BW-102; delayed release must not clobber BW-102 AbortController
    await rt.stopAgent('kabir');
    gateTurn = new Promise<void>((resolve) => {
      releaseTurn = resolve;
    });
    await rt.dispatchTask({ taskId: 'BW-102' });
    expect(rt.getRunningTaskIds()).toContain('BW-102');

    // Stop again should abort BW-102 cleanly via its own `${agentId}:${taskId}` AbortController
    await rt.stopAgent('kabir');
    expect(abortedSignals.length).toBeGreaterThanOrEqual(2);
    releaseTurn();
  }, 20_000);

  it('stacks sprint subtasks on bw/sprint/<id>, unblocks dependsOn at review (#3), and recovers conflicting subtask (#4)', async () => {
    const repo = initRepo('bw-v03-stack-');
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cfg-stack-'));
    tempDirs.push(repo, cfgDir);

    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    buses.push(bus);
    await bus.init();

    const readInDownstream: string[] = [];
    const stackAdapter: ProviderAdapter = {
      id: 'airouter',
      async *streamTurn(req: ProviderTurnRequest) {
        const userText = req.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
        const hasToolReply = req.messages.some((m) => m.role === 'tool');
        if (userText.includes('Create feature module') && !hasToolReply) {
          yield {
            toolCalls: [{ id: 't1', name: 'write_file', argumentsJson: JSON.stringify({ path: 'feature.txt', content: 'from upstream\n' }) }],
            finishReason: 'tool_calls',
          };
          return;
        }
        if (userText.includes('Verify feature module') && !hasToolReply) {
          yield {
            toolCalls: [{ id: 't2', name: 'read_file', argumentsJson: JSON.stringify({ path: 'feature.txt' }) }],
            finishReason: 'tool_calls',
          };
          return;
        }
        if (hasToolReply && userText.includes('Verify feature module')) {
          const toolMsg = req.messages.find((m) => m.role === 'tool')?.content ?? '';
          readInDownstream.push(toolMsg);
        }
        yield { textDelta: 'done step', finishReason: 'stop' };
      },
    };

    const rt = new UnifiedAgentRuntime({
      bus,
      configDir: cfgDir,
      hookPort: 0,
      resolveApiKey: () => 'sk-stack-key',
      adapters: new Map([['airouter' as ProviderId, stackAdapter]]),
    });
    runtimes.push(rt);
    await rt.start();

    const tpl = BHAARATXA_ROLE_TEMPLATES[2]!;
    const qaTpl = BHAARATXA_ROLE_TEMPLATES[3]!;
    await rt.hireAgent({ agentId: 'kabir', displayName: tpl.defaultPersona, roleId: tpl.roleId, executionMode: 'native_byok', provider: 'airouter', avatar: tpl.defaultAvatar });
    await rt.hireAgent({ agentId: 'vikram', displayName: qaTpl.defaultPersona, roleId: qaTpl.roleId, executionMode: 'native_byok', provider: 'airouter', avatar: qaTpl.defaultAvatar });

    const sprintId = 'spr-stack01';
    const now = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-201',
      sprintId,
      title: 'Create feature module',
      description: 'Create feature module',
      column: 'todo',
      priority: 'P0',
      assigneeId: 'kabir',
      reviewerId: null,
      dependsOn: [],
      createdAt: now,
      updatedAt: now,
    });
    await bus.upsertTask({
      id: 'BW-202',
      sprintId,
      title: 'Verify feature module',
      description: 'Verify feature module',
      column: 'todo',
      priority: 'P1',
      assigneeId: 'vikram',
      reviewerId: null,
      dependsOn: ['BW-201'],
      createdAt: now,
      updatedAt: now,
    });

    await rt.dispatchTask({ taskId: 'BW-201' });
    await expect.poll(async () => {
      const b = await bus.loadBoard();
      return b.tasks.find((t) => t.id === 'BW-202')?.column;
    }, { timeout: 15_000 }).toBe('review');

    // Downstream QA task unblocked at BW-201 'review' and read upstream feature.txt off bw/sprint/<sprintId>!
    expect(readInDownstream.some((txt) => txt.includes('from upstream'))).toBe(true);

    // #4: Synthetic subtask-to-sprint conflict creates conflict on branch B without corrupting sprint branch
    const wtA = await rt.worktrees.ensureWorktree('kabir', 'BW-203', `bw/sprint/${sprintId}`);
    const wtB = await rt.worktrees.ensureWorktree('vikram', 'BW-204', `bw/sprint/${sprintId}`);
    fs.writeFileSync(path.join(wtA.worktreePath, 'shared.txt'), 'branch A value\n', 'utf8');
    fs.writeFileSync(path.join(wtB.worktreePath, 'shared.txt'), 'branch B conflicting value\n', 'utf8');
    const mergeA = await rt.worktrees.mergeSubtaskIntoSprint('kabir', 'BW-203', sprintId);
    expect(mergeA.merged).toBe(true);
    const mergeB = await rt.worktrees.mergeSubtaskIntoSprint('vikram', 'BW-204', sprintId);
    expect(mergeB.conflict).toBe(true);
    expect(mergeB.conflictFiles).toContain('shared.txt');
  }, 45_000);

  it('serializes cross-process OsConfigStore updates, monotonic board IDs (#5), and worktree repo locks + --git-common-dir (#6)', async () => {
    const repo = initRepo('bw-v03-lock-');
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cfg-lock-'));
    tempDirs.push(repo, cfgDir);

    const storeA = new OsConfigStore(cfgDir);
    const storeB = new OsConfigStore(cfgDir);
    await Promise.all([
      storeA.setExecutionConsent(true),
      storeB.setRepoTrustedForAutoTests(repo, true),
      storeA.setUpdatePrefs({ allowPrerelease: true }),
    ]);
    const finalCfg = await storeB.load();
    expect(finalCfg.executionConsentAccepted).toBe(true);
    expect(finalCfg.allowPrerelease).toBe(true);
    expect(await storeA.isRepoTrustedForAutoTests(repo)).toBe(true);

    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    buses.push(bus);
    await bus.init();

    const created = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        bus.createTaskLocked({
          title: `Concurrent task ${i}`,
          description: 'concurrent id allocation',
          column: 'todo',
          priority: 'P1',
          assigneeId: null,
          reviewerId: null,
          dependsOn: [],
        }),
      ),
    );
    const uniqueIds = new Set(created.map((t) => t.id));
    expect(uniqueIds.size).toBe(6);

    // Parallel ensureWorktree + registerGitInfoExclude inside a worktree (.git is a file!)
    const wtMgr = new WorktreeManager(repo);
    const [wt1, wt2] = await Promise.all([
      wtMgr.ensureWorktree('kabir', 'BW-301'),
      wtMgr.ensureWorktree('priya', 'BW-302'),
    ]);
    expect(fs.statSync(path.join(wt1.worktreePath, '.git')).isFile()).toBe(true);
    await registerGitInfoExclude(wt1.worktreePath);
    await registerGitInfoExclude(wt2.worktreePath);
    const gitCommonDir = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: repo, encoding: 'utf8' }).trim();
    const excludeContent = fs.readFileSync(path.resolve(repo, gitCommonDir, 'info', 'exclude'), 'utf8');
    expect(excludeContent).toContain('.bhaaratxa-worktrees/');
  }, 20_000);

  it('tracks ToolPolicyError in CircuitBreaker (#12), halts SprintBudgetLedger across concurrent agents (#13), and writes only finalized non-streaming thoughts (#15)', async () => {
    const repo = initRepo('bw-v03-breaker-');
    tempDirs.push(repo);
    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    buses.push(bus);
    await bus.init();
    const events: AgentActivityEvent[] = [];
    const breaker = new CircuitBreaker({ errorStormThreshold: 2 });

    // #12: Policy violation on mutating .env triggers ToolPolicyError -> tool.finished(ok=false) -> breaker increments
    let calls = 0;
    const policyAdapter: ProviderAdapter = {
      id: 'airouter',
      async *streamTurn() {
        calls += 1;
        if (calls <= 2) {
          yield {
            textDelta: 'trying restricted path',
            toolCalls: [{ id: `tc_${calls}`, name: 'write_file', argumentsJson: JSON.stringify({ path: '.env.local', content: 'SECRET=x' }) }],
            finishReason: 'tool_calls',
          };
          return;
        }
        yield { textDelta: 'done after policy errors', finishReason: 'stop' };
      },
    };

    const runner = new NativeApiRunner({
      bus,
      approvalGate: new ApprovalGate({ headlessAutoApprove: false }),
      breaker,
      adapters: new Map([['airouter' as ProviderId, policyAdapter]]),
      resolveApiKey: () => 'sk-dummy',
      emitEvent: (e: AgentActivityEvent) => events.push(e),
    });

    await runner.runTask('airouter', {
      agentId: 'kabir',
      taskId: 'BW-401',
      model: 'deepseek/deepseek-v4-flash-0731',
      worktreeRoot: repo,
      systemPrompt: 'Test agent.',
      initialPrompt: 'attempt restricted write',
      maxTurns: 4,
    });

    const toolFailures = events.filter((e) => e.type === 'tool.finished' && e.ok === false);
    expect(toolFailures.length).toBeGreaterThanOrEqual(2);
    expect(breaker.getTier('kabir')).not.toBe('healthy');

    // #13: Central SprintBudgetLedger halts once combined reservations hit maxUsd
    let breachedCount = 0;
    const ledger = new SprintBudgetLedger({
      sprintId: 'spr-budget',
      maxUsd: 0.1,
      onBreach: () => {
        breachedCount += 1;
      },
    });
    const r1 = ledger.reserveTurn('kabir', 0.06, 1000);
    const r2 = ledger.reserveTurn('priya', 0.06, 1000);
    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    const r3 = ledger.reserveTurn('vikram', 0.06, 1000);
    expect(r3).toBeNull();
    expect(ledger.isBreached()).toBe(true);
    expect(breachedCount).toBe(1);

    // #15: streaming:true agent.thought deltas are skipped in events.jsonl; streaming:false persists + node_modules skipped in search
    await bus.appendEvent({ type: 'agent.thought', ts: new Date().toISOString(), agentId: 'kabir', text: 'chunk1', streaming: true });
    await bus.appendEvent({ type: 'agent.thought', ts: new Date().toISOString(), agentId: 'kabir', text: 'final thought', streaming: false });
    const rawEvents = fs.readFileSync(path.join(bus.busRoot, 'events.jsonl'), 'utf8');
    expect(rawEvents).not.toContain('chunk1');
    expect(rawEvents).toContain('final thought');

    fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'ignored.ts'), 'const needle_x = 1;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'app.ts'), 'const needle_x = 2;\n', 'utf8');
    const searchRes = await executeNativeTool(
      'search_code',
      { query: 'needle_x' },
      { agentId: 'kabir', worktreeRoot: repo, bus, approvalGate: new ApprovalGate() },
    );
    expect(searchRes).toContain('app.ts');
    expect(searchRes).not.toContain('node_modules');
  }, 15_000);

  it('recovers from malformed adapter JSON, scrubs keys from 401 bodies (#14), validates atomic preflight/TestKey/diagnostics (#17), and loads legacy boards cleanly (#19)', async () => {
    const repo = initRepo('bw-v03-adapters-');
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cfg-adapt-'));
    tempDirs.push(repo, cfgDir);

    // #14a: Secret scrubbing on 401 HTTP bodies across Anthropic & Gemini adapters
    const secret = 'sk-proj-secret1234567890abcdef';
    const anthropic = new AnthropicProviderAdapter({
      endpointUrl: 'https://api.anthropic.com/v1/messages',
      fetchFn: async () => new Response(`Unauthorized Bearer ${secret} key=${secret}`, { status: 401 }),
    });
    let caughtAuthMsg = '';
    const ac1 = new AbortController();
    try {
      for await (const _chunk of anthropic.streamTurn({ systemPrompt: 'test', model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }], tools: [] }, secret, ac1.signal)) {
        // consume
      }
    } catch (err) {
      caughtAuthMsg = err instanceof Error ? err.message : String(err);
    }
    expect(caughtAuthMsg).toContain('401');
    expect(caughtAuthMsg).not.toContain(secret);

    // #14b: Malformed tool JSON in Gemini stream does not crash via uncaught JSON.parse
    const ssePayload = `data: ${JSON.stringify({
      candidates: [{ content: { parts: [{ functionCall: { name: 'read_file', args: '{bad-json' } }] } }],
    })}\n\n`;
    const gemini = new GeminiProviderAdapter({
      fetchFn: async () =>
        new Response(ssePayload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    });
    const gemChunks: unknown[] = [];
    const ac2 = new AbortController();
    for await (const c of gemini.streamTurn({ systemPrompt: 'test', model: 'gemini-2.5-flash', messages: [{ role: 'user', content: 'hi' }], tools: [] }, 'AIzaFakeKey0000000000000000000000000000', ac2.signal)) {
      gemChunks.push(c);
    }
    expect(gemChunks.length).toBeGreaterThanOrEqual(1);

    // #17: Zero-key dispatchSprintGoal makes zero disk edits; testProviderConnection uses zero-token /models
    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    buses.push(bus);
    await bus.init();

    const probeAdapter = new OpenAiCompatProviderAdapter('airouter');
    const rt = new UnifiedAgentRuntime({
      bus,
      configDir: cfgDir,
      hookPort: 0,
      resolveApiKey: () => null,
      detectAgyBinary: async () => null,
      adapters: new Map([['airouter' as ProviderId, probeAdapter]]),
      fetchFn: async (input) => {
        const u = String(input);
        if (u.endsWith('/models')) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        return new Response('unexpected generation call', { status: 500 });
      },
    });
    runtimes.push(rt);
    await rt.start();

    await expect(rt.dispatchSprintGoal({ goal: 'Refactor auth cleanly' })).rejects.toThrow(/No AI provider key/i);
    const boardAfterFail = await bus.loadBoard();
    expect(boardAfterFail.tasks).toHaveLength(0);

    const probeOk = await rt.testProviderConnection({ provider: 'airouter', apiKey: secret });
    expect(probeOk.ok).toBe(true);
    expect(probeOk.detail).not.toContain(secret);

    const diagOut = path.join(cfgDir, 'diag-export.json');
    const diagRes = await rt.exportDiagnosticBundle({ outputPath: diagOut });
    expect(diagRes.cancelled).toBe(false);
    const diagRaw = fs.readFileSync(diagOut, 'utf8');
    expect(diagRaw).not.toContain(secret);

    // #19: Legacy v0.2 board.json without sprintId loads cleanly; tampered Ed25519 envelope explains reason while keeping unlimited agents
    const legacyTask: BoardTask = {
      id: 'BW-88',
      title: 'Legacy v0.2 task',
      description: 'Keep backward compat',
      column: 'todo',
      priority: 'P2',
      assigneeId: null,
      reviewerId: null,
      dependsOn: [],
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    await bus.upsertTask(legacyTask);
    const reloaded = await bus.loadBoard();
    expect(reloaded.tasks.some((t) => t.id === 'BW-88')).toBe(true);

    const { publicKey } = await ed.keygenAsync();
    const publicKeyB64 = bytesToBase64(publicKey);
    const badEnvelope = {
      v: 1,
      licenseId: 'lic-1',
      tier: 'pro',
      customerEmailHash: 'a'.repeat(64),
      issuedAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      signatureB64: Buffer.from('0'.repeat(64)).toString('base64'),
    };
    const licCheck = await verifyLicenseEnvelope(JSON.stringify(badEnvelope), { publicKeyB64 });
    expect(licCheck.valid).toBe(false);
    expect(licCheck.reason).toBe('invalid_signature');
    expect('maxAgents' in licCheck.capabilities).toBe(false);
    expect(licCheck.capabilities.otlpTelemetryExport).toBe(true);
    expect(licCheck.capabilities.customRolePacks).toBe(true);
    expect(licCheck.capabilities.commercialSupportSla).toBe(false);
  }, 15_000);

  it('enforces --local-only egress boundaries and --dry-run zero-mutation semantics in UnifiedAgentRuntime', async () => {
    const repo = initRepo('bw-v031-guard-');
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cfg-v031-'));
    tempDirs.push(repo, cfgDir);

    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    buses.push(bus);
    await bus.init();

    let toolCallsExecuted = 0;
    const dryRunAdapter: ProviderAdapter = {
      id: 'ollama',
      async *streamTurn(req: ProviderTurnRequest) {
        if (req.messages.length === 1) {
          toolCallsExecuted += 1;
          yield {
            toolCalls: [
              {
                id: 'tc-dry-1',
                name: 'write_file',
                argumentsJson: JSON.stringify({ path: 'should-not-exist.txt', content: 'mutated' }),
              },
              {
                id: 'tc-dry-2',
                name: 'run_shell',
                argumentsJson: JSON.stringify({ command: 'node -e "console.log(1)"' }),
              },
            ],
            finishReason: 'tool_calls',
          };
          return;
        }
        yield { textDelta: 'Dry-run proposal complete.', finishReason: 'stop' };
      },
    };

    const rt = new UnifiedAgentRuntime({
      bus,
      configDir: cfgDir,
      hookPort: 0,
      resolveApiKey: (p) => (p === 'airouter' ? 'sk-cloud-key' : null),
      adapters: new Map([['ollama' as ProviderId, dryRunAdapter]]),
    });
    runtimes.push(rt);
    await rt.start();

    await expect(
      rt.dispatchSprintGoal({
        goal: 'Attempt cloud call in strict local-only mode',
        provider: 'airouter',
        localOnly: true,
      }),
    ).rejects.toMatchObject({ code: 'BW_LOCAL_ONLY_EGRESS_BLOCKED' });

    const boardAfterBlock = await bus.loadBoard();
    expect(boardAfterBlock.tasks).toHaveLength(0);

    const sprintRes = await rt.dispatchSprintGoal({
      goal: 'Propose change in strict local-only dry-run mode',
      localOnly: true,
      dryRun: true,
    });
    expect(sprintRes.status).toBe('dispatched');

    await expect.poll(async () => {
      const b = await bus.loadBoard();
      return b.tasks.find((t) => t.id === sprintRes.rootTaskId)?.column;
    }, { timeout: 15_000 }).toBe('review');

    expect(toolCallsExecuted).toBe(1);
    expect(fs.existsSync(path.join(repo, 'should-not-exist.txt'))).toBe(false);
    expect(fs.existsSync(path.join(sprintRes.dispatched.worktreePath, 'should-not-exist.txt'))).toBe(false);
  }, 20_000);
});
