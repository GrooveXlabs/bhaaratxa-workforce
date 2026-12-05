// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import React, { useState } from 'react';
import { useWorkforceStore } from '../store/workforceStore';

export const PermissionCard: React.FC = () => {
  const { pendingApprovals, resolveApproval } = useWorkforceStore();
  const [rejectReason, setRejectReason] = useState('');

  if (pendingApprovals.length === 0) {
    return null;
  }

  const req = pendingApprovals[0]!;
  const isDestructive = req.action === 'destructive_write';
  const hasChainingChars = /(?:&&|\|\||[|;&`<>]|\$\()/.test(req.preview);

  return (
    <div
      role="alertdialog"
      aria-live="assertive"
      aria-label="Human Approval Request"
      className="bw-panel"
      style={{
        position: 'fixed',
        bottom: 108,
        right: 18,
        width: 'min(440px, calc(100vw - 36px))',
        padding: 16,
        zIndex: 60,
        borderColor: 'var(--bw-border-strong)',
        borderLeft: `3px solid ${isDestructive ? 'var(--bw-danger)' : 'var(--bw-warn)'}`,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span
          className="bw-badge"
          style={{
            color: isDestructive ? '#FCA5A5' : '#FCD34D',
            borderColor: isDestructive ? 'rgba(239,68,68,0.45)' : 'rgba(245,158,11,0.4)',
          }}
        >
          APPROVAL REQUIRED · {req.action.toUpperCase()}
        </span>
        <span style={{ fontSize: 11, fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)' }}>
          @{req.agentId} ({pendingApprovals.length} pending)
        </span>
      </div>

      <pre
        style={{
          margin: 0,
          padding: 9,
          borderRadius: 4,
          background: '#070709',
          border: '1px solid var(--bw-border)',
          fontFamily: 'var(--bw-font-mono)',
          fontSize: 11,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all',
          maxHeight: 150,
          overflowY: 'auto',
        }}
      >
        {req.preview}
      </pre>

      <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', fontFamily: 'var(--bw-font-mono)', overflowWrap: 'anywhere' }}>
        cwd: {req.cwd}
      </div>

      <div style={{ fontSize: 11, color: isDestructive ? '#FCA5A5' : '#FDE68A' }}>
        {isDestructive
          ? 'Destructive file deletion — explicit one-time confirmation required (never covered by session or -y auto-approvals).'
          : hasChainingChars
            ? 'Compound shell operators detected — Approve for Session will NOT grant wildcard prefix reuse.'
            : 'Approve for Session scopes strictly to this normalized command prefix inside this worktree (secrets scrubbed).'}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        <label htmlFor="bw-perm-reject-reason" style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>
          Optional rejection note
        </label>
        <input
          id="bw-perm-reject-reason"
          className="bw-input"
          placeholder="Explain why if denying..."
          value={rejectReason}
          onChange={(e) => setRejectReason(e.target.value)}
        />
      </div>

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <button
          type="button"
          className="bw-btn"
          style={{ borderColor: 'rgba(239,68,68,0.5)', color: '#FCA5A5' }}
          onClick={() => {
            void resolveApproval(req.requestId, 'reject', rejectReason.trim() || 'Denied by operator');
            setRejectReason('');
          }}
        >
          Reject
        </button>
        {!isDestructive && (
          <button
            type="button"
            className="bw-btn"
            onClick={() => void resolveApproval(req.requestId, 'approve_session')}
          >
            Approve for Session
          </button>
        )}
        <button
          type="button"
          className="bw-btn bw-btn-primary"
          onClick={() => void resolveApproval(req.requestId, 'approve_once')}
        >
          Approve Once
        </button>
      </div>
    </div>
  );
};
