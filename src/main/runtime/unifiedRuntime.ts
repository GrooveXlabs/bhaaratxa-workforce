/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import {
  SafeEntityIdSchema,
  type AgentRosterEntry,
  type BoardDocument,
  type BoardTask,
  type ProviderId,
  type TaskMail,
} from '@shared/busTypes';
import type { AgentActivityEvent, GuardTier } from '@shared/events';
import type {
  AgentTelemetrySnapshot,
  DispatchTaskInput,
  DispatchTaskResult,
  GuidedDemoSeedResult,
  HireAgentInput,
  TerminalProbeReply,
  WorktreeDiffSummary,
  WorktreeDiscardResult,
  WorktreeMergeResult,
} from '@shared/ipc';
import { LoopbackOtlpCollector } from '../telemetry/otlpCollector';
import {
  canHireAnotherAgent,
  verifyLicenseEnvelope,
  type LicenseValidationResult,
  type VerifyLicenseOptions,
} from '@shared/licensing';
import { BHAARATXA_ROLE_TEMPLATES, findRoleTemplate } from '@shared/roles';
import { CircuitBreaker } from '../bus/circuitBreaker';
import { WorkspaceBus } from '../bus/workspaceBus';
import {
  probeGitWorkspace,
  WorktreeManager,
  type WorktreeFinalizeResult,
} from '../bus/worktreeManager';
import type { KeyVault } from '../security/keyVault';
import { resolveAgyBinary } from '../system/preflight';
import { ApprovalGate } from './approvalGate';
import { NativeApiRunner, type NativeRunResult } from './native/nativeApiRunner';
import { AnthropicProviderAdapter } from './native/providers/anthropic';
import { GeminiProviderAdapter } from './native/providers/gemini';
import { OllamaProviderAdapter } from './native/providers/ollama';
import { OpenAiCompatProviderAdapter } from './native/providers/openaiCompat';
import type { ProviderAdapter } from './native/providers/types';
import { AgyRunner, type AgyRunnerOptions } from './pty/agyRunner';
import {
  OpenCodePtyRunner,
  type OpenCodeRunnerOptions,
  type OpenCodeSessionExitInfo,
} from './pty/openCodePtyRunner';
import { reapOrphanedPtyProcesses, type OrphanReaperDeps } from './pty/orphanReaper';
import { SseHookServer } from './pty/sseHookServer';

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

function resolveTaskWorktreeAgentId(task: BoardTask, runningTasks: Map<string, string>): string | null {
  if (task.assigneeId) return task.assigneeId;
  const running = runningTasks.get(task.id);
  if (running) return running;
  if (task.worktreeBranch) {
    const match = /^bw\/([^/]+)\//.exec(task.worktreeBranch);
    if (match?.[1]) return match[1];
  }
  return null;
}

export class LicenseAgentLimitError extends Error {
  readonly code = 'LICENSE_AGENT_LIMIT';
  readonly activeCount: number;
  readonly maxAgents: number;

  constructor(activeCount: number, maxAgents: number) {
    super(
      `License tier limit reached: ${activeCount} active agents (max ${maxAgents}). Upgrade to Bhaaratxa Pro or Agency to unlock unlimited agents.`,
    );
    this.name = 'LicenseAgentLimitError';
    this.activeCount = activeCount;
    this.maxAgents = maxAgents;
  }
}

export interface UnifiedRuntimeOptions {
  bus: WorkspaceBus;
  breaker?: CircuitBreaker;
  approvalGate?: ApprovalGate;
  worktreeManager?: WorktreeManager;
  keyVault?: KeyVault;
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
  private readonly taskBaseBranches = new Map<string, string>();
  private readonly agyConversations = new Map<string, string>();
  private readonly activeRunPromises = new Set<Promise<void>>();
  private readonly swarmHopsByTask = new Map<string, number>();
  private readonly deferredSwarmMails: Array<{ mail: TaskMail; filename: string }> = [];
  private readonly verifyLicenseOptions?: VerifyLicenseOptions;
  private readonly resolveApiKey?: (providerId: ProviderId) => Promise<string | null> | string | null;
  private busMailUnsubscribe: (() => void) | null = null;
  private autoSwarmEnabled: boolean;
  private cachedLicenseEnvelope: string | null = null;
  private activeSeedPromise: Promise<GuidedDemoSeedResult> | null = null;
  private shuttingDown = false;

  constructor(options: UnifiedRuntimeOptions) {
    this.bus = options.bus;
    this.keyVault = options.keyVault;
    this.resolveApiKey = options.resolveApiKey;
    this.verifyLicenseOptions = options.verifyLicenseOptions;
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
      adapters: options.adapters ?? buildDefaultAdapters(),
      keyVault: this.keyVault,
      resolveApiKey: options.resolveApiKey,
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

  /** Enforces Main-process `maxAgents` tier gates before hiring an AI employee. */
  async hireAgent(input: HireAgentInput): Promise<AgentRosterEntry> {
    const license = await this.getLicenseStatus();
    const roster = await this.bus.loadRoster();
    if (!canHireAnotherAgent(roster.agents.length, license.capabilities)) {
      throw new LicenseAgentLimitError(roster.agents.length, license.capabilities.maxAgents);
    }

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
    this.agentAborts.set(params.agentId, controller);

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
      this.agentAborts.delete(params.agentId);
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
    if (this.autoSwarmEnabled && !this.shuttingDown) {
      void this.dispatchEligibleUnblockedTasks(board).catch(() => undefined);
    }
    return board;
  }

  /**
   * Provisions a per-task Git worktree and dispatches either Mode A (`native_byok`) asynchronously
   * or Mode B (`opencode_pty`) ConPTY execution for a Kanban task.
   */
  async dispatchTask(input: DispatchTaskInput): Promise<DispatchTaskResult> {
    const taskId = SafeEntityIdSchema.parse(input.taskId);
    if (input.agentId !== undefined) {
      SafeEntityIdSchema.parse(input.agentId);
    }

    const gitProbe = await probeGitWorkspace(this.bus.projectRoot);
    if (!gitProbe.isGitRepo) {
      throw new Error(
        'Current workspace folder is not a Git repository. Click "Init Git" to initialize it cleanly or "Open Repo…" to select a Git repository.',
      );
    }
    if (!gitProbe.hasHeadCommit) {
      throw new Error(
        'Git repository has no commits yet. Click "Init Git" to create a baseline commit so isolated branches can be created.',
      );
    }

    if (this.runningTasks.has(taskId)) {
      throw new Error(`Task "${taskId}" is already running.`);
    }

    const board = await this.bus.loadBoard();
    const task = board.tasks.find((t) => t.id === taskId);
    if (!task) {
      throw new Error(`Board task "${taskId}" not found.`);
    }

    const unmetDeps = task.dependsOn.filter((depId) => {
      const dep = board.tasks.find((t) => t.id === depId);
      return !dep || dep.column !== 'done';
    });
    if (unmetDeps.length > 0) {
      throw new Error(`Task "${taskId}" is blocked by unfinished dependencies: ${unmetDeps.join(', ')}`);
    }

    const targetAgentId = input.agentId ?? task.assigneeId;
    if (!targetAgentId) {
      throw new Error(`Task "${taskId}" has no assigned employee. Assign an agent before running.`);
    }

    if (this.agentActiveTask.has(targetAgentId)) {
      throw new Error(`Agent "${targetAgentId}" is already executing task "${this.agentActiveTask.get(targetAgentId)}".`);
    }

    const roster = await this.bus.loadRoster();
    const agent = roster.agents.find((a) => a.agentId === targetAgentId);
    if (!agent) {
      throw new Error(`Assigned agent "${targetAgentId}" is not hired in this workspace.`);
    }

    if (agent.executionMode === 'demo_scripted') {
      throw new Error(`Agent "${agent.displayName}" is in demo_scripted mode. Hire a BYOK API or OpenCode CLI employee to run live tasks.`);
    }

    if (agent.executionMode === 'native_byok') {
      const providerId: ProviderId = agent.provider ?? 'gemini';
      if (providerId !== 'ollama') {
        const hasVaultKey = this.keyVault ? await this.keyVault.hasProviderKey(providerId) : false;
        const hasFallbackKey =
          !hasVaultKey && this.resolveApiKey ? Boolean(await this.resolveApiKey(providerId)) : false;
        if (!hasVaultKey && !hasFallbackKey && (this.keyVault || this.resolveApiKey)) {
          throw new Error(
            `No API key saved for provider "${providerId}". Open "Keys & License" to save an encrypted key first.`,
          );
        }
      }
    }

    const baseBranch = gitProbe.defaultBranch && gitProbe.defaultBranch !== 'HEAD' ? gitProbe.defaultBranch : 'HEAD';
    const { worktreePath, branchName } = await this.worktrees.ensureWorktree(targetAgentId, taskId, baseBranch);

    let followUpContext: string | undefined;
    if (input.promptOverride && task.worktreeBranch) {
      const prevDiff = await this.worktrees.readWorktreeDiff(targetAgentId, taskId).catch(() => null);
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
      updatedAt: new Date().toISOString(),
    };
    await this.bus.upsertTask(startedTask);
    await this.notifyBoardChanged();

    this.runningTasks.set(taskId, targetAgentId);
    this.agentActiveTask.set(targetAgentId, taskId);
    this.taskBaseBranches.set(taskId, gitProbe.defaultBranch && gitProbe.defaultBranch !== 'HEAD' ? gitProbe.defaultBranch : 'main');

    if (agent.executionMode === 'native_byok') {
      const providerId: ProviderId = agent.provider ?? 'gemini';
      const model = agent.model ?? DEFAULT_MODEL_BY_PROVIDER[providerId];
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
        providerId,
        model,
        worktreePath,
        systemPrompt,
        initialPrompt,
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
        worktreePath,
        prompt,
        model: agent.model,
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
      const detail = err instanceof Error ? err.message : String(err);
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
  }

  private releaseActiveRunSlots(agentId: string, taskId: string): void {
    this.agentAborts.delete(agentId);
    this.runningTasks.delete(taskId);
    if (this.agentActiveTask.get(agentId) === taskId) {
      this.agentActiveTask.delete(agentId);
    }
    this.taskBaseBranches.delete(taskId);
  }

  private async runDispatchedNativeTask(params: {
    agent: AgentRosterEntry;
    taskId: string;
    providerId: ProviderId;
    model: string;
    worktreePath: string;
    systemPrompt: string;
    initialPrompt: string;
    baseBranch: string;
  }): Promise<void> {
    const controller = new AbortController();
    this.agentAborts.set(params.agent.agentId, controller);

    try {
      const run = await this.nativeRunner.runTask(params.providerId, {
        agentId: params.agent.agentId,
        taskId: params.taskId,
        worktreeRoot: params.worktreePath,
        model: params.model,
        systemPrompt: params.systemPrompt,
        initialPrompt: params.initialPrompt,
        signal: controller.signal,
      });

      const finalize = await this.worktrees.finalizeWorktree(
        params.agent.agentId,
        params.taskId,
        params.baseBranch,
      );

      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);

      if (!this.shuttingDown) {
        const board = await this.bus.loadBoard();
        const cur = board.tasks.find((t) => t.id === params.taskId);
        if (cur && cur.column === 'in_progress') {
          await this.bus.upsertTask({
            ...cur,
            column: run.completed && !run.haltedByBreaker ? 'review' : 'blocked',
            worktreeRetained: finalize.worktreeRetained || cur.worktreeRetained,
            updatedAt: new Date().toISOString(),
          });
          await this.notifyBoardChanged();
        }
      }
    } catch (err) {
      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      const detail = err instanceof Error ? err.message : String(err);
      this.publishEvent({
        type: 'agent.lifecycle',
        ts: new Date().toISOString(),
        agentId: params.agent.agentId,
        mode: 'native_byok',
        state: 'error',
        detail,
      });
      if (!this.shuttingDown) {
        const board = await this.bus.loadBoard();
        const cur = board.tasks.find((t) => t.id === params.taskId);
        if (cur && cur.column === 'in_progress') {
          await this.bus.upsertTask({
            ...cur,
            column: 'blocked',
            updatedAt: new Date().toISOString(),
          }).catch(() => undefined);
          await this.notifyBoardChanged().catch(() => undefined);
        }
      }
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
    worktreePath: string;
    prompt: string;
    model?: string;
    conversationId?: string;
    baseBranch: string;
  }): Promise<void> {
    const controller = new AbortController();
    this.agentAborts.set(params.agent.agentId, controller);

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

      const finalize = await this.worktrees.finalizeWorktree(
        params.agent.agentId,
        params.taskId,
        params.baseBranch,
      );

      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);

      if (!this.shuttingDown) {
        const board = await this.bus.loadBoard();
        const cur = board.tasks.find((t) => t.id === params.taskId);
        if (cur && cur.column === 'in_progress') {
          await this.bus.upsertTask({
            ...cur,
            column: run.completed && !run.haltedByBreaker ? 'review' : 'blocked',
            worktreeRetained: finalize.worktreeRetained || cur.worktreeRetained,
            updatedAt: new Date().toISOString(),
          });
          await this.notifyBoardChanged();
        }
      }
    } catch (err) {
      this.releaseActiveRunSlots(params.agent.agentId, params.taskId);
      const detail = err instanceof Error ? err.message : String(err);
      this.publishEvent({
        type: 'agent.lifecycle',
        ts: new Date().toISOString(),
        agentId: params.agent.agentId,
        mode: 'agy_cli',
        state: 'error',
        detail,
      });
      if (!this.shuttingDown) {
        const board = await this.bus.loadBoard();
        const cur = board.tasks.find((t) => t.id === params.taskId);
        if (cur && cur.column === 'in_progress') {
          await this.bus.upsertTask({
            ...cur,
            column: 'blocked',
            updatedAt: new Date().toISOString(),
          }).catch(() => undefined);
          await this.notifyBoardChanged().catch(() => undefined);
        }
      }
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
    const finalize = await this.worktrees.finalizeWorktree(info.agentId, taskId, baseBranch).catch(() => null);
    const board = await this.bus.loadBoard().catch(() => null);
    const cur = board?.tasks.find((t) => t.id === taskId);
    if (cur && cur.column === 'in_progress') {
      await this.bus.upsertTask({
        ...cur,
        column: info.exitCode === 0 ? 'review' : 'blocked',
        ...(finalize?.worktreeRetained ? { worktreeRetained: true } : {}),
        updatedAt: new Date().toISOString(),
      }).catch(() => undefined);
      await this.notifyBoardChanged().catch(() => undefined);
    }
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

  /** Deletes a Kanban task (stopping any live execution first), prunes clean empty worktrees, and clears blockers. */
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
        const probe = await probeGitWorkspace(this.bus.projectRoot).catch(() => null);
        const base = probe?.defaultBranch && probe.defaultBranch !== 'HEAD' ? probe.defaultBranch : 'main';
        await this.worktrees.finalizeWorktree(wtAgentId, safeId, base).catch(() => undefined);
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
    const [license, initialRoster, initialBoard, agyBin, keys, hasEnvAirouter] = await Promise.all([
      this.getLicenseStatus(),
      this.bus.loadRoster(),
      this.bus.loadBoard(),
      resolveAgyBinary().catch(() => null),
      this.keyVault ? this.keyVault.listConfigured().catch(() => []) : Promise.resolve([]),
      this.resolveApiKey
        ? Promise.resolve(this.resolveApiKey('airouter')).then(Boolean).catch(() => false)
        : Promise.resolve(false),
    ]);

    const hasVaultAirouter = keys.some((k) => k.provider === 'airouter');
    const preferredMode =
      hasVaultAirouter || hasEnvAirouter || keys.length > 0
        ? ('native_byok' as const)
        : agyBin
          ? ('agy_cli' as const)
          : ('demo_scripted' as const);
    const preferredProvider: ProviderId =
      hasVaultAirouter || hasEnvAirouter ? 'airouter' : (keys[0]?.provider ?? 'airouter');

    const starterTemplates = [
      { agentId: 'arjun-arch', roleId: 'engineering-lead', displayName: 'Arjun Mehta' },
      { agentId: 'kabir-api', roleId: 'backend-systems-engineer', displayName: 'Kabir Sharma' },
      { agentId: 'ananya-qa', roleId: 'qa-test-automation-engineer', displayName: 'Ananya Iyer' },
    ];

    let agentsCreated = 0;
    let currentCount = initialRoster.agents.length;
    const hiredIds: string[] = [];

    for (const tpl of starterTemplates) {
      if (initialRoster.agents.some((a) => a.agentId === tpl.agentId)) {
        hiredIds.push(tpl.agentId);
        continue;
      }
      if (!canHireAnotherAgent(currentCount, license.capabilities)) {
        break;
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
      currentCount += 1;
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

  async stopAgent(agentId: string): Promise<void> {
    const activeTaskId = this.agentActiveTask.get(agentId);
    this.agentAborts.get(agentId)?.abort();
    this.agentAborts.delete(agentId);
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
      detail: 'Stopped by operator',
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

    try {
      await this.dispatchTask({
        taskId: mail.taskId,
        agentId: recipient.agentId,
        promptOverride: mailPrompt,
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

    for (const task of board.tasks) {
      if (task.column !== 'todo' || !task.assigneeId || this.runningTasks.has(task.id)) {
        continue;
      }
      if (task.humanQuestion && !task.humanQuestion.resolvedAt) {
        continue;
      }
      const allDepsDone =
        task.dependsOn.length > 0 &&
        task.dependsOn.every((depId) => board.tasks.some((t) => t.id === depId && t.column === 'done'));
      if (!allDepsDone) {
        continue;
      }

      const assignee = roster.agents.find((a) => a.agentId === task.assigneeId);
      if (!assignee || assignee.executionMode === 'demo_scripted') {
        continue;
      }
      if (this.breaker.isExecutionHalted(assignee.agentId) || this.agentActiveTask.has(assignee.agentId)) {
        continue;
      }

      this.publishEvent({
        type: 'swarm.handoff',
        ts: new Date().toISOString(),
        fromAgentId: 'system-bus',
        toAgentId: assignee.agentId,
        taskId: task.id,
        trigger: 'dependency_unblocked',
      });

      await this.dispatchTask({ taskId: task.id, agentId: assignee.agentId }).catch(() => undefined);
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.busMailUnsubscribe?.();
    this.busMailUnsubscribe = null;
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
