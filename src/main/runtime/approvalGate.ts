// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import path from 'node:path';
import type { PermissionAction, PermissionDecision } from '@shared/events';

export interface ApprovalRequestParams {
  agentId: string;
  action: PermissionAction;
  preview: string;
  cwd: string;
  commandPrefix?: string;
  signal?: AbortSignal;
}

export interface ApprovalOutcome {
  requestId: string;
  decision: PermissionDecision;
  reason?: string;
  autoApproved: boolean;
  scopedPrefix?: string;
}

export interface PendingApprovalSummary {
  requestId: string;
  agentId: string;
  action: PermissionAction;
  preview: string;
  cwd: string;
  scopedPrefix?: string;
  requestedAt: string;
}

interface PendingEntry {
  summary: PendingApprovalSummary;
  resolve: (outcome: ApprovalOutcome) => void;
  cleanup: () => void;
}

const SHELL_METACHAR_RE = /(?:&&|\|\||[|;&`<>^]|\$\(|\$\{|%[^%\s]+%|\r|\n|\0)/;
const BLOCKED_SAFE_FLAG_NAMES = new Set([
  '-c',
  '--git-dir',
  '--work-tree',
  '--exec-path',
  '--upload-pack',
  '--receive-pack',
  '--config',
  '-e',
  '--eval',
  '--exec',
  '-exec',
  '--import',
  '-r',
  '--require',
  '--loader',
  '--plugin',
  '--output',
  '-o',
  '--force',
  '--hard',
  '-rf',
  '/s',
  '/q',
  '-encodedcommand',
]);
const ALLOWED_NPM_RUN_SCRIPTS = new Set(['test', 'typecheck', 'lint', 'build', 'check', 'audit:ci']);

/**
 * Splits a single command string into argv tokens supporting balanced `'...'` / `"..."` quoting
 * without shell expansion, returning null whenever shell metacharacters or unbalanced quotes exist.
 */
export function tokenizeCommandArgv(command: string): string[] | null {
  const trimmed = command.trim();
  if (trimmed.length === 0 || trimmed.length > 512 || SHELL_METACHAR_RE.test(trimmed)) {
    return null;
  }
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < trimmed.length) {
        const next = trimmed[i + 1]!;
        if (next === '"' || next === '\\') {
          current += next;
          i += 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }
    current += ch;
    inToken = true;
  }

  if (quote !== null) {
    return null;
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens.length > 0 ? tokens : null;
}

/**
 * Returns true only for single, non-chained read-only or test-verification commands inside an
 * isolated worktree with zero shell metacharacters, traversal segments, or dangerous flags.
 */
export function isSafeAutoApprovedWorktreeCommand(
  command: string,
  extraSafeCommands: readonly string[] = [],
): boolean {
  const tokens = tokenizeCommandArgv(command);
  if (!tokens) {
    return false;
  }
  const rawExe = tokens[0] ?? '';
  if (!rawExe || rawExe.startsWith('-') || rawExe.includes('=')) {
    return false;
  }
  for (const tok of tokens) {
    const flagHead = tok.split('=')[0]!.toLowerCase();
    if (BLOCKED_SAFE_FLAG_NAMES.has(flagHead) || /(?:^|[\\/])\.\.(?:$|[\\/])/.test(tok)) {
      return false;
    }
  }

  const exe = path.basename(rawExe).replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
  const sub = (tokens[1] ?? '').toLowerCase();
  const sub2 = (tokens[2] ?? '').toLowerCase();

  for (const custom of extraSafeCommands) {
    const customTokens = tokenizeCommandArgv(custom);
    if (!customTokens || customTokens.length > tokens.length) {
      continue;
    }
    const customExe = path.basename(customTokens[0]!).replace(/\.(?:exe|cmd|bat)$/i, '').toLowerCase();
    if (customExe !== exe) {
      continue;
    }
    if (customTokens.slice(1).every((part, idx) => part.toLowerCase() === (tokens[idx + 1] ?? '').toLowerCase())) {
      return true;
    }
  }

  switch (exe) {
    case 'pwd':
    case 'ls':
    case 'dir':
    case 'vitest':
    case 'tsc':
    case 'eslint':
    case 'pytest':
      return true;
    case 'git':
      if (sub === 'status' || sub === 'diff' || sub === 'log' || sub === 'show') {
        return true;
      }
      if (sub === 'branch') {
        return tokens.length === 2 || sub2 === '--list' || sub2 === '-a' || sub2 === '--show-current';
      }
      return false;
    case 'npm':
      return sub === 'test' || (sub === 'run' && ALLOWED_NPM_RUN_SCRIPTS.has(sub2));
    case 'npx':
      return sub === '--no-install' && (sub2 === 'vitest' || sub2 === 'tsc' || sub2 === 'eslint');
    case 'python':
    case 'python3':
      return sub === '-m' && (sub2 === 'pytest' || sub2 === 'unittest');
    case 'cargo':
      return sub === 'test' || sub === 'check';
    case 'go':
      return sub === 'test';
    case 'node':
      return sub === '--test' || sub === '--check';
    default:
      return false;
  }
}

/**
 * Extracts a safe normalized `<executable>` or `<executable> <subcommand>` scope key
 * for `approve_session` grants. Rejects commands containing shell chaining metacharacters
 * so a session approval for `"npm test"` can never authorize `"npm test && curl ..."`.
 */
export function normalizeCommandScope(command: string): string | null {
  const trimmed = command.trim();
  if (trimmed.length === 0 || SHELL_METACHAR_RE.test(trimmed)) {
    return null;
  }

  const parts = trimmed.split(/\s+/);
  const exeRaw = parts[0] ?? '';
  if (!exeRaw || exeRaw.startsWith('-') || exeRaw.includes('=')) {
    return null;
  }

  const exe = exeRaw.replace(/\.exe$/i, '').toLowerCase();
  const second = parts[1];
  if (second && /^[a-zA-Z0-9._:-]+$/.test(second) && !second.startsWith('-')) {
    return `${exe} ${second.toLowerCase()}`;
  }
  return exe;
}

/**
 * Promise registry pausing risky agent actions (`run_shell`, `destructive_write`,
 * `external_network`, `budget_override`) until human decision arrives via UI IPC
 * or headless demo auto-approval is configured.
 */
export class ApprovalGate {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly sessionScopesByAgent = new Map<string, Set<string>>();
  private readonly headlessAutoApprove: boolean;
  private readonly allowDestructiveAutoApprove: boolean;
  private readonly autoAllowSafeReadTest: boolean;
  private readonly isRepoTrustedForAutoTests?: () => boolean | Promise<boolean>;
  private readonly getExtraSafeCommands?: () => readonly string[] | Promise<readonly string[]>;
  private readonly onRequested?: (summary: PendingApprovalSummary) => void;
  private readonly onResolved?: (outcome: ApprovalOutcome, agentId: string) => void;
  private readonly requestedListeners = new Set<(summary: PendingApprovalSummary) => void>();
  private readonly resolvedListeners = new Set<(outcome: ApprovalOutcome, agentId: string) => void>();

  constructor(options: {
    headlessAutoApprove?: boolean;
    allowDestructiveAutoApprove?: boolean;
    autoAllowSafeReadTest?: boolean;
    isRepoTrustedForAutoTests?: () => boolean | Promise<boolean>;
    getExtraSafeCommands?: () => readonly string[] | Promise<readonly string[]>;
    onRequested?: (summary: PendingApprovalSummary) => void;
    onResolved?: (outcome: ApprovalOutcome, agentId: string) => void;
  } = {}) {
    this.headlessAutoApprove = options.headlessAutoApprove ?? false;
    this.allowDestructiveAutoApprove = options.allowDestructiveAutoApprove ?? false;
    this.autoAllowSafeReadTest = options.autoAllowSafeReadTest ?? true;
    this.isRepoTrustedForAutoTests = options.isRepoTrustedForAutoTests;
    this.getExtraSafeCommands = options.getExtraSafeCommands;
    this.onRequested = options.onRequested;
    this.onResolved = options.onResolved;
  }

  subscribe(handlers: {
    onRequested?: (summary: PendingApprovalSummary) => void;
    onResolved?: (outcome: ApprovalOutcome, agentId: string) => void;
  }): () => void {
    if (handlers.onRequested) this.requestedListeners.add(handlers.onRequested);
    if (handlers.onResolved) this.resolvedListeners.add(handlers.onResolved);
    return () => {
      if (handlers.onRequested) this.requestedListeners.delete(handlers.onRequested);
      if (handlers.onResolved) this.resolvedListeners.delete(handlers.onResolved);
    };
  }

  private emitRequested(summary: PendingApprovalSummary): void {
    this.onRequested?.(summary);
    for (const listener of this.requestedListeners) {
      listener(summary);
    }
  }

  private emitResolved(outcome: ApprovalOutcome, agentId: string): void {
    this.onResolved?.(outcome, agentId);
    for (const listener of this.resolvedListeners) {
      listener(outcome, agentId);
    }
  }

  listPending(): PendingApprovalSummary[] {
    return [...this.pending.values()].map((p) => p.summary);
  }

  hasPendingForAgent(agentId: string): boolean {
    for (const item of this.pending.values()) {
      if (item.summary.agentId === agentId) {
        return true;
      }
    }
    return false;
  }

  private getScopeKey(action: PermissionAction, preview: string, explicitPrefix?: string): string | null {
    // Destructive actions (delete_file) must NEVER be session-scoped.
    if (action === 'destructive_write') {
      return null;
    }
    if (action === 'run_shell') {
      const normalized = normalizeCommandScope(explicitPrefix ?? preview);
      return normalized ? `run_shell:${normalized}` : null;
    }
    return null;
  }

  async requestApproval(params: ApprovalRequestParams): Promise<ApprovalOutcome> {
    if (params.signal?.aborted) {
      return {
        requestId: `aborted-${crypto.randomUUID().slice(0, 8)}`,
        decision: 'reject',
        reason: 'Execution aborted prior to approval.',
        autoApproved: false,
      };
    }

    const requestId = `apr_${crypto.randomUUID()}`;
    const scopeKey = this.getScopeKey(params.action, params.preview, params.commandPrefix);

    if (scopeKey) {
      const allowed = this.sessionScopesByAgent.get(params.agentId);
      if (allowed?.has(scopeKey)) {
        const reused: ApprovalOutcome = {
          requestId,
          decision: 'approve_session',
          autoApproved: true,
          scopedPrefix: scopeKey,
        };
        this.emitResolved(reused, params.agentId);
        return reused;
      }
    }

    const repoTrusted =
      params.action === 'run_shell' && this.autoAllowSafeReadTest
        ? (this.isRepoTrustedForAutoTests ? await this.isRepoTrustedForAutoTests() : false)
        : false;
    const extraSafeCommands =
      repoTrusted && this.getExtraSafeCommands ? await this.getExtraSafeCommands() : [];

    const canHeadlessAutoApprove =
      this.headlessAutoApprove &&
      (params.action !== 'destructive_write' || this.allowDestructiveAutoApprove);

    if (
      canHeadlessAutoApprove ||
      (repoTrusted &&
        params.action === 'run_shell' &&
        isSafeAutoApprovedWorktreeCommand(params.preview, extraSafeCommands))
    ) {
      const autoOutcome: ApprovalOutcome = {
        requestId,
        decision: 'approve_once',
        autoApproved: true,
        ...(scopeKey ? { scopedPrefix: scopeKey } : {}),
      };
      this.emitRequested({
        requestId,
        agentId: params.agentId,
        action: params.action,
        preview: params.preview,
        cwd: params.cwd,
        ...(scopeKey ? { scopedPrefix: scopeKey } : {}),
        requestedAt: new Date().toISOString(),
      });
      this.emitResolved(autoOutcome, params.agentId);
      return autoOutcome;
    }

    const summary: PendingApprovalSummary = {
      requestId,
      agentId: params.agentId,
      action: params.action,
      preview: params.preview,
      cwd: params.cwd,
      ...(scopeKey ? { scopedPrefix: scopeKey } : {}),
      requestedAt: new Date().toISOString(),
    };

    return new Promise<ApprovalOutcome>((resolve) => {
      const onAbort = (): void => {
        this.resolve(requestId, 'reject', 'Aborted while awaiting human approval');
      };

      const cleanup = (): void => {
        params.signal?.removeEventListener('abort', onAbort);
      };

      this.pending.set(requestId, { summary, resolve, cleanup });
      params.signal?.addEventListener('abort', onAbort, { once: true });
      this.emitRequested(summary);
    });
  }

  resolve(requestId: string, decision: PermissionDecision, reason?: string): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) {
      return false;
    }

    this.pending.delete(requestId);
    entry.cleanup();

    if (decision === 'approve_session' && entry.summary.scopedPrefix) {
      let scopes = this.sessionScopesByAgent.get(entry.summary.agentId);
      if (!scopes) {
        scopes = new Set<string>();
        this.sessionScopesByAgent.set(entry.summary.agentId, scopes);
      }
      scopes.add(entry.summary.scopedPrefix);
    }

    const outcome: ApprovalOutcome = {
      requestId,
      decision,
      autoApproved: false,
      ...(reason ? { reason } : {}),
      ...(entry.summary.scopedPrefix ? { scopedPrefix: entry.summary.scopedPrefix } : {}),
    };

    this.emitResolved(outcome, entry.summary.agentId);
    entry.resolve(outcome);
    return true;
  }

  clearAgentSessionScopes(agentId: string): void {
    this.sessionScopesByAgent.delete(agentId);
    for (const [id, entry] of this.pending.entries()) {
      if (entry.summary.agentId === agentId) {
        this.resolve(id, 'reject', 'Agent session terminated');
      }
    }
  }

  rejectAllPending(reason = 'Runtime shutting down'): void {
    for (const requestId of [...this.pending.keys()]) {
      this.resolve(requestId, 'reject', reason);
    }
  }
}
