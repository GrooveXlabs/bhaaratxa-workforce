// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  AGENT_MEMORY_MAX_BYTES,
  AgentCursorSchema,
  AgentRosterDocumentSchema,
  BoardDocumentSchema,
  COMPANY_MEMORY_MAX_BYTES,
  areTaskDependenciesMet,
  renderBoardMarkdown,
  SafeEntityIdSchema,
  TaskMailSchema,
  type AgentCursor,
  type AgentRosterDocument,
  type AgentRosterEntry,
  type BoardDocument,
  type BoardTask,
  type TaskColumn,
  type TaskMail,
} from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import { readContainedText, safeResolve } from '../security/fsContainment';
import { readJsonWithQuarantine, renameWithWin32Retry, writeAtomic } from './atomicFs';
import { withFileLock } from './fileLock';
import { GitStateCommitter, type GitCommitterOptions } from './gitCommitter';
import { registerGitInfoExclude } from './worktreeManager';

export interface WorkspaceBusOptions {
  projectName?: string;
  sprintGoal?: string;
  committerOptions?: GitCommitterOptions;
  onCorruptRecovered?: (notice: {
    file: string;
    quarantinePath: string;
    restoredFromHistory: boolean;
    ts: string;
  }) => void;
}

const DEFAULT_MEMORY_SECTIONS = [
  '## Architecture Decisions',
  '## Active Constraints',
  '## Recent Context',
] as const;

export type MemorySectionHeading = (typeof DEFAULT_MEMORY_SECTIONS)[number];

function buildInitialMemoryMarkdown(title: string): string {
  return [
    `# ${title}`,
    '',
    '## Architecture Decisions',
    '',
    '## Active Constraints',
    '',
    '## Recent Context',
    '',
  ].join('\n');
}

function compactMemorySectionToByteBudget(markdown: string, maxBytes: number): string {
  if (Buffer.byteLength(markdown, 'utf8') <= maxBytes) {
    return markdown;
  }

  const lines = markdown.split('\n');
  while (Buffer.byteLength(lines.join('\n'), 'utf8') > maxBytes) {
    const bulletIdx = lines.findIndex((line) => line.startsWith('- '));
    if (bulletIdx === -1) {
      break;
    }
    lines.splice(bulletIdx, 1);
  }
  return lines.join('\n');
}

export class BoardRevisionConflictError extends Error {
  readonly code = 'BOARD_REVISION_CONFLICT';
  readonly expectedRevision: number;
  readonly actualRevision: number;

  constructor(expectedRevision: number, actualRevision: number) {
    super(
      `Board revision conflict: expected ${expectedRevision}, found ${actualRevision}. Reload the board and retry.`,
    );
    this.name = 'BoardRevisionConflictError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

function sanitizeLockKey(key: string): string {
  return key.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 120);
}

function insertIntoMarkdownSection(
  markdown: string,
  section: MemorySectionHeading,
  bulletLine: string,
  maxBytes: number,
): string {
  const normalized = markdown.trim().length > 0
    ? markdown
    : buildInitialMemoryMarkdown('Working Memory');

  const lines = normalized.split(/\r?\n/);
  const headingIdx = lines.findIndex((l) => l.trim() === section);
  const formattedBullet = bulletLine.startsWith('- ') ? bulletLine : `- ${bulletLine}`;

  if (headingIdx === -1) {
    lines.push('', section, formattedBullet, '');
  } else {
    let insertAt = lines.length;
    for (let i = headingIdx + 1; i < lines.length; i += 1) {
      if (lines[i]!.startsWith('## ')) {
        insertAt = i;
        break;
      }
    }
    while (insertAt > headingIdx + 1 && lines[insertAt - 1]!.trim() === '') {
      insertAt -= 1;
    }
    lines.splice(insertAt, 0, formattedBullet);
  }

  return compactMemorySectionToByteBudget(`${lines.join('\n').replace(/\n+$/, '')}\n`, maxBytes);
}

/**
 * Coordinates `.bhaaratxa/` board state, derived `board.md`, agent rosters, mail queues,
 * soft-capped memory files, append-only event audit logs, and single-writer Git commits.
 */
export class WorkspaceBus {
  readonly projectRoot: string;
  readonly busRoot: string;
  readonly committer: GitStateCommitter;
  private readonly projectName: string;
  private readonly initialSprintGoal: string;
  private readonly onCorruptRecovered?: WorkspaceBusOptions['onCorruptRecovered'];
  private readonly domainLocks = new Map<string, Promise<void>>();
  private readonly heldLockKeys = new AsyncLocalStorage<Set<string>>();
  private readonly lockRoot: string;
  private readonly mailSubscribers = new Set<(mail: TaskMail, filename: string) => void>();

  onMailSent(listener: (mail: TaskMail, filename: string) => void): () => void {
    this.mailSubscribers.add(listener);
    return () => this.mailSubscribers.delete(listener);
  }

  constructor(projectRoot: string, options: WorkspaceBusOptions = {}) {
    this.projectRoot = path.resolve(projectRoot);
    this.busRoot = path.join(this.projectRoot, '.bhaaratxa');
    this.lockRoot = path.join(this.busRoot, 'locks');
    this.projectName = options.projectName ?? path.basename(this.projectRoot);
    this.initialSprintGoal = options.sprintGoal ?? '';
    this.onCorruptRecovered = options.onCorruptRecovered;
    this.committer = new GitStateCommitter(this.busRoot, {
      ...options.committerOptions,
      onLockRecovered: async (lockPath, ageMs) => {
        await this.appendEvent({
          type: 'agent.lifecycle',
          ts: new Date().toISOString(),
          agentId: 'system-bus',
          mode: 'demo_scripted',
          state: 'working',
          detail: `Recovered stale Git index.lock (${path.basename(lockPath)}, age ${ageMs}ms)`,
        });
        await options.committerOptions?.onLockRecovered?.(lockPath, ageMs);
      },
    });
  }

  /** Initializes `.bhaaratxa/` directory layout, Git ledger, exclusions, and baseline files. */
  async init(): Promise<void> {
    await fs.promises.mkdir(path.join(this.busRoot, 'memory'), { recursive: true });
    await fs.promises.mkdir(path.join(this.busRoot, 'agents'), { recursive: true });
    await registerGitInfoExclude(this.projectRoot);
    await this.committer.ensureInitialized();

    const boardPath = safeResolve(this.busRoot, 'board.json');
    if (!fs.existsSync(boardPath)) {
      const initialBoard: BoardDocument = {
        schemaVersion: 1,
        projectName: this.projectName,
        sprintGoal: this.initialSprintGoal,
        revision: 0,
        tasks: [],
      };
      await this.writeBoardAndDerivedFiles(initialBoard);
    }

    const rosterPath = safeResolve(this.busRoot, 'roster.json');
    if (!fs.existsSync(rosterPath)) {
      const initialRoster: AgentRosterDocument = { schemaVersion: 1, agents: [] };
      await writeAtomic(rosterPath, `${JSON.stringify(initialRoster, null, 2)}\n`);
    }

    const companyMemPath = safeResolve(this.busRoot, path.posix.join('memory', 'company.md'));
    if (!fs.existsSync(companyMemPath)) {
      await writeAtomic(companyMemPath, buildInitialMemoryMarkdown(`${this.projectName} Shared Memory`));
    }

    const eventsPath = safeResolve(this.busRoot, 'events.jsonl');
    if (!fs.existsSync(eventsPath)) {
      await writeAtomic(eventsPath, '');
    }

    await this.committer.requestCommit('Initialize .bhaaratxa workspace bus');
    await this.committer.flush();
  }

  async loadBoard(): Promise<BoardDocument> {
    const boardPath = safeResolve(this.busRoot, 'board.json');
    const result = await readJsonWithQuarantine<BoardDocument>(boardPath, {
      validate: (raw) => BoardDocumentSchema.parse(raw),
      recoverFromHistory: () => this.committer.readHeadFile('board.json'),
      createFallback: () => ({
        schemaVersion: 1,
        projectName: this.projectName,
        sprintGoal: this.initialSprintGoal,
        revision: 0,
        tasks: [],
      }),
    });

    if (result.status === 'missing') {
      const fallback: BoardDocument = {
        schemaVersion: 1,
        projectName: this.projectName,
        sprintGoal: this.initialSprintGoal,
        revision: 0,
        tasks: [],
      };
      await this.writeBoardAndDerivedFiles(fallback);
      return fallback;
    }

    if (result.status === 'recovered_history' || result.status === 'recovered_default') {
      const restoredFromHistory = result.status === 'recovered_history';
      await writeAtomic(safeResolve(this.busRoot, 'board.md'), renderBoardMarkdown(result.data));
      this.onCorruptRecovered?.({
        file: 'board.json',
        quarantinePath: result.quarantinePath,
        restoredFromHistory,
        ts: new Date().toISOString(),
      });
      await this.committer.requestCommit(
        restoredFromHistory ? 'Restore board.json from Git HEAD after quarantine' : 'Reset board.json fallback after quarantine',
        ['board.json', 'board.md'],
      );
      return result.data;
    }

    return result.data;
  }

  async saveBoard(board: BoardDocument, reason = 'Update sprint board'): Promise<BoardDocument> {
    return this.withLock('board', () => this.saveBoardLocked(board, reason));
  }

  /** Caller must already hold the `board` lock. Enforces compare-and-swap on `revision`. */
  async saveBoardLocked(board: BoardDocument, reason: string): Promise<BoardDocument> {
    const current = await this.loadBoard();
    if (current.revision !== board.revision) {
      throw new BoardRevisionConflictError(board.revision, current.revision);
    }
    const nextBoard: BoardDocument = BoardDocumentSchema.parse({
      ...board,
      revision: board.revision + 1,
    });
    await this.writeBoardAndDerivedFiles(nextBoard);
    await this.committer.requestCommit(reason, ['board.json', 'board.md']);
    return nextBoard;
  }

  async upsertTask(task: BoardTask): Promise<BoardTask> {
    const parsedTask = BoardDocumentSchema.shape.tasks.element.parse(task);
    return this.withLock('board', async () => {
      const board = await this.loadBoard();
      const idx = board.tasks.findIndex((t) => t.id === parsedTask.id);
      const updatedTasks = [...board.tasks];
      if (idx === -1) {
        updatedTasks.push(parsedTask);
      } else {
        updatedTasks[idx] = parsedTask;
      }
      await this.saveBoardLocked({ ...board, tasks: updatedTasks }, `Upsert task ${parsedTask.id} (${parsedTask.column})`);
      return parsedTask;
    });
  }

  /** Deletes a Kanban task and strips any dangling `dependsOn` references to it across remaining tasks. */
  async deleteTask(taskId: string): Promise<boolean> {
    SafeEntityIdSchema.parse(taskId);
    return this.withLock('board', async () => {
      const board = await this.loadBoard();
      if (!board.tasks.some((t) => t.id === taskId)) {
        return false;
      }
      const nextTasks = board.tasks
        .filter((t) => t.id !== taskId)
        .map((t) => (t.dependsOn.includes(taskId) ? { ...t, dependsOn: t.dependsOn.filter((d) => d !== taskId) } : t));
      await this.saveBoardLocked({ ...board, tasks: nextTasks }, `Delete task ${taskId}`);
      return true;
    });
  }

  /** Acquires the cross-process board lock so atomic multi-step task creations/mutations never collide. */
  async withBoardLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.withLock('board', fn);
  }

  /** Allocates the next unique `BW-NNN` task ID inside a locked `board.json` mutation. */
  allocateNextTaskId(board: BoardDocument, prefix = 'BW'): string {
    let maxNum = 100;
    const re = new RegExp(`^${prefix}-(\\d+)$`);
    for (const task of board.tasks) {
      const m = re.exec(task.id);
      if (m) {
        const parsed = Number.parseInt(m[1]!, 10);
        if (Number.isFinite(parsed) && parsed > maxNum) {
          maxNum = parsed;
        }
      }
    }
    let nextNum = maxNum + 1;
    while (board.tasks.some((t) => t.id === `${prefix}-${nextNum}`)) {
      nextNum += 1;
    }
    return `${prefix}-${nextNum}`;
  }

  async createTaskLocked(
    input: Omit<BoardTask, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
    reason?: string,
  ): Promise<BoardTask> {
    return this.withLock('board', async () => {
      const board = await this.loadBoard();
      const id = input.id ?? this.allocateNextTaskId(board);
      const now = new Date().toISOString();
      const task = BoardDocumentSchema.shape.tasks.element.parse({
        ...input,
        id,
        createdAt: now,
        updatedAt: now,
      });
      const updatedTasks = board.tasks.some((t) => t.id === id)
        ? board.tasks.map((t) => (t.id === id ? task : t))
        : [...board.tasks, task];
      await this.saveBoardLocked({ ...board, tasks: updatedTasks }, reason ?? `Create task ${task.id}`);
      return task;
    });
  }

  async transitionTaskColumn(taskId: string, nextColumn: TaskColumn, assigneeId?: string | null): Promise<BoardTask> {
    SafeEntityIdSchema.parse(taskId);
    return this.withLock('board', async () => {
      const board = await this.loadBoard();
      const idx = board.tasks.findIndex((t) => t.id === taskId);
      if (idx === -1) {
        throw new Error(`Board task "${taskId}" does not exist.`);
      }

      const current = board.tasks[idx]!;
      if (nextColumn === 'in_progress' && current.dependsOn.length > 0) {
        const depCheck = areTaskDependenciesMet(current, board.tasks);
        if (!depCheck.met) {
          throw new Error(
            `Task "${taskId}" cannot enter in_progress until dependencies settle (review/done): ${depCheck.missingIds.join(', ')}`,
          );
        }
      }

      const updated: BoardTask = {
        ...current,
        column: nextColumn,
        assigneeId: assigneeId !== undefined ? assigneeId : current.assigneeId,
        updatedAt: new Date().toISOString(),
      };

      const nextTasks = [...board.tasks];
      nextTasks[idx] = updated;
      await this.saveBoardLocked({ ...board, tasks: nextTasks }, `Transition ${taskId} -> ${nextColumn}`);
      return updated;
    });
  }

  async loadRoster(): Promise<AgentRosterDocument> {
    const rosterPath = safeResolve(this.busRoot, 'roster.json');
    const result = await readJsonWithQuarantine<AgentRosterDocument>(rosterPath, {
      validate: (raw) => AgentRosterDocumentSchema.parse(raw),
      recoverFromHistory: () => this.committer.readHeadFile('roster.json'),
      createFallback: () => ({ schemaVersion: 1, agents: [] }),
    });

    if (result.status === 'missing') {
      return { schemaVersion: 1, agents: [] };
    }

    if (result.status === 'recovered_history' || result.status === 'recovered_default') {
      this.onCorruptRecovered?.({
        file: 'roster.json',
        quarantinePath: result.quarantinePath,
        restoredFromHistory: result.status === 'recovered_history',
        ts: new Date().toISOString(),
      });
      await this.committer.requestCommit('Recover roster.json after quarantine', ['roster.json']);
    }

    return result.data;
  }

  async registerAgent(entry: AgentRosterEntry): Promise<AgentRosterEntry> {
    const validated = AgentRosterDocumentSchema.shape.agents.element.parse(entry);
    return this.withLock('roster', async () => {
      const roster = await this.loadRoster();
      if (roster.agents.some((a) => a.agentId === validated.agentId)) {
        throw new Error(`Agent "${validated.agentId}" is already registered.`);
      }

      const agentDirRel = path.posix.join('agents', validated.agentId);
      const agentDir = safeResolve(this.busRoot, agentDirRel);
      await fs.promises.mkdir(path.join(agentDir, 'inbox', '.done'), { recursive: true });
      await fs.promises.mkdir(path.join(agentDir, 'outbox'), { recursive: true });

      const memoryRel = path.posix.join(agentDirRel, 'memory.md');
      await writeAtomic(
        safeResolve(this.busRoot, memoryRel),
        buildInitialMemoryMarkdown(`${validated.displayName} (${validated.agentId}) Memory`),
      );

      const initialCursor: AgentCursor = {
        agentId: validated.agentId,
        lastMailId: null,
        lastTurnAt: null,
        activeTaskId: null,
        activeWorktreePath: null,
        ptyIdentity: null,
      };
      const cursorRel = path.posix.join(agentDirRel, 'cursor.json');
      await writeAtomic(safeResolve(this.busRoot, cursorRel), `${JSON.stringify(initialCursor, null, 2)}\n`);

      const updatedRoster: AgentRosterDocument = {
        schemaVersion: 1,
        agents: [...roster.agents, validated],
      };
      await writeAtomic(safeResolve(this.busRoot, 'roster.json'), `${JSON.stringify(updatedRoster, null, 2)}\n`);
      await this.committer.requestCommit(`Hire agent ${validated.agentId}`, ['roster.json', memoryRel, cursorRel]);
      return validated;
    });
  }

  /**
   * Unregisters an AI employee from `roster.json` (freeing tier slots) and clears dangling
   * assignees on pending (`backlog` / `todo` / `blocked`) tasks while preserving `review`/`done` history.
   */
  async removeAgent(agentId: string): Promise<AgentRosterEntry | null> {
    SafeEntityIdSchema.parse(agentId);
    const removed = await this.withLock('roster', async () => {
      const roster = await this.loadRoster();
      const target = roster.agents.find((a) => a.agentId === agentId) ?? null;
      if (!target) {
        return null;
      }
      const updatedRoster: AgentRosterDocument = {
        schemaVersion: 1,
        agents: roster.agents.filter((a) => a.agentId !== agentId),
      };
      await writeAtomic(safeResolve(this.busRoot, 'roster.json'), `${JSON.stringify(updatedRoster, null, 2)}\n`);
      await this.committer.requestCommit(`Remove agent ${agentId}`, ['roster.json']);
      return target;
    });

    if (!removed) {
      return null;
    }

    await this.withLock('board', async () => {
      const board = await this.loadBoard();
      let changed = false;
      const now = new Date().toISOString();
      const nextTasks = board.tasks.map((task) => {
        if (task.assigneeId === agentId && task.column !== 'done' && task.column !== 'review') {
          changed = true;
          return { ...task, assigneeId: null, updatedAt: now };
        }
        return task;
      });
      if (changed) {
        await this.saveBoardLocked({ ...board, tasks: nextTasks }, `Unassign open tasks for removed agent ${agentId}`);
      }
    });

    return removed;
  }

  async getCursor(agentId: string): Promise<AgentCursor> {
    SafeEntityIdSchema.parse(agentId);
    const cursorRel = path.posix.join('agents', agentId, 'cursor.json');
    const raw = readContainedText(this.busRoot, cursorRel);
    return AgentCursorSchema.parse(JSON.parse(raw));
  }

  async updateCursor(agentId: string, patch: Partial<Omit<AgentCursor, 'agentId'>>): Promise<AgentCursor> {
    SafeEntityIdSchema.parse(agentId);
    const cursorRel = path.posix.join('agents', agentId, 'cursor.json');
    const cursorPath = safeResolve(this.busRoot, cursorRel);
    let current: AgentCursor;
    if (fs.existsSync(cursorPath)) {
      current = AgentCursorSchema.parse(JSON.parse(readContainedText(this.busRoot, cursorRel)));
    } else {
      current = {
        agentId,
        lastMailId: null,
        lastTurnAt: null,
        activeTaskId: null,
        activeWorktreePath: null,
        ptyIdentity: null,
      };
    }

    const updated = AgentCursorSchema.parse({ ...current, ...patch, agentId });
    await writeAtomic(cursorPath, `${JSON.stringify(updated, null, 2)}\n`);
    return updated;
  }

  /** Delivers a validated `TaskMail` atomically from sender outbox to recipient inbox. */
  async sendTaskMail(input: Omit<TaskMail, 'id' | 'createdAt'> & { id?: string; createdAt?: string }): Promise<string> {
    const createdAt = input.createdAt ?? new Date().toISOString();
    const id = input.id ?? `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
    const mail: TaskMail = TaskMailSchema.parse({ ...input, id, createdAt });

    const filename = `${Date.now()}-${mail.id}.json`;
    const inboxRel = path.posix.join('agents', mail.toAgentId, 'inbox', filename);
    const outboxRel = path.posix.join('agents', mail.fromAgentId, 'outbox', filename);

    await fs.promises.mkdir(safeResolve(this.busRoot, path.posix.join('agents', mail.toAgentId, 'inbox', '.done')), {
      recursive: true,
    });
    await fs.promises.mkdir(safeResolve(this.busRoot, path.posix.join('agents', mail.fromAgentId, 'outbox')), {
      recursive: true,
    });

    const payload = `${JSON.stringify(mail, null, 2)}\n`;
    await writeAtomic(safeResolve(this.busRoot, outboxRel), payload);
    await writeAtomic(safeResolve(this.busRoot, inboxRel), payload);

    await this.appendEvent({
      type: 'mail.sent',
      ts: createdAt,
      fromAgentId: mail.fromAgentId,
      toAgentId: mail.toAgentId,
      taskId: mail.taskId,
      speechAct: mail.speechAct,
    });

    await this.committer.requestCommit(`Mail ${mail.speechAct} ${mail.fromAgentId} -> ${mail.toAgentId}`, [
      outboxRel,
      inboxRel,
    ]);
    for (const listener of this.mailSubscribers) {
      listener(mail, filename);
    }
    return filename;
  }

  /** Lists pending incoming mail filenames in chronological order (excluding `.done/`). */
  async listPendingInbox(agentId: string): Promise<Array<{ filename: string; mail: TaskMail }>> {
    SafeEntityIdSchema.parse(agentId);
    const inboxDir = safeResolve(this.busRoot, path.posix.join('agents', agentId, 'inbox'));
    const entries = await fs.promises.readdir(inboxDir, { withFileTypes: true });
    const jsonFiles = entries
      .filter((e) => e.isFile() && e.name.endsWith('.json'))
      .map((e) => e.name)
      .sort();

    const items: Array<{ filename: string; mail: TaskMail }> = [];
    for (const filename of jsonFiles) {
      const rel = path.posix.join('agents', agentId, 'inbox', filename);
      const raw = readContainedText(this.busRoot, rel);
      items.push({ filename, mail: TaskMailSchema.parse(JSON.parse(raw)) });
    }
    return items;
  }

  /** Archives a pending inbox message to `inbox/.done/` only after verified delivery proof. */
  async markInboxMailConsumed(agentId: string, filename: string): Promise<void> {
    SafeEntityIdSchema.parse(agentId);
    if (!filename.endsWith('.json') || filename.includes('/') || filename.includes('\\')) {
      throw new Error(`Invalid inbox mail filename "${filename}".`);
    }
    const srcRel = path.posix.join('agents', agentId, 'inbox', filename);
    const dstRel = path.posix.join('agents', agentId, 'inbox', '.done', filename);
    const srcPath = safeResolve(this.busRoot, srcRel);
    const dstPath = safeResolve(this.busRoot, dstRel);
    const mail = TaskMailSchema.parse(JSON.parse(readContainedText(this.busRoot, srcRel)));

    await fs.promises.mkdir(path.dirname(dstPath), { recursive: true });
    await renameWithWin32Retry(srcPath, dstPath);
    await this.updateCursor(agentId, {
      lastMailId: mail.id,
      lastTurnAt: new Date().toISOString(),
    });
    await this.committer.requestCommit(`Archive consumed mail ${mail.id} for ${agentId}`, [dstRel]);
  }

  async readMemory(scope: 'company' | 'agent', agentId?: string): Promise<string> {
    if (scope === 'company') {
      return readContainedText(this.busRoot, path.posix.join('memory', 'company.md'));
    }
    if (!agentId) {
      throw new Error('agentId is required when reading agent-private memory.');
    }
    SafeEntityIdSchema.parse(agentId);
    return readContainedText(this.busRoot, path.posix.join('agents', agentId, 'memory.md'));
  }

  async appendMemory(
    scope: 'company' | 'agent',
    section: MemorySectionHeading,
    entry: string,
    agentId?: string,
  ): Promise<string> {
    const relPath = scope === 'company'
      ? path.posix.join('memory', 'company.md')
      : (() => {
          if (!agentId) throw new Error('agentId is required when updating agent memory.');
          SafeEntityIdSchema.parse(agentId);
          return path.posix.join('agents', agentId, 'memory.md');
        })();

    const maxBytes = scope === 'company' ? COMPANY_MEMORY_MAX_BYTES : AGENT_MEMORY_MAX_BYTES;
    return this.withLock(`mem:${relPath}`, async () => {
      const fullPath = safeResolve(this.busRoot, relPath);
      const existing = fs.existsSync(fullPath) ? readContainedText(this.busRoot, relPath) : '';
      const updated = insertIntoMarkdownSection(existing, section, entry, maxBytes);
      await writeAtomic(fullPath, updated);
      await this.committer.requestCommit(`Update ${scope} memory (${section})`, [relPath]);
      return updated;
    });
  }

  async appendEvent(event: AgentActivityEvent): Promise<void> {
    // High-frequency streaming token deltas belong only on the live UI stream, not disk I/O.
    if (event.type === 'agent.thought' && event.streaming) {
      return;
    }
    const eventsPath = safeResolve(this.busRoot, 'events.jsonl');
    await fs.promises.appendFile(eventsPath, `${JSON.stringify(event)}\n`, 'utf8');
  }

  async shutdown(): Promise<void> {
    await this.committer.flush();
    await this.committer.shutdown();
  }

  private withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const active = this.heldLockKeys.getStore();
    if (active?.has(key)) {
      return fn();
    }
    const lockPath = path.join(this.lockRoot, `${sanitizeLockKey(key)}.lock`);
    const run = () => {
      const nextSet = new Set(active);
      nextSet.add(key);
      return this.heldLockKeys.run(nextSet, () => withFileLock(lockPath, fn, { timeoutMs: 30_000 }));
    };
    const prev = this.domainLocks.get(key) ?? Promise.resolve();
    const next = prev.then(run, run);
    const settled = next.then(() => undefined, () => undefined);
    this.domainLocks.set(key, settled);
    return next;
  }

  private async writeBoardAndDerivedFiles(board: BoardDocument): Promise<void> {
    const boardJsonPath = safeResolve(this.busRoot, 'board.json');
    const boardMdPath = safeResolve(this.busRoot, 'board.md');
    await writeAtomic(boardJsonPath, `${JSON.stringify(board, null, 2)}\n`);
    await writeAtomic(boardMdPath, renderBoardMarkdown(board));
  }
}
