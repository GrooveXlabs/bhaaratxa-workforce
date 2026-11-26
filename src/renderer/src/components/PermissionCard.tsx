/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useState } from 'react';
import { useWorkforceStore } from '../store/workforceStore';

export const PermissionCard: React.FC = () => {
  const { pendingApprovals, resolveApproval } = useWorkforceStore();
  const [rejectReason, setRejectReason] = useState('');

  if (pendingApprovals.length === 0) {
    return null;
  }

  const req = pendingApprovals[0]!;
  const hasChainingChars = /(?:&&|\|\||[|;&`<>]|\$\()/.test(req.preview);

  return (
    <div
      role="alertdialog"
      aria-label="Human Approval Request"
      className="bw-panel"
      style={{
        position: 'fixed',
        bottom: 18,
        right: 18,
        width: 440,
        padding: 16,
        zIndex: 60,
        borderColor: 'rgba(245, 158, 11, 0.5)',
        boxShadow: '0 12px 32px rgba(0, 0, 0, 0.7)',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="bw-badge" style={{ color: '#FCD34D', borderColor: 'rgba(245,158,11,0.4)' }}>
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
        }}
      >
        {req.preview}
      </pre>

      <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', fontFamily: 'var(--bw-font-mono)' }}>
        cwd: {req.cwd}
      </div>

      <div style={{ fontSize: 11, color: '#FDE68A' }}>
        {hasChainingChars
          ? 'Compound shell operators detected — Approve for Session will NOT grant wildcard prefix reuse.'
          : 'Approve for Session scopes strictly to this normalized executable/command prefix within this worktree (secrets scrubbed).'}
      </div>

      <input
        className="bw-input"
        placeholder="Optional rejection reason..."
        value={rejectReason}
        onChange={(e) => setRejectReason(e.target.value)}
      />

      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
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
        <button
          type="button"
          className="bw-btn"
          onClick={() => void resolveApproval(req.requestId, 'approve_session')}
        >
          Approve for Session
        </button>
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
