// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import type { ProviderId } from '@shared/busTypes';
import { scrubSecrets, toCliErrorEnvelope } from '@shared/errors';
import type { AgentActivityEvent } from '@shared/events';
import { CircuitBreaker } from '../../bus/circuitBreaker';
import { WorkspaceBus } from '../../bus/workspaceBus';
import { assertAllowedProviderEgress, sanitizeOutboundTurn } from '../../security/egressPolicy';
import { KeyVault } from '../../security/keyVault';
import { ApprovalGate } from '../approvalGate';
import { estimateModelUsdCost, SprintBudgetLedger } from '../sprintBudget';
import type { ProviderAdapter, ProviderMessage } from './providers/types';
import { executeNativeTool, NATIVE_AGENT_TOOLS } from './toolExecutor';

export interface NativeRunRequest {
  agentId: string;
  taskId: string;
  worktreeRoot: string;
  model: string;
  systemPrompt: string;
  initialPrompt: string;
  priorMessages?: ProviderMessage[];
  isLeadAgent?: boolean;
  sprintId?: string | null;
  localOnly?: boolean;
  dryRun?: boolean;
  budgetLedger?: SprintBudgetLedger;
  maxTurns?: number;
  signal?: AbortSignal;
}

export interface NativeRunResult {
  completed: boolean;
  turnsExecuted: number;
  finalText: string;
  messages?: ProviderMessage[];
  haltedByBreaker: boolean;
  totalInputTokens: number;
  totalOutputTokens: number;
}

const DEFAULT_MAX_TURNS = 24;
const MAX_TOOL_MESSAGE_CHARS = 16_384;

export const PROVIDER_ENV_KEY_NAMES: Record<ProviderId, readonly string[]> = {
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  openrouter: ['OPENROUTER_API_KEY'],
  groq: ['GROQ_API_KEY'],
  airouter: ['AIROUTER_API_KEY'],
  ollama: [],
};

/** Resolves a provider API key from environment variables without mutating or logging secrets. */
export function resolveProviderApiKeyFromEnv(
  providerId: ProviderId,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (const name of PROVIDER_ENV_KEY_NAMES[providerId]) {
    const raw = env[name]?.trim();
    if (raw && raw.length > 0) {
      return raw;
    }
  }
  return null;
}

/**
 * Mode A native HTTPS tool-calling runner executing bounded multi-turn sessions inside
 * an isolated git worktree with KeyVault secret retrieval, CircuitBreaker guardrails, and HITL ApprovalGate.
 */
export class NativeApiRunner {
  private readonly bus: WorkspaceBus;
  private readonly breaker: CircuitBreaker;
  private readonly approvalGate: ApprovalGate;
  private readonly adapters: Map<ProviderId, ProviderAdapter>;
  private readonly keyVault?: KeyVault;
  private readonly resolveApiKey?: (providerId: ProviderId) => Promise<string | null> | string | null;
  private readonly onBoardUpdated?: () => void;
  private readonly emitEvent: (event: AgentActivityEvent) => void;

  constructor(deps: {
    bus: WorkspaceBus;
    breaker: CircuitBreaker;
    approvalGate: ApprovalGate;
    adapters: Map<ProviderId, ProviderAdapter>;
    keyVault?: KeyVault;
    resolveApiKey?: (providerId: ProviderId) => Promise<string | null> | string | null;
    onBoardUpdated?: () => void;
    emitEvent: (event: AgentActivityEvent) => void;
  }) {
    this.bus = deps.bus;
    this.breaker = deps.breaker;
    this.approvalGate = deps.approvalGate;
    this.adapters = deps.adapters;
    this.keyVault = deps.keyVault;
    this.resolveApiKey = deps.resolveApiKey;
    this.onBoardUpdated = deps.onBoardUpdated;
    this.emitEvent = deps.emitEvent;
  }

  async runTask(providerId: ProviderId, req: NativeRunRequest): Promise<NativeRunResult> {
    assertAllowedProviderEgress({
      providerId,
      localOnly: req.localOnly,
    });
    const adapter = this.adapters.get(providerId);
    if (!adapter) {
      throw new Error(`No ProviderAdapter registered for "${providerId}".`);
    }

    const controller = new AbortController();
    const externalAbort = (): void => controller.abort();
    req.signal?.addEventListener('abort', externalAbort, { once: true });

    const maxTurns = req.maxTurns ?? DEFAULT_MAX_TURNS;
    const messages: ProviderMessage[] = [
      ...(req.priorMessages ?? []),
      { role: 'user', content: req.initialPrompt },
    ];
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let turnsExecuted = 0;
    let finalText = '';

    const detachBudgetAbort = req.budgetLedger?.registerAbortHandler(() => controller.abort());

    this.emitEvent({
      type: 'agent.lifecycle',
      ts: new Date().toISOString(),
      agentId: req.agentId,
      mode: 'native_byok',
      state: 'working',
      detail: `Starting ${providerId}/${req.model} on ${req.taskId}`,
    });

    try {
      for (let turn = 0; turn < maxTurns; turn += 1) {
        if (controller.signal.aborted || this.breaker.isExecutionHalted(req.agentId) || req.budgetLedger?.isBreached()) {
          return {
            completed: false,
            turnsExecuted,
            finalText,
            messages,
            haltedByBreaker: this.breaker.isExecutionHalted(req.agentId) || Boolean(req.budgetLedger?.isBreached()),
            totalInputTokens,
            totalOutputTokens,
          };
        }

        const worstCaseTurnUsd = providerId === 'ollama' ? 0 : 0.05;
        const reservation = req.budgetLedger ? req.budgetLedger.reserveTurn(req.agentId, worstCaseTurnUsd, 4096) : null;
        if (req.budgetLedger && !reservation) {
          return {
            completed: false,
            turnsExecuted,
            finalText,
            messages,
            haltedByBreaker: true,
            totalInputTokens,
            totalOutputTokens,
          };
        }

        const apiKey =
          (this.keyVault ? await this.keyVault.getDecryptedProviderKey(providerId) : null) ??
          (this.resolveApiKey ? await this.resolveApiKey(providerId) : null);
        let assistantText = '';
        const pendingToolCalls: Array<{ id: string; name: string; argumentsJson: string }> = [];
        let turnIn = 0;
        let turnOut = 0;
        let turnCacheRead = 0;
        let turnCacheCreate = 0;

        try {
          const outbound = sanitizeOutboundTurn({
            systemPrompt: req.systemPrompt,
            messages,
          });
          if (outbound.redactionsApplied > 0) {
            this.emitEvent({
              type: 'agent.lifecycle',
              ts: new Date().toISOString(),
              agentId: req.agentId,
              mode: 'native_byok',
              state: 'working',
              detail: `Pre-egress guard scrubbed ${outbound.redactionsApplied} sensitive value(s) before dispatch.`,
            });
          }
          for await (const chunk of adapter.streamTurn(
            {
              model: req.model,
              systemPrompt: outbound.systemPrompt,
              messages: outbound.messages,
              tools: [...NATIVE_AGENT_TOOLS],
            },
            apiKey,
            controller.signal,
          )) {
            if (chunk.textDelta) {
              assistantText += chunk.textDelta;
              this.emitEvent({
                type: 'agent.thought',
                ts: new Date().toISOString(),
                agentId: req.agentId,
                text: chunk.textDelta,
                streaming: true,
              });
            }
            if (chunk.toolCalls) {
              pendingToolCalls.push(...chunk.toolCalls);
            }
            if (chunk.usage) {
              turnIn = chunk.usage.inputTokens;
              turnOut = chunk.usage.outputTokens;
              turnCacheRead = chunk.usage.cacheReadTokens ?? 0;
              turnCacheCreate = chunk.usage.cacheCreationTokens ?? 0;
            }
          }
        } catch (err) {
          req.budgetLedger?.settleTurn(reservation?.id ?? null, 0, 0);
          const detail = scrubSecrets(err instanceof Error ? err.message : String(err));
          const errStep = this.breaker.recordProviderError(req.agentId, detail);
          if (errStep.tier === 'stopped' || controller.signal.aborted) {
            this.emitEvent({
              type: 'agent.lifecycle',
              ts: new Date().toISOString(),
              agentId: req.agentId,
              mode: 'native_byok',
              state: 'stopped',
              detail,
            });
            return {
              completed: false,
              turnsExecuted,
              finalText,
              messages,
              haltedByBreaker: errStep.tier === 'stopped' || Boolean(req.budgetLedger?.isBreached()),
              totalInputTokens,
              totalOutputTokens,
            };
          }
          throw err;
        }

        turnsExecuted += 1;
        totalInputTokens += turnIn;
        totalOutputTokens += turnOut;
        const estimatedUsd = estimateModelUsdCost(
          providerId,
          req.model,
          turnIn,
          turnOut,
          turnCacheRead,
          req.budgetLedger?.pricingOverrides,
        );
        req.budgetLedger?.settleTurn(reservation?.id ?? null, estimatedUsd, turnIn + turnOut);

        if (turnIn > 0 || turnOut > 0 || turnCacheRead > 0) {
          this.emitEvent({
            type: 'telemetry.usage',
            ts: new Date().toISOString(),
            agentId: req.agentId,
            provider: providerId,
            model: req.model,
            inputTokens: turnIn,
            outputTokens: turnOut,
            cacheReadTokens: turnCacheRead,
            estimatedUsd,
          });
          this.breaker.recordUsage({
            agentId: req.agentId,
            inputTokens: turnIn,
            outputTokens: turnOut,
            cacheCreationTokens: turnCacheCreate,
            cacheReadTokens: turnCacheRead,
            estimatedUsd,
          });
        }

        if (assistantText) {
          finalText = assistantText;
          this.emitEvent({
            type: 'agent.thought',
            ts: new Date().toISOString(),
            agentId: req.agentId,
            text: assistantText,
            streaming: false,
          });
        }

        messages.push({
          role: 'assistant',
          content: assistantText,
          ...(pendingToolCalls.length > 0 ? { toolCalls: pendingToolCalls } : {}),
        });

        let fileEditsCount = 0;
        let boardUpdatesCount = 0;
        let taskMailCount = 0;
        const distinctOkTools = new Set<string>();
        const steeringDirectives: string[] = [];

        if (pendingToolCalls.length === 0) {
          const outcome = this.breaker.recordTurnOutcome({
            agentId: req.agentId,
            outputTokens: turnOut,
            fileEditsCount: 0,
            boardUpdatesCount: 0,
            taskMailCount: 0,
            distinctSuccessfulToolsCount: 0,
          });
          if (outcome.tier === 'stopped') {
            return {
              completed: false,
              turnsExecuted,
              finalText,
              haltedByBreaker: true,
              totalInputTokens,
              totalOutputTokens,
            };
          }
          await this.bus.updateCursor(req.agentId, {
            lastTurnAt: new Date().toISOString(),
            activeTaskId: req.taskId,
            activeWorktreePath: req.worktreeRoot,
          });
          this.emitEvent({
            type: 'agent.lifecycle',
            ts: new Date().toISOString(),
            agentId: req.agentId,
            mode: 'native_byok',
            state: 'idle',
          });
          return {
            completed: true,
            turnsExecuted,
            finalText,
            messages,
            haltedByBreaker: false,
            totalInputTokens,
            totalOutputTokens,
          };
        }

        for (const call of pendingToolCalls) {
          if (this.breaker.isToolBlocked(req.agentId, call.name)) {
            messages.push({
              role: 'tool',
              toolCallId: call.id,
              toolName: call.name,
              content: JSON.stringify({
                ok: false,
                code: 'BW_TOOL_BLOCKED_BY_BREAKER',
                what: `Tool "${call.name}" is constrained by CircuitBreaker.`,
                fix: 'Use a different tool or complete the task with remaining allowed tools.',
                recovery: { safeToRetry: false, sideEffects: 'none' },
              }),
            });
            continue;
          }

          const startedAt = Date.now();
          const callId = call.id || `call_${crypto.randomUUID().slice(0, 8)}`;
          this.emitEvent({
            type: 'tool.started',
            ts: new Date().toISOString(),
            agentId: req.agentId,
            callId,
            toolName: call.name,
            summary: scrubSecrets(call.argumentsJson).slice(0, 120),
          });

          let parsedArgs: Record<string, unknown> = {};
          let toolResultStr = '';
          let toolOk = false;

          try {
            parsedArgs = JSON.parse(call.argumentsJson || '{}') as Record<string, unknown>;
            toolResultStr = await executeNativeTool(call.name, parsedArgs, {
              agentId: req.agentId,
              taskId: req.taskId,
              sprintId: req.sprintId,
              dryRun: req.dryRun,
              auditProjectRoot: this.bus.projectRoot,
              worktreeRoot: req.worktreeRoot,
              bus: this.bus,
              approvalGate: this.approvalGate,
              signal: controller.signal,
              isLeadAgent: req.isLeadAgent,
              onWorkspaceWrite: () => {
                fileEditsCount += 1;
              },
              onTaskMailSent: () => {
                taskMailCount += 1;
              },
              onMemoryUpdated: () => {
                boardUpdatesCount += 1;
              },
              onBoardUpdated: () => {
                boardUpdatesCount += 1;
                this.onBoardUpdated?.();
              },
            });
            toolOk = true;
            distinctOkTools.add(call.name);
          } catch (err) {
            toolOk = false;
            const envelope = toCliErrorEnvelope(err, 'BW_TOOL_EXECUTION_FAILED');
            toolResultStr = JSON.stringify(envelope);
          }

          this.emitEvent({
            type: 'tool.finished',
            ts: new Date().toISOString(),
            agentId: req.agentId,
            callId,
            toolName: call.name,
            ok: toolOk,
            durationMs: Math.max(0, Date.now() - startedAt),
            summary: toolOk ? 'ok' : scrubSecrets(toolResultStr).slice(0, 120),
          });

          const stepRes = this.breaker.recordToolCall(req.agentId, call.name, parsedArgs, toolOk);
          if (stepRes.steeringDirective) {
            steeringDirectives.push(stepRes.steeringDirective);
          }

          const compactResult =
            toolResultStr.length > MAX_TOOL_MESSAGE_CHARS
              ? `${toolResultStr.slice(0, MAX_TOOL_MESSAGE_CHARS)}\n...[truncated ${toolResultStr.length - MAX_TOOL_MESSAGE_CHARS} chars for context limit]`
              : toolResultStr;

          messages.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: compactResult,
          });
        }

        const outcome = this.breaker.recordTurnOutcome({
          agentId: req.agentId,
          outputTokens: turnOut,
          fileEditsCount,
          boardUpdatesCount,
          taskMailCount,
          distinctSuccessfulToolsCount: distinctOkTools.size,
        });
        if (outcome.steeringDirective) {
          steeringDirectives.push(outcome.steeringDirective);
        }

        if (steeringDirectives.length > 0) {
          messages.push({
            role: 'user',
            content: `[SYSTEM GUARDRAIL] ${steeringDirectives.join(' ')}`,
          });
        }

        await this.bus.updateCursor(req.agentId, {
          lastTurnAt: new Date().toISOString(),
          activeTaskId: req.taskId,
          activeWorktreePath: req.worktreeRoot,
        });
      }

      return {
        completed: false,
        turnsExecuted,
        finalText,
        messages,
        haltedByBreaker: this.breaker.isExecutionHalted(req.agentId) || Boolean(req.budgetLedger?.isBreached()),
        totalInputTokens,
        totalOutputTokens,
      };
    } finally {
      detachBudgetAbort?.();
      req.signal?.removeEventListener('abort', externalAbort);
    }
  }
}
