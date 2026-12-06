// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { z } from 'zod';
import {
  SafeEntityIdSchema,
  type AgentRosterEntry,
  type BoardDocument,
  type BoardTask,
  type ProviderId,
  type TaskColumn,
  type TaskPriority,
} from './busTypes';
import type { AgentActivityEvent, ExecutionMode, GuardTier, PermissionDecision } from './events';
import type { LicenseValidationResult } from './licensing';
import type { AgentAvatarConfig } from './roles';

const IPC_INVOKE_PREFIX_RE = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i;

/** Strips Electron's `ipcMain.handle` error wrapper prefix so UI alerts surface clear messages. */
export function formatIpcError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw.replace(IPC_INVOKE_PREFIX_RE, '').trim();
  return cleaned.length > 0 ? cleaned : 'An unexpected workspace error occurred.';
}

export const IPC_CHANNELS = {
  BOARD_GET: 'bus:boardGet',
  BOARD_UPSERT_TASK: 'bus:upsertTask',
  BOARD_DELETE_TASK: 'bus:deleteTask',
  BOARD_RESOLVE_QUESTION: 'bus:resolveQuestion',
  ROSTER_LIST: 'bus:rosterList',
  MEMORY_READ: 'bus:memoryRead',
  WORKSPACE_GET_INFO: 'workspace:getInfo',
  WORKSPACE_PICK: 'workspace:pick',
  WORKSPACE_INIT_GIT: 'workspace:initGit',
  SYSTEM_PREFLIGHT: 'system:preflight',
  SYSTEM_GET_CLI_PATH_STATUS: 'system:getCliPathStatus',
  SYSTEM_INSTALL_CLI_PATH: 'system:installCliPath',
  RUNTIME_HIRE_AGENT: 'runtime:hireAgent',
  RUNTIME_REMOVE_AGENT: 'runtime:removeAgent',
  RUNTIME_STOP_AGENT: 'runtime:stopAgent',
  RUNTIME_DISPATCH_TASK: 'runtime:dispatchTask',
  RUNTIME_DISPATCH_SPRINT_GOAL: 'runtime:dispatchSprintGoal',
  RUNTIME_CANCEL_SPRINT: 'runtime:cancelSprint',
  RUNTIME_GET_SPRINT_DIFF: 'runtime:getSprintDiff',
  RUNTIME_MERGE_SPRINT: 'runtime:mergeSprint',
  RUNTIME_DISCARD_SPRINT: 'runtime:discardSprint',
  RUNTIME_GET_WORKTREE_DIFF: 'runtime:getWorktreeDiff',
  RUNTIME_MERGE_WORKTREE: 'runtime:mergeWorktree',
  RUNTIME_DISCARD_WORKTREE: 'runtime:discardWorktree',
  RUNTIME_PTY_WRITE: 'runtime:ptyWrite',
  RUNTIME_PTY_RESIZE: 'runtime:ptyResize',
  RUNTIME_SEED_DEMO: 'runtime:seedDemo',
  RUNTIME_SET_AUTO_SWARM: 'runtime:setAutoSwarm',
  RUNTIME_RESET_BREAKER: 'runtime:resetBreaker',
  TELEMETRY_GET_AGENT: 'telemetry:getAgent',
  TERMINAL_PROBE: 'terminal:probe',
  TERMINAL_PROBE_REPLY: 'terminal:probeReply',
  APPROVAL_RESOLVE: 'approval:resolve',
  SECRETS_SET_KEY: 'secrets:setKey',
  SECRETS_LIST_CONFIGURED: 'secrets:listConfigured',
  SECRETS_CLEAR_KEY: 'secrets:clearKey',
  SECRETS_TEST_PROVIDER: 'secrets:testProvider',
  DIAGNOSTICS_EXPORT_BUNDLE: 'diagnostics:exportBundle',
  CONFIG_GET_STATE: 'config:getState',
  CONFIG_SET_CONSENT: 'config:setConsent',
  CONFIG_TRUST_REPO: 'config:trustRepo',
  CONFIG_SET_UPDATE_PREFS: 'config:setUpdatePrefs',
  UPDATE_CHECK: 'update:check',
  LICENSE_GET_STATUS: 'license:getStatus',
  LICENSE_SET_ENVELOPE: 'license:setEnvelope',
  LICENSE_CLEAR_ENVELOPE: 'license:clearEnvelope',
  EVENT_WORKFORCE_STREAM: 'workforce:event',
  EVENT_BOARD_CHANGED: 'bus:boardChanged',
  EVENT_CORRUPT_RECOVERED: 'bus:corruptRecovered',
  EVENT_WORKSPACE_CHANGED: 'workspace:changed',
  EVENT_UPDATE_STATUS: 'update:status',
} as const;

export const DispatchTaskInputSchema = z.object({
  taskId: SafeEntityIdSchema,
  agentId: SafeEntityIdSchema.optional(),
  provider: z.enum(['gemini', 'openai', 'anthropic', 'openrouter', 'groq', 'airouter', 'ollama']).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  promptOverride: z.string().min(1).max(8192).optional(),
  localOnly: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});
export type DispatchTaskInput = z.infer<typeof DispatchTaskInputSchema>;

export const DispatchSprintGoalInputSchema = z.object({
  goal: z.string().trim().min(3).max(8000),
  provider: z.enum(['gemini', 'openai', 'anthropic', 'openrouter', 'groq', 'airouter', 'ollama']).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  maxUsd: z.number().min(0).max(500).optional(),
  maxTokens: z.number().int().positive().max(10_000_000).optional(),
  maxConcurrentAgents: z.number().int().min(1).max(8).optional(),
  maxTurns: z.number().int().min(1).max(200).optional(),
  noBudget: z.boolean().optional(),
  localOnly: z.boolean().optional(),
  dryRun: z.boolean().optional(),
});
export type DispatchSprintGoalInput = z.infer<typeof DispatchSprintGoalInputSchema>;

export const TestProviderConnectionInputSchema = z.object({
  provider: z.enum(['gemini', 'openai', 'anthropic', 'openrouter', 'groq', 'airouter', 'ollama']),
  apiKey: z.string().min(1).max(512).optional(),
  model: z.string().trim().min(1).max(128).optional(),
  customEndpoint: z.string().trim().url().max(256).optional(),
});
export type TestProviderConnectionInput = z.infer<typeof TestProviderConnectionInputSchema>;

export const MergeSprintInputSchema = z.object({
  sprintId: SafeEntityIdSchema,
  targetBranch: z.string().min(1).max(128).optional(),
});
export type MergeSprintInput = z.infer<typeof MergeSprintInputSchema>;

export interface WorkspaceInfo {
  workspaceRoot: string;
  projectName: string;
  isGitRepo: boolean;
  hasHeadCommit: boolean;
  defaultBranch: string | null;
  runningTaskIds: string[];
  autoSwarmEnabled: boolean;
}

export interface TelemetrySpanRecord {
  spanId: string;
  agentId: string;
  spanName: string;
  ts: string;
  durationMs: number;
  status: 'ok' | 'error';
  toolName?: string;
  model?: string;
}

export interface AgentTelemetrySnapshot {
  agentId: string;
  otlpEndpoint: string | null;
  cumulativeWorkTokens: number;
  cumulativeCacheReadTokens: number;
  cumulativeUsd: number;
  workspace5hTokens: number;
  workspaceDailyTokens: number;
  workspaceWeeklyTokens: number;
  workspaceMonthlyTokens: number;
  workspaceDailyUsd: number;
  inCompactionGrace: boolean;
  recentSpans: TelemetrySpanRecord[];
}

export interface TerminalProbeRequest {
  probeId: string;
  agentId: string;
}

export interface TerminalProbeReply {
  probeId: string;
  agentId: string;
  cols: number;
  rows: number;
  hasHumanDraft: boolean;
  hasInteractiveMenu: boolean;
  hasPermissionPrompt: boolean;
}

export interface DispatchTaskResult {
  started: true;
  mode: ExecutionMode;
  agentId: string;
  taskId: string;
  worktreePath: string;
  branchName: string;
}

/** Outcome of a goal-driven sprint bootstrapped by `dispatchSprintGoal`. */
export interface SprintGoalResult {
  sprintId: string;
  rootTaskId: string;
  leadAgentId: string;
  spawnedTaskIds: string[];
  status: 'dispatched' | 'running' | 'review' | 'failed';
  summary: string;
  dispatched: DispatchTaskResult;
}

/** Minimal encrypted-key connectivity probe result against a provider adapter. */
export interface ProviderConnectionTestResult {
  ok: boolean;
  provider: ProviderId;
  model: string;
  latencyMs: number;
  detail: string;
  code?: string;
}

/** Union result for redacted diagnostics export (`cancelled: true` when user cancels Save dialog). */
export type DiagnosticBundleResult =
  | { cancelled: true }
  | {
      cancelled: false;
      filePath: string;
      exportedAt: string;
      bytes: number;
      redactedCount: number;
    };

/** Update status banner pushed safely to renderer; links strictly allowlisted release URLs. */
export interface UpdateStatusNotice {
  status: 'idle' | 'checking' | 'available' | 'up_to_date' | 'error' | 'disabled';
  version?: string;
  releaseUrl?: string;
  detail?: string;
  prerelease?: boolean;
}

/** Non-secret OS-level configuration state shared between Desktop and CLI. */
export interface OsConfigState {
  executionConsentAccepted: boolean;
  executionConsentAcceptedAt?: string;
  skippedUpdateVersion?: string;
  allowPrerelease: boolean;
  trustedRepoPaths: string[];
  safeCommands: string[];
  configPath: string;
}

export interface WorktreeDiffSummary {
  taskId: string;
  exists: boolean;
  branchName: string;
  worktreePath: string;
  statusShort: string;
  diffText: string;
  truncated: boolean;
}

export interface WorktreeMergeResult {
  merged: boolean;
  targetBranch: string;
  branchName: string;
  autoCommitted: boolean;
  conflict: boolean;
  conflictFiles?: string[];
  removed: boolean;
  reason?: string;
}

export interface WorktreeDiscardResult {
  removed: boolean;
  worktreeRetained: boolean;
  worktreePath: string;
  branchName: string;
  reason?: string;
}

export interface PreflightBinaryStatus {
  available: boolean;
  path: string | null;
  version: string | null;
  detail: string;
}

export interface PreflightReport {
  platform: string;
  git: PreflightBinaryStatus;
  opencode: PreflightBinaryStatus;
  agy: PreflightBinaryStatus;
  safeStorageAvailable: boolean;
  startupError: string | null;
}

export interface CliPathStatus {
  supported: boolean;
  binDir: string;
  cliEntryExists: boolean;
  onPath: boolean;
  updated: boolean;
  detail: string;
}

export interface GuidedDemoSeedResult {
  agentsCreated: number;
  tasksCreated: number;
}

export const MergeWorktreeInputSchema = z.object({
  taskId: SafeEntityIdSchema,
  targetBranch: z.string().min(1).max(128).optional(),
});
export type MergeWorktreeInput = z.infer<typeof MergeWorktreeInputSchema>;

export const PtyWriteInputSchema = z.object({
  agentId: SafeEntityIdSchema,
  data: z.string().min(1).max(16_384),
});
export type PtyWriteInput = z.infer<typeof PtyWriteInputSchema>;

export const PtyResizeInputSchema = z.object({
  agentId: SafeEntityIdSchema,
  cols: z.number().int().min(10).max(500),
  rows: z.number().int().min(4).max(200),
});
export type PtyResizeInput = z.infer<typeof PtyResizeInputSchema>;

export const HireAgentInputSchema = z.object({
  agentId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  displayName: z.string().min(1).max(64),
  roleId: z.string().min(1).max(64),
  executionMode: z.enum(['native_byok', 'opencode_pty', 'agy_cli', 'demo_scripted']),
  provider: z.enum(['gemini', 'openai', 'anthropic', 'openrouter', 'groq', 'airouter', 'ollama']).optional(),
  model: z.string().min(1).max(128).optional(),
  avatar: z.object({
    skinTone: z.string().min(4).max(16),
    hairStyle: z.enum(['short', 'parted', 'bob', 'curly', 'bun', 'fade']),
    hairColor: z.string().min(4).max(16),
    outfitStyle: z.enum(['hoodie', 'blazer', 'turtleneck', 'vest', 'utility']),
    accentColor: z.string().min(4).max(16),
    accessory: z.enum(['none', 'glasses', 'headset', 'chai_mug']),
  }),
});
export type HireAgentInput = z.infer<typeof HireAgentInputSchema>;

export const UpsertTaskInputSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  title: z.string().min(1).max(200),
  description: z.string().max(8192),
  column: z.enum(['backlog', 'todo', 'in_progress', 'review', 'blocked', 'done']),
  priority: z.enum(['P0', 'P1', 'P2']),
  assigneeId: z.string().min(1).nullable(),
  reviewerId: z.string().min(1).nullable(),
  dependsOn: z.array(z.string().min(1)),
});
export type UpsertTaskInput = z.infer<typeof UpsertTaskInputSchema>;

export const SetSecretKeyInputSchema = z.object({
  provider: z.enum(['gemini', 'openai', 'anthropic', 'openrouter', 'groq', 'airouter', 'ollama']),
  apiKey: z.string().min(1).max(512),
});
export type SetSecretKeyInput = z.infer<typeof SetSecretKeyInputSchema>;

export const ResolveApprovalInputSchema = z.object({
  requestId: z.string().min(1).max(128),
  decision: z.enum(['approve_once', 'approve_session', 'reject']),
  reason: z.string().max(512).optional(),
});
export type ResolveApprovalInput = z.infer<typeof ResolveApprovalInputSchema>;

export interface ConfiguredSecretSummary {
  provider: ProviderId;
  maskedLast4: string;
  isEncrypted: boolean;
}

export interface CorruptRecoveredNotice {
  file: string;
  quarantinePath: string;
  restoredFromHistory: boolean;
  ts: string;
}

/** Strictly typed preload bridge API (`window.bhaaratxa`). Zero raw IPC or secret reads exposed. */
export interface WindowBhaaratxaApi {
  getPreflight(): Promise<PreflightReport>;
  getCliPathStatus(): Promise<CliPathStatus>;
  installCliToPath(): Promise<CliPathStatus>;
  getBoard(): Promise<BoardDocument>;
  upsertTask(input: {
    id: string;
    title: string;
    description: string;
    column: TaskColumn;
    priority: TaskPriority;
    assigneeId: string | null;
    reviewerId: string | null;
    dependsOn: string[];
  }): Promise<BoardTask>;
  deleteTask(taskId: string): Promise<boolean>;
  resolveHumanQuestion(taskId: string, questionId: string, answer: string): Promise<BoardTask>;
  listRoster(): Promise<AgentRosterEntry[]>;
  readMemory(scope: 'company' | 'agent', agentId?: string): Promise<string>;
  getWorkspaceInfo(): Promise<WorkspaceInfo>;
  pickWorkspace(): Promise<WorkspaceInfo | null>;
  initGitWorkspace(): Promise<WorkspaceInfo>;
  hireAgent(input: {
    agentId: string;
    displayName: string;
    roleId: string;
    executionMode: ExecutionMode;
    provider?: ProviderId;
    model?: string;
    avatar: AgentAvatarConfig;
  }): Promise<AgentRosterEntry>;
  removeAgent(agentId: string): Promise<boolean>;
  stopAgent(agentId: string): Promise<void>;
  dispatchTask(input: DispatchTaskInput): Promise<DispatchTaskResult>;
  dispatchSprintGoal(input: DispatchSprintGoalInput): Promise<SprintGoalResult>;
  cancelSprint(sprintId: string): Promise<number>;
  getSprintDiff(sprintId: string): Promise<WorktreeDiffSummary>;
  mergeSprint(input: MergeSprintInput): Promise<WorktreeMergeResult>;
  discardSprint(sprintId: string): Promise<WorktreeDiscardResult>;
  getWorktreeDiff(taskId: string): Promise<WorktreeDiffSummary>;
  mergeWorktree(input: { taskId: string; targetBranch?: string }): Promise<WorktreeMergeResult>;
  discardWorktree(taskId: string): Promise<WorktreeDiscardResult>;
  sendPtyInput(agentId: string, data: string): Promise<void>;
  resizePty(agentId: string, cols: number, rows: number): Promise<void>;
  seedGuidedDemo(): Promise<GuidedDemoSeedResult>;
  setAutoSwarmEnabled(enabled: boolean): Promise<boolean>;
  getAgentTelemetry(agentId: string): Promise<AgentTelemetrySnapshot>;
  sendTerminalProbeReply(reply: TerminalProbeReply): void;
  resetBreaker(agentId: string): Promise<GuardTier>;
  resolveApproval(input: {
    requestId: string;
    decision: PermissionDecision;
    reason?: string;
  }): Promise<void>;
  setProviderKey(input: { provider: ProviderId; apiKey: string }): Promise<void>;
  listConfiguredKeys(): Promise<ConfiguredSecretSummary[]>;
  clearProviderKey(provider: ProviderId): Promise<void>;
  testProviderConnection(input: TestProviderConnectionInput): Promise<ProviderConnectionTestResult>;
  exportDiagnosticBundle(): Promise<DiagnosticBundleResult>;
  getOsConfigState(): Promise<OsConfigState>;
  setExecutionConsent(accepted: boolean): Promise<OsConfigState>;
  setRepoTrust(trusted: boolean): Promise<OsConfigState>;
  setUpdatePrefs(prefs: { allowPrerelease?: boolean; skippedUpdateVersion?: string | null }): Promise<OsConfigState>;
  checkForUpdates(manual?: boolean): Promise<UpdateStatusNotice>;
  getLicenseStatus(): Promise<LicenseValidationResult>;
  setLicenseEnvelope(rawEnvelope: string): Promise<LicenseValidationResult>;
  clearLicenseEnvelope(): Promise<LicenseValidationResult>;
  onWorkforceEvent(handler: (event: AgentActivityEvent) => void): () => void;
  onBoardChanged(handler: (board: BoardDocument) => void): () => void;
  onCorruptRecovered(handler: (notice: CorruptRecoveredNotice) => void): () => void;
  onWorkspaceChanged(handler: (info: WorkspaceInfo) => void): () => void;
  onTerminalProbe(handler: (req: TerminalProbeRequest) => void): () => void;
  onUpdateStatus(handler: (notice: UpdateStatusNotice) => void): () => void;
}
