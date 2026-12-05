// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { z } from 'zod';
import type { AgentAvatarConfig } from './roles';
import type { ExecutionMode } from './events';

export const COMPANY_MEMORY_MAX_BYTES = 32 * 1024;
export const AGENT_MEMORY_MAX_BYTES = 16 * 1024;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export const IsoTimestampSchema = z
  .string()
  .refine((val) => ISO_DATE_RE.test(val) && !Number.isNaN(Date.parse(val)), {
    message: 'Expected a valid ISO-8601 timestamp string',
  });

export const SafeEntityIdSchema = z
  .string()
  .regex(SAFE_SLUG_RE, 'Identifier must start alphanumeric and use only [a-zA-Z0-9._-]');

export const TaskColumnSchema = z.enum([
  'backlog',
  'todo',
  'in_progress',
  'review',
  'blocked',
  'done',
]);
export type TaskColumn = z.infer<typeof TaskColumnSchema>;

export const TaskPrioritySchema = z.enum(['P0', 'P1', 'P2']);
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;

export const SpeechActSchema = z.enum([
  'assign',
  'handoff',
  'question',
  'review_request',
  'approve',
  'reject',
  'status',
]);
export type SpeechAct = z.infer<typeof SpeechActSchema>;

export const HumanQuestionSchema = z.object({
  id: SafeEntityIdSchema,
  prompt: z.string().min(1),
  choices: z.array(z.string().min(1)).optional(),
  answer: z.string().optional(),
  resolvedAt: IsoTimestampSchema.optional(),
});
export type HumanQuestion = z.infer<typeof HumanQuestionSchema>;

export const BoardTaskSchema = z.object({
  id: SafeEntityIdSchema,
  title: z.string().min(1),
  description: z.string(),
  column: TaskColumnSchema,
  priority: TaskPrioritySchema,
  assigneeId: SafeEntityIdSchema.nullable(),
  reviewerId: SafeEntityIdSchema.nullable(),
  dependsOn: z.array(SafeEntityIdSchema),
  worktreeBranch: z.string().min(1).optional(),
  worktreePath: z.string().min(1).optional(),
  worktreeRetained: z.boolean().optional(),
  sprintId: SafeEntityIdSchema.optional(),
  worktreeOwnerId: SafeEntityIdSchema.optional(),
  humanQuestion: HumanQuestionSchema.optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type BoardTask = z.infer<typeof BoardTaskSchema>;

/** Canonical single source of truth for whether a task's upstream dependencies have settled. */
export function areTaskDependenciesMet(
  task: Pick<BoardTask, 'dependsOn' | 'sprintId'>,
  tasks: ReadonlyArray<Pick<BoardTask, 'id' | 'column' | 'sprintId'>>,
): { met: boolean; missingIds: string[] } {
  if (task.dependsOn.length === 0) {
    return { met: true, missingIds: [] };
  }
  const missingIds = task.dependsOn.filter((depId) => {
    const dep = tasks.find((t) => t.id === depId);
    if (!dep) return true;
    const sameSprint = Boolean(task.sprintId && dep.sprintId === task.sprintId);
    return sameSprint
      ? dep.column !== 'review' && dep.column !== 'done'
      : dep.column !== 'done';
  });
  return { met: missingIds.length === 0, missingIds };
}

export const BoardDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  projectName: z.string().min(1),
  sprintGoal: z.string(),
  revision: z.number().int().nonnegative(),
  tasks: z.array(BoardTaskSchema),
});
export type BoardDocument = z.infer<typeof BoardDocumentSchema>;

export const TaskMailSchema = z.object({
  id: z.string().min(1),
  taskId: SafeEntityIdSchema,
  fromAgentId: SafeEntityIdSchema,
  toAgentId: SafeEntityIdSchema,
  speechAct: SpeechActSchema,
  subject: z.string().min(1),
  body: z.string(),
  createdAt: IsoTimestampSchema,
});
export type TaskMail = z.infer<typeof TaskMailSchema>;

export const AgentAvatarConfigSchema: z.ZodType<AgentAvatarConfig> = z.object({
  skinTone: z.string().min(4).max(16),
  hairStyle: z.enum(['short', 'parted', 'bob', 'curly', 'bun', 'fade']),
  hairColor: z.string().min(4).max(16),
  outfitStyle: z.enum(['hoodie', 'blazer', 'turtleneck', 'vest', 'utility']),
  accentColor: z.string().min(4).max(16),
  accessory: z.enum(['none', 'glasses', 'headset', 'chai_mug']),
});

export const ProviderIdSchema = z.enum([
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'groq',
  'airouter',
  'ollama',
]);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const ExecutionModeSchema: z.ZodType<ExecutionMode> = z.enum([
  'native_byok',
  'opencode_pty',
  'agy_cli',
  'demo_scripted',
]);

export const AgentRosterEntrySchema = z.object({
  agentId: SafeEntityIdSchema,
  displayName: z.string().min(1),
  roleId: SafeEntityIdSchema,
  executionMode: ExecutionModeSchema,
  provider: ProviderIdSchema.optional(),
  model: z.string().min(1).optional(),
  avatar: AgentAvatarConfigSchema,
  hiredAt: IsoTimestampSchema,
});
export type AgentRosterEntry = z.infer<typeof AgentRosterEntrySchema>;

export const AgentRosterDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  agents: z.array(AgentRosterEntrySchema),
});
export type AgentRosterDocument = z.infer<typeof AgentRosterDocumentSchema>;

export const PtyProcessIdentitySchema = z.object({
  agentId: SafeEntityIdSchema,
  pid: z.number().int().positive(),
  startedAt: IsoTimestampSchema,
  executablePath: z.string().min(1),
});
export type PtyProcessIdentity = z.infer<typeof PtyProcessIdentitySchema>;

export const AgentCursorSchema = z.object({
  agentId: SafeEntityIdSchema,
  lastMailId: z.string().min(1).nullable(),
  lastTurnAt: IsoTimestampSchema.nullable(),
  activeTaskId: SafeEntityIdSchema.nullable(),
  activeWorktreePath: z.string().min(1).nullable(),
  ptyIdentity: PtyProcessIdentitySchema.nullable().optional(),
});
export type AgentCursor = z.infer<typeof AgentCursorSchema>;

function escapeMarkdownCell(input: string): string {
  return input.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

/**
 * Deterministically renders `.bhaaratxa/board.md` from canonical `BoardDocument`.
 * `board.md` is strictly write-only derived output and is never parsed back.
 */
export function renderBoardMarkdown(board: BoardDocument): string {
  const lines: string[] = [
    `# ${board.projectName} — Sprint Board`,
    '',
    `- **Sprint Goal:** ${board.sprintGoal || 'Unset'}`,
    `- **Board Revision:** ${board.revision}`,
    `- **Task Count:** ${board.tasks.length}`,
    '',
    '| ID | Column | Priority | Assignee | Reviewer | Depends On | Title |',
    '|---|---|---|---|---|---|---|',
  ];

  for (const task of board.tasks) {
    const deps = task.dependsOn.length > 0 ? task.dependsOn.join(', ') : '-';
    lines.push(
      `| ${escapeMarkdownCell(task.id)} | ${task.column} | ${task.priority} | ${escapeMarkdownCell(task.assigneeId ?? '-')} | ${escapeMarkdownCell(task.reviewerId ?? '-')} | ${escapeMarkdownCell(deps)} | ${escapeMarkdownCell(task.title)} |`,
    );
  }

  lines.push('');
  return lines.join('\n');
}
