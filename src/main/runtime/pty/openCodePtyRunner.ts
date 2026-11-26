/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFile } from 'node:child_process';
import type { AgentActivityEvent } from '@shared/events';
import type { TerminalProbeReply } from '@shared/ipc';
import type { WorkspaceBus } from '../../bus/workspaceBus';
import type { CircuitBreaker } from '../../bus/circuitBreaker';
import type { ApprovalGate } from '../approvalGate';
import { buildScrubbedShellEnv } from '../native/toolExecutor';
import { buildOpenCodeSpawnSpec, resolveOpenCodeBinary, type ResolveBinaryDeps, type ResolvedBinary } from './openCodeBinary';
import type { SseHookServer } from './sseHookServer';

export const TERMINAL_PROBE_TIMEOUT_MS = 300;
const ANSI_ESCAPE_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const INTERACTIVE_PROMPT_TAIL_RE = /(?:allow\s*\?\s*\[|approve\s*\?|press enter to continue|select an option|^\s*>\s*\[\s*\])/im;

function hasInteractiveRingPrompt(ringTail: string): boolean {
  const cleanTail = ringTail.slice(-1024).replace(ANSI_ESCAPE_RE, '');
  return INTERACTIVE_PROMPT_TAIL_RE.test(cleanTail);
}

export const PTY_RING_BUFFER_MAX_CHARS = 256 * 1024;
export const PTY_COALESCE_INTERVAL_MS = 16;
export const PTY_COALESCE_FLUSH_BYTES = 64 * 1024;
export const WAKE_BOOT_GRACE_MS = 35_000;
export const WAKE_COOLDOWN_MS = 60_000;
export const WAKE_HITL_REARM_MS = 300_000;
export const WAKE_IDLE_SILENCE_MS = 12_000;
export const WAKE_STALL_BYPASS_MS = 90_000;

export interface PtyHandleLike {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): { dispose(): void } | void;
  onExit(listener: (info: { exitCode: number; signal?: number }) => void): { dispose(): void } | void;
}

export type PtySpawnerFn = (
  command: string,
  args: string[],
  options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string | undefined>; useConpty?: boolean },
) => PtyHandleLike;

export interface OpenCodeSessionExitInfo {
  agentId: string;
  taskId: string | null;
  exitCode: number;
  worktreeRoot: string;
}

export interface OpenCodeRunnerOptions {
  bus: WorkspaceBus;
  breaker: CircuitBreaker;
  approvalGate: ApprovalGate;
  hookServer: SseHookServer;
  emitEvent: (event: AgentActivityEvent) => void;
  onSessionExit?: (info: OpenCodeSessionExitInfo) => void;
  probeTerminal?: (agentId: string) => Promise<TerminalProbeReply | null>;
  getOtlpEndpoint?: () => string | null;
  resolveBinaryDeps?: ResolveBinaryDeps;
  spawnPty?: PtySpawnerFn;
  nowMs?: () => number;
  identitySettleMs?: number;
  wakeTiming?: {
    bootGraceMs?: number;
    cooldownMs?: number;
    hitlRearmMs?: number;
    idleSilenceMs?: number;
    stallBypassMs?: number;
  };
}

interface ActivePtySlot {
  agentId: string;
  taskId: string | null;
  worktreeRoot: string;
  pty: PtyHandleLike;
  resolvedBinaryPath: string;
  spawnedAtMs: number;
  lastOutputAtMs: number;
  lastWakeAtMs: number;
  lastHitlAtMs: number;
  paused: boolean;
  halted: boolean;
  ringTail: string;
  coalesceBuf: string;
  coalesceTimer: ReturnType<typeof setTimeout> | null;
  awaitingMailFilename: string | null;
  identityTimer: ReturnType<typeof setTimeout> | null;
}

async function defaultNodePtySpawner(
  command: string,
  args: string[],
  options: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string | undefined>; useConpty?: boolean },
): Promise<PtyHandleLike> {
  const mod = await import('node-pty');
  return mod.spawn(command, args, {
    name: options.name,
    cols: options.cols,
    rows: options.rows,
    cwd: options.cwd,
    env: options.env,
    ...(process.platform === 'win32' ? { useConpty: options.useConpty ?? true } : {}),
  });
}

/**
 * Mode B OpenCode ConPTY runner featuring:
 * - Windows `.cmd`/POSIX shim filtering & pre-warm (`256 KB` ring buffer, `16 ms / 64 KB` coalescing)
 * - Auto-wired loopback SSE hook environment injection (`BHAARATXA_HOOK_URL` + bearer token)
 * - Crash-orphan `PtyProcessIdentity` cursor persistence
 * - Main-process inbox wake scheduler & `inbox/.done/` delivery-proof archival
 */
export class OpenCodePtyRunner {
  private readonly bus: WorkspaceBus;
  private readonly breaker: CircuitBreaker;
  private readonly approvalGate: ApprovalGate;
  private readonly hookServer: SseHookServer;
  private readonly emitEvent: (event: AgentActivityEvent) => void;
  private readonly onSessionExit?: (info: OpenCodeSessionExitInfo) => void;
  private readonly probeTerminal?: (agentId: string) => Promise<TerminalProbeReply | null>;
  private readonly getOtlpEndpoint?: () => string | null;
  private readonly resolveBinaryDeps?: ResolveBinaryDeps;
  private readonly customSpawner?: PtySpawnerFn;
  private readonly nowMs: () => number;
  private readonly identitySettleMs: number;
  private readonly bootGraceMs: number;
  private readonly cooldownMs: number;
  private readonly hitlRearmMs: number;
  private readonly idleSilenceMs: number;
  private readonly stallBypassMs: number;

  private readonly slots = new Map<string, ActivePtySlot>();
  private readonly submitChains = new Map<string, Promise<void>>();
  private readonly withdrawnAgents = new Set<string>();
  private cachedBinary: ResolvedBinary | null = null;
  private wakeInterval: ReturnType<typeof setInterval> | null = null;

  constructor(options: OpenCodeRunnerOptions) {
    this.bus = options.bus;
    this.breaker = options.breaker;
    this.approvalGate = options.approvalGate;
    this.hookServer = options.hookServer;
    this.emitEvent = options.emitEvent;
    this.onSessionExit = options.onSessionExit;
    this.probeTerminal = options.probeTerminal;
    this.getOtlpEndpoint = options.getOtlpEndpoint;
    this.resolveBinaryDeps = options.resolveBinaryDeps;
    this.customSpawner = options.spawnPty;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.identitySettleMs = options.identitySettleMs ?? 1_500;
    this.bootGraceMs = options.wakeTiming?.bootGraceMs ?? WAKE_BOOT_GRACE_MS;
    this.cooldownMs = options.wakeTiming?.cooldownMs ?? WAKE_COOLDOWN_MS;
    this.hitlRearmMs = options.wakeTiming?.hitlRearmMs ?? WAKE_HITL_REARM_MS;
    this.idleSilenceMs = options.wakeTiming?.idleSilenceMs ?? WAKE_IDLE_SILENCE_MS;
    this.stallBypassMs = options.wakeTiming?.stallBypassMs ?? WAKE_STALL_BYPASS_MS;
  }

  /** Asynchronously resolves `opencode` and warms OS binary caches without blocking UI boot. */
  async prewarm(): Promise<ResolvedBinary | null> {
    try {
      const resolved = await resolveOpenCodeBinary(this.resolveBinaryDeps);
      this.cachedBinary = resolved;
      const spec = buildOpenCodeSpawnSpec(resolved, ['--version']);
      await new Promise<void>((resolve) => {
        execFile(spec.command, spec.args, { timeout: 2_500, windowsHide: true }, () => resolve());
      });
      return resolved;
    } catch {
      return null;
    }
  }

  getRingBufferTail(agentId: string): string {
    return this.slots.get(agentId)?.ringTail ?? '';
  }

  async startSession(params: {
    agentId: string;
    taskId?: string | null;
    worktreeRoot: string;
    args?: string[];
    cols?: number;
    rows?: number;
  }): Promise<number> {
    if (this.slots.has(params.agentId)) {
      await this.stopSession(params.agentId);
    }

    const resolved = this.cachedBinary ?? (await resolveOpenCodeBinary(this.resolveBinaryDeps));
    this.cachedBinary = resolved;
    const spec = buildOpenCodeSpawnSpec(resolved, params.args ?? []);

    const env = buildScrubbedShellEnv();
    env.BHAARATXA_HOOK_URL = this.hookServer.hookUrl;
    env.BHAARATXA_HOOK_TOKEN = this.hookServer.bearerToken;
    env.BHAARATXA_AGENT_ID = params.agentId;
    env.BHAARATXA_WORKTREE = params.worktreeRoot;
    const otlpEndpoint = this.getOtlpEndpoint?.();
    if (otlpEndpoint) {
      env.OTEL_EXPORTER_OTLP_ENDPOINT = otlpEndpoint;
      env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
    }

    const ptyOpts = {
      name: 'xterm-256color',
      cols: params.cols ?? 120,
      rows: params.rows ?? 32,
      cwd: params.worktreeRoot,
      env,
      useConpty: true,
    };

    const pty = this.customSpawner
      ? this.customSpawner(spec.command, spec.args, ptyOpts)
      : await defaultNodePtySpawner(spec.command, spec.args, ptyOpts);

    const now = this.nowMs();
    const slot: ActivePtySlot = {
      agentId: params.agentId,
      taskId: params.taskId ?? null,
      worktreeRoot: params.worktreeRoot,
      pty,
      resolvedBinaryPath: resolved.resolvedBinaryPath,
      spawnedAtMs: now,
      lastOutputAtMs: now,
      lastWakeAtMs: 0,
      lastHitlAtMs: 0,
      paused: false,
      halted: false,
      ringTail: '',
      coalesceBuf: '',
      coalesceTimer: null,
      awaitingMailFilename: null,
      identityTimer: null,
    };

    this.withdrawnAgents.delete(params.agentId);
    this.slots.set(params.agentId, slot);

    this.emitEvent({
      type: 'agent.lifecycle',
      ts: new Date(now).toISOString(),
      agentId: params.agentId,
      mode: 'opencode_pty',
      state: 'spawning',
      detail: `PID ${pty.pid} (${resolved.wrapperKind})`,
    });

    pty.onData((chunk: string) => {
      this.handlePtyData(slot, chunk);
    });

    pty.onExit(({ exitCode }) => {
      this.flushCoalescedOutput(slot);
      if (slot.identityTimer) clearTimeout(slot.identityTimer);
      if (slot.awaitingMailFilename) {
        this.emitEvent({
          type: 'agent.lifecycle',
          ts: new Date(this.nowMs()).toISOString(),
          agentId: slot.agentId,
          mode: 'opencode_pty',
          state: 'error',
          detail: `PTY exited (${exitCode}) before inbox mail "${slot.awaitingMailFilename}" proof arrived (doubt).`,
        });
      }
      this.slots.delete(slot.agentId);
      void this.bus.updateCursor(slot.agentId, { ptyIdentity: null }).catch(() => undefined);
      this.emitEvent({
        type: 'agent.lifecycle',
        ts: new Date(this.nowMs()).toISOString(),
        agentId: slot.agentId,
        mode: 'opencode_pty',
        state: 'stopped',
        detail: `PTY exited with code ${exitCode}`,
      });
      this.onSessionExit?.({
        agentId: slot.agentId,
        taskId: slot.taskId,
        exitCode,
        worktreeRoot: slot.worktreeRoot,
      });
    });

    slot.identityTimer = setTimeout(() => {
      void this.bus
        .updateCursor(slot.agentId, {
          activeTaskId: slot.taskId,
          activeWorktreePath: slot.worktreeRoot,
          ptyIdentity: {
            agentId: slot.agentId,
            pid: pty.pid,
            startedAt: new Date(slot.spawnedAtMs).toISOString(),
            executablePath: slot.resolvedBinaryPath,
          },
        })
        .catch(() => undefined);
    }, this.identitySettleMs);

    return pty.pid;
  }

  /** Must be wired from `SseHookServer.onDeliveryProof` so `inbox/.done/` moves only on confirmed turn execution. */
  async handleDeliveryProof(
    agentId: string,
    _proofKind: 'tool.before' | 'session.idle',
    explicitFilename?: string,
  ): Promise<boolean> {
    const slot = this.slots.get(agentId);
    const filename = explicitFilename ?? slot?.awaitingMailFilename ?? null;
    if (!filename) {
      return false;
    }
    if (slot) {
      slot.awaitingMailFilename = null;
    }
    await this.bus.markInboxMailConsumed(agentId, filename);
    return true;
  }

  /** Marks any queued wake submission for `agentId` as withdrawn cleanly. */
  withdrawPendingWake(agentId: string): void {
    this.withdrawnAgents.add(agentId);
  }

  /**
   * 5-stage serialized `PtySubmitter` pipeline:
   * 1. Per-`agentId` serialized promise chain
   * 2. Withdrawal & active PID slot validation
   * 3. Interactive prompt / renderer `terminal:probe` (`300 ms`) readiness gate
   * 4. `CircuitBreaker` compaction-grace hold gate
   * 5. Atomic write + `\r` and delivery-proof slot arming
   */
  async enqueueWakeSubmit(
    agentId: string,
    wakePrompt: string,
    mailFilename: string | null = null,
  ): Promise<{ delivered: boolean; holdReason?: string }> {
    const prev = this.submitChains.get(agentId) ?? Promise.resolve();
    let result: { delivered: boolean; holdReason?: string } = { delivered: false, holdReason: 'uninitialized' };

    const step = prev.then(async () => {
      // Stage 2: withdrawal & live slot PID check
      if (this.withdrawnAgents.has(agentId)) {
        result = { delivered: false, holdReason: 'withdrawn' };
        return;
      }
      const slot = this.slots.get(agentId);
      if (!slot || slot.paused || slot.halted || slot.pty.pid <= 0 || this.breaker.isExecutionHalted(agentId)) {
        result = { delivered: false, holdReason: 'slot_unavailable' };
        return;
      }

      // Stage 3: readiness & interactive draft/menu/permission probe
      if (this.approvalGate.hasPendingForAgent(agentId) || hasInteractiveRingPrompt(slot.ringTail)) {
        result = { delivered: false, holdReason: 'interactive_prompt_active' };
        return;
      }
      if (this.probeTerminal) {
        const probe = await Promise.race<TerminalProbeReply | null>([
          this.probeTerminal(agentId).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), TERMINAL_PROBE_TIMEOUT_MS)),
        ]);
        if (probe && (probe.hasHumanDraft || probe.hasInteractiveMenu || probe.hasPermissionPrompt)) {
          result = { delivered: false, holdReason: 'renderer_terminal_busy' };
          return;
        }
      }

      // Stage 4: compaction grace hold
      if (this.breaker.isInCompactionGrace(agentId)) {
        result = { delivered: false, holdReason: 'compaction_hold' };
        return;
      }

      // Re-verify live slot after awaits (prevent race against stopSession / exit)
      if (this.withdrawnAgents.has(agentId) || this.slots.get(agentId) !== slot) {
        result = { delivered: false, holdReason: 'withdrawn_or_exited' };
        return;
      }

      // Stage 5: write prompt + arm delivery-proof slot
      if (mailFilename) {
        slot.awaitingMailFilename = mailFilename;
      }
      slot.lastWakeAtMs = this.nowMs();
      slot.pty.write(wakePrompt);
      result = { delivered: true };
    });

    this.submitChains.set(
      agentId,
      step.catch(() => undefined),
    );
    await step;
    return result;
  }

  /** Evaluates wake conditions across all active Mode B slots; triggers pending inbox delivery safely. */
  async evaluateWakeCycle(): Promise<string[]> {
    const wokenAgents: string[] = [];
    const board = await this.bus.loadBoard();
    const now = this.nowMs();

    for (const slot of this.slots.values()) {
      if (slot.paused || slot.halted || this.breaker.isExecutionHalted(slot.agentId)) {
        continue;
      }
      if (slot.awaitingMailFilename !== null) {
        continue;
      }
      if (this.approvalGate.hasPendingForAgent(slot.agentId)) {
        slot.lastHitlAtMs = now;
        continue;
      }
      if (this.breaker.isInCompactionGrace(slot.agentId)) {
        continue;
      }
      const hasOpenQuestion = board.tasks.some(
        (t) => t.assigneeId === slot.agentId && t.column !== 'done' && t.humanQuestion !== undefined && !t.humanQuestion.resolvedAt,
      );
      if (hasOpenQuestion) {
        continue;
      }
      if (now - slot.spawnedAtMs < this.bootGraceMs) {
        continue;
      }
      if (slot.lastHitlAtMs > 0 && now - slot.lastHitlAtMs < this.hitlRearmMs) {
        continue;
      }
      if (slot.lastWakeAtMs > 0 && now - slot.lastWakeAtMs < this.cooldownMs) {
        continue;
      }

      const pending = await this.bus.listPendingInbox(slot.agentId);
      const nextItem = pending[0];
      if (!nextItem) {
        continue;
      }

      const oldestAgeMs = Math.max(0, now - Date.parse(nextItem.mail.createdAt));
      const silenceMs = now - slot.lastOutputAtMs;
      if (silenceMs < this.idleSilenceMs && oldestAgeMs < this.stallBypassMs) {
        continue;
      }

      this.withdrawnAgents.delete(slot.agentId);
      const wakePrompt = `[BHAARATXA MAIL ${nextItem.mail.id}] From ${nextItem.mail.fromAgentId} (${nextItem.mail.speechAct}) for ${nextItem.mail.taskId}: ${nextItem.mail.subject} — Read agents/${slot.agentId}/inbox/${nextItem.filename} and respond.\r`;
      const submitRes = await this.enqueueWakeSubmit(slot.agentId, wakePrompt, nextItem.filename);
      if (submitRes.delivered) {
        wokenAgents.push(slot.agentId);
      }
    }

    return wokenAgents;
  }

  startWakeScheduler(intervalMs = 5_000): void {
    if (this.wakeInterval) {
      return;
    }
    this.wakeInterval = setInterval(() => {
      void this.evaluateWakeCycle().catch(() => undefined);
    }, intervalMs);
  }

  stopWakeScheduler(): void {
    if (this.wakeInterval) {
      clearInterval(this.wakeInterval);
      this.wakeInterval = null;
    }
  }

  writeInput(agentId: string, data: string): void {
    const slot = this.slots.get(agentId);
    if (!slot) {
      throw new Error(`No active Mode B PTY session for "${agentId}".`);
    }
    slot.pty.write(data);
  }

  resize(agentId: string, cols: number, rows: number): void {
    this.slots.get(agentId)?.pty.resize(cols, rows);
  }

  async stopSession(agentId: string): Promise<void> {
    this.withdrawnAgents.add(agentId);
    const slot = this.slots.get(agentId);
    if (!slot) {
      return;
    }
    this.flushCoalescedOutput(slot);
    if (slot.identityTimer) clearTimeout(slot.identityTimer);
    this.slots.delete(agentId);
    try {
      slot.pty.kill();
    } catch {
      // Already terminated.
    }
    await this.bus.updateCursor(agentId, { ptyIdentity: null }).catch(() => undefined);
  }

  async stopAll(): Promise<void> {
    this.stopWakeScheduler();
    for (const agentId of [...this.slots.keys()]) {
      await this.stopSession(agentId);
    }
  }

  private handlePtyData(slot: ActivePtySlot, chunk: string): void {
    slot.lastOutputAtMs = this.nowMs();
    slot.ringTail = (slot.ringTail + chunk).slice(-PTY_RING_BUFFER_MAX_CHARS);
    slot.coalesceBuf += chunk;

    if (Buffer.byteLength(slot.coalesceBuf, 'utf8') >= PTY_COALESCE_FLUSH_BYTES) {
      this.flushCoalescedOutput(slot);
      return;
    }

    if (slot.coalesceTimer === null) {
      slot.coalesceTimer = setTimeout(() => {
        this.flushCoalescedOutput(slot);
      }, PTY_COALESCE_INTERVAL_MS);
    }
  }

  private flushCoalescedOutput(slot: ActivePtySlot): void {
    if (slot.coalesceTimer !== null) {
      clearTimeout(slot.coalesceTimer);
      slot.coalesceTimer = null;
    }
    if (slot.coalesceBuf.length === 0) {
      return;
    }
    const payload = slot.coalesceBuf;
    slot.coalesceBuf = '';
    this.emitEvent({
      type: 'pty.output',
      ts: new Date(this.nowMs()).toISOString(),
      agentId: slot.agentId,
      chunk: payload,
    });
  }
}
