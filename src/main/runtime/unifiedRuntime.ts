// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  areTaskDependenciesMet,
  SafeEntityIdSchema,
  type AgentRosterEntry,
  type BoardDocument,
  type BoardTask,
  type ProviderId,
  type TaskMail,
} from '@shared/busTypes';
import { BhaaratxaError, scrubSecrets } from '@shared/errors';
import type { AgentActivityEvent, GuardTier } from '@shared/events';
import {
  DispatchSprintGoalInputSchema,
  TestProviderConnectionInputSchema,
  type AgentTelemetrySnapshot,
  type ConfiguredSecretSummary,
  type DiagnosticBundleResult,
  type DispatchSprintGoalInput,
  type DispatchTaskInput,
  type DispatchTaskResult,
  type GuidedDemoSeedResult,
  type HireAgentInput,
  type OsConfigState,
  type ProviderConnectionTestResult,
  type SprintGoalResult,
  type TerminalProbeReply,
  type TestProviderConnectionInput,
  type WorktreeDiffSummary,
  type WorktreeDiscardResult,
  type WorktreeMergeResult,
} from '@shared/ipc';
import { LoopbackOtlpCollector } from '../telemetry/otlpCollector';
import {
  verifyLicenseEnvelope,
  type LicenseValidationResult,
  type VerifyLicenseOptions,
} from '@shared/licensing';
import { BHAARATXA_ROLE_TEMPLATES, findRoleTemplate } from '@shared/roles';
import { writeAtomic } from '../bus/atomicFs';
import { CircuitBreaker } from '../bus/circuitBreaker';
import { WorkspaceBus } from '../bus/workspaceBus';
import {
  buildSprintBranchName,
  parseWorktreeBranch,
  probeGitWorkspace,
  WorktreeManager,
  type WorktreeFinalizeResult,
} from '../bus/worktreeManager';
import type { KeyVault } from '../security/keyVault';
import { assertAllowedProviderEgress } from '../security/egressPolicy';
import { canonicalizeRepoPath, OsConfigStore } from '../security/osConfig';
import { resolveAgyBinary, runSystemPreflight } from '../system/preflight';
import { ApprovalGate } from './approvalGate';
import { NativeApiRunner, type NativeRunResult } from './native/nativeApiRunner';
import { AnthropicProviderAdapter } from './native/providers/anthropic';
import { GeminiProviderAdapter } from './native/providers/gemini';
import { OllamaProviderAdapter } from './native/providers/ollama';
import { OpenAiCompatProviderAdapter } from './native/providers/openaiCompat';
import {
  assertAllowedCloudEndpoint,
  assertSafeOllamaEndpoint,
  resolveOllamaEndpoint,
  type ProviderAdapter,
} from './native/providers/types';
import { AgyRunner, type AgyRunnerOptions } from './pty/agyRunner';
import {
  OpenCodePtyRunner,
  type OpenCodeRunnerOptions,
  type OpenCodeSessionExitInfo,
} from './pty/openCodePtyRunner';
import { reapOrphanedPtyProcesses, type OrphanReaperDeps } from './pty/orphanReaper';
import { SseHookServer } from './pty/sseHookServer';
import { SprintBudgetLedger } from './sprintBudget';

export const DEFAULT_MODEL_BY_PROVIDER: Record<ProviderId, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
  openrouter: 'anthropic/claude-sonnet-4-5',
  groq: 'llama-3.3-70b-versatile',
  airouter: 'deepseek/deepseek-v4-flash-0731',
  ollama: 'qwen2.5-coder:7b',
};

function buildRolePrompts(
  agent: AgentRosterEntry,
  task: BoardTask,
  worktreePath: string,
  branchName: string,
  promptOverride?: string,
  followUpContext?: string,
): { systemPrompt: string; initialPrompt: string } {
  const role = findRoleTemplate(agent.roleId);
  const roleTitle = role?.title ?? agent.roleId;
  const roleSummary = role?.summary ?? 'Deliver verified production code cleanly inside the bound Git worktree.';
  const isAgyCli = agent.executionMode === 'agy_cli';
  const systemPrompt = [
    `You are ${agent.displayName} (${roleTitle}), an autonomous software engineer at Bhaaratxa Workforce.`,
    `Role mandate: ${roleSummary}`,
    `Assigned worktree: ${worktreePath} (branch ${branchName}).`,
    `Strict constraints: operate exclusively inside your assigned worktree, follow zero-trust security practices,`,
    ...(isAgyCli
      ? [
          `prefer dedicated file/search tools (list_dir, find_by_name, grep_search, view_file/read_file, write_file/write_to_file, replace_file_content);`,
          `if invoking a shell check, run a single simple command only (never chain or pipe with ';', '|', or '&&' because headless mode denies unsandboxed pipelines),`,
          `and concisely summarize the verified changes and test outcomes in your final response.`,
        ]
      : [
          `use git_status/git_diff/list_dir/read_file to inspect safely, create_task/update_task when coordinating subtasks,`,
          `record architectural insights via update_memory, request peer review via send_task_mail when finished,`,
          `and concisely summarize the verified changes and test outcomes in your final response.`,
        ]),
  ].join('\n');

  const initialPrompt = promptOverride
    ? followUpContext
      ? `${promptOverride}\n\n[Operator Follow-Up Context — Existing Worktree Diff on ${branchName}]\n${followUpContext.slice(0, 6000)}`
      : promptOverride
    : [
        `Execute Sprint Task ${task.id}: ${task.title} [Priority ${task.priority}]`,
        task.description ? `Details:\n${task.description}` : 'No additional task description provided.',
        isAgyCli
          ? `Start directly with list_dir/read_file (do NOT run chained or piped shell commands), implement the requested change in ${worktreePath}, verify with single test commands if applicable, and report completion.`
          : `Start by inspecting the repository via list_dir/read_file, implement the requested change in ${worktreePath}, verify with tests where applicable, and report completion.`,
      ].join('\n\n');

  return { systemPrompt, initialPrompt };
}

const ALL_BYOK_PROVIDERS: readonly ProviderId[] = [
  'airouter',
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'groq',
];

function resolveTaskWorktreeAgentId(task: BoardTask, runningTasks: Map<string, string>): string | null {
  if (task.worktreeOwnerId) {
    return task.worktreeOwnerId;
  }
  const parsed = parseWorktreeBranch(task.worktreeBranch);
  if (parsed?.kind === 'agent_task') {
    return parsed.agentId;
  }
  if (task.assigneeId) return task.assigneeId;
  const running = runningTasks.get(task.id);
  if (running) return running;
  return null;
}

function getAbortKey(agentId: string, taskId: string): string {
  return `${agentId}:${taskId}`;
}

export interface UnifiedRuntimeOptions {
  bus: WorkspaceBus;
  breaker?: CircuitBreaker;
  approvalGate?: ApprovalGate;
  worktreeManager?: WorktreeManager;
  keyVault?: KeyVault;
  osConfig?: OsConfigStore;
  configDir?: string;
  requireExecutionConsent?: boolean;
  requireRepoTrustForSafeTests?: boolean;
  fetchFn?: typeof fetch;
  detectAgyBinary?: () => Promise<string | null>;
  resolveApiKey?: (providerId: ProviderId) => Promise<string | null> | string | null;
  adapters?: Map<ProviderId, ProviderAdapter>;
  hookPort?: number;
  otlpPort?: number;
  autoSwarmEnabled?: boolean;
  probeTerminal?: (agentId: string) => Promise<TerminalProbeReply | null>;
  verifyLicenseOptions?: VerifyLicenseOptions;
  ptyOptions?: Partial<OpenCodeRunnerOptions>;
  agyOptions?: Partial<AgyRunnerOptions>;
}

export function buildDefaultAdapters(): Map<ProviderId, ProviderAdapter> {
  return new Map<ProviderId, ProviderAdapter>([
    ['gemini', new GeminiProviderAdapter()],
    ['openai', new OpenAiCompatProviderAdapter('openai')],
    ['openrouter', new OpenAiCompatProviderAdapter('openrouter')],
    ['groq', new OpenAiCompatProviderAdapter('groq')],
    ['airouter', new OpenAiCompatProviderAdapter('airouter')],
    ['anthropic', new AnthropicProviderAdapter()],
    ['ollama', new OllamaProviderAdapter()],
  ]);
}

/**
 * Coordinates Mode A (`NativeApiRunner`), Mode B (`OpenCodePtyRunner` + `SseHookServer`),
 * `WorktreeManager`, `CircuitBreaker`, `ApprovalGate`, and Main-process license enforcement.
 */
export class UnifiedAgentRuntime {
  readonly bus: WorkspaceBus;
  readonly breaker: CircuitBreaker;
  readonly approvalGate: ApprovalGate;
  readonly worktrees: WorktreeManager;
  readonly keyVault?: KeyVault;
  readonly osConfig: OsConfigStore;
  readonly hookServer: SseHookServer;
  readonly otlpCollector: LoopbackOtlpCollector;
  readonly ptyRunner: OpenCodePtyRunner;
  readonly nativeRunner: NativeApiRunner;
  readonly agyRunner: AgyRunner;

  private readonly eventSubscribers = new Set<(event: AgentActivityEvent) => void>();
  private readonly boardSubscribers = new Set<(board: BoardDocument) => void>();
  private readonly agentAborts = new Map<string, AbortController>();
  private readonly runningTasks = new Map<string, string>();
  private readonly agentActiveTask = new Map<string, string>();
  private readonly pendingTaskDispatches = new Set<string>();
  private readonly pendingAgentDispatches = new Set<string>();
  private readonly pendingSprintRoots = new Set<string>();
  private readonly taskBaseBranches = new Map<string, string>();
  private readonly sprintLedgers = new Map<string, SprintBudgetLedger>();
  private readonly sprintMaxConcurrent = new Map<string, number>();
  private readonly sprintMaxTurns = new Map<string, number>();
  private readonly sprintRunOptions = new Map<string, { localOnly?: boolean; dryRun?: boolean }>();
  private readonly agyConversations = new Map<string, string>();
  private readonly activeRunPromises = new Set<Promise<void>>();
  private readonly swarmHopsByTask = new Map<string, number>();
  private readonly deferredSwarmMails: Array<{ mail: TaskMail; filename: string }> = [];
  private readonly verifyLicenseOptions?: VerifyLicenseOptions;
  private readonly resolveApiKey?: (providerId: ProviderId) => Promise<string | null> | string | null;
  private readonly fetchFn: typeof fetch;
  private readonly detectAgyBinaryFn: () => Promise<string | null>;
  private readonly requireExecutionConsent: boolean;
  private readonly requireRepoTrustForSafeTests: boolean;
  private readonly adapters: Map<ProviderId, ProviderAdapter>;
  private busMailUnsubscribe: (() => void) | null = null;
  private readonly approvalGateUnsubscribe: () => void;
  private autoSwarmEnabled: boolean;
  private cachedLicenseEnvelope: string | null = null;
  private activeSeedPromise: Promise<GuidedDemoSeedResult> | null = null;
  private shuttingDown = false;

  constructor(options: UnifiedRuntimeOptions) {
    this.bus = options.bus;
    this.keyVault = options.keyVault;
    this.osConfig = options.osConfig ?? new OsConfigStore(options.configDir);
    this.requireExecutionConsent = options.requireExecutionConsent ?? false;
    this.requireRepoTrustForSafeTests = options.requireRepoTrustForSafeTests ?? false;
    this.fetchFn = options.fetchFn ?? fetch;
    this.detectAgyBinaryFn = options.detectAgyBinary ?? (() => resolveAgyBinary().catch(() => null));
    this.resolveApiKey = options.resolveApiKey;
    this.verifyLicenseOptions = options.verifyLicenseOptions;
    this.adapters = options.adapters ?? buildDefaultAdapters();
    this.autoSwarmEnabled = options.autoSwarmEnabled ?? false;
    this.worktrees = options.worktreeManager ?? new WorktreeManager(options.bus.projectRoot);

    this.breaker = options.breaker ?? new CircuitBreaker(
      {},
      {
        onTransition: (t) => {
          this.publishEvent({
            type: 'breaker.transition',
            ts: t.ts,
            agentId: t.agentId,
            from: t.from,
            to: t.to,
            reason: t.reason,
          });
        },
      },
    );

    this.approvalGate = options.approvalGate ?? new ApprovalGate({
      isRepoTrustedForAutoTests: () =>
        !this.requireRepoTrustForSafeTests ? true : this.osConfig.isRepoTrustedForAutoTests(this.bus.projectRoot),
      getExtraSafeCommands: async () => (await this.osConfig.load()).safeCommands,
    });
    this.approvalGateUnsubscribe = this.approvalGate.subscribe({
      onRequested: (summary) => {
        this.publishEvent({
          type: 'permission.requested',
          ts: summary.requestedAt,
          agentId: summary.agentId,
          requestId: summary.requestId,
          action: summary.action,
          preview: summary.preview,
          cwd: summary.cwd,
        });
      },
      onResolved: (outcome, agentId) => {
        this.publishEvent({
          type: 'permission.resolved',
          ts: new Date().toISOString(),
          agentId,
          requestId: outcome.requestId,
          decision: outcome.decision,
          ...(outcome.reason ? { reason: outcome.reason } : {}),
        });
      },
    });

    this.otlpCollector = new LoopbackOtlpCollector({
      busRoot: this.bus.busRoot,
      breaker: this.breaker,
      port: options.otlpPort ?? 0,
      emitEvent: (ev) => this.publishEvent(ev),
    });

    this.hookServer = new SseHookServer({
      port: options.hookPort,
      approvalGate: this.approvalGate,
      onActivityEvent: (ev) => this.publishEvent(ev),
      onDeliveryProof: (agentId, kind, file) => {
        void this.ptyRunner.handleDeliveryProof(agentId, kind, file).catch(() => undefined);
      },
      onCompactionPhase: (agentId, phase) => {
        this.breaker.recordCompactionEvent(agentId, phase);
      },
    });

    this.ptyRunner = new OpenCodePtyRunner({
      bus: this.bus,
      breaker: this.breaker,
      approvalGate: this.approvalGate,
      hookServer: this.hookServer,
      emitEvent: (ev) => this.publishEvent(ev),
      probeTerminal: options.probeTerminal,
      getOtlpEndpoint: () => this.otlpCollector.endpointUrl,
      onSessionExit: (info) => {
        void this.handlePtySessionExited(info);
      },
      ...options.ptyOptions,
    });

    this.nativeRunner = new NativeApiRunner({
      bus: this.bus,
      breaker: this.breaker,
      approvalGate: this.approvalGate,
      adapters: this.adapters,
      keyVault: this.keyVault,
      resolveApiKey: options.resolveApiKey,
      onBoardUpdated: () => {
        void this.notifyBoardChanged();
      },
      emitEvent: (ev) => {
        if (ev.type === 'telemetry.usage') {
          this.otlpCollector.recordUsageSample(ev);
        }
        this.publishEvent(ev);
      },
    });

    this.agyRunner = new AgyRunner({
      bus: this.bus,
      breaker: this.breaker,
      emitEvent: (ev) => {
        if (ev.type === 'telemetry.usage') {
          this.otlpCollector.recordUsageSample(ev);
        }
        this.publishEvent(ev);
      },
      ...options.agyOptions,
    });
  }

  async start(orphanDeps?: OrphanReaperDeps): Promise<void> {
    await this.bus.init();
    await reapOrphanedPtyProcesses(this.bus, orphanDeps);
    await this.otlpCollector.start();
    await this.hookServer.start();
    if (this.keyVault) {
      this.cachedLicenseEnvelope = await this.keyVault.getLicenseEnvelope().catch(() => null);
    }
    this.busMailUnsubscribe?.();
    this.busMailUnsubscribe = this.bus.onMailSent((mail, filename) => {
      if (this.autoSwarmEnabled && !this.shuttingDown) {
        void this.handleAutoSwarmMail(mail, filename).catch(() => undefined);
      }
    });
    this.ptyRunner.startWakeScheduler();
  }

  onEvent(listener: (event: AgentActivityEvent) => void): () => void {
    this.eventSubscribers.add(listener);
    return () => this.eventSubscribers.delete(listener);
  }

  onBoardChanged(listener: (board: BoardDocument) => void): () => void {
    this.boardSubscribers.add(listener);
    return () => this.boardSubscribers.delete(listener);
  }

  publishEvent(event: AgentActivityEvent): void {
    void this.bus.appendEvent(event).catch(() => undefined);
    for (const sub of this.eventSubscribers) {
      sub(event);
    }
  }

  async getLicenseStatus(): Promise<LicenseValidationResult> {
    const raw = this.keyVault
      ? await this.keyVault.getLicenseEnvelope().catch(() => this.cachedLicenseEnvelope)
      : this.cachedLicenseEnvelope;
    return verifyLicenseEnvelope(raw, this.verifyLicenseOptions);
  }

  async setLicenseEnvelope(rawEnvelope: string): Promise<LicenseValidationResult> {
    this.cachedLicenseEnvelope = rawEnvelope;
    if (this.keyVault) {
      await this.keyVault.setLicenseEnvelope(rawEnvelope);
    }
    return this.getLicenseStatus();
  }

  async clearLicenseEnvelope(): Promise<LicenseValidationResult> {
    this.cachedLicenseEnvelope = null;
    if (this.keyVault) {
      await this.keyVault.clearLicenseEnvelope();
    }
    return this.getLicenseStatus();
  }

  /** Hires an AI employee. The Apache-2.0 core has no local agent cap. */
  async hireAgent(input: HireAgentInput): Promise<AgentRosterEntry> {
    const role = findRoleTemplate(input.roleId);
    const entry: AgentRosterEntry = {
      agentId: input.agentId,
      displayName: input.displayName || role?.defaultPersona || input.agentId,
      roleId: input.roleId,
      executionMode: input.executionMode,
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      avatar: input.avatar,
      hiredAt: new Date().toISOString(),
    };

    return this.bus.registerAgent(entry);
  }

  /** Runs a Mode A task in an isolated per-task git worktree and marks completion cleanly. */
  async executeNativeTask(params: {
    agentId: string;
    taskId: string;
    providerId: ProviderId;
    model: string;
    systemPrompt: string;
    initialPrompt: string;
    baseBranch?: string;
    maxTurns?: number;
  }): Promise<{ run: NativeRunResult; finalize: WorktreeFinalizeResult }> {
    const { worktreePath, branchName } = await this.worktrees.ensureWorktree(
      params.agentId,
      params.taskId,
      params.baseBranch ?? 'HEAD',
    );
    const gitProbe = params.baseBranch ? null : await probeGitWorkspace(this.bus.projectRoot);
    const finalizeBaseBranch =
      params.baseBranch ?? (gitProbe?.defaultBranch && gitProbe.defaultBranch !== 'HEAD' ? gitProbe.defaultBranch : 'main');

    const board = await this.bus.loadBoard();
    const task = board.tasks.find((t) => t.id === params.taskId);
    if (task) {
      const updatedTask: BoardTask = {
        ...task,
        column: 'in_progress',
        assigneeId: params.agentId,
        worktreeBranch: branchName,
        worktreePath,
        updatedAt: new Date().toISOString(),
      };
      await this.bus.upsertTask(updatedTask);
      await this.notifyBoardChanged();
    }

    const controller = new AbortController();
    const abortKey = getAbortKey(params.agentId, params.taskId);
    this.agentAborts.set(abortKey, controller);

    try {
      const run = await this.nativeRunner.runTask(params.providerId, {
        agentId: params.agentId,
        taskId: params.taskId,
        worktreeRoot: worktreePath,
        model: params.model,
        systemPrompt: params.systemPrompt,
        initialPrompt: params.initialPrompt,
        maxTurns: params.maxTurns,
        signal: controller.signal,
      });

      const finalize = await this.worktrees.finalizeWorktree(
        params.agentId,
        params.taskId,
        finalizeBaseBranch,
      );

      if (finalize.worktreeRetained) {
        const latestBoard = await this.bus.loadBoard();
        const currentTask = latestBoard.tasks.find((t) => t.id === params.taskId);
        if (currentTask) {
          await this.bus.upsertTask({
            ...currentTask,
            worktreeRetained: true,
            updatedAt: new Date().toISOString(),
          });
        }
      }

      await this.notifyBoardChanged();

      return { run, finalize };
    } finally {
      if (this.agentAborts.get(abortKey) === controller) {
        this.agentAborts.delete(abortKey);
      }
    }
  }

  getRunningTaskIds(): string[] {
    return [...this.runningTasks.keys()];
  }

  isAutoSwarmEnabled(): boolean {
    return this.autoSwarmEnabled;
  }

  async setAutoSwarmEnabled(enabled: boolean): Promise<boolean> {
    this.autoSwarmEnabled = Boolean(enabled);
    if (this.autoSwarmEnabled && !this.shuttingDown) {
      await this.dispatchEligibleUnblockedTasks().catch(() => undefined);
    }
    return this.autoSwarmEnabled;
  }

  getAgentTelemetry(agentId: string): AgentTelemetrySnapshot {
    SafeEntityIdSchema.parse(agentId);
    return this.otlpCollector.getAgentSnapshot(agentId);
  }

  async notifyBoardChanged(): Promise<BoardDocument> {
    const board = await this.bus.loadBoard();
    for (const listener of this.boardSubscribers) {
      listener(board);
    }
    if ((this.autoSwarmEnabled || board.tasks.some((t) => Boolean(t.sprintId))) && !this.shuttingDown) {
      void this.dispatchEligibleUnblockedTasks(board).catch(() => undefined);
    }
    return board;
  }

  /**
   * Synchronously reserves `(taskId, targetAgentId)` before awaiting async git/bus I/O
   * so simultaneous board triggers or Auto-Swarm wakeups cannot double-dispatch a task.
   */
  async dispatchTask(input: DispatchTaskInput): Promise<DispatchTaskResult> {
    const taskId = SafeEntityIdSchema.parse(input.taskId);
    if (input.agentId !== undefined) {
      SafeEntityIdSchema.parse(input.agentId);
    }

    if (this.runningTasks.has(taskId) || this.pendingTaskDispatches.has(taskId)) {
      throw new BhaaratxaError({
        code: 'BW_TASK_ALREADY_ACTIVE',
        what: `Task "${taskId}" is already running or being dispatched.`,
        fix: 'Wait for the current worker to settle or stop the active task before re-dispatching.',
        recovery: { safeToRetry: false, sideEffects: 'none' },
      });
    }
    this.pendingTaskDispatches.add(taskId);
    let reservedAgentId: string | null = null;

    try {
      if (this.requireExecutionConsent) {
        const consented = await this.osConfig.isExecutionConsentAccepted();
        if (!consented) {
          throw new BhaaratxaError({
            code: 'BW_EXECUTION_CONSENT_REQUIRED',
            what: 'Execution safety consent has not been accepted yet.',
            fix: 'Run "bw consent accept" or pass "--accept-execution-consent" (or confirm Studio Readiness in Desktop).',
            docsAnchor: 'bw_execution_consent_required',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }
      }

      const gitProbe = await probeGitWorkspace(this.bus.projectRoot);
      if (!gitProbe.isGitRepo) {
        throw new BhaaratxaError({
          code: 'BW_NOT_GIT_REPO',
          what: 'Current workspace folder is not a Git repository.',
          fix: 'Run "bw init" / "git init" or click "Init Git" before dispatching tasks.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      if (!gitProbe.hasHeadCommit) {
        throw new BhaaratxaError({
          code: 'BW_NO_HEAD_COMMIT',
          what: 'Git repository has no baseline commit yet.',
          fix: 'Create an initial commit (or click "Init Git") so isolated branches can be created.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }

      const board = await this.bus.loadBoard();
      const task = board.tasks.find((t) => t.id === taskId);
      if (!task) {
        throw new Error(`Board task "${taskId}" not found.`);
      }

      const depCheck = areTaskDependenciesMet(task, board.tasks);
      if (!depCheck.met) {
        const targetLabel = task.sprintId ? 'review or done' : 'done';
        throw new Error(
          `Task "${taskId}" has unfinished dependencies until upstream tasks reach ${targetLabel}: ${depCheck.missingIds.join(', ')}`,
        );
      }

      const targetAgentId = input.agentId ?? task.assigneeId;
      if (!targetAgentId) {
        throw new Error(`Task "${taskId}" has no assigned employee. Assign an agent before running.`);
      }

      if (this.agentActiveTask.has(targetAgentId) || this.pendingAgentDispatches.has(targetAgentId)) {
        throw new BhaaratxaError({
          code: 'BW_AGENT_BUSY',
          what: `Agent "${targetAgentId}" is already executing task "${this.agentActiveTask.get(targetAgentId) ?? 'pending'}".`,
          fix: 'Assign another employee or wait until the active task finishes.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      this.pendingAgentDispatches.add(targetAgentId);
      reservedAgentId = targetAgentId;

      const roster = await this.bus.loadRoster();
      const agent = roster.agents.find((a) => a.agentId === targetAgentId);
      if (!agent) {
        throw new Error(`Assigned agent "${targetAgentId}" is not hired in this workspace.`);
      }

      if (agent.executionMode === 'demo_scripted') {
        throw new Error(`Agent "${agent.displayName}" is in demo_scripted mode. Hire a BYOK API or OpenCode CLI employee to run live tasks.`);
      }

      const sprintOpts = task.sprintId ? this.sprintRunOptions.get(task.sprintId) : undefined;
      const effectiveLocalOnly = Boolean(input.localOnly ?? sprintOpts?.localOnly);
      const effectiveDryRun = Boolean(input.dryRun ?? sprintOpts?.dryRun);
      const effectiveProvider: ProviderId = input.provider ?? (effectiveLocalOnly ? 'ollama' : agent.provider) ?? 'gemini';
      const runsNative = agent.executionMode === 'native_byok' || input.provider !== undefined || effectiveLocalOnly;

      if (effectiveLocalOnly) {
        if (!runsNative) {
          throw new BhaaratxaError({
            code: 'BW_LOCAL_ONLY_EGRESS_BLOCKED',
            what: `--local-only cannot launch external CLI runtime "${agent.executionMode}".`,
            fix: 'Run in Mode A with --provider ollama on loopback 127.0.0.1 / ::1.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }
        assertAllowedProviderEgress({ providerId: effectiveProvider, localOnly: true });
      }

      if (effectiveDryRun && !runsNative) {
        throw new BhaaratxaError({
          code: 'BW_DRY_RUN_NATIVE_ONLY',
          what: `--dry-run requires Mode A native tool execution; external CLI runtime "${agent.executionMode}" cannot be intercepted safely.`,
          fix: 'Specify a native BYOK provider (e.g. --provider airouter or --provider ollama) with --dry-run.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }

      if (runsNative) {
        if (effectiveProvider !== 'ollama') {
          const hasVaultKey = this.keyVault ? await this.keyVault.hasProviderKey(effectiveProvider) : false;
          const hasFallbackKey =
            !hasVaultKey && this.resolveApiKey ? Boolean(await this.resolveApiKey(effectiveProvider)) : false;
          if (!hasVaultKey && !hasFallbackKey && (this.keyVault || this.resolveApiKey)) {
            throw new BhaaratxaError({
              code: 'BW_MISSING_API_KEY',
              what: `No API key saved for provider "${effectiveProvider}".`,
              fix: `Open "API Keys & Settings" or set the environment variable for "${effectiveProvider}".`,
              recovery: { safeToRetry: true, sideEffects: 'none' },
            });
          }
        }
      }

      const repoBaseBranch = gitProbe.defaultBranch && gitProbe.defaultBranch !== 'HEAD' ? gitProbe.defaultBranch : 'HEAD';
      const sprintBranchCandidate = task.sprintId ? buildSprintBranchName(task.sprintId) : null;
      const sprintBranchExists = sprintBranchCandidate
        ? await this.worktrees.branchExists(sprintBranchCandidate).catch(() => false)
        : false;
      const baseBranch = sprintBranchExists && sprintBranchCandidate ? sprintBranchCandidate : repoBaseBranch;
      const parsedBranch = parseWorktreeBranch(task.worktreeBranch);
      const existingOwner =
        task.worktreeOwnerId ?? (parsedBranch?.kind === 'agent_task' ? parsedBranch.agentId : null);
      const reuseExistingWorktree = Boolean(existingOwner && task.worktreePath && fs.existsSync(task.worktreePath));
      const worktreeOwnerId = reuseExistingWorktree ? existingOwner! : targetAgentId;
      const { worktreePath, branchName } = reuseExistingWorktree
        ? { worktreePath: task.worktreePath!, branchName: task.worktreeBranch! }
        : await this.worktrees.ensureWorktree(targetAgentId, taskId, baseBranch);

      let followUpContext: string | undefined;
      if (input.promptOverride && task.worktreeBranch) {
        const prevDiff = await this.worktrees.readWorktreeDiff(worktreeOwnerId, taskId).catch(() => null);
        if (prevDiff && prevDiff.exists && (prevDiff.statusShort || prevDiff.diffText)) {
          followUpContext = [prevDiff.statusShort, prevDiff.diffText].filter(Boolean).join('\n\n');
        }
      }

      const startedTask: BoardTask = {
        ...task,
        column: 'in_progress',
        assigneeId: targetAgentId,
        worktreeBranch: branchName,
        worktreePath,
        worktreeOwnerId,
        updatedAt: new Date().toISOString(),
      };
      await this.bus.upsertTask(startedTask);

      this.runningTasks.set(taskId, targetAgentId);
      this.agentActiveTask.set(targetAgentId, taskId);
      this.taskBaseBranches.set(taskId, gitProbe.defaultBranch && gitProbe.defaultBranch !== 'HEAD' ? gitProbe.defaultBranch : 'main');
      await this.notifyBoardChanged();

      const sprintBudgetLedger = startedTask.sprintId ? this.sprintLedgers.get(startedTask.sprintId) : undefined;
      const maxTurns = startedTask.sprintId ? this.sprintMaxTurns.get(startedTask.sprintId) : undefined;
      const isLeadAgent = Boolean(findRoleTemplate(agent.roleId)?.isOrchestrator);

      if (runsNative) {
        const model = input.model?.trim() || agent.model || DEFAULT_MODEL_BY_PROVIDER[effectiveProvider];
        const { systemPrompt, initialPrompt } = buildRolePrompts(
          agent,
          startedTask,
          worktreePath,
          branchName,
          input.promptOverride,
          followUpContext,
        );

        const bgPromise = this.runDispatchedNativeTask({
          agent,
          taskId,
          sprintId: startedTask.sprintId,
          providerId: effectiveProvider,
          model,
          worktreeOwnerId,
          worktreePath,
          systemPrompt,
          initialPrompt,
          isLeadAgent,
          budgetLedger: sprintBudgetLedger,
          maxTurns,
          localOnly: effectiveLocalOnly,
          dryRun: effectiveDryRun,
          baseBranch: this.taskBaseBranches.get(taskId) ?? 'main',
        });
        this.activeRunPromises.add(bgPromise);
        void bgPromise.finally(() => {
          this.activeRunPromises.delete(bgPromise);
        });

        return {
          started: true,
          mode: 'native_byok',
          agentId: targetAgentId,
          taskId,
          worktreePath,
          branchName,
        };
      }

      if (agent.executionMode === 'agy_cli') {
        const { systemPrompt, initialPrompt } = buildRolePrompts(
          agent,
          startedTask,
          worktreePath,
          branchName,
          input.promptOverride,
          followUpContext,
        );
        const convKey = `${targetAgentId}:${taskId}`;
        const existingConv = this.agyConversations.get(convKey);
        const prompt = existingConv
          ? initialPrompt
          : `${systemPrompt}\n\n---\n\n${initialPrompt}`;

        const bgPromise = this.runDispatchedAgyTask({
          agent,
          taskId,
          worktreeOwnerId,
          worktreePath,
          prompt,
          model: input.model ?? agent.model,
          conversationId: existingConv,
          baseBranch: this.taskBaseBranches.get(taskId) ?? 'main',
        });
        this.activeRunPromises.add(bgPromise);
        void bgPromise.finally(() => {
          this.activeRunPromises.delete(bgPromise);
        });

        return {
          started: true,
          mode: 'agy_cli',
          agentId: targetAgentId,
          taskId,
          worktreePath,
          branchName,
        };
      }

      // Mode B: OpenCode CLI ConPTY session
      try {
        await this.bus.sendTaskMail({
          taskId,
          fromAgentId: 'founder',
          toAgentId: targetAgentId,
          speechAct: 'assign',
          subject: `Execute ${taskId}: ${startedTask.title}`,
          body: input.promptOverride || startedTask.description || `Work inside ${worktreePath} (${branchName}).`,
        });
        await this.ptyRunner.startSession({
          agentId: targetAgentId,
          taskId,
          worktreeRoot: worktreePath,
        });
        return {
          started: true,
          mode: 'opencode_pty',
          agentId: targetAgentId,
          taskId,
          worktreePath,
          branchName,
        };
      } catch (err) {
        this.runningTasks.delete(taskId);
        this.agentActiveTask.delete(targetAgentId);
        this.taskBaseBranches.delete(taskId);
        await this.bus.upsertTask({
          ...startedTask,
          column: task.column === 'in_progress' ? 'todo' : task.column,
          updatedAt: new Date().toISOString(),
        }).catch(() => undefined);
        await this.notifyBoardChanged().catch(() => undefined);
        const detail = scrubSecrets(err instanceof Error ? err.message : String(err));
        this.publishEvent({
          type: 'agent.lifecycle',
          ts: new Date().toISOString(),
          agentId: targetAgentId,
          mode: 'opencode_pty',
          state: 'error',
          detail,
        });
        throw err;
      }
    } finally {
      this.pendingTaskDispatches.delete(taskId);
      if (reservedAgentId) {
        this.pendingAgentDispatches.delete(reservedAgentId);
      }
    }
  }

  private async detectAvailableByokProvider(preferred?: ProviderId): Promise<ProviderId | null> {
    if (preferred) {
      if (preferred === 'ollama') return 'ollama';
      const hasVault = this.keyVault ? await this.keyVault.hasProviderKey(preferred).catch(() => false) : false;
      const hasEnv = !hasVault && this.resolveApiKey ? Boolean(await this.resolveApiKey(preferred)) : false;
      if (hasVault || hasEnv) return preferred;
      return null;
    }
    for (const p of ALL_BYOK_PROVIDERS) {
      const hasVault = this.keyVault ? await this.keyVault.hasProviderKey(p).catch(() => false) : false;
      const hasEnv = !hasVault && this.resolveApiKey ? Boolean(await this.resolveApiKey(p)) : false;
      if (hasVault || hasEnv) return p;
    }
    return null;
  }

  /** Hires clean engineering sprint roles ONLY without seeding dummy tasks. */
  private async provisionSprintRoster(preferredProvider?: ProviderId, preferredModel?: string): Promise<AgentRosterEntry[]> {
    const [initialRoster, agyBin, detectedByok] = await Promise.all([
      this.bus.loadRoster(),
      this.detectAgyBinaryFn().catch(() => null),
      this.detectAvailableByokProvider(preferredProvider),
    ]);

    const runnable = initialRoster.agents.filter((a) => a.executionMode !== 'demo_scripted');
    if (runnable.length > 0 && !preferredProvider) {
      return runnable;
    }

    const mode = detectedByok
      ? ('native_byok' as const)
      : agyBin
        ? ('agy_cli' as const)
        : null;
    if (!mode) {
      return runnable;
    }

    const sprintRoles = [
      { agentId: 'arjun-arch', roleId: 'engineering-lead', displayName: 'Arjun Mehta' },
      { agentId: 'kabir-api', roleId: 'backend-systems-engineer', displayName: 'Kabir Sharma' },
      { agentId: 'ananya-qa', roleId: 'qa-test-automation-engineer', displayName: 'Ananya Iyer' },
    ];

    const out: AgentRosterEntry[] = [...runnable];
    for (const tpl of sprintRoles) {
      const existing = initialRoster.agents.find((a) => a.agentId === tpl.agentId);
      if (existing) {
        if (!out.some((a) => a.agentId === existing.agentId) && existing.executionMode !== 'demo_scripted') {
          out.push(existing);
        }
        continue;
      }
      const roleMeta = findRoleTemplate(tpl.roleId) ?? BHAARATXA_ROLE_TEMPLATES[0]!;
      const created = await this.hireAgent({
        agentId: tpl.agentId,
        displayName: tpl.displayName,
        roleId: tpl.roleId,
        executionMode: mode,
        ...(mode === 'native_byok' && detectedByok
          ? {
              provider: detectedByok,
              model: preferredModel?.trim() || DEFAULT_MODEL_BY_PROVIDER[detectedByok],
            }
          : {}),
        avatar: roleMeta.defaultAvatar,
      });
      out.push(created);
    }
    return out;
  }

  /**
   * Validates Git, consent, budget, and BYOK/CLI readiness ATOMICALLY before mutating
   * any board or roster state, then bootstraps an isolated sprint (`bw/sprint/<sprintId>`).
   */
  async dispatchSprintGoal(rawOrInput: string | DispatchSprintGoalInput): Promise<SprintGoalResult> {
    const rawObj: DispatchSprintGoalInput =
      typeof rawOrInput === 'string' ? { goal: rawOrInput } : rawOrInput;
    const parsed = DispatchSprintGoalInputSchema.parse(rawObj);

    if (parsed.maxUsd !== undefined && parsed.maxUsd <= 0 && !parsed.noBudget) {
      throw new BhaaratxaError({
        code: 'BW_INVALID_BUDGET',
        what: '--max-usd must be greater than 0 unless --no-budget is explicitly supplied.',
        fix: 'Specify a positive --max-usd value (default $5.00) or pass --no-budget.',
        recovery: { safeToRetry: true, sideEffects: 'none' },
      });
    }

    if (this.requireExecutionConsent) {
      const consented = await this.osConfig.isExecutionConsentAccepted();
      if (!consented) {
        throw new BhaaratxaError({
          code: 'BW_EXECUTION_CONSENT_REQUIRED',
          what: 'Execution safety consent must be accepted before launching a sprint.',
          fix: 'Run "bw consent accept" or pass "--accept-execution-consent" (or confirm Studio Readiness in Desktop).',
          docsAnchor: 'bw_execution_consent_required',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
    }

    const gitProbe = await probeGitWorkspace(this.bus.projectRoot);
    if (!gitProbe.isGitRepo || !gitProbe.hasHeadCommit) {
      throw new BhaaratxaError({
        code: !gitProbe.isGitRepo ? 'BW_NOT_GIT_REPO' : 'BW_NO_HEAD_COMMIT',
        what: 'Workspace is not an initialized Git repository with a baseline commit.',
        fix: 'Run "bw init" / "git init" + initial commit before starting a sprint.',
        recovery: { safeToRetry: true, sideEffects: 'none' },
      });
    }

    const effectiveLocalOnly = Boolean(parsed.localOnly);
    const effectiveDryRun = Boolean(parsed.dryRun);
    const effectiveSprintProvider = effectiveLocalOnly ? (parsed.provider ?? 'ollama') : parsed.provider;
    if (effectiveLocalOnly) {
      assertAllowedProviderEgress({ providerId: effectiveSprintProvider ?? 'ollama', localOnly: true });
    }

    const existingRoster = await this.bus.loadRoster();
    const existingRunnable = existingRoster.agents.filter((a) => a.executionMode !== 'demo_scripted');
    const detectedByok = await this.detectAvailableByokProvider(effectiveSprintProvider);
    const agyAvailable = existingRunnable.some((a) => a.executionMode === 'agy_cli' || a.executionMode === 'opencode_pty')
      ? true
      : Boolean(await this.detectAgyBinaryFn().catch(() => null));

    if (
      (effectiveSprintProvider && !detectedByok) ||
      (!effectiveLocalOnly && existingRunnable.length === 0 && !detectedByok && !agyAvailable)
    ) {
      throw new BhaaratxaError({
        code: 'BW_NO_PROVIDER_OR_RUNTIME',
        what: effectiveSprintProvider
          ? `No API key or credentials found for provider "${effectiveSprintProvider}".`
          : 'No AI provider key (AiRouter/Gemini/OpenAI/Anthropic/OpenRouter/Groq) or CLI runtime is configured.',
        fix: 'Open "API Keys & Settings" to configure a BYOK key or set AIROUTER_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY.',
        docsAnchor: 'bw_no_provider_or_runtime',
        recovery: { safeToRetry: true, sideEffects: 'none' },
      });
    }

    if (effectiveDryRun && !detectedByok) {
      throw new BhaaratxaError({
        code: 'BW_DRY_RUN_NATIVE_ONLY',
        what: '--dry-run sprint mode requires a Mode A native BYOK/Ollama provider.',
        fix: 'Configure a BYOK key or pass --provider ollama alongside --dry-run.',
        recovery: { safeToRetry: true, sideEffects: 'none' },
      });
    }

    const runnable = await this.provisionSprintRoster(effectiveSprintProvider, parsed.model);
    if (runnable.length === 0) {
      throw new BhaaratxaError({
        code: 'BW_NO_PROVIDER_OR_RUNTIME',
        what: 'Unable to provision any runnable sprint agent.',
        fix: 'Configure a BYOK key or local Ollama/CLI agent and retry.',
        recovery: { safeToRetry: true, sideEffects: 'none' },
      });
    }

    const leadAgent =
      runnable.find((a) => findRoleTemplate(a.roleId)?.isOrchestrator) ??
      runnable[0]!;
    const peerReviewer = runnable.find((a) => a.agentId !== leadAgent.agentId) ?? null;

    const sprintId = `sp_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 6)}`;
    const maxUsd = parsed.noBudget ? null : (parsed.maxUsd ?? 5.0);
    const maxConcurrent = parsed.maxConcurrentAgents ?? 3;
    const osCfg = await this.osConfig.load();

    const ledger = new SprintBudgetLedger({
      sprintId,
      maxUsd,
      maxTokens: parsed.maxTokens ?? null,
      pricingOverrides: osCfg.pricingOverrides,
      onBreach: (reason) => {
        void this.cancelSprint(sprintId, reason);
      },
    });
    this.sprintLedgers.set(sprintId, ledger);
    this.sprintMaxConcurrent.set(sprintId, maxConcurrent);
    if (parsed.maxTurns !== undefined) {
      this.sprintMaxTurns.set(sprintId, parsed.maxTurns);
    }
    if (effectiveLocalOnly || effectiveDryRun) {
      this.sprintRunOptions.set(sprintId, { localOnly: effectiveLocalOnly, dryRun: effectiveDryRun });
    }

    await this.setAutoSwarmEnabled(true);
    const rootTask = await this.bus.createTaskLocked({
      title: `Sprint: ${parsed.goal.slice(0, 72)}`,
      description: parsed.goal,
      column: 'todo',
      priority: 'P0',
      assigneeId: leadAgent.agentId,
      reviewerId: peerReviewer?.agentId ?? null,
      dependsOn: [],
      sprintId,
    }, `Initialize sprint ${sprintId}`);
    this.pendingSprintRoots.add(rootTask.id);

    const teamSummary = runnable
      .map((a) => `- ${a.agentId} (${a.displayName}, role=${a.roleId}, mode=${a.executionMode})`)
      .join('\n');

    const orchestrationPrompt = [
      `AUTONOMOUS SPRINT GOAL (${rootTask.id} / ${sprintId}):\n${parsed.goal}`,
      `Available Team Roster:\n${teamSummary}`,
      [
        'Execution Protocol:',
        '1. Inspect the repository layout cleanly first (list_dir, read_file, git_status).',
        runnable.length > 1
          ? '2. For multi-part features, call create_task for independent specialist subtasks (leave dependsOn empty when subtasks modify separate files cleanly so they run in parallel; reserve dependsOn strictly for sequential blockers) and immediately wake each assignee via send_task_mail(speechAct="assign").'
          : '2. Implement the requested goal directly inside your isolated worktree cleanly.',
        '3. Verify edits with single read/test commands (e.g. npm test, npm run typecheck, vitest run, pytest) and update memory with architectural decisions.',
        '4. Leave all verified branches clean in Review for operator Merge approval.',
      ].join('\n'),
    ].join('\n\n');

    let dispatched: DispatchTaskResult;
    try {
      dispatched = await this.dispatchTask({
        taskId: rootTask.id,
        agentId: leadAgent.agentId,
        ...(effectiveSprintProvider ? { provider: effectiveSprintProvider } : {}),
        ...(parsed.model ? { model: parsed.model } : {}),
        ...(effectiveLocalOnly ? { localOnly: true } : {}),
        ...(effectiveDryRun ? { dryRun: true } : {}),
        promptOverride: orchestrationPrompt,
      });
    } finally {
      this.pendingSprintRoots.delete(rootTask.id);
    }

    return {
      sprintId,
      rootTaskId: rootTask.id,
      leadAgentId: leadAgent.agentId,
      spawnedTaskIds: [rootTask.id],
      status: 'dispatched',
      summary: `Dispatched sprint ${sprintId} root task ${rootTask.id} to ${leadAgent.displayName}.`,
      dispatched,
    };
  }

  /** Stops all active workers in a sprint (used by Cancel button and budget hard-cap). */
  async cancelSprint(sprintId: string, reason = 'Sprint cancelled'): Promise<number> {
    const safeSprintId = SafeEntityIdSchema.parse(sprintId);
    const board = await this.bus.loadBoard().catch(() => null);
    if (!board) return 0;

    let cancelled = 0;
    const sprintTasks = board.tasks.filter((t) => t.sprintId === safeSprintId);
    for (const task of sprintTasks) {
      const runningAgent = this.runningTasks.get(task.id);
      if (runningAgent) {
        cancelled += 1;
        await this.stopAgent(runningAgent, reason).catch(() => undefined);
      }
    }
    this.publishEvent({
      type: 'agent.lifecycle',
      ts: new Date().toISOString(),
      agentId: 'system-bus',
      mode: 'native_byok',
      state: 'stopped',
      detail: `${safeSprintId}: ${reason}`,
    });
    return cancelled;
  }

  async getSprintDiff(sprintId: string): Promise<WorktreeDiffSummary> {
    const safeSprintId = SafeEntityIdSchema.parse(sprintId);
    const diff = await this.worktrees.readSprintDiff(safeSprintId);
    return { taskId: safeSprintId, ...diff };
  }

  /** Merges `bw/sprint/<sprintId>` into base branch cleanly and marks settled sprint review tasks `done`. */
  async mergeSprint(sprintId: string, targetBranch?: string): Promise<WorktreeMergeResult> {
    const safeSprintId = SafeEntityIdSchema.parse(sprintId);
    const board = await this.bus.loadBoard();
    const active = board.tasks.find((t) => t.sprintId === safeSprintId && this.runningTasks.has(t.id));
    if (active) {
      throw new Error(`Stop active sprint task "${active.id}" before merging ${buildSprintBranchName(safeSprintId)}.`);
    }

    const res = await this.worktrees.mergeSprintToBase(safeSprintId, targetBranch);
    if (res.merged) {
      const now = new Date().toISOString();
      await this.bus.withBoardLock(async () => {
        const latest = await this.bus.loadBoard();
        const nextTasks = latest.tasks.map((t) =>
          t.sprintId === safeSprintId && (t.column === 'review' || t.column === 'in_progress')
            ? { ...t, column: 'done' as const, worktreeRetained: false, updatedAt: now }
            : t,
        );
        await this.bus.saveBoardLocked({ ...latest, tasks: nextTasks }, `Merge sprint ${safeSprintId}`);
      });
      for (const t of board.tasks) {
        if (t.sprintId === safeSprintId && t.worktreeBranch) {
          const owner = resolveTaskWorktreeAgentId(t, this.runningTasks);
          if (owner) {
            await this.worktrees.discardWorktree(owner, t.id).catch(() => undefined);
          }
        }
      }
      await this.notifyBoardChanged();
    }
    return res;
  }

  async discardSprint(sprintId: string): Promise<WorktreeDiscardResult> {
    const safeSprintId = SafeEntityIdSchema.parse(sprintId);
    await this.cancelSprint(safeSprintId, 'Sprint discarded');
    const board = await this.bus.loadBoard();
    for (const t of board.tasks) {
      if (t.sprintId === safeSprintId && t.worktreeBranch) {
        const owner = resolveTaskWorktreeAgentId(t, this.runningTasks);
        if (owner) {
          await this.worktrees.discardWorktree(owner, t.id).catch(() => undefined);
        }
      }
    }
    const res = await this.worktrees.discardSprint(safeSprintId);
    await this.bus.withBoardLock(async () => {
      const latest = await this.bus.loadBoard();
      const nextTasks = latest.tasks.map((t) => {
        if (t.sprintId !== safeSprintId) return t;
        const cleaned = { ...t, worktreeRetained: false, updatedAt: new Date().toISOString() };
        delete cleaned.worktreeBranch;
        delete cleaned.worktreePath;
        return cleaned;
      });
      await this.bus.saveBoardLocked({ ...latest, tasks: nextTasks }, `Discard sprint ${safeSprintId}`);
    });
    await this.notifyBoardChanged();
    return res;
  }

  /**
   * Tests provider connectivity via zero-token `/models` or auth probes FIRST (10s timeout)
   * with secret scrubbing and mandatory error codes, falling back to minimal ping only if needed.
   */
  async testProviderConnection(
    providerOrInput: ProviderId | TestProviderConnectionInput,
    modelOverride?: string,
  ): Promise<ProviderConnectionTestResult> {
    const input =
      typeof providerOrInput === 'string'
        ? TestProviderConnectionInputSchema.parse({ provider: providerOrInput, model: modelOverride })
        : TestProviderConnectionInputSchema.parse(providerOrInput);

    const providerId = input.provider;
    const model = input.model?.trim() || DEFAULT_MODEL_BY_PROVIDER[providerId];
    const apiKey =
      input.apiKey?.trim() ||
      (this.keyVault ? await this.keyVault.getDecryptedProviderKey(providerId) : null) ||
      (this.resolveApiKey ? await this.resolveApiKey(providerId) : null);

    if (providerId !== 'ollama' && (!apiKey || apiKey.trim().length === 0)) {
      return {
        ok: false,
        provider: providerId,
        model,
        latencyMs: 0,
        code: 'BW_MISSING_API_KEY',
        detail: `No API key saved in KeyVault or environment for "${providerId}".`,
      };
    }

    const startedAt = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    try {
      const probeResult = await this.runZeroTokenProviderProbe(providerId, apiKey, input.customEndpoint, ctrl.signal);
      if (probeResult !== null) {
        return {
          ...probeResult,
          model,
          latencyMs: Math.max(1, Date.now() - startedAt),
        };
      }

      const adapter = this.adapters.get(providerId);
      if (!adapter) {
        return {
          ok: false,
          provider: providerId,
          model,
          latencyMs: 0,
          code: 'BW_UNKNOWN_PROVIDER',
          detail: `No adapter registered for "${providerId}".`,
        };
      }

      let replyText = '';
      for await (const chunk of adapter.streamTurn(
        {
          model,
          systemPrompt: 'Reply with OK.',
          messages: [{ role: 'user', content: 'ping' }],
          tools: [],
          maxTokens: 16,
          temperature: 0,
        },
        apiKey,
        ctrl.signal,
      )) {
        if (chunk.textDelta) {
          replyText += chunk.textDelta;
          break;
        }
      }
      return {
        ok: true,
        provider: providerId,
        model,
        latencyMs: Math.max(1, Date.now() - startedAt),
        detail: replyText.trim() ? `Connected (${model})` : `Connected cleanly (${model})`,
      };
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
      const isTimeout = err instanceof Error && (err.name === 'AbortError' || /timed out|abort/i.test(msg));
      const isAuth = /401|403|unauthorized|invalid.*key/i.test(msg);
      const isRate = /429|rate limit/i.test(msg);
      return {
        ok: false,
        provider: providerId,
        model,
        latencyMs: Math.max(1, Date.now() - startedAt),
        code: isTimeout ? 'BW_TIMEOUT' : isAuth ? 'BW_AUTH_FAILED' : isRate ? 'BW_RATE_LIMITED' : 'BW_PROVIDER_ERROR',
        detail: msg.slice(0, 240),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async runZeroTokenProviderProbe(
    providerId: ProviderId,
    apiKey: string | null,
    customEndpoint: string | undefined,
    signal: AbortSignal,
  ): Promise<{ ok: boolean; provider: ProviderId; detail: string; code?: string } | null> {
    if (providerId === 'ollama') {
      const base = resolveOllamaEndpoint(customEndpoint).replace(/\/api\/chat$/, '/api/tags');
      const safeUrl = assertSafeOllamaEndpoint(base, Boolean(customEndpoint));
      const res = await this.fetchFn(safeUrl, { method: 'GET', signal });
      if (!res.ok) {
        const body = scrubSecrets(await res.text().catch(() => ''));
        return {
          ok: false,
          provider: 'ollama',
          code: `BW_HTTP_${res.status}`,
          detail: `Ollama probe HTTP ${res.status}: ${body.slice(0, 180)}`,
        };
      }
      return { ok: true, provider: 'ollama', detail: 'Connected to local Ollama /api/tags' };
    }

    const headers: Record<string, string> = {};
    let probeUrl: URL;
    if (providerId === 'gemini') {
      probeUrl = assertAllowedCloudEndpoint(
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
        new Set(['generativelanguage.googleapis.com']),
      );
      headers['x-goog-api-key'] = apiKey!;
    } else if (providerId === 'anthropic') {
      probeUrl = assertAllowedCloudEndpoint(
        'https://api.anthropic.com/v1/models',
        new Set(['api.anthropic.com']),
      );
      headers['x-api-key'] = apiKey!;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      const modelUrlMap: Record<'openai' | 'openrouter' | 'groq' | 'airouter', { url: string; host: string }> = {
        openai: { url: 'https://api.openai.com/v1/models', host: 'api.openai.com' },
        openrouter: { url: 'https://openrouter.ai/api/v1/models', host: 'openrouter.ai' },
        groq: { url: 'https://api.groq.com/openai/v1/models', host: 'api.groq.com' },
        airouter: { url: 'https://api.airouter.in/v1/models', host: 'api.airouter.in' },
      };
      const entry = modelUrlMap[providerId];
      probeUrl = assertAllowedCloudEndpoint(entry.url, new Set([entry.host]));
      headers.Authorization = `Bearer ${apiKey!}`;
    }

    try {
      const res = await this.fetchFn(probeUrl, { method: 'GET', headers, signal });
      if (res.ok) {
        return { ok: true, provider: providerId, detail: `Verified auth (${providerId} /models)` };
      }
      if (res.status === 401 || res.status === 403) {
        const body = scrubSecrets(await res.text().catch(() => ''));
        return {
          ok: false,
          provider: providerId,
          code: 'BW_AUTH_FAILED',
          detail: scrubSecrets(`${providerId} HTTP ${res.status}: ${body.slice(0, 180)}`),
        };
      }
      if (res.status === 429) {
        return { ok: false, provider: providerId, code: 'BW_RATE_LIMITED', detail: `${providerId} rate-limited (HTTP 429)` };
      }
      if (res.status === 404 || res.status === 405) {
        return null;
      }
      const errText = scrubSecrets(await res.text().catch(() => ''));
      return {
        ok: false,
        provider: providerId,
        code: `BW_HTTP_${res.status}`,
        detail: `${providerId} HTTP ${res.status}: ${errText.slice(0, 180)}`,
      };
    } catch {
      return null;
    }
  }

  /** Exports strictly allowlisted, redacted workspace diagnostics to `outputPath` (no keys/prompts/env). */
  async exportDiagnosticBundle(options?: { outputPath?: string }): Promise<DiagnosticBundleResult> {
    const emptyKeys: ConfiguredSecretSummary[] = [];
    const [preflight, board, roster, configuredKeys, license, osState] = await Promise.all([
      runSystemPreflight({ safeStorageAvailable: false, startupError: null }),
      this.bus.loadBoard(),
      this.bus.loadRoster(),
      this.keyVault ? this.keyVault.listConfigured().catch(() => emptyKeys) : Promise.resolve(emptyKeys),
      this.getLicenseStatus(),
      this.getOsConfigState(),
    ]);

    let recentEvents: string[] = [];
    let redactedCount = 0;
    const eventsPath = path.join(this.bus.busRoot, 'events.jsonl');
    if (fs.existsSync(eventsPath)) {
      const raw = await fs.promises.readFile(eventsPath, 'utf8').catch(() => '');
      const lines = raw.split(/\r?\n/).filter(Boolean).slice(-40);
      recentEvents = lines.map((line) => {
        const clean = scrubSecrets(line);
        if (clean !== line) redactedCount += 1;
        return clean;
      });
    }

    const bundle = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      platform: `${os.platform()} ${os.release()} (${os.arch()})`,
      nodeVersion: process.version,
      preflight,
      license: { valid: license.valid, tier: license.tier, reason: license.reason ?? 'none' },
      osConfig: {
        executionConsentAccepted: osState.executionConsentAccepted,
        allowPrerelease: osState.allowPrerelease,
        trustedRepoCount: osState.trustedRepoPaths.length,
      },
      configuredProviders: configuredKeys.map((k) => ({
        provider: k.provider,
        maskedLast4: k.maskedLast4,
        isEncrypted: k.isEncrypted,
      })),
      rosterSummary: roster.agents.map((a) => ({
        agentId: a.agentId,
        roleId: a.roleId,
        executionMode: a.executionMode,
        provider: a.provider ?? null,
      })),
      boardSummary: {
        revision: board.revision,
        taskCount: board.tasks.length,
        tasks: board.tasks.map((t) => ({
          id: t.id,
          column: t.column,
          priority: t.priority,
          sprintId: t.sprintId ?? null,
          dependsOn: t.dependsOn,
        })),
      },
      recentEvents,
    };

    const payload = `${JSON.stringify(bundle, null, 2)}\n`;
    const targetPath =
      options?.outputPath ??
      path.join(this.osConfig.configDir, `diagnostics-${Date.now()}.json`);
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
    await writeAtomic(targetPath, payload);
    return {
      cancelled: false,
      filePath: targetPath,
      exportedAt: bundle.exportedAt,
      bytes: Buffer.byteLength(payload, 'utf8'),
      redactedCount,
    };
  }

  async getOsConfigState(): Promise<OsConfigState> {
    const doc = await this.osConfig.load();
    const trustedRepoPaths = Object.values(doc.trustedRepos)
      .filter((r) => r.allowRepoTests)
      .map((r) => r.canonicalPath);
    const repoKey = canonicalizeRepoPath(this.bus.projectRoot);
    return {
      executionConsentAccepted:
        process.env.BHAARATXA_ACCEPT_EXECUTION_CONSENT === '1' || doc.executionConsentAccepted,
      executionConsentAcceptedAt: doc.executionConsentAcceptedAt,
      skippedUpdateVersion: doc.skippedUpdateVersion,
      allowPrerelease: doc.allowPrerelease,
      trustedRepoPaths: trustedRepoPaths.includes(repoKey) ? trustedRepoPaths : trustedRepoPaths,
      safeCommands: doc.safeCommands,
      configPath: this.osConfig.configPath,
    };
  }

  private releaseActiveRunSlots(agentId: string, taskId: string): void {
    const key = getAbortKey(agentId, taskId);
    this.agentAborts.delete(key);
    this.runningTasks.delete(taskId);
    if (this.agentActiveTask.get(agentId) === taskId) {
      this.agentActiveTask.delete(agentId);
    }
    this.taskBaseBranches.delete(taskId);
  }

  private async finalizeAndSettleWorkerTask(params: {
    taskId: string;
    worktreeOwnerId: string;
    baseBranch: string;
    completed: boolean;
    haltedByBreaker: boolean;
    dryRun?: boolean;
  }): Promise<void> {
    const finalize = await this.worktrees
      .finalizeWorktree(params.worktreeOwnerId, params.taskId, params.baseBranch)
      .catch(() => null);

    if (this.shuttingDown) {
      return;
    }

    const board = await this.bus.loadBoard();
    const cur = board.tasks.find((t) => t.id === params.taskId);
    if (!cur || cur.column !== 'in_progress') {
      return;
    }

    let nextColumn: BoardTask['column'] = params.completed && !params.haltedByBreaker ? 'review' : 'blocked';
    let nextDescription = cur.description;

    if (nextColumn === 'review' && cur.sprintId && cur.worktreeBranch && !params.dryRun) {
      const sprintMerge = await this.worktrees
        .mergeSubtaskIntoSprint(params.worktreeOwnerId, params.taskId, cur.sprintId, params.baseBranch)
        .catch((err) => ({
          merged: false,
          sprintBranch: buildSprintBranchName(cur.sprintId!),
          sprintWorktreePath: '',
          subtaskBranch: cur.worktreeBranch!,
          autoCommitted: false,
          conflict: false,
          conflictFiles: [] as string[],
          reason: err instanceof Error ? err.message : String(err),
        }));

      if (!sprintMerge.merged) {
        nextColumn = 'blocked';
        const conflictNote = sprintMerge.conflictFiles.length > 0
          ? `Sprint merge conflict on ${sprintMerge.conflictFiles.join(', ')}`
          : sprintMerge.reason ?? 'Sprint integration merge failed';
        nextDescription = `${cur.description}\n\n[sprint-integration] ${conflictNote}`;
      }
    }

    await this.bus.upsertTask({
      ...cur,
      column: nextColumn,
      description: nextDescription,
      worktreeRetained: finalize?.worktreeRetained || cur.worktreeRetained,
      updatedAt: new Date().toISOString(),
    });
    await this.notifyBoardChanged();
  }

  private async runDispatchedNativeTask(params: {
    agent: AgentRosterEntry;
    taskId: string;
    sprintId?: string;
    providerId: ProviderId;
    model: string;
    worktreeOwnerId: string;
    worktreePath: string;
    systemPrompt: string;
    initialPrompt: string;
    isLeadAgent?: boolean;
    budgetLedger?: SprintBudgetLedger;
    maxTurns?: number;
    localOnly?: boolean;
    dryRun?: boolean;
    baseBranch: string;
  }): Promise<void> {
    const controller = new AbortController();
    this.agentAborts.set(getAbortKey(params.agent.agentId, params.taskId), controller);

    try {
      const run = await this.nativeRunner.runTask(params.providerId, {
        agentId: params.agent.agentId,
        taskId: params.taskId,
        sprintId: params.sprintId,
        worktreeRoot: params.worktreePath,
        model: params.model,
        systemPrompt: params.systemPrompt,
        initialPrompt: params.initialPrompt,
        isLeadAgent: params.isLeadAgent,
        budgetLedger: params.budgetLedger,
        maxTurns: params.maxTurns,
        localOnly: params.localOnly,
        dryRun: params.dryRun,
        signal: controller.signal,
      });

      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      await this.finalizeAndSettleWorkerTask({
        taskId: params.taskId,
        worktreeOwnerId: params.worktreeOwnerId,
        baseBranch: params.baseBranch,
        completed: run.completed,
        haltedByBreaker: run.haltedByBreaker,
        dryRun: params.dryRun,
      });
    } catch (err) {
      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      const detail = scrubSecrets(err instanceof Error ? err.message : String(err));
      this.publishEvent({
        type: 'agent.lifecycle',
        ts: new Date().toISOString(),
        agentId: params.agent.agentId,
        mode: 'native_byok',
        state: 'error',
        detail,
      });
      await this.finalizeAndSettleWorkerTask({
        taskId: params.taskId,
        worktreeOwnerId: params.worktreeOwnerId,
        baseBranch: params.baseBranch,
        completed: false,
        haltedByBreaker: true,
      }).catch(() => undefined);
    } finally {
      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      if (this.autoSwarmEnabled && !this.shuttingDown) {
        void this.drainDeferredSwarmMails().catch(() => undefined);
      }
    }
  }

  private async runDispatchedAgyTask(params: {
    agent: AgentRosterEntry;
    taskId: string;
    worktreeOwnerId: string;
    worktreePath: string;
    prompt: string;
    model?: string;
    conversationId?: string;
    baseBranch: string;
  }): Promise<void> {
    const controller = new AbortController();
    this.agentAborts.set(getAbortKey(params.agent.agentId, params.taskId), controller);

    try {
      const run = await this.agyRunner.runTask({
        agentId: params.agent.agentId,
        taskId: params.taskId,
        worktreeRoot: params.worktreePath,
        prompt: params.prompt,
        model: params.model,
        conversationId: params.conversationId,
        signal: controller.signal,
      });

      if (run.conversationId) {
        this.agyConversations.set(`${params.agent.agentId}:${params.taskId}`, run.conversationId);
      }

      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      await this.finalizeAndSettleWorkerTask({
        taskId: params.taskId,
        worktreeOwnerId: params.worktreeOwnerId,
        baseBranch: params.baseBranch,
        completed: run.completed,
        haltedByBreaker: run.haltedByBreaker,
      });
    } catch (err) {
      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      const detail = scrubSecrets(err instanceof Error ? err.message : String(err));
      this.publishEvent({
        type: 'agent.lifecycle',
        ts: new Date().toISOString(),
        agentId: params.agent.agentId,
        mode: 'agy_cli',
        state: 'error',
        detail,
      });
      await this.finalizeAndSettleWorkerTask({
        taskId: params.taskId,
        worktreeOwnerId: params.worktreeOwnerId,
        baseBranch: params.baseBranch,
        completed: false,
        haltedByBreaker: true,
      }).catch(() => undefined);
    } finally {
      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      if (this.autoSwarmEnabled && !this.shuttingDown) {
        void this.drainDeferredSwarmMails().catch(() => undefined);
      }
    }
  }

  private async handlePtySessionExited(info: OpenCodeSessionExitInfo): Promise<void> {
    const taskId = info.taskId;
    if (taskId) {
      this.runningTasks.delete(taskId);
    }
    if (this.agentActiveTask.get(info.agentId) === taskId) {
      this.agentActiveTask.delete(info.agentId);
    }
    if (!taskId || this.shuttingDown) {
      return;
    }

    const baseBranch = this.taskBaseBranches.get(taskId) ?? 'main';
    this.taskBaseBranches.delete(taskId);
    const board = await this.bus.loadBoard().catch(() => null);
    const cur = board?.tasks.find((t) => t.id === taskId);
    const worktreeOwnerId = cur ? (resolveTaskWorktreeAgentId(cur, this.runningTasks) ?? info.agentId) : info.agentId;

    await this.finalizeAndSettleWorkerTask({
      taskId,
      worktreeOwnerId,
      baseBranch,
      completed: info.exitCode === 0,
      haltedByBreaker: info.exitCode !== 0,
    }).catch(() => undefined);

    if (this.autoSwarmEnabled && !this.shuttingDown) {
      void this.drainDeferredSwarmMails().catch(() => undefined);
    }
  }

  async getWorktreeDiff(taskId: string): Promise<WorktreeDiffSummary> {
    const safeTaskId = SafeEntityIdSchema.parse(taskId);
    const board = await this.bus.loadBoard();
    const task = board.tasks.find((t) => t.id === safeTaskId);
    if (!task) {
      throw new Error(`Board task "${safeTaskId}" not found.`);
    }
    const agentId = resolveTaskWorktreeAgentId(task, this.runningTasks);
    if (!agentId) {
      return {
        taskId: safeTaskId,
        exists: false,
        branchName: task.worktreeBranch ?? 'unassigned',
        worktreePath: task.worktreePath ?? '',
        statusShort: '',
        diffText: '',
        truncated: false,
      };
    }
    const diff = await this.worktrees.readWorktreeDiff(agentId, safeTaskId);
    return { taskId: safeTaskId, ...diff };
  }

  /** Commits pending worktree changes if any, merges into target branch (`--no-ff`), and marks task done on clean merge. */
  async mergeWorktree(taskId: string, targetBranch?: string): Promise<WorktreeMergeResult> {
    const safeTaskId = SafeEntityIdSchema.parse(taskId);
    if (this.runningTasks.has(safeTaskId)) {
      throw new Error(`Stop running task "${safeTaskId}" before merging its branch.`);
    }
    const board = await this.bus.loadBoard();
    const task = board.tasks.find((t) => t.id === safeTaskId);
    if (!task) {
      throw new Error(`Board task "${safeTaskId}" not found.`);
    }
    const agentId = resolveTaskWorktreeAgentId(task, this.runningTasks);
    if (!agentId) {
      throw new Error(`Task "${safeTaskId}" has no worktree agent associated with it.`);
    }

    const res = await this.worktrees.mergeWorktreeToBase(agentId, safeTaskId, targetBranch);
    if (res.merged) {
      await this.bus.upsertTask({
        ...task,
        column: 'done',
        worktreeRetained: false,
        updatedAt: new Date().toISOString(),
      });
      await this.notifyBoardChanged();
    }
    return res;
  }

  /** Forcefully discards a task's isolated Git worktree and branch without modifying base HEAD. */
  async discardWorktree(taskId: string): Promise<WorktreeDiscardResult> {
    const safeTaskId = SafeEntityIdSchema.parse(taskId);
    if (this.runningTasks.has(safeTaskId)) {
      throw new Error(`Stop running task "${safeTaskId}" before discarding its worktree.`);
    }
    const board = await this.bus.loadBoard();
    const task = board.tasks.find((t) => t.id === safeTaskId);
    if (!task) {
      throw new Error(`Board task "${safeTaskId}" not found.`);
    }
    const agentId = resolveTaskWorktreeAgentId(task, this.runningTasks);
    if (!agentId) {
      throw new Error(`Task "${safeTaskId}" has no worktree agent associated with it.`);
    }

    const res = await this.worktrees.discardWorktree(agentId, safeTaskId);
    const cleanedTask: BoardTask = {
      ...task,
      column: task.column === 'in_progress' ? 'todo' : task.column,
      worktreeRetained: false,
      updatedAt: new Date().toISOString(),
    };
    delete cleanedTask.worktreeBranch;
    delete cleanedTask.worktreePath;
    await this.bus.upsertTask(cleanedTask);
    await this.notifyBoardChanged();
    return res;
  }

  /** Stops any active agent run and unregisters the employee from `roster.json` to reclaim Starter slots cleanly. */
  async removeAgent(agentId: string): Promise<boolean> {
    const safeId = SafeEntityIdSchema.parse(agentId);
    await this.stopAgent(safeId);
    for (const key of [...this.agyConversations.keys()]) {
      if (key.startsWith(`${safeId}:`)) {
        this.agyConversations.delete(key);
      }
    }
    const removed = await this.bus.removeAgent(safeId);
    await this.notifyBoardChanged();
    return removed !== null;
  }

  /** Resolves an open task `humanQuestion` cleanly inside the board lock and wakes unblocked workers. */
  async resolveHumanQuestion(taskId: string, questionId: string, answer: string): Promise<BoardTask> {
    const safeTaskId = SafeEntityIdSchema.parse(taskId);
    const saved = await this.bus.withBoardLock(async () => {
      const board = await this.bus.loadBoard();
      const task = board.tasks.find((t) => t.id === safeTaskId);
      if (!task || !task.humanQuestion || task.humanQuestion.id !== questionId) {
        throw new BhaaratxaError({
          code: 'BW_QUESTION_NOT_FOUND',
          what: `Open humanQuestion "${questionId}" not found on task "${safeTaskId}".`,
          fix: 'Verify the taskId and questionId in .bhaaratxa/board.json.',
          recovery: { safeToRetry: false, sideEffects: 'none' },
        });
      }
      const nextColumn =
        task.column === 'blocked'
          ? (this.runningTasks.has(safeTaskId) ? 'in_progress' : 'todo')
          : task.column;
      const updated: BoardTask = {
        ...task,
        column: nextColumn,
        humanQuestion: {
          ...task.humanQuestion,
          answer,
          resolvedAt: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      };
      const nextTasks = board.tasks.map((t) => (t.id === safeTaskId ? updated : t));
      await this.bus.saveBoardLocked({ ...board, tasks: nextTasks }, `Resolve question ${questionId} on ${safeTaskId}`);
      return updated;
    });
    await this.notifyBoardChanged();
    return saved;
  }

  /** Deletes a Kanban task (stopping any live execution first), discarding its worktree/branch cleanly. */
  async deleteTask(taskId: string): Promise<boolean> {
    const safeId = SafeEntityIdSchema.parse(taskId);
    const boardBefore = await this.bus.loadBoard();
    const existingTask = boardBefore.tasks.find((t) => t.id === safeId);
    const runningAgent = this.runningTasks.get(safeId);
    if (runningAgent) {
      await this.stopAgent(runningAgent);
    }
    const deleted = await this.bus.deleteTask(safeId);
    if (deleted) {
      const wtAgentId = existingTask ? resolveTaskWorktreeAgentId(existingTask, this.runningTasks) : null;
      if (wtAgentId && existingTask?.worktreeBranch) {
        await this.worktrees.discardWorktree(wtAgentId, safeId).catch(() => undefined);
      }
      await this.notifyBoardChanged();
    }
    return deleted;
  }

  writePtyInput(agentId: string, data: string): void {
    const safeId = SafeEntityIdSchema.parse(agentId);
    this.ptyRunner.writeInput(safeId, data);
  }

  resizePty(agentId: string, cols: number, rows: number): void {
    const safeId = SafeEntityIdSchema.parse(agentId);
    this.ptyRunner.resize(safeId, cols, rows);
  }

  /** Seeds a safe Starter-compatible guided workspace (serialized & idempotent across concurrent calls). */
  async seedGuidedDemo(): Promise<GuidedDemoSeedResult> {
    if (this.activeSeedPromise) {
      return this.activeSeedPromise;
    }
    const run = this.performSeedGuidedDemo().finally(() => {
      if (this.activeSeedPromise === run) {
        this.activeSeedPromise = null;
      }
    });
    this.activeSeedPromise = run;
    return run;
  }

  private async performSeedGuidedDemo(): Promise<GuidedDemoSeedResult> {
    const [initialRoster, initialBoard, agyBin, keys, detectedByok] = await Promise.all([
      this.bus.loadRoster(),
      this.bus.loadBoard(),
      resolveAgyBinary().catch(() => null),
      this.keyVault ? this.keyVault.listConfigured().catch(() => []) : Promise.resolve([]),
      this.detectAvailableByokProvider(),
    ]);

    const preferredMode =
      detectedByok || keys.length > 0
        ? ('native_byok' as const)
        : agyBin
          ? ('agy_cli' as const)
          : ('demo_scripted' as const);
    const preferredProvider: ProviderId =
      detectedByok ?? keys[0]?.provider ?? 'airouter';

    const starterTemplates = [
      { agentId: 'arjun-arch', roleId: 'engineering-lead', displayName: 'Arjun Mehta' },
      { agentId: 'kabir-api', roleId: 'backend-systems-engineer', displayName: 'Kabir Sharma' },
      { agentId: 'ananya-qa', roleId: 'qa-test-automation-engineer', displayName: 'Ananya Iyer' },
    ];

    let agentsCreated = 0;
    const hiredIds: string[] = [];

    for (const tpl of starterTemplates) {
      if (initialRoster.agents.some((a) => a.agentId === tpl.agentId)) {
        hiredIds.push(tpl.agentId);
        continue;
      }
      const roleMeta = findRoleTemplate(tpl.roleId) ?? BHAARATXA_ROLE_TEMPLATES[0]!;
      const created = await this.hireAgent({
        agentId: tpl.agentId,
        displayName: tpl.displayName,
        roleId: tpl.roleId,
        executionMode: preferredMode,
        ...(preferredMode === 'native_byok'
          ? { provider: preferredProvider, model: DEFAULT_MODEL_BY_PROVIDER[preferredProvider] }
          : {}),
        avatar: roleMeta.defaultAvatar,
      });
      hiredIds.push(created.agentId);
      agentsCreated += 1;
    }

    const fallbackAssignee = hiredIds[0] ?? initialRoster.agents[0]?.agentId ?? null;
    const secondAssignee = hiredIds[1] ?? fallbackAssignee;
    const thirdAssignee = hiredIds[2] ?? fallbackAssignee;
    const now = new Date().toISOString();

    const sampleTasks: BoardTask[] = [
      {
        id: 'BW-101',
        title: 'Audit repository entry points & write concise health note',
        description: 'Inspect top-level files in this repository and summarize key modules plus security posture in a markdown note.',
        column: 'todo',
        priority: 'P0',
        assigneeId: fallbackAssignee,
        reviewerId: thirdAssignee,
        dependsOn: [],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'BW-102',
        title: 'Draft test plan & smoke verification checks',
        description: 'Review existing test suite scripts and document missing edge-case coverage.',
        column: 'todo',
        priority: 'P1',
        assigneeId: secondAssignee,
        reviewerId: fallbackAssignee,
        dependsOn: ['BW-101'],
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'BW-103',
        title: 'Security checklist & pre-merge review',
        description: 'Run verification over generated branch changes before operator Merge Branch approval.',
        column: 'backlog',
        priority: 'P1',
        assigneeId: thirdAssignee,
        reviewerId: fallbackAssignee,
        dependsOn: ['BW-102'],
        createdAt: now,
        updatedAt: now,
      },
    ];

    let tasksCreated = 0;
    for (const t of sampleTasks) {
      if (!initialBoard.tasks.some((existing) => existing.id === t.id)) {
        await this.bus.upsertTask(t);
        tasksCreated += 1;
      }
    }

    if (agentsCreated > 0 && fallbackAssignee) {
      await this.bus.appendMemory(
        'company',
        '## Architecture Decisions',
        `Guided workspace initialized (${preferredMode}); operator owns branch merges into main.`,
      ).catch(() => undefined);
    }

    await this.notifyBoardChanged();
    return { agentsCreated, tasksCreated };
  }

  async stopAgent(agentId: string, reason = 'Stopped by operator'): Promise<void> {
    const activeTaskId = this.agentActiveTask.get(agentId);
    if (activeTaskId) {
      const key = getAbortKey(agentId, activeTaskId);
      this.agentAborts.get(key)?.abort();
      this.agentAborts.delete(key);
    }
    for (const [key, ctrl] of [...this.agentAborts.entries()]) {
      if (key.startsWith(`${agentId}:`)) {
        ctrl.abort();
        this.agentAborts.delete(key);
      }
    }
    this.agyRunner.stopAgent(agentId);
    if (activeTaskId) {
      this.runningTasks.delete(activeTaskId);
      this.agentActiveTask.delete(agentId);
    }
    this.approvalGate.clearAgentSessionScopes(agentId);
    await this.ptyRunner.stopSession(agentId);
    if (activeTaskId && !this.shuttingDown) {
      const board = await this.bus.loadBoard().catch(() => null);
      const cur = board?.tasks.find((t) => t.id === activeTaskId);
      if (cur && cur.column === 'in_progress') {
        await this.bus.upsertTask({
          ...cur,
          column: 'blocked',
          updatedAt: new Date().toISOString(),
        }).catch(() => undefined);
        await this.notifyBoardChanged().catch(() => undefined);
      }
    }
    this.publishEvent({
      type: 'agent.lifecycle',
      ts: new Date().toISOString(),
      agentId,
      mode: 'demo_scripted',
      state: 'stopped',
      detail: reason,
    });
  }

  resetBreaker(agentId: string): GuardTier {
    return this.breaker.resetManual(agentId);
  }

  private enqueueDeferredSwarmMail(mail: TaskMail, filename: string): void {
    const dup = this.deferredSwarmMails.some(
      (item) => item.mail.toAgentId === mail.toAgentId && item.filename === filename,
    );
    if (!dup) {
      this.deferredSwarmMails.push({ mail, filename });
    }
  }

  private async drainDeferredSwarmMails(): Promise<void> {
    if (this.shuttingDown || !this.autoSwarmEnabled || this.deferredSwarmMails.length === 0) {
      return;
    }
    const ready: Array<{ mail: TaskMail; filename: string }> = [];
    for (let i = this.deferredSwarmMails.length - 1; i >= 0; i -= 1) {
      const item = this.deferredSwarmMails[i]!;
      if (!this.runningTasks.has(item.mail.taskId) && !this.agentActiveTask.has(item.mail.toAgentId)) {
        this.deferredSwarmMails.splice(i, 1);
        ready.unshift(item);
      }
    }
    for (const item of ready) {
      await this.handleAutoSwarmMail(item.mail, item.filename);
    }
  }

  private async handleAutoSwarmMail(mail: TaskMail, filename: string): Promise<void> {
    if (mail.toAgentId === 'founder' || mail.toAgentId === 'system-bus' || this.shuttingDown || !this.autoSwarmEnabled) {
      return;
    }
    const MAX_SWARM_HOPS = 12;
    const hops = this.swarmHopsByTask.get(mail.taskId) ?? 0;
    if (hops >= MAX_SWARM_HOPS) {
      return;
    }

    const roster = await this.bus.loadRoster().catch(() => null);
    const recipient = roster?.agents.find((a) => a.agentId === mail.toAgentId);
    if (!recipient || (recipient.executionMode !== 'native_byok' && recipient.executionMode !== 'agy_cli')) {
      return;
    }
    if (this.breaker.isExecutionHalted(recipient.agentId)) {
      return;
    }

    if (this.runningTasks.has(mail.taskId) || this.agentActiveTask.has(recipient.agentId)) {
      this.enqueueDeferredSwarmMail(mail, filename);
      return;
    }

    const board = await this.bus.loadBoard().catch(() => null);
    const task = board?.tasks.find((t) => t.id === mail.taskId);
    if (!task || task.column === 'done') {
      return;
    }
    if (task.humanQuestion && !task.humanQuestion.resolvedAt) {
      return;
    }

    this.swarmHopsByTask.set(mail.taskId, hops + 1);
    this.publishEvent({
      type: 'swarm.handoff',
      ts: new Date().toISOString(),
      fromAgentId: mail.fromAgentId,
      toAgentId: mail.toAgentId,
      taskId: mail.taskId,
      trigger: 'mail',
    });

    const mailPrompt = [
      `Autonomous Swarm Wakeup — Incoming TaskMail [${mail.speechAct}] from @${mail.fromAgentId}`,
      `Task: ${task.id} (${task.title})`,
      `Subject: ${mail.subject}`,
      `Message:\n${mail.body}`,
      `Work inside the bound task worktree, execute required edits/reviews/tests cleanly, and notify teammates or update memory as needed.`,
    ].join('\n\n');

    const mailSprintOpts = task.sprintId ? this.sprintRunOptions.get(task.sprintId) : undefined;
    try {
      await this.dispatchTask({
        taskId: mail.taskId,
        agentId: recipient.agentId,
        promptOverride: mailPrompt,
        ...(mailSprintOpts?.localOnly ? { localOnly: true, provider: 'ollama' as const } : {}),
        ...(mailSprintOpts?.dryRun ? { dryRun: true } : {}),
      });
      await this.bus.markInboxMailConsumed(recipient.agentId, filename).catch(() => undefined);
    } catch {
      // Surfacing dispatch failures cleanly to event log happens inside dispatchTask/runner; avoid unhandled rejection.
    }
  }

  private async dispatchEligibleUnblockedTasks(preloadedBoard?: BoardDocument): Promise<void> {
    const board = preloadedBoard ?? (await this.bus.loadBoard().catch(() => null));
    if (!board) return;

    const roster = await this.bus.loadRoster().catch(() => null);
    if (!roster) return;

    const activeCountForSprint = (sprintId: string): number => {
      let count = 0;
      for (const taskId of this.runningTasks.keys()) {
        const t = board.tasks.find((item) => item.id === taskId);
        if (t?.sprintId === sprintId) count += 1;
      }
      return count;
    };

    for (const task of board.tasks) {
      if (
        task.column !== 'todo' ||
        !task.assigneeId ||
        this.runningTasks.has(task.id) ||
        this.pendingTaskDispatches.has(task.id) ||
        this.pendingSprintRoots.has(task.id)
      ) {
        continue;
      }
      if (task.humanQuestion && !task.humanQuestion.resolvedAt) {
        continue;
      }

      // Auto-dispatch unblocked dependency chains OR parallel sprint subtasks (dependsOn: [] with sprintId).
      const isDependencyChain = task.dependsOn.length > 0;
      const isSprintParallelSubtask = Boolean(task.sprintId);
      if (!isDependencyChain && !isSprintParallelSubtask) {
        continue;
      }
      if (!areTaskDependenciesMet(task, board.tasks).met) {
        continue;
      }
      if (task.sprintId) {
        const cap = this.sprintMaxConcurrent.get(task.sprintId) ?? 3;
        if (activeCountForSprint(task.sprintId) >= cap) {
          continue;
        }
      }

      const assignee = roster.agents.find((a) => a.agentId === task.assigneeId);
      if (!assignee || assignee.executionMode === 'demo_scripted') {
        continue;
      }
      if (
        this.breaker.isExecutionHalted(assignee.agentId) ||
        this.agentActiveTask.has(assignee.agentId) ||
        this.pendingAgentDispatches.has(assignee.agentId)
      ) {
        continue;
      }

      this.publishEvent({
        type: 'swarm.handoff',
        ts: new Date().toISOString(),
        fromAgentId: 'system-bus',
        toAgentId: assignee.agentId,
        taskId: task.id,
        trigger: isDependencyChain ? 'dependency_unblocked' : 'sprint_parallel',
      });

      const subtaskOpts = task.sprintId ? this.sprintRunOptions.get(task.sprintId) : undefined;
      await this.dispatchTask({
        taskId: task.id,
        agentId: assignee.agentId,
        ...(subtaskOpts?.localOnly ? { localOnly: true, provider: 'ollama' as const } : {}),
        ...(subtaskOpts?.dryRun ? { dryRun: true } : {}),
      }).catch(() => undefined);
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.busMailUnsubscribe?.();
    this.busMailUnsubscribe = null;
    this.approvalGateUnsubscribe();
    for (const ctrl of this.agentAborts.values()) {
      ctrl.abort();
    }
    this.agentAborts.clear();
    this.runningTasks.clear();
    this.agentActiveTask.clear();
    this.taskBaseBranches.clear();
    this.approvalGate.rejectAllPending('Bhaaratxa Workforce runtime shutting down');
    await Promise.allSettled([...this.activeRunPromises]);
    this.agyRunner.stopAll();
    await this.ptyRunner.stopAll();
    await this.hookServer.stop();
    await this.otlpCollector.stop();
    await this.bus.shutdown();
  }
}
