/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
import type { GuardTier } from '@shared/events';

export interface CircuitBreakerConfig {
  repeatSteerThreshold?: number;
  repeatConstrainThreshold?: number;
  errorStormThreshold?: number;
  agentTokenCap?: number;
  agentUsdCap?: number;
  workspaceDailyUsdCap?: number;
  workspace5hTokenCap?: number;
  workspaceDailyTokenCap?: number;
  workspaceWeeklyTokenCap?: number;
  workspaceMonthlyTokenCap?: number;
  tokenVelocityPerMin?: number;
  budgetWarnRatio?: number;
  noProgressTurnThreshold?: number;
  steerCooldownMs?: number;
}

export interface BreakerTransitionRecord {
  ts: string;
  agentId: string;
  from: GuardTier;
  to: GuardTier;
  reason: string;
}

export interface BreakerWarningRecord {
  ts: string;
  agentId: string;
  kind: 'budget_warn' | 'budget_hard_cap' | 'repeat_loop' | 'error_storm' | 'no_progress' | 'velocity_spike';
  ratio?: number;
  message: string;
}

export interface TurnEvaluationInput {
  agentId: string;
  outputTokens: number;
  fileEditsCount: number;
  boardUpdatesCount: number;
  taskMailCount: number;
  distinctSuccessfulToolsCount: number;
}

export interface UsageAccountingInput {
  agentId: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
  estimatedUsd: number;
}

export interface ToolStepResult {
  tier: GuardTier;
  transitioned: boolean;
  steeringDirective: string | null;
  blockedTool: boolean;
}

export interface ResolvedBreakerConfig {
  readonly repeatSteerThreshold: number;
  readonly repeatConstrainThreshold: number;
  readonly errorStormThreshold: number;
  readonly agentTokenCap: number;
  readonly agentUsdCap: number;
  readonly workspaceDailyUsdCap: number;
  readonly workspace5hTokenCap: number;
  readonly workspaceDailyTokenCap: number;
  readonly workspaceWeeklyTokenCap: number;
  readonly workspaceMonthlyTokenCap: number;
  readonly tokenVelocityPerMin: number;
  readonly budgetWarnRatio: number;
  readonly noProgressTurnThreshold: number;
  readonly steerCooldownMs: number;
}

export const COMPACT_GRACE_MS = 300_000;
export const POST_COMPACT_GRACE_MS = 90_000;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const MAX_TOKEN_CEILING = 1e12;

const DEFAULT_CONFIG: ResolvedBreakerConfig = {
  repeatSteerThreshold: 4,
  repeatConstrainThreshold: 6,
  errorStormThreshold: 4,
  agentTokenCap: 1_500_000,
  agentUsdCap: 5.0,
  workspaceDailyUsdCap: 25.0,
  workspace5hTokenCap: MAX_TOKEN_CEILING,
  workspaceDailyTokenCap: MAX_TOKEN_CEILING,
  workspaceWeeklyTokenCap: MAX_TOKEN_CEILING,
  workspaceMonthlyTokenCap: MAX_TOKEN_CEILING,
  tokenVelocityPerMin: 60_000,
  budgetWarnRatio: 0.85,
  noProgressTurnThreshold: 5,
  steerCooldownMs: 15_000,
};

const TIER_ORDER: readonly GuardTier[] = ['healthy', 'steering', 'constrained', 'stopped'];
const MAX_INPUT_PREVIEW_CHARS = 4_096;

interface AgentBreakerSlot {
  tier: GuardTier;
  lastToolHash: string | null;
  consecutiveRepeatCount: number;
  blockedToolNames: Set<string>;
  consecutiveErrorCount: number;
  noProgressTurns: number;
  cumulativeWorkTokens: number;
  cumulativeUsd: number;
  budgetHardExceeded: boolean;
  warnedAgentBudget: boolean;
  warnedWorkspaceBudget: boolean;
  compactingUntilMs: number;
  lastUsageSampleMs: number | null;
  lastSteerByKeyMs: Map<string, number>;
}

/** Serializes arbitrary JSON values with sorted object keys for stable SHA-256 hashing. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  const encoded = entries
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`);
  return `{${encoded.join(',')}}`;
}

/** Computes `SHA-256("${toolName}::${canonicalJson(input).slice(0, 4096)}")`. */
export function computeToolInvocationHash(toolName: string, input: unknown): string {
  const payload = `${toolName}::${canonicalJson(input).slice(0, MAX_INPUT_PREVIEW_CHARS)}`;
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function stepTierUp(current: GuardTier, maxTarget: GuardTier): GuardTier {
  const curIdx = TIER_ORDER.indexOf(current);
  const maxIdx = TIER_ORDER.indexOf(maxTarget);
  if (curIdx >= maxIdx) {
    return current;
  }
  return TIER_ORDER[curIdx + 1] ?? current;
}

function stepTierDown(current: GuardTier): GuardTier {
  const curIdx = TIER_ORDER.indexOf(current);
  if (current === 'stopped' || curIdx <= 0) {
    return current;
  }
  return TIER_ORDER[curIdx - 1] ?? current;
}

/**
 * 4-state safety breaker (`healthy -> steering -> constrained -> stopped`) guarding against
 * repeat-tool loops, provider/tool error storms, work-token/USD budget exhaustion, and stalled turns.
 */
export class CircuitBreaker {
  private readonly config: ResolvedBreakerConfig;
  private readonly nowMs: () => number;
  private readonly onTransition?: (event: BreakerTransitionRecord) => void;
  private readonly onWarning?: (warning: BreakerWarningRecord) => void;
  private readonly slots = new Map<string, AgentBreakerSlot>();
  private workspaceDailyDayKey: string;
  private workspaceWeekKey: string;
  private workspaceMonthKey: string;
  private workspaceDailyUsd = 0;
  private workspaceDailyTokens = 0;
  private workspaceWeeklyTokens = 0;
  private workspaceMonthlyTokens = 0;
  private readonly rolling5hSamples: Array<{ tsMs: number; tokens: number }> = [];

  constructor(
    config: CircuitBreakerConfig = {},
    hooks: {
      nowMs?: () => number;
      onTransition?: (event: BreakerTransitionRecord) => void;
      onWarning?: (warning: BreakerWarningRecord) => void;
    } = {},
  ) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.nowMs = hooks.nowMs ?? (() => Date.now());
    this.onTransition = hooks.onTransition;
    this.onWarning = hooks.onWarning;
    this.workspaceDailyDayKey = this.currentDayKey();
    this.workspaceWeekKey = this.currentWeekKey();
    this.workspaceMonthKey = this.currentMonthKey();
  }

  private currentDayKey(): string {
    return new Date(this.nowMs()).toISOString().slice(0, 10);
  }

  private currentMonthKey(): string {
    return new Date(this.nowMs()).toISOString().slice(0, 7);
  }

  private currentWeekKey(): string {
    const d = new Date(this.nowMs());
    const utcDay = d.getUTCDay(); // 0 = Sun, 1 = Mon
    const diffToMon = (utcDay + 6) % 7;
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon));
    return monday.toISOString().slice(0, 10);
  }

  private getSlot(agentId: string): AgentBreakerSlot {
    let slot = this.slots.get(agentId);
    if (!slot) {
      slot = {
        tier: 'healthy',
        lastToolHash: null,
        consecutiveRepeatCount: 0,
        blockedToolNames: new Set<string>(),
        consecutiveErrorCount: 0,
        noProgressTurns: 0,
        cumulativeWorkTokens: 0,
        cumulativeUsd: 0,
        budgetHardExceeded: false,
        warnedAgentBudget: false,
        warnedWorkspaceBudget: false,
        compactingUntilMs: 0,
        lastUsageSampleMs: null,
        lastSteerByKeyMs: new Map<string, number>(),
      };
      this.slots.set(agentId, slot);
    }
    return slot;
  }

  recordCompactionEvent(agentId: string, phase: 'pre_compact' | 'post_compact'): void {
    const slot = this.getSlot(agentId);
    const now = this.nowMs();
    slot.compactingUntilMs =
      phase === 'pre_compact'
        ? now + COMPACT_GRACE_MS
        : Math.min(slot.compactingUntilMs || now + POST_COMPACT_GRACE_MS, now + POST_COMPACT_GRACE_MS);
  }

  isInCompactionGrace(agentId: string): boolean {
    const slot = this.getSlot(agentId);
    return this.nowMs() < slot.compactingUntilMs;
  }

  getWorkspaceBudgetSnapshot(): Readonly<{
    tokens5h: number;
    tokensDaily: number;
    tokensWeekly: number;
    tokensMonthly: number;
    dailyUsd: number;
  }> {
    this.rollWorkspaceWindowsIfNeeded();
    const cutoff = this.nowMs() - FIVE_HOURS_MS;
    let tokens5h = 0;
    for (const sample of this.rolling5hSamples) {
      if (sample.tsMs >= cutoff) {
        tokens5h += sample.tokens;
      }
    }
    return {
      tokens5h,
      tokensDaily: this.workspaceDailyTokens,
      tokensWeekly: this.workspaceWeeklyTokens,
      tokensMonthly: this.workspaceMonthlyTokens,
      dailyUsd: this.workspaceDailyUsd,
    };
  }

  getTier(agentId: string): GuardTier {
    return this.getSlot(agentId).tier;
  }

  getSnapshot(agentId: string): Readonly<{
    tier: GuardTier;
    consecutiveRepeatCount: number;
    consecutiveErrorCount: number;
    noProgressTurns: number;
    cumulativeWorkTokens: number;
    cumulativeUsd: number;
    workspaceDailyUsd: number;
    blockedTools: readonly string[];
  }> {
    this.rollWorkspaceWindowsIfNeeded();
    const slot = this.getSlot(agentId);
    return {
      tier: slot.tier,
      consecutiveRepeatCount: slot.consecutiveRepeatCount,
      consecutiveErrorCount: slot.consecutiveErrorCount,
      noProgressTurns: slot.noProgressTurns,
      cumulativeWorkTokens: slot.cumulativeWorkTokens,
      cumulativeUsd: slot.cumulativeUsd,
      workspaceDailyUsd: this.workspaceDailyUsd,
      blockedTools: [...slot.blockedToolNames],
    };
  }

  isExecutionHalted(agentId: string): boolean {
    return this.getSlot(agentId).tier === 'stopped';
  }

  isToolBlocked(agentId: string, toolName: string): boolean {
    const slot = this.getSlot(agentId);
    if (slot.tier === 'stopped') {
      return true;
    }
    return slot.tier === 'constrained' && slot.blockedToolNames.has(toolName);
  }

  /**
   * Records a tool invocation (and whether it succeeded or failed).
   * Enforces at most 1 escalation step per beat and enforces steering cooldowns.
   */
  recordToolCall(agentId: string, toolName: string, input: unknown, ok: boolean): ToolStepResult {
    const slot = this.getSlot(agentId);
    if (slot.tier === 'stopped') {
      return { tier: 'stopped', transitioned: false, steeringDirective: null, blockedTool: true };
    }

    const hash = computeToolInvocationHash(toolName, input);
    if (slot.lastToolHash === hash) {
      slot.consecutiveRepeatCount += 1;
    } else {
      slot.lastToolHash = hash;
      slot.consecutiveRepeatCount = 1;
    }

    if (ok) {
      slot.consecutiveErrorCount = 0;
    } else {
      slot.consecutiveErrorCount += 1;
    }

    let targetCap: GuardTier | null = null;
    let reason = '';
    let steerKey = '';
    let steerMessage: string | null = null;

    if (slot.consecutiveRepeatCount >= this.config.repeatConstrainThreshold) {
      targetCap = 'constrained';
      reason = `Repeated tool "${toolName}" ${slot.consecutiveRepeatCount} times with identical arguments`;
      slot.blockedToolNames.add(toolName);
      steerKey = `repeat_constrain:${toolName}`;
      steerMessage = `Loop guard constrained tool "${toolName}". Choose a fundamentally different approach or escalate via send_task_mail.`;
    } else if (slot.consecutiveRepeatCount >= this.config.repeatSteerThreshold) {
      targetCap = 'steering';
      reason = `Repeated tool "${toolName}" ${slot.consecutiveRepeatCount} consecutive times`;
      steerKey = `repeat_steer:${toolName}`;
      steerMessage = `Loop guard advisory: "${toolName}" was invoked ${slot.consecutiveRepeatCount} times identically. Change strategy before retrying.`;
    } else if (slot.consecutiveErrorCount >= this.config.errorStormThreshold) {
      targetCap = 'constrained';
      reason = `Error storm detected (${slot.consecutiveErrorCount} consecutive failures)`;
      steerKey = 'error_storm';
      steerMessage = `Error storm detected after ${slot.consecutiveErrorCount} failures; pause retries and diagnose root cause.`;
    }

    let transitioned = false;
    if (targetCap !== null) {
      const next = stepTierUp(slot.tier, targetCap);
      if (next !== slot.tier) {
        transitioned = this.transition(slot, agentId, next, reason);
      }
      const directive = steerMessage ? this.emitSteerWithCooldown(slot, steerKey, steerMessage) : null;
      return {
        tier: slot.tier,
        transitioned,
        steeringDirective: directive,
        blockedTool: this.isToolBlocked(agentId, toolName),
      };
    }

    if (ok && slot.consecutiveRepeatCount === 1 && (slot.tier === 'steering' || slot.tier === 'constrained')) {
      const next = stepTierDown(slot.tier);
      if (next !== slot.tier) {
        if (next === 'healthy' || next === 'steering') {
          slot.blockedToolNames.clear();
        }
        transitioned = this.transition(slot, agentId, next, 'Verified healthy distinct tool progress');
      }
    }

    return {
      tier: slot.tier,
      transitioned,
      steeringDirective: null,
      blockedTool: this.isToolBlocked(agentId, toolName),
    };
  }

  /**
   * Records a provider HTTP/network error (4xx/5xx or stream fault) outside a successful tool step.
   */
  recordProviderError(agentId: string, detail: string): ToolStepResult {
    const slot = this.getSlot(agentId);
    if (slot.tier === 'stopped') {
      return { tier: 'stopped', transitioned: false, steeringDirective: null, blockedTool: true };
    }

    slot.consecutiveErrorCount += 1;
    if (slot.consecutiveErrorCount >= this.config.errorStormThreshold) {
      const maxTier: GuardTier = slot.tier === 'constrained' ? 'stopped' : 'constrained';
      const next = stepTierUp(slot.tier, maxTier);
      const transitioned = next !== slot.tier
        ? this.transition(slot, agentId, next, `Provider error storm (${slot.consecutiveErrorCount}): ${detail}`)
        : false;
      this.onWarning?.({
        ts: new Date(this.nowMs()).toISOString(),
        agentId,
        kind: 'error_storm',
        message: `Error storm (${slot.consecutiveErrorCount} consecutive failures): ${detail}`,
      });
      const directive = this.emitSteerWithCooldown(
        slot,
        'error_storm',
        `Automated retries paused after ${slot.consecutiveErrorCount} provider/tool failures.`,
      );
      return { tier: slot.tier, transitioned, steeringDirective: directive, blockedTool: true };
    }

    return { tier: slot.tier, transitioned: false, steeringDirective: null, blockedTool: false };
  }

  /**
   * Accounts token and USD usage. Cache reads are excluded from work-token cap calculations.
   * Warns at 85%, moves to `constrained` at 100%, and escalates to `stopped` if exceeded on next turn.
   */
  recordUsage(input: UsageAccountingInput): GuardTier {
    this.rollWorkspaceWindowsIfNeeded();
    const slot = this.getSlot(input.agentId);
    if (slot.tier === 'stopped') {
      return 'stopped';
    }

    const now = this.nowMs();
    const workTokens = Math.max(0, input.inputTokens)
      + Math.max(0, input.outputTokens)
      + Math.max(0, input.cacheCreationTokens ?? 0);

    slot.cumulativeWorkTokens += workTokens;
    slot.cumulativeUsd += Math.max(0, input.estimatedUsd);
    this.workspaceDailyUsd += Math.max(0, input.estimatedUsd);
    this.workspaceDailyTokens += workTokens;
    this.workspaceWeeklyTokens += workTokens;
    this.workspaceMonthlyTokens += workTokens;
    if (workTokens > 0) {
      this.rolling5hSamples.push({ tsMs: now, tokens: workTokens });
      const cutoff = now - FIVE_HOURS_MS;
      while (this.rolling5hSamples.length > 0 && this.rolling5hSamples[0]!.tsMs < cutoff) {
        this.rolling5hSamples.shift();
      }
    }

    const tokens5h = this.rolling5hSamples.reduce((sum, s) => sum + s.tokens, 0);

    if (
      !this.isInCompactionGrace(input.agentId) &&
      slot.lastUsageSampleMs !== null &&
      input.outputTokens > 0
    ) {
      const deltaMin = Math.max(now - slot.lastUsageSampleMs, 10_000) / 60_000;
      const velocityPerMin = input.outputTokens / deltaMin;
      if (velocityPerMin > this.config.tokenVelocityPerMin) {
        const next = stepTierUp(slot.tier, 'constrained');
        if (next !== slot.tier) {
          this.transition(
            slot,
            input.agentId,
            next,
            `Output token velocity spike (${Math.round(velocityPerMin)} tok/min > ${this.config.tokenVelocityPerMin})`,
          );
        }
        this.onWarning?.({
          ts: new Date(now).toISOString(),
          agentId: input.agentId,
          kind: 'velocity_spike',
          ratio: velocityPerMin / this.config.tokenVelocityPerMin,
          message: `Output velocity spike (${Math.round(velocityPerMin)} out/min) detected.`,
        });
      }
    }
    slot.lastUsageSampleMs = now;

    const tokenRatio = slot.cumulativeWorkTokens / this.config.agentTokenCap;
    const usdRatio = slot.cumulativeUsd / this.config.agentUsdCap;
    const workspaceUsdRatio = this.workspaceDailyUsd / this.config.workspaceDailyUsdCap;
    const w5hRatio = tokens5h / this.config.workspace5hTokenCap;
    const wDayRatio = this.workspaceDailyTokens / this.config.workspaceDailyTokenCap;
    const wWeekRatio = this.workspaceWeeklyTokens / this.config.workspaceWeeklyTokenCap;
    const wMonthRatio = this.workspaceMonthlyTokens / this.config.workspaceMonthlyTokenCap;
    const maxRatio = Math.max(tokenRatio, usdRatio, workspaceUsdRatio, w5hRatio, wDayRatio, wWeekRatio, wMonthRatio);

    if (maxRatio >= 1.0) {
      const exceededSource =
        wMonthRatio >= 1.0
          ? 'workspace monthly token cap'
          : wWeekRatio >= 1.0
            ? 'workspace weekly token cap'
            : wDayRatio >= 1.0
              ? 'workspace daily token cap'
              : w5hRatio >= 1.0
                ? 'workspace 5h rolling token cap'
                : workspaceUsdRatio >= 1.0
                  ? 'workspace daily USD cap'
                  : usdRatio >= 1.0
                    ? 'agent USD cap'
                    : 'agent work-token cap';

      if (slot.budgetHardExceeded || slot.tier === 'constrained') {
        const next = stepTierUp(slot.tier, 'stopped');
        if (next !== slot.tier) {
          this.transition(slot, input.agentId, next, `Exceeded ${exceededSource} after constraint cap`);
        }
      } else {
        slot.budgetHardExceeded = true;
        const next = stepTierUp(slot.tier, 'constrained');
        if (next !== slot.tier) {
          this.transition(slot, input.agentId, next, `Reached 100% of ${exceededSource}`);
        }
      }

      this.onWarning?.({
        ts: new Date(this.nowMs()).toISOString(),
        agentId: input.agentId,
        kind: 'budget_hard_cap',
        ratio: maxRatio,
        message: `Budget hard cap reached (${exceededSource}).`,
      });
      return slot.tier;
    }

    if (tokenRatio >= this.config.budgetWarnRatio || usdRatio >= this.config.budgetWarnRatio) {
      if (!slot.warnedAgentBudget) {
        slot.warnedAgentBudget = true;
        this.onWarning?.({
          ts: new Date(this.nowMs()).toISOString(),
          agentId: input.agentId,
          kind: 'budget_warn',
          ratio: Math.max(tokenRatio, usdRatio),
          message: 'Agent session budget reached >= 85% threshold.',
        });
      }
    }

    if (workspaceUsdRatio >= this.config.budgetWarnRatio && !slot.warnedWorkspaceBudget) {
      slot.warnedWorkspaceBudget = true;
      this.onWarning?.({
        ts: new Date(this.nowMs()).toISOString(),
        agentId: input.agentId,
        kind: 'budget_warn',
        ratio: workspaceUsdRatio,
        message: 'Workspace daily USD cap reached >= 85% threshold.',
      });
    }

    return slot.tier;
  }

  /**
   * Evaluates end-of-turn velocity: detects stalls when turns emit output tokens without
   * any file edits, board updates, task mail, or distinct successful tools.
   */
  recordTurnOutcome(input: TurnEvaluationInput): { tier: GuardTier; steeringDirective: string | null } {
    const slot = this.getSlot(input.agentId);
    if (slot.tier === 'stopped') {
      return { tier: 'stopped', steeringDirective: null };
    }

    const madeProgress =
      input.fileEditsCount > 0
      || input.boardUpdatesCount > 0
      || input.taskMailCount > 0
      || input.distinctSuccessfulToolsCount > 0;

    if (madeProgress) {
      slot.noProgressTurns = 0;
      slot.consecutiveErrorCount = 0;
      if (slot.tier === 'steering' || (slot.tier === 'constrained' && !slot.budgetHardExceeded)) {
        const next = stepTierDown(slot.tier);
        if (next === 'healthy' || next === 'steering') {
          slot.blockedToolNames.clear();
        }
        this.transition(slot, input.agentId, next, 'Verified productive turn progress');
      }
      return { tier: slot.tier, steeringDirective: null };
    }

    if (input.outputTokens > 0 && !this.isInCompactionGrace(input.agentId)) {
      slot.noProgressTurns += 1;
    }

    if (slot.noProgressTurns >= this.config.noProgressTurnThreshold) {
      const cap: GuardTier = slot.tier === 'steering' ? 'constrained' : 'steering';
      const next = stepTierUp(slot.tier, cap);
      if (next !== slot.tier) {
        this.transition(
          slot,
          input.agentId,
          next,
          `No concrete workspace/bus progress over ${slot.noProgressTurns} consecutive turns`,
        );
      }
      this.onWarning?.({
        ts: new Date(this.nowMs()).toISOString(),
        agentId: input.agentId,
        kind: 'no_progress',
        message: `${slot.noProgressTurns} turns produced output without edits, board mutations, or task mail.`,
      });
      const directive = this.emitSteerWithCooldown(
        slot,
        'no_progress',
        'No workspace edits, board updates, or task mail observed. Commit concrete work or ask for clarification via send_task_mail.',
      );
      return { tier: slot.tier, steeringDirective: directive };
    }

    return { tier: slot.tier, steeringDirective: null };
  }

  /**
   * Explicitly resumes a `stopped` (or constrained) agent back to `healthy`.
   * This is the ONLY way out of `stopped` per the hysteresis contract.
   */
  resetManual(agentId: string, reason = 'Manual operator resume/reset'): GuardTier {
    const slot = this.getSlot(agentId);
    const prev = slot.tier;
    slot.tier = 'healthy';
    slot.lastToolHash = null;
    slot.consecutiveRepeatCount = 0;
    slot.blockedToolNames.clear();
    slot.consecutiveErrorCount = 0;
    slot.noProgressTurns = 0;
    slot.budgetHardExceeded = false;
    slot.lastSteerByKeyMs.clear();

    if (prev !== 'healthy') {
      this.onTransition?.({
        ts: new Date(this.nowMs()).toISOString(),
        agentId,
        from: prev,
        to: 'healthy',
        reason,
      });
    }
    return 'healthy';
  }

  private rollWorkspaceWindowsIfNeeded(): void {
    const day = this.currentDayKey();
    const week = this.currentWeekKey();
    const month = this.currentMonthKey();
    if (day !== this.workspaceDailyDayKey) {
      this.workspaceDailyDayKey = day;
      this.workspaceDailyUsd = 0;
      this.workspaceDailyTokens = 0;
      for (const slot of this.slots.values()) {
        slot.warnedWorkspaceBudget = false;
      }
    }
    if (week !== this.workspaceWeekKey) {
      this.workspaceWeekKey = week;
      this.workspaceWeeklyTokens = 0;
    }
    if (month !== this.workspaceMonthKey) {
      this.workspaceMonthKey = month;
      this.workspaceMonthlyTokens = 0;
    }
  }

  private emitSteerWithCooldown(slot: AgentBreakerSlot, key: string, message: string): string | null {
    const now = this.nowMs();
    const prevMs = slot.lastSteerByKeyMs.get(key);
    if (prevMs !== undefined && now - prevMs < this.config.steerCooldownMs) {
      return null;
    }
    slot.lastSteerByKeyMs.set(key, now);
    return message;
  }

  private transition(slot: AgentBreakerSlot, agentId: string, next: GuardTier, reason: string): boolean {
    const from = slot.tier;
    if (from === next) {
      return false;
    }
    slot.tier = next;
    this.onTransition?.({
      ts: new Date(this.nowMs()).toISOString(),
      agentId,
      from,
      to: next,
      reason,
    });
    return true;
  }
}
