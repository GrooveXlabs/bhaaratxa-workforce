/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SpeechActSchema, SafeEntityIdSchema, type SpeechAct } from '@shared/busTypes';
import { writeAtomic } from '../../bus/atomicFs';
import { WorkspaceBus, type MemorySectionHeading } from '../../bus/workspaceBus';
import { readContainedText, safeResolve } from '../../security/fsContainment';
import { ApprovalGate } from '../approvalGate';
import type { ProviderToolSpec } from './providers/types';

export interface ToolExecutionContext {
  agentId: string;
  taskId?: string | null;
  worktreeRoot: string;
  bus: WorkspaceBus;
  approvalGate: ApprovalGate;
  signal?: AbortSignal;
  onWorkspaceWrite?: () => void;
  onTaskMailSent?: () => void;
  onMemoryUpdated?: () => void;
}

const MAX_SEARCH_MATCHES = 100;
const MAX_SHELL_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
const MAX_SHELL_TIMEOUT_MS = 120_000;
const MAX_LIST_DEPTH = 5;
const SENSITIVE_ENV_RE = /^(?:.*(?:API_KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|AUTH_HEADER|PRIVATE_KEY).*|BHAARATXA_.*)$/i;
const ALLOWED_MEMORY_SECTIONS = new Set<MemorySectionHeading>([
  '## Architecture Decisions',
  '## Active Constraints',
  '## Recent Context',
]);

export const NATIVE_AGENT_TOOLS: readonly ProviderToolSpec[] = [
  {
    name: 'read_file',
    description: 'Read a UTF-8 file inside the bound git worktree (or read-only .bhaaratxa/memory/ and .bhaaratxa/board.json).',
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        startLine: { type: 'number' },
        endLine: { type: 'number' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Atomically write UTF-8 file contents inside the bound git worktree.',
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Apply an exact string replacement inside an existing file in the bound git worktree.',
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        target: { type: 'string' },
        replacement: { type: 'string' },
      },
      required: ['path', 'target', 'replacement'],
    },
  },
  {
    name: 'list_dir',
    description: 'List files and directories inside the bound git worktree (excludes .git and node_modules).',
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        depth: { type: 'number' },
      },
    },
  },
  {
    name: 'search_code',
    description: 'Search text across files inside the bound git worktree (capped at 100 matches).',
    jsonSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        glob: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'run_shell',
    description: 'Execute a shell command inside the bound git worktree after human approval.',
    jsonSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeoutMs: { type: 'number' },
      },
      required: ['command'],
    },
  },
  {
    name: 'send_task_mail',
    description: 'Send a structured TaskMail message to another agent or the founder through WorkspaceBus.',
    jsonSchema: {
      type: 'object',
      properties: {
        toAgentId: { type: 'string' },
        taskId: { type: 'string' },
        speechAct: { type: 'string', enum: ['assign', 'handoff', 'question', 'review_request', 'approve', 'reject', 'status'] },
        subject: { type: 'string' },
        body: { type: 'string' },
      },
      required: ['toAgentId', 'taskId', 'speechAct', 'subject', 'body'],
    },
  },
  {
    name: 'update_memory',
    description: 'Append a note to company or agent-private memory via WorkspaceBus.',
    jsonSchema: {
      type: 'object',
      properties: {
        scope: { type: 'string', enum: ['agent', 'company'] },
        section: { type: 'string', enum: ['## Architecture Decisions', '## Active Constraints', '## Recent Context'] },
        content: { type: 'string' },
      },
      required: ['scope', 'section', 'content'],
    },
  },
];

/** Returns a sanitized copy of `process.env` stripping parent secrets prior to child shell execution. */
export function buildScrubbedShellEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const scrubbed: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined || SENSITIVE_ENV_RE.test(key)) {
      continue;
    }
    scrubbed[key] = value;
  }
  return scrubbed;
}

function killShellTree(pid: number): void {
  if (pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.unref();
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already exited.
    }
  }
}

function readWorktreeOrSharedBusFile(ctx: ToolExecutionContext, requestedPath: string): string {
  const norm = requestedPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (norm === '.bhaaratxa/board.json') {
    return readContainedText(ctx.bus.busRoot, 'board.json');
  }
  if (norm.startsWith('.bhaaratxa/memory/')) {
    return readContainedText(ctx.bus.busRoot, norm.slice('.bhaaratxa/'.length));
  }
  return readContainedText(ctx.worktreeRoot, requestedPath);
}

function listContainedDirectory(worktreeRoot: string, relDir: string, maxDepth: number): string[] {
  const startDir = relDir === '.' || relDir === '' ? safeResolve(worktreeRoot, '.') : safeResolve(worktreeRoot, relDir);
  const results: string[] = [];

  function walk(dir: string, relPrefix: string, depth: number): void {
    if (depth > maxDepth || results.length >= 500) {
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.bhaaratxa') {
        continue;
      }
      if (entry.isSymbolicLink()) {
        continue;
      }
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        results.push(`${nextRel}/`);
        walk(path.join(dir, entry.name), nextRel, depth + 1);
      } else if (entry.isFile()) {
        results.push(nextRel);
      }
      if (results.length >= 500) {
        return;
      }
    }
  }

  walk(startDir, relDir === '.' ? '' : relDir.replace(/\\/g, '/').replace(/\/+$/, ''), 0);
  return results;
}

function searchWorktreeCode(worktreeRoot: string, query: string, globFilter?: string): Array<{ file: string; line: number; text: string }> {
  if (!query) {
    throw new Error('search_code query must be non-empty.');
  }
  const matches: Array<{ file: string; line: number; text: string }> = [];
  const extFilter = globFilter?.startsWith('*.') ? globFilter.slice(1).toLowerCase() : null;

  function scanDir(dir: string, relPrefix: string): void {
    if (matches.length >= MAX_SEARCH_MATCHES) {
      return;
    }
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === 'node_modules' || entry.isSymbolicLink()) {
        continue;
      }
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath, nextRel);
      } else if (entry.isFile()) {
        if (extFilter && !entry.name.toLowerCase().endsWith(extFilter)) {
          continue;
        }
        try {
          const content = readContainedText(worktreeRoot, nextRel, 1024 * 1024);
          const lines = content.split(/\r?\n/);
          for (let i = 0; i < lines.length; i += 1) {
            if (lines[i]!.includes(query)) {
              matches.push({ file: nextRel, line: i + 1, text: lines[i]!.slice(0, 240) });
              if (matches.length >= MAX_SEARCH_MATCHES) {
                return;
              }
            }
          }
        } catch {
          // Skip unreadable or oversized binary files gracefully.
        }
      }
    }
  }

  scanDir(safeResolve(worktreeRoot, '.'), '');
  return matches;
}

function execContainedShell(
  cwd: string,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      detached: process.platform !== 'win32',
      windowsHide: true,
      env: buildScrubbedShellEnv(),
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let timedOut = false;

    const appendBounded = (prev: string, chunk: Buffer): string => {
      if (Buffer.byteLength(prev, 'utf8') >= MAX_SHELL_OUTPUT_BYTES) {
        return prev;
      }
      return (prev + chunk.toString('utf8')).slice(0, MAX_SHELL_OUTPUT_BYTES);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killShellTree(child.pid);
    }, timeoutMs);

    const onAbort = (): void => {
      if (child.pid) killShellTree(child.pid);
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf = appendBounded(stdoutBuf, chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf = appendBounded(stderrBuf, chunk);
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: code ?? 1,
        stdout: stdoutBuf,
        stderr: stderrBuf,
        timedOut,
      });
    });
  });
}

/** Executes one of the 8 sandboxed worktree/bus tools requested by a native agent turn. */
export async function executeNativeTool(
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<string> {
  switch (toolName) {
    case 'read_file': {
      const targetPath = String(rawArgs.path ?? '');
      const text = readWorktreeOrSharedBusFile(ctx, targetPath);
      const startLine = typeof rawArgs.startLine === 'number' ? Math.max(1, Math.floor(rawArgs.startLine)) : 1;
      const lines = text.split(/\r?\n/);
      const endLine = typeof rawArgs.endLine === 'number' ? Math.min(lines.length, Math.floor(rawArgs.endLine)) : lines.length;
      return JSON.stringify({ path: targetPath, totalLines: lines.length, content: lines.slice(startLine - 1, endLine).join('\n') });
    }

    case 'write_file': {
      const targetPath = String(rawArgs.path ?? '');
      const content = String(rawArgs.content ?? '');
      const safeTarget = safeResolve(ctx.worktreeRoot, targetPath);
      await writeAtomic(safeTarget, content);
      ctx.onWorkspaceWrite?.();
      return JSON.stringify({ ok: true, path: targetPath, bytes: Buffer.byteLength(content, 'utf8') });
    }

    case 'edit_file': {
      const targetPath = String(rawArgs.path ?? '');
      const targetStr = String(rawArgs.target ?? '');
      const replacement = String(rawArgs.replacement ?? '');
      if (targetStr.length === 0) {
        throw new Error('edit_file target must be a non-empty string.');
      }
      const current = readContainedText(ctx.worktreeRoot, targetPath);
      const idx = current.indexOf(targetStr);
      if (idx === -1) {
        throw new Error(`Target snippet not found in "${targetPath}".`);
      }
      const updated = current.slice(0, idx) + replacement + current.slice(idx + targetStr.length);
      const safeTarget = safeResolve(ctx.worktreeRoot, targetPath);
      await writeAtomic(safeTarget, updated);
      ctx.onWorkspaceWrite?.();
      return JSON.stringify({ ok: true, path: targetPath });
    }

    case 'list_dir': {
      const relPath = typeof rawArgs.path === 'string' && rawArgs.path.length > 0 ? rawArgs.path : '.';
      const depth = typeof rawArgs.depth === 'number'
        ? Math.max(0, Math.min(MAX_LIST_DEPTH, Math.floor(rawArgs.depth)))
        : 2;
      const entries = listContainedDirectory(ctx.worktreeRoot, relPath, depth);
      return JSON.stringify({ path: relPath, entries });
    }

    case 'search_code': {
      const query = String(rawArgs.query ?? '');
      const glob = typeof rawArgs.glob === 'string' ? rawArgs.glob : undefined;
      const matches = searchWorktreeCode(ctx.worktreeRoot, query, glob);
      return JSON.stringify({ count: matches.length, matches });
    }

    case 'run_shell': {
      const command = String(rawArgs.command ?? '');
      const timeoutMs = typeof rawArgs.timeoutMs === 'number'
        ? Math.max(100, Math.min(MAX_SHELL_TIMEOUT_MS, Math.floor(rawArgs.timeoutMs)))
        : DEFAULT_SHELL_TIMEOUT_MS;
      const outcome = await ctx.approvalGate.requestApproval({
        agentId: ctx.agentId,
        action: 'run_shell',
        preview: command,
        cwd: ctx.worktreeRoot,
        signal: ctx.signal,
      });
      if (outcome.decision === 'reject') {
        throw new Error(`Shell command rejected by approval gate: ${outcome.reason ?? 'user rejected'}`);
      }
      const res = await execContainedShell(ctx.worktreeRoot, command, timeoutMs, ctx.signal);
      return JSON.stringify(res);
    }

    case 'send_task_mail': {
      const toAgentId = SafeEntityIdSchema.parse(rawArgs.toAgentId);
      const taskId = SafeEntityIdSchema.parse(rawArgs.taskId);
      const speechAct: SpeechAct = SpeechActSchema.parse(rawArgs.speechAct);
      const subject = String(rawArgs.subject ?? '');
      const body = String(rawArgs.body ?? '');
      const filename = await ctx.bus.sendTaskMail({
        fromAgentId: ctx.agentId,
        toAgentId,
        taskId,
        speechAct,
        subject,
        body,
      });
      ctx.onTaskMailSent?.();
      return JSON.stringify({ ok: true, filename, toAgentId, taskId, speechAct });
    }

    case 'update_memory': {
      const scope = rawArgs.scope === 'company' ? 'company' : 'agent';
      const section = String(rawArgs.section ?? '') as MemorySectionHeading;
      if (!ALLOWED_MEMORY_SECTIONS.has(section)) {
        throw new Error(`Unsupported memory section "${section}".`);
      }
      const content = String(rawArgs.content ?? '');
      await ctx.bus.appendMemory(scope, section, content, ctx.agentId);
      ctx.onMemoryUpdated?.();
      return JSON.stringify({ ok: true, scope, section });
    }

    default:
      throw new Error(`Unknown sandbox tool "${toolName}".`);
  }
}
