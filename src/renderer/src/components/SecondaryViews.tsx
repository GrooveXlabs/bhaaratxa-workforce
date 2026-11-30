/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useState } from 'react';
import { useWorkforceStore } from '../store/workforceStore';
import { MemoryViewer } from './MemoryViewer';

export const InboxMailView: React.FC = () => {
  const { board, events, roster, resolveQuestion, selectAgent } = useWorkforceStore();
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  const openQuestions = board.tasks.filter((t) => t.humanQuestion && !t.humanQuestion.resolvedAt);
  const mailEvents = events
    .filter((e) => e.type === 'mail.sent' || e.type === 'swarm.handoff')
    .slice(-60)
    .reverse();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {openQuestions.length > 0 && (
        <section className="bw-panel" style={{ padding: 14, borderColor: 'rgba(245, 158, 11, 0.35)' }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: '#FDE68A', marginBottom: 10 }}>
            Open Operator Questions ({openQuestions.length})
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {openQuestions.map((task) => {
              const q = task.humanQuestion!;
              return (
                <div
                  key={`${task.id}:${q.id}`}
                  style={{
                    padding: 10,
                    borderRadius: 5,
                    border: '1px solid var(--bw-border)',
                    background: '#09090B',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 500 }}>
                    [{task.id}] {q.prompt}
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="bw-input"
                      placeholder="Reply to unblock this task..."
                      value={replyDrafts[task.id] ?? ''}
                      onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))}
                    />
                    <button
                      type="button"
                      className="bw-btn bw-btn-primary"
                      onClick={() => {
                        const ans = (replyDrafts[task.id] ?? '').trim();
                        if (ans) {
                          void resolveQuestion(task.id, q.id, ans);
                          setReplyDrafts((prev) => ({ ...prev, [task.id]: '' }));
                        }
                      }}
                    >
                      Send Answer
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <section className="bw-panel" style={{ padding: 14 }}>
        <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>
          Inter-Agent TaskMail &amp; Swarm Handoff Stream
        </div>
        {mailEvents.length === 0 ? (
          <div style={{ fontSize: 12, color: 'var(--bw-text-muted)' }}>
            No structured TaskMail or Swarm handoffs emitted during this session yet. When agents coordinate on `.bhaaratxa/agents/*/inbox/`, messages appear here in real time.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {mailEvents.map((ev, i) => (
              <div
                key={`mail_${i}`}
                style={{
                  padding: 10,
                  borderRadius: 5,
                  border: '1px solid var(--bw-border)',
                  background: '#0B0B0E',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="bw-badge">{ev.type === 'mail.sent' ? ev.speechAct : ev.trigger}</span>
                  <span style={{ fontWeight: 500 }}>
                    @{ev.fromAgentId} → @{ev.toAgentId}
                  </span>
                  <span style={{ fontFamily: 'var(--bw-font-mono)', fontSize: 11, color: 'var(--bw-text-muted)' }}>
                    {ev.taskId}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: 'var(--bw-font-mono)', fontSize: 10, color: 'var(--bw-text-muted)' }}>
                    {new Date(ev.ts).toLocaleTimeString()}
                  </span>
                  {roster.some((r) => r.agentId === ev.toAgentId) && (
                    <button
                      type="button"
                      className="bw-btn"
                      style={{ padding: '2px 7px', fontSize: 11 }}
                      onClick={() => selectAgent(ev.toAgentId, true)}
                    >
                      Inspect
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

export const WorkspaceMemoryView: React.FC = () => {
  const { roster } = useWorkforceStore();
  const [selectedId, setSelectedId] = useState<string>(roster[0]?.agentId ?? 'company');

  return (
    <section className="bw-panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>Git-Backed Markdown Memory Vault</div>
          <div style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>
            Inspect durable lessons persisted in `.bhaaratxa/memory/company.md` and private per-agent markdown ledgers.
          </div>
        </div>
        {roster.length > 0 && (
          <select
            aria-label="Choose agent memory ledger"
            className="bw-select"
            style={{ width: 220 }}
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            {roster.map((a) => (
              <option key={a.agentId} value={a.agentId}>
                {a.displayName} ({a.agentId})
              </option>
            ))}
          </select>
        )}
      </div>

      <MemoryViewer agentId={selectedId || 'default'} />
    </section>
  );
};

export const SystemPreflightView: React.FC = () => {
  const {
    preflight,
    configuredSecrets,
    licenseStatus,
    workspaceInfo,
    totalSessionWorkTokens,
    totalSessionUsd,
    setSettingsModalOpen,
    pickWorkspace,
  } = useWorkforceStore();

  const checkRows = preflight
    ? [
        { label: 'Git CLI (Isolated Worktree Engine)', status: preflight.git },
        { label: 'Antigravity CLI (Local Authenticated agy)', status: preflight.agy },
        { label: 'OpenCode CLI ($0 Interactive ConPTY)', status: preflight.opencode },
      ]
    : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <section className="bw-panel" style={{ padding: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>Environment &amp; Binary Preflight Diagnostics</div>
            <div style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>
              Active Workspace: {workspaceInfo?.workspaceRoot ?? 'Initializing'}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="bw-btn" onClick={() => void pickWorkspace()}>
              Open Repo…
            </button>
            <button type="button" className="bw-btn bw-btn-primary" onClick={() => setSettingsModalOpen(true)}>
              Keys &amp; License Vault
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {checkRows.map((row) => (
            <div
              key={row.label}
              style={{
                padding: 10,
                borderRadius: 5,
                border: '1px solid var(--bw-border)',
                background: '#09090B',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                fontSize: 12,
              }}
            >
              <div style={{ minWidth: 0, flex: '1 1 0%' }}>
                <div style={{ fontWeight: 500 }}>{row.label}</div>
                <div
                  style={{
                    fontSize: 11,
                    fontFamily: 'var(--bw-font-mono)',
                    color: 'var(--bw-text-muted)',
                    marginTop: 2,
                    overflowWrap: 'anywhere',
                    wordBreak: 'break-word',
                  }}
                >
                  {row.status.path ?? row.status.detail}
                </div>
              </div>
              <span
                className="bw-badge"
                style={{
                  flexShrink: 0,
                  whiteSpace: 'nowrap',
                  color: row.status.available ? '#34D399' : '#FCD34D',
                  borderColor: row.status.available ? 'rgba(16,185,129,0.4)' : 'rgba(245,158,11,0.4)',
                }}
              >
                {row.status.available ? `READY (${row.status.version ?? 'OK'})` : 'MISSING'}
              </span>
            </div>
          ))}

          <div
            style={{
              padding: 10,
              borderRadius: 5,
              border: '1px solid var(--bw-border)',
              background: '#09090B',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              fontSize: 12,
            }}
          >
            <div style={{ minWidth: 0, flex: '1 1 0%' }}>
              <div style={{ fontWeight: 500 }}>OS Encrypted Key Vault (safeStorage) &amp; Commercial Tier</div>
              <div style={{ fontSize: 11, fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)', marginTop: 2, overflowWrap: 'anywhere' }}>
                {configuredSecrets.length} provider key(s) saved · Tier {licenseStatus.tier.toUpperCase()} · Session {totalSessionWorkTokens.toLocaleString()} tok (${totalSessionUsd.toFixed(4)})
              </div>
            </div>
            <span className="bw-badge" style={{ flexShrink: 0, whiteSpace: 'nowrap', color: preflight?.safeStorageAvailable ? '#34D399' : '#FCD34D' }}>
              {preflight?.safeStorageAvailable ? 'DPAPI ACTIVE' : 'FALLBACK'}
            </span>
          </div>
        </div>
      </section>
    </div>
  );
};
