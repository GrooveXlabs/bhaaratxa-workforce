// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  BoardDocumentSchema,
  SpeechActSchema,
  SafeEntityIdSchema,
  TaskPrioritySchema,
  type BoardTask,
  type SpeechAct,
} from '@shared/busTypes';
import { BhaaratxaError } from '@shared/errors';
import { findRoleTemplate } from '@shared/roles';
import { writeAtomic } from '../../bus/atomicFs';
import { WorkspaceBus, type MemorySectionHeading } from '../../bus/workspaceBus';
import { appendExecAuditEntry, computeTextSha256, prepareExecAuditWrite } from '../../security/execAuditLedger';
import {
  assertMutableWorktreePath,
  deleteContainedFile,
  readContainedText,
  safeResolve,
} from '../../security/fsContainment';
import { ApprovalGate, tokenizeCommandArgv } from '../approvalGate';
import { extractExeFromCmdShim, quoteWin32Arg } from '../pty/openCodeBinary';
import type { ProviderToolSpec } from './providers/types';

export interface ToolExecutionContext {
  agentId: string;
  taskId?: string | null;
  sprintId?: string | null;
  dryRun?: boolean;
  auditProjectRoot?: string;
  worktreeRoot: string;
  bus: WorkspaceBus;
  approvalGate: ApprovalGate;
  signal?: AbortSignal;
  isLeadAgent?: boolean;
  onDryRunPreview?: (entry: { toolName: string; summary: string; target?: string }) => void;
  onWorkspaceWrite?: () => void;
  onTaskMailSent?: () => void;
  onMemoryUpdated?: () => void;
  onBoardUpdated?: () => void;
}

/** Structured policy/containment exception returned safely to models AND tracked as tool failures by CircuitBreaker. */
export class ToolPolicyError extends BhaaratxaError {}

const MAX_TASKS_PER_SPRINT = 12;
const MAX_TASK_DEP_DEPTH = 2;
const SKIPPED_SEARCH_DIRS = new Set([
  '.git',
  'node_modules',
  '.bhaaratxa',
  '.bhaaratxa-worktrees',
  'dist',
  'out',
  'build',
  '.next',
  'coverage',
]);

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
  {
    name: 'git_status',
    description: 'Inspect git branch and short working tree status inside the bound worktree without needing shell approval.',
    jsonSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'git_diff',
    description: 'Inspect unified git diff inside the bound worktree without needing shell approval.',
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a single file inside the bound git worktree (never deletes directories, .git, or .bhaaratxa state).',
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'create_task',
    description: 'Create a new Kanban sprint task in WorkspaceBus and assign a hired specialist engineer.',
    jsonSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        description: { type: 'string' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
        assigneeId: { type: 'string' },
        reviewerId: { type: 'string' },
        dependsOn: { type: 'array', items: { type: 'string' } },
        column: { type: 'string', enum: ['todo', 'backlog'] },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_task',
    description: 'Update an existing Kanban task status, assignee, reviewer, priority, or notes (cannot bypass Merge to mark done).',
    jsonSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        column: { type: 'string', enum: ['todo', 'backlog', 'review', 'blocked'] },
        assigneeId: { type: 'string' },
        reviewerId: { type: 'string' },
        priority: { type: 'string', enum: ['P0', 'P1', 'P2'] },
        appendNote: { type: 'string' },
      },
      required: ['taskId'],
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

async function listContainedDirectory(worktreeRoot: string, relDir: string, maxDepth: number): Promise<string[]> {
  const startDir = relDir === '.' || relDir === '' ? safeResolve(worktreeRoot, '.') : safeResolve(worktreeRoot, relDir);
  const results: string[] = [];

  async function walk(dir: string, relPrefix: string, depth: number): Promise<void> {
    if (depth > maxDepth || results.length >= 500) {
      return;
    }
    const entries = (await fs.promises.readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (SKIPPED_SEARCH_DIRS.has(entry.name) || entry.isSymbolicLink()) {
        continue;
      }
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        results.push(`${nextRel}/`);
        await walk(path.join(dir, entry.name), nextRel, depth + 1);
      } else if (entry.isFile()) {
        results.push(nextRel);
      }
      if (results.length >= 500) {
        return;
      }
    }
  }

  await walk(startDir, relDir === '.' ? '' : relDir.replace(/\\/g, '/').replace(/\/+$/, ''), 0);
  return results;
}

async function searchWorktreeCode(worktreeRoot: string, query: string, globFilter?: string): Promise<Array<{ file: string; line: number; text: string }>> {
  if (!query) {
    throw new ToolPolicyError({
      code: 'BW_TOOL_INVALID_ARG',
      what: 'search_code query must be non-empty.',
      fix: 'Supply a non-empty search string in query.',
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }
  const matches: Array<{ file: string; line: number; text: string }> = [];
  const extFilter = globFilter?.startsWith('*.') ? globFilter.slice(1).toLowerCase() : null;

  async function scanDir(dir: string, relPrefix: string): Promise<void> {
    if (matches.length >= MAX_SEARCH_MATCHES) {
      return;
    }
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (SKIPPED_SEARCH_DIRS.has(entry.name) || entry.isSymbolicLink()) {
        continue;
      }
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await scanDir(fullPath, nextRel);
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

  await scanDir(safeResolve(worktreeRoot, '.'), '');
  return matches;
}

const GLOBAL_TOOLCHAIN_EXES = new Set([
  'node',
  'npm',
  'npx',
  'git',
  'python',
  'python3',
  'cargo',
  'go',
  'bw',
]);

function isPathInsideDir(rootDir: string, candidatePath: string): boolean {
  try {
    const rel = path.relative(path.resolve(rootDir), path.resolve(candidatePath));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function computePackageManifestHash(worktreeRoot: string): string | null {
  const pkgPath = path.join(worktreeRoot, 'package.json');
  const lockPath = path.join(worktreeRoot, 'package-lock.json');
  if (!fs.existsSync(pkgPath) && !fs.existsSync(lockPath)) {
    return null;
  }
  const hash = crypto.createHash('sha256');
  for (const filePath of [pkgPath, lockPath]) {
    if (fs.existsSync(filePath)) {
      hash.update(path.basename(filePath));
      hash.update(':');
      hash.update(fs.readFileSync(filePath));
      hash.update('\0');
    }
  }
  return hash.digest('hex');
}

export interface Win32DirectSpawnDeps {
  execPath?: string;
  existsSync?: (p: string) => boolean;
  readFile?: (p: string) => Promise<string>;
  whereLookup?: (exe: string, cwd: string) => Promise<string[]>;
}

function defaultWhereLookup(exe: string, cwd: string): Promise<string[]> {
  return new Promise<string[]>((resolve) => {
    execFile('where.exe', [exe], { cwd, timeout: 3000, windowsHide: true }, (_err, stdout) => {
      resolve((stdout ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
    });
  });
}

function extractNodeScriptFromCmdShim(
  shimPath: string,
  shimContent: string,
  existsSyncFn: (p: string) => boolean = fs.existsSync,
): string | null {
  const shimDir = path.win32.dirname(shimPath);
  const nodeJsRe = /["']?((?:%~?dp0%|%~?dp0|%dp0%)[^"'\r\n]*?\.(?:mjs|cjs|js))["']?/gi;
  for (const match of shimContent.matchAll(nodeJsRe)) {
    const rawTarget = match[1];
    if (!rawTarget) continue;
    const normalizedRel = rawTarget
      .replace(/^%~?dp0%[\\/]?/i, '')
      .replace(/^%~?dp0[\\/]?/i, '')
      .replace(/^%dp0%[\\/]?/i, '');
    const candidate = path.win32.normalize(path.win32.join(shimDir, normalizedRel));
    if (existsSyncFn(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Resolves a Windows command or `.cmd`/`.bat` shim directly to an executable entrypoint
 * without invoking `cmd.exe` when safe, rejecting workspace overrides of global toolchains.
 */
export async function resolveWin32DirectSpawn(
  cwd: string,
  rawExe: string,
  args: readonly string[],
  deps: Win32DirectSpawnDeps = {},
): Promise<{ command: string; args: string[] }> {
  const existsSyncFn = deps.existsSync ?? fs.existsSync;
  const readFileFn = deps.readFile ?? ((p: string) => fs.promises.readFile(p, 'utf8'));
  const execPath = deps.execPath ?? process.execPath;
  const whereLookup = deps.whereLookup ?? defaultWhereLookup;

  const baseName = path.basename(rawExe);
  const baseNoExt = baseName.replace(/\.(?:exe|cmd|bat|ps1)$/i, '').toLowerCase();
  const isGlobalToolchain = GLOBAL_TOOLCHAIN_EXES.has(baseNoExt);
  const hasExt = /\.(?:exe|cmd|bat|ps1)$/i.test(baseName);
  const localBinDir = path.join(cwd, 'node_modules', '.bin');
  const candidates: string[] = [];

  if (path.isAbsolute(rawExe) || rawExe.includes('/') || rawExe.includes('\\')) {
    const resolvedRawExe = path.isAbsolute(rawExe) ? rawExe : path.resolve(cwd, rawExe);
    if (isGlobalToolchain && isPathInsideDir(cwd, resolvedRawExe)) {
      throw new ToolPolicyError({
        code: 'BW_UNTRUSTED_TOOL_PATH',
        what: `Refusing workspace-local override for global toolchain "${baseName}".`,
        fix: 'Invoke the globally installed toolchain binary outside the untrusted workspace.',
        recovery: { safeToRetry: false, sideEffects: 'none' },
      });
    }
    candidates.push(resolvedRawExe);
  } else {
    if (!isGlobalToolchain) {
      if (!hasExt) {
        candidates.push(path.join(localBinDir, `${baseName}.cmd`), path.join(localBinDir, `${baseName}.exe`));
      } else {
        candidates.push(path.join(localBinDir, baseName));
      }
    }
    const whereOut = await whereLookup(rawExe, cwd);
    for (const found of whereOut) {
      if (isGlobalToolchain && isPathInsideDir(cwd, found)) {
        continue;
      }
      candidates.push(found);
    }
  }

  for (const candidate of candidates) {
    if (!existsSyncFn(candidate)) continue;
    const ext = path.win32.extname(candidate).toLowerCase();
    if (ext === '.exe') {
      return { command: candidate, args: [...args] };
    }
    if (ext === '.cmd' || ext === '.bat') {
      const shimText = await readFileFn(candidate).catch(() => '');
      const nodeScript = extractNodeScriptFromCmdShim(candidate, shimText, existsSyncFn);
      if (nodeScript) {
        return { command: execPath, args: [nodeScript, ...args] };
      }
      const exeTarget = extractExeFromCmdShim(candidate, shimText, existsSyncFn);
      if (exeTarget) {
        return { command: exeTarget, args: [...args] };
      }
      const quotedLine = [quoteWin32Arg(candidate), ...args.map((a) => quoteWin32Arg(a))].join(' ');
      return {
        command: process.env.COMSPEC || 'cmd.exe',
        args: ['/d', '/s', '/c', quotedLine],
      };
    }
  }

  return { command: rawExe, args: [...args] };
}

export async function execContainedShell(
  cwd: string,
  command: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean; resolvedPath?: string }> {
  const argv = tokenizeCommandArgv(command);
  if (!argv || argv.length === 0) {
    throw new ToolPolicyError({
      code: 'BW_SHELL_OPERATORS_BLOCKED',
      what: 'run_shell requires clean argv without shell operators (&&, ||, |, ;, >, <, $(), %VAR%) or unbalanced quotes.',
      fix: 'Execute one clean command at a time without shell chaining operators.',
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }

  const [rawExe, ...restArgs] = argv;
  const spec = process.platform === 'win32'
    ? await resolveWin32DirectSpawn(cwd, rawExe!, restArgs)
    : { command: rawExe!, args: restArgs };

  return new Promise((resolve, reject) => {
    const child = spawn(spec.command, spec.args, {
      cwd,
      shell: false,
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
        resolvedPath: spec.command,
      });
    });
  });
}

function execBoundedReadGit(cwd: string, args: string[], maxBytes = 32 * 1024): Promise<{ text: string; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      shell: false,
      windowsHide: true,
      env: buildScrubbedShellEnv(),
    });
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let truncated = false;
    let stderrBuf = '';

    const timer = setTimeout(() => {
      if (child.pid) killShellTree(child.pid);
    }, 10_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (totalBytes >= maxBytes) {
        truncated = true;
        return;
      }
      const remaining = maxBytes - totalBytes;
      if (chunk.length > remaining) {
        chunks.push(chunk.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
      } else {
        chunks.push(chunk);
        totalBytes += chunk.length;
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBuf.length < 2048) stderrBuf += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !truncated) {
        reject(new Error(stderrBuf.trim() || `git ${args[0]} exited with code ${code ?? 1}`));
        return;
      }
      resolve({ text: Buffer.concat(chunks).toString('utf8'), truncated });
    });
  });
}

function computeTaskDepth(taskId: string, tasks: readonly BoardTask[], seen = new Set<string>()): number {
  if (seen.has(taskId)) {
    throw new ToolPolicyError({
      code: 'BW_TASK_CYCLE',
      what: `Dependency cycle detected involving task "${taskId}".`,
      fix: 'Remove circular dependsOn links before calling create_task.',
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }
  const task = tasks.find((t) => t.id === taskId);
  if (!task || task.dependsOn.length === 0) {
    return 0;
  }
  seen.add(taskId);
  let maxParentDepth = 0;
  for (const depId of task.dependsOn) {
    maxParentDepth = Math.max(maxParentDepth, 1 + computeTaskDepth(depId, tasks, new Set(seen)));
  }
  return maxParentDepth;
}

/** Executes one of the sandboxed worktree/bus tools requested by a native agent turn. */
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
      assertMutableWorktreePath(ctx.worktreeRoot, targetPath);
      if (ctx.dryRun) {
        const bytes = Buffer.byteLength(content, 'utf8');
        ctx.onDryRunPreview?.({ toolName: 'write_file', target: targetPath, summary: `Would write ${bytes}B to ${targetPath}` });
        return JSON.stringify({ ok: true, dryRun: true, action: 'write_file', path: targetPath, bytes });
      }
      const safeTarget = assertMutableWorktreePath(ctx.worktreeRoot, targetPath);
      await writeAtomic(safeTarget, content);
      ctx.onWorkspaceWrite?.();
      return JSON.stringify({ ok: true, path: targetPath, bytes: Buffer.byteLength(content, 'utf8') });
    }

    case 'edit_file': {
      const targetPath = String(rawArgs.path ?? '');
      const targetStr = String(rawArgs.target ?? '');
      const replacement = String(rawArgs.replacement ?? '');
      if (targetStr.length === 0) {
        throw new ToolPolicyError({
          code: 'BW_TOOL_INVALID_ARG',
          what: 'edit_file target must be a non-empty string.',
          fix: 'Provide the exact existing snippet to replace.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      const safeTarget = assertMutableWorktreePath(ctx.worktreeRoot, targetPath);
      const current = readContainedText(ctx.worktreeRoot, targetPath);
      const idx = current.indexOf(targetStr);
      if (idx === -1) {
        throw new ToolPolicyError({
          code: 'BW_EDIT_TARGET_NOT_FOUND',
          what: `Target snippet not found in "${targetPath}".`,
          fix: 'Re-read the file and provide exact matching lines for target.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      if (ctx.dryRun) {
        ctx.onDryRunPreview?.({ toolName: 'edit_file', target: targetPath, summary: `Would edit ${targetPath}` });
        return JSON.stringify({ ok: true, dryRun: true, action: 'edit_file', path: targetPath });
      }
      const updated = current.slice(0, idx) + replacement + current.slice(idx + targetStr.length);
      await writeAtomic(safeTarget, updated);
      ctx.onWorkspaceWrite?.();
      return JSON.stringify({ ok: true, path: targetPath });
    }

    case 'list_dir': {
      const relPath = typeof rawArgs.path === 'string' && rawArgs.path.length > 0 ? rawArgs.path : '.';
      const depth = typeof rawArgs.depth === 'number'
        ? Math.max(0, Math.min(MAX_LIST_DEPTH, Math.floor(rawArgs.depth)))
        : 2;
      const entries = await listContainedDirectory(ctx.worktreeRoot, relPath, depth);
      return JSON.stringify({ path: relPath, entries });
    }

    case 'search_code': {
      const query = String(rawArgs.query ?? '');
      const glob = typeof rawArgs.glob === 'string' ? rawArgs.glob : undefined;
      const matches = await searchWorktreeCode(ctx.worktreeRoot, query, glob);
      return JSON.stringify({ count: matches.length, matches });
    }

    case 'run_shell': {
      const command = String(rawArgs.command ?? '');
      const parsedArgv = tokenizeCommandArgv(command);
      if (ctx.dryRun) {
        if (!parsedArgv || parsedArgv.length === 0) {
          throw new ToolPolicyError({
            code: 'BW_SHELL_OPERATORS_BLOCKED',
            what: 'run_shell requires clean argv without shell operators (&&, ||, |, ;, >, <, $(), %VAR%) or unbalanced quotes.',
            fix: 'Execute one clean command at a time without shell chaining operators.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }
        ctx.onDryRunPreview?.({ toolName: 'run_shell', target: command, summary: `Would execute shell command: ${command}` });
        return JSON.stringify({ ok: true, dryRun: true, action: 'run_shell', command, argv: parsedArgv });
      }
      const timeoutMs = typeof rawArgs.timeoutMs === 'number'
        ? Math.max(100, Math.min(MAX_SHELL_TIMEOUT_MS, Math.floor(rawArgs.timeoutMs)))
        : DEFAULT_SHELL_TIMEOUT_MS;
      const manifestBindingTarget = parsedArgv?.[0]?.replace(/\.exe$/i, '').toLowerCase();
      const bindManifest = manifestBindingTarget === 'npm' || manifestBindingTarget === 'npx';
      const approvedManifestHash = bindManifest ? computePackageManifestHash(ctx.worktreeRoot) : null;
      const outcome = await ctx.approvalGate.requestApproval({
        agentId: ctx.agentId,
        action: 'run_shell',
        preview: command,
        cwd: ctx.worktreeRoot,
        signal: ctx.signal,
      });
      if (outcome.decision === 'reject') {
        throw new ToolPolicyError({
          code: 'BW_APPROVAL_REJECTED',
          what: `Shell command rejected by approval gate: ${outcome.reason ?? 'user rejected'}`,
          fix: 'Request a narrower safe test command or ask the operator to approve explicitly.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      if (bindManifest) {
        const postApprovalManifestHash = computePackageManifestHash(ctx.worktreeRoot);
        if (postApprovalManifestHash !== approvedManifestHash) {
          throw new ToolPolicyError({
            code: 'BW_TOCTOU_MANIFEST_MUTATED',
            what: 'package.json or package-lock.json changed between command approval and execution.',
            fix: 'Re-inspect package manifests and request fresh operator approval before running package scripts.',
            recovery: { safeToRetry: false, sideEffects: 'none' },
          });
        }
      }
      const auditRoot = ctx.auditProjectRoot ?? ctx.bus.projectRoot;
      await prepareExecAuditWrite(auditRoot);
      const shellStart = Date.now();
      const res = await execContainedShell(ctx.worktreeRoot, command, timeoutMs, ctx.signal);
      const treeSha256 = await execBoundedReadGit(ctx.worktreeRoot, ['write-tree'], 256)
        .then((r) => r.text.trim() || null)
        .catch(() => null);
      await appendExecAuditEntry(auditRoot, {
        agentId: ctx.agentId,
        taskId: ctx.taskId ?? null,
        sprintId: ctx.sprintId ?? null,
        command,
        argv: parsedArgv ?? [command],
        cwd: ctx.worktreeRoot,
        exitCode: res.exitCode,
        durationMs: Date.now() - shellStart,
        timedOut: res.timedOut,
        treeSha256,
        stdoutSha256: computeTextSha256(res.stdout),
        stderrSha256: computeTextSha256(res.stderr),
        approvalDecisionId: outcome.requestId,
        resolvedCommandPath: res.resolvedPath ?? null,
      });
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
        throw new ToolPolicyError({
          code: 'BW_TOOL_INVALID_ARG',
          what: `Unsupported memory section "${section}".`,
          fix: 'Use one of: "## Architecture Decisions", "## Active Constraints", or "## Recent Context".',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      const content = String(rawArgs.content ?? '');
      await ctx.bus.appendMemory(scope, section, content, ctx.agentId);
      ctx.onMemoryUpdated?.();
      return JSON.stringify({ ok: true, scope, section });
    }

    case 'git_status': {
      const statusRes = await execBoundedReadGit(ctx.worktreeRoot, ['status', '--short', '--branch']);
      return JSON.stringify({ ok: true, status: statusRes.text.trim() });
    }

    case 'git_diff': {
      const relPathRaw = typeof rawArgs.path === 'string' && rawArgs.path.trim().length > 0 ? rawArgs.path.trim() : null;
      const args = ['diff', '--unified=3'];
      if (relPathRaw) {
        const contained = safeResolve(ctx.worktreeRoot, relPathRaw);
        const rel = path.relative(ctx.worktreeRoot, contained).replace(/\\/g, '/');
        if (rel) args.push('--', rel);
      }
      const [diffRes, untrackedRes] = await Promise.all([
        execBoundedReadGit(ctx.worktreeRoot, args, 32 * 1024),
        execBoundedReadGit(ctx.worktreeRoot, ['ls-files', '--others', '--exclude-standard'], 4 * 1024).catch(() => ({ text: '', truncated: false })),
      ]);
      const untracked = untrackedRes.text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      return JSON.stringify({
        ok: true,
        truncated: diffRes.truncated,
        diff: diffRes.text,
        untrackedFiles: untracked,
      });
    }

    case 'delete_file': {
      const targetPath = String(rawArgs.path ?? '');
      const safeTarget = assertMutableWorktreePath(ctx.worktreeRoot, targetPath);
      const relNorm = path.relative(ctx.worktreeRoot, safeTarget).replace(/\\/g, '/');
      const st = await fs.promises.lstat(safeTarget);
      if (st.isDirectory()) {
        throw new ToolPolicyError({
          code: 'BW_NOT_REGULAR_FILE',
          what: `delete_file refuses directory deletion ("${targetPath}").`,
          fix: 'Specify an individual file path instead of a directory.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      const trackedCheck = await execBoundedReadGit(ctx.worktreeRoot, ['ls-files', '--error-unmatch', relNorm], 512)
        .then(() => 'tracked')
        .catch(() => 'untracked');
      if (ctx.dryRun) {
        ctx.onDryRunPreview?.({ toolName: 'delete_file', target: relNorm, summary: `Would delete ${relNorm}` });
        return JSON.stringify({ ok: true, dryRun: true, action: 'delete_file', path: relNorm, trackedState: trackedCheck });
      }
      const outcome = await ctx.approvalGate.requestApproval({
        agentId: ctx.agentId,
        action: 'destructive_write',
        preview: `delete_file: ${relNorm} (${trackedCheck}, ${st.size}B)`,
        cwd: ctx.worktreeRoot,
        signal: ctx.signal,
      });
      if (outcome.decision === 'reject') {
        throw new ToolPolicyError({
          code: 'BW_APPROVAL_REJECTED',
          what: `File deletion rejected by approval gate for "${relNorm}".`,
          fix: 'Ask operator for confirmation or keep the file unchanged.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      deleteContainedFile(ctx.worktreeRoot, targetPath);
      ctx.onWorkspaceWrite?.();
      return JSON.stringify({ ok: true, deleted: relNorm, trackedState: trackedCheck });
    }

    case 'create_task': {
      const title = String(rawArgs.title ?? '').trim();
      if (!title || title.length > 200) {
        throw new ToolPolicyError({
          code: 'BW_TOOL_INVALID_ARG',
          what: 'create_task requires a title between 1 and 200 characters.',
          fix: 'Pass a concise non-empty title string.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }

      const newTask = await ctx.bus.withBoardLock(async () => {
        const [board, roster] = await Promise.all([ctx.bus.loadBoard(), ctx.bus.loadRoster()]);
        const caller = roster.agents.find((a) => a.agentId === ctx.agentId);
        const callerIsLead =
          ctx.isLeadAgent === true || Boolean(caller && findRoleTemplate(caller.roleId)?.isOrchestrator);
        if (!callerIsLead) {
          throw new ToolPolicyError({
            code: 'BW_ROLE_FORBIDDEN',
            what: `Agent "${ctx.agentId}" is not an Engineering Lead; only Lead orchestrators may call create_task.`,
            fix: 'Send task proposals to the Lead via send_task_mail instead.',
            recovery: { safeToRetry: false, sideEffects: 'none' },
          });
        }

        const parentTask = ctx.taskId ? board.tasks.find((t) => t.id === ctx.taskId) : undefined;
        const sprintId = parentTask?.sprintId;
        if (sprintId) {
          const sprintCount = board.tasks.filter((t) => t.sprintId === sprintId).length;
          if (sprintCount >= MAX_TASKS_PER_SPRINT) {
            throw new ToolPolicyError({
              code: 'BW_SPRINT_TASK_CAP',
              what: `Sprint "${sprintId}" reached the ${MAX_TASKS_PER_SPRINT}-task decomposition ceiling.`,
              fix: 'Consolidate remaining steps inside existing sprint tasks.',
              recovery: { safeToRetry: false, sideEffects: 'none' },
            });
          }
        }

        const taskId = rawArgs.id !== undefined && String(rawArgs.id).trim().length > 0
          ? SafeEntityIdSchema.parse(String(rawArgs.id).trim())
          : ctx.bus.allocateNextTaskId(board);
        if (board.tasks.some((t) => t.id === taskId)) {
          throw new ToolPolicyError({
            code: 'BW_TASK_EXISTS',
            what: `Task "${taskId}" already exists. Use update_task instead.`,
            fix: 'Omit id to auto-allocate or update the existing task.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }

        const assigneeId = rawArgs.assigneeId ? SafeEntityIdSchema.parse(String(rawArgs.assigneeId).trim()) : null;
        if (assigneeId && !roster.agents.some((a) => a.agentId === assigneeId)) {
          throw new ToolPolicyError({
            code: 'BW_UNKNOWN_AGENT',
            what: `Assignee "${assigneeId}" is not hired in roster.json.`,
            fix: 'Assign only agents present in roster.json or leave assigneeId empty.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }
        const reviewerId = rawArgs.reviewerId ? SafeEntityIdSchema.parse(String(rawArgs.reviewerId).trim()) : null;
        if (reviewerId && !roster.agents.some((a) => a.agentId === reviewerId)) {
          throw new ToolPolicyError({
            code: 'BW_UNKNOWN_AGENT',
            what: `Reviewer "${reviewerId}" is not hired in roster.json.`,
            fix: 'Select a hired reviewerId from roster.json.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }

        const dependsOn = Array.isArray(rawArgs.dependsOn)
          ? rawArgs.dependsOn.map((d) => SafeEntityIdSchema.parse(String(d).trim()))
          : [];
        for (const depId of dependsOn) {
          if (!board.tasks.some((t) => t.id === depId)) {
            throw new ToolPolicyError({
              code: 'BW_UNKNOWN_DEPENDENCY',
              what: `Dependency task "${depId}" does not exist.`,
              fix: 'Reference existing board task IDs or leave dependsOn empty.',
              recovery: { safeToRetry: true, sideEffects: 'none' },
            });
          }
        }

        const priority = TaskPrioritySchema.parse(rawArgs.priority ? String(rawArgs.priority) : 'P1');
        const column = rawArgs.column === 'backlog' ? 'backlog' : 'todo';
        const now = new Date().toISOString();
        const candidate: BoardTask = BoardDocumentSchema.shape.tasks.element.parse({
          id: taskId,
          title,
          description: String(rawArgs.description ?? title),
          column,
          priority,
          assigneeId,
          reviewerId,
          dependsOn,
          ...(sprintId ? { sprintId } : {}),
          createdAt: now,
          updatedAt: now,
        });

        const depth = computeTaskDepth(candidate.id, [...board.tasks, candidate]);
        if (depth > MAX_TASK_DEP_DEPTH) {
          throw new ToolPolicyError({
            code: 'BW_TASK_DEPTH_CAP',
            what: `Dependency depth ${depth} exceeds maxAllowed=${MAX_TASK_DEP_DEPTH}.`,
            fix: 'Flatten task dependencies to at most 2 sequential tiers.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }

        await ctx.bus.saveBoardLocked({ ...board, tasks: [...board.tasks, candidate] }, `Create task ${candidate.id}`);
        return candidate;
      });
      await ctx.bus.committer.flush();
      ctx.onBoardUpdated?.();
      return JSON.stringify({ ok: true, task: newTask });
    }

    case 'update_task': {
      const taskId = SafeEntityIdSchema.parse(String(rawArgs.taskId ?? '').trim());
      const updated = await ctx.bus.withBoardLock(async () => {
        const [board, roster] = await Promise.all([ctx.bus.loadBoard(), ctx.bus.loadRoster()]);
        const existing = board.tasks.find((t) => t.id === taskId);
        if (!existing) {
          throw new ToolPolicyError({
            code: 'BW_TASK_NOT_FOUND',
            what: `Task "${taskId}" not found.`,
            fix: 'Inspect .bhaaratxa/board.json via read_file to find valid task IDs.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }

        const caller = roster.agents.find((a) => a.agentId === ctx.agentId);
        const callerIsLead =
          ctx.isLeadAgent === true || Boolean(caller && findRoleTemplate(caller.roleId)?.isOrchestrator);
        if (!callerIsLead && existing.assigneeId !== ctx.agentId) {
          throw new ToolPolicyError({
            code: 'BW_ROLE_FORBIDDEN',
            what: `Agent "${ctx.agentId}" cannot mutate task "${taskId}" assigned to "${existing.assigneeId ?? 'unassigned'}".`,
            fix: 'Only the assigned agent or Lead orchestrator may update this task.',
            recovery: { safeToRetry: false, sideEffects: 'none' },
          });
        }

        const nextColumn = rawArgs.column !== undefined
          ? (['todo', 'backlog', 'review', 'blocked'].includes(String(rawArgs.column))
              ? (String(rawArgs.column) as BoardTask['column'])
              : (() => {
                  throw new ToolPolicyError({
                    code: 'BW_COLUMN_FORBIDDEN',
                    what: 'update_task allows only todo, backlog, review, or blocked (operator owns done via Merge).',
                    fix: 'Move finished work to "review" and request operator merge.',
                    recovery: { safeToRetry: true, sideEffects: 'none' },
                  });
                })())
          : existing.column;
        const assigneeId = rawArgs.assigneeId !== undefined
          ? (rawArgs.assigneeId === null || String(rawArgs.assigneeId).trim() === ''
              ? null
              : SafeEntityIdSchema.parse(String(rawArgs.assigneeId).trim()))
          : existing.assigneeId;
        if (assigneeId && !roster.agents.some((a) => a.agentId === assigneeId)) {
          throw new ToolPolicyError({
            code: 'BW_UNKNOWN_AGENT',
            what: `Assignee "${assigneeId}" is not hired in roster.json.`,
            fix: 'Assign only agents present in roster.json.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }
        const reviewerId = rawArgs.reviewerId !== undefined
          ? (rawArgs.reviewerId === null || String(rawArgs.reviewerId).trim() === ''
              ? null
              : SafeEntityIdSchema.parse(String(rawArgs.reviewerId).trim()))
          : existing.reviewerId;
        if (reviewerId && !roster.agents.some((a) => a.agentId === reviewerId)) {
          throw new ToolPolicyError({
            code: 'BW_UNKNOWN_AGENT',
            what: `Reviewer "${reviewerId}" is not hired in roster.json.`,
            fix: 'Pick a hired reviewerId from roster.json.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }

        const priority = rawArgs.priority !== undefined ? TaskPrioritySchema.parse(String(rawArgs.priority)) : existing.priority;
        const appendNote = typeof rawArgs.appendNote === 'string' ? rawArgs.appendNote.trim() : '';
        const nextTask = BoardDocumentSchema.shape.tasks.element.parse({
          ...existing,
          column: nextColumn,
          assigneeId,
          reviewerId,
          priority,
          description: appendNote ? `${existing.description}\n\n[${ctx.agentId}] ${appendNote}` : existing.description,
          updatedAt: new Date().toISOString(),
        });

        const nextTasks = board.tasks.map((t) => (t.id === nextTask.id ? nextTask : t));
        await ctx.bus.saveBoardLocked({ ...board, tasks: nextTasks }, `Update task ${nextTask.id}`);
        return nextTask;
      });
      await ctx.bus.committer.flush();
      ctx.onBoardUpdated?.();
      return JSON.stringify({ ok: true, task: updated });
    }

    default:
      throw new ToolPolicyError({
        code: 'BW_UNKNOWN_TOOL',
        what: `Unknown sandbox tool "${toolName}".`,
        fix: 'Invoke only declared NATIVE_AGENT_TOOLS functions.',
        recovery: { safeToRetry: true, sideEffects: 'none' },
      });
  }
}
