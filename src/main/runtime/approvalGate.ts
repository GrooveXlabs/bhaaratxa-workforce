/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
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

const SHELL_METACHAR_RE = /(?:&&|\|\||[|;&`<>]|\$\(|\r|\n)/;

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
  private readonly onRequested?: (summary: PendingApprovalSummary) => void;
  private readonly onResolved?: (outcome: ApprovalOutcome, agentId: string) => void;

  constructor(options: {
    headlessAutoApprove?: boolean;
    onRequested?: (summary: PendingApprovalSummary) => void;
    onResolved?: (outcome: ApprovalOutcome, agentId: string) => void;
  } = {}) {
    this.headlessAutoApprove = options.headlessAutoApprove ?? false;
    this.onRequested = options.onRequested;
    this.onResolved = options.onResolved;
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
        this.onResolved?.(reused, params.agentId);
        return reused;
      }
    }

    if (this.headlessAutoApprove) {
      const autoOutcome: ApprovalOutcome = {
        requestId,
        decision: 'approve_once',
        autoApproved: true,
        ...(scopeKey ? { scopedPrefix: scopeKey } : {}),
      };
      this.onRequested?.({
        requestId,
        agentId: params.agentId,
        action: params.action,
        preview: params.preview,
        cwd: params.cwd,
        ...(scopeKey ? { scopedPrefix: scopeKey } : {}),
        requestedAt: new Date().toISOString(),
      });
      this.onResolved?.(autoOutcome, params.agentId);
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
      this.onRequested?.(summary);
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

    this.onResolved?.(outcome, entry.summary.agentId);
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
