/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentActivityEvent } from '@shared/events';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { CircuitBreaker, type BreakerWarningRecord } from '../src/main/bus/circuitBreaker';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { ApprovalGate } from '../src/main/runtime/approvalGate';
import type { ProviderAdapter, ProviderTurnRequest } from '../src/main/runtime/native/providers/types';
import { OpenCodePtyRunner, type PtyHandleLike } from '../src/main/runtime/pty/openCodePtyRunner';
import { SseHookServer } from '../src/main/runtime/pty/sseHookServer';
import { UnifiedAgentRuntime } from '../src/main/runtime/unifiedRuntime';
import { KeyVault, type SafeStorageBackend } from '../src/main/security/keyVault';
import { LoopbackOtlpCollector, OTLP_SPAN_RING_CAP } from '../src/main/telemetry/otlpCollector';
import {
  applyActivityEventToSimulation,
  CHEER_MIN_BUSY_SEC,
  createSimulationWorld,
  IDLE_DESK_REST_SEC,
  MAX_CAFE_CONCURRENT,
  MAX_CHAI_MUGS,
  stepOfficeSimulation,
  syncRosterToSimulation,
} from '../src/renderer/src/studio/entities';
import { createBhaaratxaOfficeMap } from '../src/renderer/src/studio/officeMap';

function createMockSafeStorage(): SafeStorageBackend {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${Buffer.from(plain, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buf) => Buffer.from(buf.toString('utf8').slice(4), 'base64').toString('utf8'),
  };
}

function initTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-swarm-tel-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'index.ts'), 'export const seed = 1;\n', 'utf8');
  execFileSync('git', ['add', 'index.ts'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Baseline'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('Package 2 & 3: OTLP Collector, Compaction Breaker, 5-Stage PtySubmitter, Auto-Swarm & Ambient Studio', () => {
  const tempDirs: string[] = [];
  const collectors: LoopbackOtlpCollector[] = [];
  const servers: SseHookServer[] = [];
  const runtimes: UnifiedAgentRuntime[] = [];

  afterEach(async () => {
    for (const rt of runtimes.splice(0)) {
      await rt.shutdown().catch(() => undefined);
    }
    for (const srv of servers.splice(0)) {
      await srv.stop().catch(() => undefined);
    }
    for (const col of collectors.splice(0)) {
      await col.stop().catch(() => undefined);
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('collects PII-free OTLP traces on loopback, caps spans at 200, deduplicates cost-ledger.jsonl, and enforces 8 MB ceiling', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-otlp-'));
    tempDirs.push(dir);
    const busRoot = path.join(dir, '.bhaaratxa');
    fs.mkdirSync(busRoot, { recursive: true });

    const breaker = new CircuitBreaker();
    const events: AgentActivityEvent[] = [];
    const collector = new LoopbackOtlpCollector({
      busRoot,
      breaker,
      emitEvent: (e) => events.push(e),
    });
    collectors.push(collector);
    const endpoint = await collector.start();

    // 1. Oversized > 8 MB body rejected cleanly with 413
    const hugeRes = await fetch(`${endpoint}/v1/traces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: `{"pad":"${'a'.repeat(8 * 1024 * 1024 + 128)}"}`,
    });
    expect(hugeRes.status).toBe(413);

    // 2. Send 210 spans including forbidden PII keys -> PII must never surface, ring capped at 200
    const batchSpans = Array.from({ length: 210 }, (_, idx) => ({
      spanId: `sp_${idx}`,
      name: `tool.call.${idx}`,
      startTimeUnixNano: 1_000_000_000,
      endTimeUnixNano: 1_025_000_000,
      status: { code: 1 },
      attributes: [
        { key: 'bhaaratxa.agent_id', value: { stringValue: 'kabir' } },
        { key: 'user.email', value: { stringValue: 'leak@example.com' } },
        { key: 'org_id', value: { stringValue: 'secret_org_999' } },
        { key: 'api_key', value: { stringValue: 'sk-should-be-stripped' } },
        { key: 'tool.name', value: { stringValue: 'read_file' } },
        { key: 'gen_ai.request.model', value: { stringValue: 'gemini-2.5-flash' } },
        ...(idx === 0
          ? [
              { key: 'gen_ai.usage.input_tokens', value: { intValue: 300 } },
              { key: 'gen_ai.usage.output_tokens', value: { intValue: 120 } },
              { key: 'gen_ai.usage.cache_read_tokens', value: { intValue: 5000 } },
              { key: 'bhaaratxa.cost_usd', value: { doubleValue: 0.04 } },
            ]
          : []),
      ],
    }));

    const okRes = await fetch(`${endpoint}/v1/traces`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: batchSpans }] }] }),
    });
    expect(okRes.status).toBe(200);

    // Trigger duplicate usage snapshot with same totals -> ledger must not append duplicate row
    collector.recordUsageSample({
      agentId: 'kabir',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      estimatedUsd: 0,
    });
    await collector.stop();

    const snap = collector.getAgentSnapshot('kabir');
    expect(snap.recentSpans).toHaveLength(OTLP_SPAN_RING_CAP);
    expect(snap.recentSpans[0]!.spanId).toBe('sp_10');
    expect(snap.cumulativeWorkTokens).toBe(420);
    expect(snap.cumulativeCacheReadTokens).toBe(5000);
    expect(JSON.stringify(snap)).not.toContain('leak@example.com');
    expect(JSON.stringify(snap)).not.toContain('secret_org_999');
    expect(JSON.stringify(snap)).not.toContain('sk-should-be-stripped');

    const ledgerLines = fs
      .readFileSync(path.join(busRoot, 'cost-ledger.jsonl'), 'utf8')
      .trim()
      .split('\n');
    expect(ledgerLines).toHaveLength(1);
    expect(events.some((e) => e.type === 'telemetry.span')).toBe(true);
  });

  it('enforces compaction grace exemptions, output velocity spikes, and rolling 5h / daily / weekly / monthly caps', () => {
    let clockMs = Date.parse('2026-11-23T08:00:00Z'); // Monday
    const warnings: BreakerWarningRecord[] = [];
    const breaker = new CircuitBreaker(
      {
        workspace5hTokenCap: 1_000,
        workspaceDailyTokenCap: 1_500,
        workspaceWeeklyTokenCap: 2_000,
        workspaceMonthlyTokenCap: 2_500,
        tokenVelocityPerMin: 60_000,
        noProgressTurnThreshold: 2,
      },
      { nowMs: () => clockMs, onWarning: (w) => warnings.push(w) },
    );

    // Pre-compact grace (300s) exempts no_progress and velocity_spike
    breaker.recordCompactionEvent('kabir', 'pre_compact');
    expect(breaker.isInCompactionGrace('kabir')).toBe(true);

    breaker.recordUsage({ agentId: 'kabir', inputTokens: 100, outputTokens: 100, estimatedUsd: 0.01 });
    clockMs += 10_000;
    breaker.recordUsage({ agentId: 'kabir', inputTokens: 50, outputTokens: 20_000, estimatedUsd: 0.05 }); // 120k/min during compact!
    breaker.recordTurnOutcome({ agentId: 'kabir', outputTokens: 100, fileEditsCount: 0, boardUpdatesCount: 0, taskMailCount: 0, distinctSuccessfulToolsCount: 0 });
    breaker.recordTurnOutcome({ agentId: 'kabir', outputTokens: 100, fileEditsCount: 0, boardUpdatesCount: 0, taskMailCount: 0, distinctSuccessfulToolsCount: 0 });
    expect(warnings.some((w) => w.kind === 'velocity_spike' || w.kind === 'no_progress')).toBe(false);

    // Post-compact shortens grace to 90s -> after +95s grace expires, next 15s burst (>60k/min) triggers velocity_spike
    breaker.recordCompactionEvent('kabir', 'post_compact');
    clockMs += 95_000;
    expect(breaker.isInCompactionGrace('kabir')).toBe(false);
    breaker.recordUsage({ agentId: 'kabir', inputTokens: 10, outputTokens: 50, estimatedUsd: 0.001 });
    clockMs += 15_000;
    breaker.recordUsage({ agentId: 'kabir', inputTokens: 10, outputTokens: 25_000, estimatedUsd: 0.02 });
    expect(warnings.some((w) => w.kind === 'velocity_spike')).toBe(true);

    // Advance 6h later on same Monday -> 5h window rolled off old samples, daily/weekly remain
    clockMs += 6 * 60 * 60 * 1000;
    const ws = breaker.getWorkspaceBudgetSnapshot();
    expect(ws.tokens5h).toBe(0);
    expect(ws.tokensDaily).toBeGreaterThan(40_000);
    expect(ws.tokensWeekly).toBe(ws.tokensDaily);

    // Jump next week Monday -> daily & weekly reset while monthly still retains Nov total
    clockMs = Date.parse('2026-11-30T09:00:00Z');
    const wsNextWeek = breaker.getWorkspaceBudgetSnapshot();
    expect(wsNextWeek.tokensDaily).toBe(0);
    expect(wsNextWeek.tokensWeekly).toBe(0);
    expect(wsNextWeek.tokensMonthly).toBeGreaterThan(40_000);
  });

  it('holds 5-stage PtySubmitter wakes on human draft / interactive prompt / compaction grace and releases cleanly', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-pty5-'));
    tempDirs.push(dir);
    const bus = new WorkspaceBus(dir, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    await bus.init();

    const tpl = BHAARATXA_ROLE_TEMPLATES[2]!;
    await bus.registerAgent({
      agentId: 'kabir',
      displayName: tpl.defaultPersona,
      roleId: tpl.roleId,
      executionMode: 'opencode_pty',
      avatar: tpl.defaultAvatar,
      hiredAt: new Date().toISOString(),
    });
    const nowIso = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-55',
      title: 'Hold check',
      description: '',
      column: 'in_progress',
      priority: 'P0',
      assigneeId: 'kabir',
      reviewerId: null,
      dependsOn: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    await bus.sendTaskMail({
      taskId: 'BW-55',
      fromAgentId: 'arjun',
      toAgentId: 'kabir',
      speechAct: 'assign',
      subject: 'Wait for terminal probe',
      body: 'Body',
    });

    let clockMs = 1_000_000;
    const breaker = new CircuitBreaker({}, { nowMs: () => clockMs });
    const gate = new ApprovalGate();
    const hookServer = new SseHookServer({
      port: 0,
      approvalGate: gate,
      onCompactionPhase: (agentId, phase) => breaker.recordCompactionEvent(agentId, phase),
    });
    servers.push(hookServer);
    await hookServer.start();

    let probeBusy = true;
    const writes: string[] = [];

    const runner = new OpenCodePtyRunner({
      bus,
      breaker,
      approvalGate: gate,
      hookServer,
      emitEvent: () => undefined,
      nowMs: () => clockMs,
      identitySettleMs: 20,
      probeTerminal: async () => ({
        probeId: 'p1',
        agentId: 'kabir',
        cols: 120,
        rows: 32,
        hasHumanDraft: probeBusy,
        hasInteractiveMenu: false,
        hasPermissionPrompt: false,
      }),
      wakeTiming: { bootGraceMs: 100, cooldownMs: 100, hitlRearmMs: 100, idleSilenceMs: 100, stallBypassMs: 500 },
      resolveBinaryDeps: {
        platform: 'win32',
        fallbackDirs: [],
        execLookup: async () => ['C:\\bin\\opencode.exe'],
        existsSync: (p) => p === 'C:\\bin\\opencode.exe',
      },
      spawnPty: (): PtyHandleLike => ({
        pid: 8821,
        write: (d) => writes.push(d),
        resize: () => undefined,
        kill: () => undefined,
        onData: () => undefined,
        onExit: () => undefined,
      }),
    });

    await runner.startSession({ agentId: 'kabir', taskId: 'BW-55', worktreeRoot: dir });
    clockMs += 1_000;

    // Stage 3 holds while terminal probe reports hasHumanDraft: true
    expect(await runner.evaluateWakeCycle()).toEqual([]);
    expect(writes).toHaveLength(0);

    // Compaction hook activates grace -> Stage 4 also holds
    probeBusy = false;
    await fetch(hookServer.hookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${hookServer.bearerToken}` },
      body: JSON.stringify({ event: 'compact.before', agentId: 'kabir' }),
    });
    expect(await runner.evaluateWakeCycle()).toEqual([]);

    // Expire post_compact grace -> Stage 5 writes cleanly
    breaker.recordCompactionEvent('kabir', 'post_compact');
    clockMs += 95_000;
    expect(await runner.evaluateWakeCycle()).toEqual(['kabir']);
    expect(writes).toHaveLength(1);

    await runner.stopAll();
  });

  it('autonomously dispatches recipient on send_task_mail and wakes downstream blocked tasks once upstream completes (autoSwarmEnabled)', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-swarm-ud-'));
    const repoDir = initTempGitRepo();
    tempDirs.push(userDataDir, repoDir);

    const keyVault = new KeyVault(userDataDir, createMockSafeStorage());
    await keyVault.setProviderKey('gemini', 'swarm-key-1234');

    const executedByAgent: string[] = [];
    const mockAdapter: ProviderAdapter = {
      id: 'gemini',
      async *streamTurn(req: ProviderTurnRequest) {
        if (req.systemPrompt.includes('Kabir Sharma')) {
          executedByAgent.push('kabir');
          if (!req.messages.some((m) => m.role === 'tool')) {
            yield {
              textDelta: 'Kabir delegating review to Arjun...',
              toolCalls: [
                {
                  id: 'tc_mail',
                  name: 'send_task_mail',
                  argumentsJson: JSON.stringify({
                    toAgentId: 'arjun',
                    taskId: 'BW-601',
                    speechAct: 'review_request',
                    subject: 'Please inspect BW-601',
                    body: 'Implementation ready.',
                  }),
                },
              ],
              usage: { inputTokens: 20, outputTokens: 15 },
              finishReason: 'tool_calls',
            };
            return;
          }
          yield { textDelta: 'Kabir finished turn.', usage: { inputTokens: 10, outputTokens: 5 }, finishReason: 'stop' };
          return;
        }
        if (req.systemPrompt.includes('Arjun Mehta')) {
          executedByAgent.push('arjun');
          yield { textDelta: 'Arjun approved BW-601.', usage: { inputTokens: 15, outputTokens: 8 }, finishReason: 'stop' };
          return;
        }
        executedByAgent.push('ananya');
        yield { textDelta: 'Ananya completed BW-602 QA.', usage: { inputTokens: 15, outputTokens: 8 }, finishReason: 'stop' };
      },
    };

    const bus = new WorkspaceBus(repoDir, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    const runtime = new UnifiedAgentRuntime({
      bus,
      keyVault,
      hookPort: 0,
      autoSwarmEnabled: true,
      adapters: new Map([['gemini', mockAdapter]]),
    });
    runtimes.push(runtime);
    await runtime.start();

    for (const [id, roleIdx] of [['arjun', 0], ['kabir', 2], ['ananya', 4]] as const) {
      const tpl = BHAARATXA_ROLE_TEMPLATES[roleIdx]!;
      await runtime.hireAgent({
        agentId: id,
        displayName: tpl.defaultPersona,
        roleId: tpl.roleId,
        executionMode: 'native_byok',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        avatar: tpl.defaultAvatar,
      });
    }

    const ts = new Date().toISOString();
    await bus.upsertTask({
      id: 'BW-601',
      title: 'Implement core feature',
      description: 'Kabir builds then emails Arjun.',
      column: 'todo',
      priority: 'P0',
      assigneeId: 'kabir',
      reviewerId: 'arjun',
      dependsOn: [],
      createdAt: ts,
      updatedAt: ts,
    });
    await bus.upsertTask({
      id: 'BW-602',
      title: 'Downstream QA verification',
      description: 'Depends on BW-601 done.',
      column: 'todo',
      priority: 'P1',
      assigneeId: 'ananya',
      reviewerId: null,
      dependsOn: ['BW-601'],
      createdAt: ts,
      updatedAt: ts,
    });

    await runtime.dispatchTask({ taskId: 'BW-601' });

    // Arjun is auto-woken via send_task_mail and archives arjun inbox mail to .done/
    await expect.poll(async () => {
      const doneDir = path.join(bus.busRoot, 'agents', 'arjun', 'inbox', '.done');
      const count = fs.existsSync(doneDir) ? fs.readdirSync(doneDir).length : 0;
      return count > 0 && executedByAgent.includes('arjun');
    }, { timeout: 12_000 }).toBe(true);

    // Wait for Arjun's turn to settle -> mark BW-601 done -> Ananya auto-dispatches BW-602!
    await expect.poll(async () => {
      const b = await bus.loadBoard();
      return b.tasks.find((t) => t.id === 'BW-601')?.column;
    }, { timeout: 10_000 }).toBe('review');

    const bw601 = (await bus.loadBoard()).tasks.find((t) => t.id === 'BW-601')!;
    await bus.upsertTask({ ...bw601, column: 'done', updatedAt: new Date().toISOString() });
    await runtime.notifyBoardChanged();

    await expect.poll(async () => {
      const b = await bus.loadBoard();
      return b.tasks.find((t) => t.id === 'BW-602')?.column;
    }, { timeout: 12_000 }).toBe('review');
    expect(executedByAgent).toContain('ananya');
  });

  it('simulates 30s roam/rest café loop, max 4 café visitors, 6 chai mugs, envelope arrival bursts, and >=60s cheer particles', () => {
    const map = createBhaaratxaOfficeMap();
    const world = createSimulationWorld(map);
    const roster = [0, 1, 2, 3, 4, 5].map((i) => {
      const tpl = BHAARATXA_ROLE_TEMPLATES[i]!;
      return {
        agentId: `a${i}`,
        displayName: tpl.defaultPersona,
        roleId: tpl.roleId,
        executionMode: 'native_byok' as const,
        avatar: tpl.defaultAvatar,
        hiredAt: '2026-11-26T00:00:00Z',
      };
    });
    syncRosterToSimulation(world, roster);
    expect(world.mugs).toHaveLength(MAX_CHAI_MUGS);

    // Advance >= 30s in 0.05s steps -> up to MAX_CAFE_CONCURRENT (4) enter lounge break
    for (let i = 0; i < (IDLE_DESK_REST_SEC + 2) / 0.05; i += 1) {
      stepOfficeSimulation(world, 0.05);
    }
    const breaking = [...world.agents.values()].filter((a) => a.idlePhase === 'break_walk');
    expect(breaking.length).toBeGreaterThan(0);
    expect(breaking.length).toBeLessThanOrEqual(MAX_CAFE_CONCURRENT);

    // Trigger >=60s continuous working stretch -> idle completion spawns cheer + particles
    applyActivityEventToSimulation(world, {
      type: 'agent.lifecycle',
      ts: '2026-11-26T00:00:00Z',
      agentId: 'a0',
      mode: 'native_byok',
      state: 'working',
    });
    for (let i = 0; i < (CHEER_MIN_BUSY_SEC + 1) / 0.05; i += 1) {
      stepOfficeSimulation(world, 0.05);
    }
    applyActivityEventToSimulation(world, {
      type: 'agent.lifecycle',
      ts: '2026-11-26T00:01:05Z',
      agentId: 'a0',
      mode: 'native_byok',
      state: 'idle',
    });
    expect(world.agents.get('a0')!.cheerRemainingSec).toBeGreaterThan(0);
    expect(world.particles.length).toBeGreaterThan(0);
  });
});
