/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React from 'react';
import type { AgentRosterEntry } from '@shared/busTypes';
import { useWorkforceStore, type WorkspaceNavTab } from '../store/workforceStore';

const MiniAgentAvatar: React.FC<{ agent: AgentRosterEntry }> = ({ agent }) => (
  <svg width="24" height="24" viewBox="0 0 24 24" style={{ borderRadius: 6, flexShrink: 0 }} aria-hidden="true">
    <rect width="24" height="24" rx="6" fill="#181922" stroke="rgba(255,255,255,0.12)" />
    <rect x="4" y="15" width="16" height="8" rx="3.5" fill={agent.avatar.accentColor} />
    <circle cx="12" cy="10" r="4.6" fill={agent.avatar.skinTone} />
    <path d="M7.3 9.5A4.7 4.7 0 0 1 16.7 9.5Z" fill={agent.avatar.hairColor} />
  </svg>
);

export const LeftSidebar: React.FC = () => {
  const {
    board,
    roster,
    events,
    agentStreams,
    licenseStatus,
    workspaceInfo,
    selectedAgentId,
    activeNav,
    sidebarCollapsed,
    setActiveNav,
    toggleSidebar,
    selectAgent,
    setHireModalOpen,
    setSettingsModalOpen,
    pickWorkspace,
  } = useWorkforceStore();

  const openTaskCount = board.tasks.filter((t) => t.column !== 'done').length;
  const openQuestionCount = board.tasks.filter((t) => t.humanQuestion && !t.humanQuestion.resolvedAt).length;
  const mailEventCount = events.filter((e) => e.type === 'mail.sent' || e.type === 'swarm.handoff').length;
  const inboxBadge = openQuestionCount > 0 ? openQuestionCount : mailEventCount;

  const liveAgentCount = roster.filter((a) => {
    const st = agentStreams[a.agentId]?.lifecycleState;
    return st === 'working' || st === 'spawning' || st === 'compacting' || st === 'waiting_approval';
  }).length;

  const maxLabel = Number.isFinite(licenseStatus.capabilities.maxAgents)
    ? `${roster.length}/${licenseStatus.capabilities.maxAgents}`
    : `${roster.length}/∞`;

  const navItems: Array<{ id: WorkspaceNavTab; label: string; shortLabel: string; badge?: number }> = [
    { id: 'studio', label: 'Studio Floor', shortLabel: 'ST' },
    { id: 'tasks', label: 'Tasks & Kanban', shortLabel: 'KB', badge: openTaskCount },
    { id: 'inbox', label: 'Inbox & Mail', shortLabel: 'IN', badge: inboxBadge },
    { id: 'memory', label: 'Memory Vault', shortLabel: 'MM' },
    { id: 'system', label: 'Preflight & Keys', shortLabel: 'SY' },
  ];

  const getRuntimeTag = (agent: AgentRosterEntry): string => {
    if (agent.executionMode === 'agy_cli') return agent.model ? `AGY · ${agent.model}` : 'AGY CLI';
    if (agent.executionMode === 'opencode_pty') return 'OpenCode PTY';
    if (agent.executionMode === 'demo_scripted') return 'Preview Mode';
    return `${agent.provider ?? 'byok'} · ${agent.model ?? 'default'}`;
  };

  return (
    <aside
      aria-label="Workspace Navigation and Live Agent Roster"
      className={`bw-sidebar ${sidebarCollapsed ? 'bw-sidebar-collapsed' : ''}`}
    >
      {/* Top Brand + Collapse Control */}
      <div
        style={{
          padding: sidebarCollapsed ? '10px 8px' : '11px 12px',
          borderBottom: '1px solid var(--bw-border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: sidebarCollapsed ? 'center' : 'space-between',
          gap: 8,
        }}
      >
        {!sidebarCollapsed && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <div
              style={{
                width: 26,
                height: 26,
                borderRadius: 6,
                border: '1px solid rgba(255,255,255,0.16)',
                background: '#14161E',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 2.5L20 7.1V16.9L12 21.5L4 16.9V7.1L12 2.5Z" stroke="#F4F4F5" strokeWidth="1.7" />
                <path d="M12 7V17M7.8 9.6L16.2 14.4M16.2 9.6L7.8 14.4" stroke="#3B82F6" strokeWidth="1.5" />
              </svg>
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  letterSpacing: '0.02em',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={workspaceInfo?.workspaceRoot ?? board.projectName}
              >
                Bhaaratxa
              </div>
              <div style={{ fontSize: 10, fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)' }}>
                v0.2.2 · {licenseStatus.tier.toUpperCase()}
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          className="bw-btn"
          style={{ padding: '4px 7px', fontSize: 11 }}
          onClick={toggleSidebar}
          title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        >
          {sidebarCollapsed ? '›' : '‹'}
        </button>
      </div>

      {/* Repo & License Action Card */}
      {!sidebarCollapsed && (
        <div style={{ padding: '10px 10px 6px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          <button
            type="button"
            className="bw-btn bw-btn-primary"
            style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, padding: '6px 10px' }}
            onClick={() => setSettingsModalOpen(true)}
          >
            <span>{licenseStatus.tier === 'starter' ? 'Keys & Activate Pro' : 'Keys & License Vault'}</span>
            <span data-testid="license-tier-badge" style={{ fontFamily: 'var(--bw-font-mono)', fontSize: 10 }}>
              {maxLabel}
            </span>
          </button>
          <button
            type="button"
            className="bw-btn"
            style={{ width: '100%', justifyContent: 'space-between', fontSize: 11, padding: '5px 9px' }}
            onClick={() => void pickWorkspace()}
            title={workspaceInfo?.workspaceRoot ?? 'Switch Git Repository'}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              Repo: {workspaceInfo?.projectName ?? board.projectName}
            </span>
            <span style={{ color: 'var(--bw-text-muted)', fontSize: 10 }}>Switch</span>
          </button>
        </div>
      )}

      {/* Primary Workspace Navigation */}
      <nav style={{ padding: '6px 8px', display: 'flex', flexDirection: 'column', gap: 2, borderBottom: '1px solid var(--bw-border)' }}>
        {navItems.map((item) => {
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`bw-nav-btn ${active ? 'bw-nav-btn-active' : ''}`}
              onClick={() => setActiveNav(item.id)}
              title={item.label}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    width: 18,
                    fontSize: 10,
                    fontFamily: 'var(--bw-font-mono)',
                    color: active ? '#60A5FA' : 'var(--bw-text-muted)',
                    textAlign: 'center',
                  }}
                >
                  {item.shortLabel}
                </span>
                {!sidebarCollapsed && <span>{item.label}</span>}
              </span>
              {!sidebarCollapsed && item.badge !== undefined && item.badge > 0 && (
                <span
                  className="bw-badge"
                  style={{
                    padding: '1px 6px',
                    fontSize: 10,
                    color: item.id === 'inbox' && openQuestionCount > 0 ? '#FCD34D' : 'var(--bw-text-muted)',
                  }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Roster · Live Engineers Section */}
      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', padding: '10px 8px 8px' }}>
        {!sidebarCollapsed && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '0 4px 8px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 10, fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)', letterSpacing: '0.06em' }}>
                AGENTS
              </span>
              <span
                style={{
                  fontSize: 10,
                  fontFamily: 'var(--bw-font-mono)',
                  color: liveAgentCount > 0 ? '#34D399' : 'var(--bw-text-muted)',
                }}
              >
                {liveAgentCount > 0 ? `● ${liveAgentCount} live` : `${roster.length} idle`}
              </span>
            </div>
            <button
              type="button"
              className="bw-btn"
              style={{ padding: '2px 7px', fontSize: 11 }}
              onClick={() => setHireModalOpen(true)}
            >
              + Hire
            </button>
          </div>
        )}

        <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {roster.length === 0 && !sidebarCollapsed && (
            <div
              style={{
                padding: 10,
                borderRadius: 5,
                border: '1px dashed rgba(255,255,255,0.1)',
                fontSize: 11,
                color: 'var(--bw-text-muted)',
                lineHeight: 1.45,
              }}
            >
              No AI engineers hired in this workspace yet.
            </div>
          )}

          {roster.map((agent) => {
            const st = agentStreams[agent.agentId]?.lifecycleState ?? 'idle';
            const breaker = agentStreams[agent.agentId]?.breakerTier ?? 'healthy';
            const isWorking = st === 'working' || st === 'spawning' || st === 'compacting';
            const dotColor =
              breaker === 'stopped' || st === 'error'
                ? '#EF4444'
                : st === 'waiting_approval' || breaker !== 'healthy'
                  ? '#F59E0B'
                  : isWorking
                    ? '#10B981'
                    : '#71717A';
            const statusText =
              breaker === 'stopped'
                ? 'Halted'
                : st === 'waiting_approval'
                  ? 'Approval'
                  : isWorking
                    ? 'Working'
                    : st === 'error'
                      ? 'Error'
                      : 'Idle';
            const selected = selectedAgentId === agent.agentId;

            return (
              <div
                key={agent.agentId}
                role="button"
                tabIndex={0}
                onClick={() => selectAgent(agent.agentId, false)}
                onDoubleClick={() => selectAgent(agent.agentId, true)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') selectAgent(agent.agentId, true);
                }}
                title={`${agent.displayName} (${getRuntimeTag(agent)}) — click to target, double-click to inspect`}
                style={{
                  padding: sidebarCollapsed ? '6px 4px' : '6px 8px',
                  borderRadius: 5,
                  border: `1px solid ${selected ? 'rgba(255,255,255,0.22)' : 'transparent'}`,
                  background: selected ? '#171922' : 'transparent',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: sidebarCollapsed ? 'center' : 'space-between',
                  gap: 8,
                  cursor: 'pointer',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <MiniAgentAvatar agent={agent} />
                  {!sidebarCollapsed && (
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 500,
                          color: '#F4F4F5',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {agent.displayName}
                      </div>
                      <div
                        style={{
                          fontSize: 10,
                          fontFamily: 'var(--bw-font-mono)',
                          color: 'var(--bw-text-muted)',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {getRuntimeTag(agent)}
                      </div>
                    </div>
                  )}
                </div>

                {!sidebarCollapsed && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: dotColor }}>
                      <span style={{ width: 6, height: 6, borderRadius: '50%', background: dotColor }} />
                      {statusText}
                    </span>
                    <button
                      type="button"
                      className="bw-btn"
                      style={{ padding: '1px 5px', fontSize: 10 }}
                      title={`Inspect ${agent.displayName}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectAgent(agent.agentId, true);
                      }}
                    >
                      ›
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );
};
