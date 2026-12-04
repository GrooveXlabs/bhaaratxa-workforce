/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useEffect, useState } from 'react';
import type { BoardTask, ProviderId } from '@shared/busTypes';
import type { WindowBhaaratxaApi } from '@shared/ipc';
import { findRoleTemplate } from '@shared/roles';
import { BootSplash } from './components/BootSplash';
import { CommandCenter } from './components/CommandCenter';
import { GitSetupActions, GitSetupNotice } from './components/GitSetupBanner';
import { DirectSteerBar } from './components/DirectSteerBar';
import { HireEmployeeModal } from './components/HireEmployeeModal';
import { InspectorDrawer } from './components/InspectorDrawer';
import { KanbanBoard } from './components/KanbanBoard';
import { LeftSidebar } from './components/LeftSidebar';
import { PermissionCard } from './components/PermissionCard';
import {
  InboxMailView,
  SystemPreflightView,
  WorkspaceMemoryView,
} from './components/SecondaryViews';
import {
  buildTerminalProbeResponse,
  useWorkforceStore,
} from './store/workforceStore';
import { OfficeCanvas } from './studio/OfficeCanvas';

const SettingsVaultModal: React.FC = () => {
  const {
    settingsModalOpen,
    configuredSecrets,
    licenseStatus,
    setSettingsModalOpen,
    saveProviderKey,
    applyLicenseEnvelope,
  } = useWorkforceStore();

  const [provider, setProvider] = useState<ProviderId>('airouter');
  const [apiKey, setApiKey] = useState('');
  const [licenseInput, setLicenseInput] = useState('');

  if (!settingsModalOpen) return null;

  return (
    <div
      role="dialog"
      aria-label="BYOK Vault and License Settings"
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 55 }}
    >
      <div className="bw-panel" style={{ width: 480, padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>BYOK Key Vault &amp; Commercial License</h3>
          <button type="button" className="bw-btn" onClick={() => setSettingsModalOpen(false)}>
            Close
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>Write-Only Electron safeStorage API Keys</div>
          <div style={{ display: 'flex', gap: 8 }}>
            <select className="bw-select" style={{ width: 150 }} value={provider} onChange={(e) => setProvider(e.target.value as ProviderId)}>
              <option value="airouter">AiRouter</option>
              <option value="gemini">Gemini</option>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="openrouter">OpenRouter</option>
              <option value="groq">Groq</option>
            </select>
            <input
              type="password"
              className="bw-input"
              placeholder="Paste provider API key..."
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
            <button
              type="button"
              className="bw-btn bw-btn-primary"
              onClick={() => {
                if (apiKey.trim()) {
                  void saveProviderKey(provider, apiKey.trim());
                  setApiKey('');
                }
              }}
            >
              Encrypt &amp; Save
            </button>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {configuredSecrets.map((s) => (
              <span key={s.provider} className="bw-badge">
                {s.provider}: {s.maskedLast4}
              </span>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, borderTop: '1px solid var(--bw-border)', paddingTop: 12 }}>
          <div style={{ fontSize: 12, fontWeight: 600 }}>
            Ed25519 Signed License Envelope ({licenseStatus.tier.toUpperCase()})
          </div>
          <textarea
            rows={3}
            className="bw-textarea"
            placeholder='Paste signed Bhaaratxa Pro/Agency JSON envelope...'
            value={licenseInput}
            onChange={(e) => setLicenseInput(e.target.value)}
          />
          <button
            type="button"
            className="bw-btn bw-btn-primary"
            onClick={() => {
              if (licenseInput.trim()) void applyLicenseEnvelope(licenseInput.trim());
            }}
          >
            Verify &amp; Activate License
          </button>
        </div>
      </div>
    </div>
  );
};

const StudioMinimalListTable: React.FC = () => {
  const { roster, agentStreams, selectAgent, removeAgent } = useWorkforceStore();

  return (
    <div className="bw-panel" style={{ flex: 1, padding: 16, overflow: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={{ fontSize: 13, fontWeight: 600 }}>Minimal List Mode (Canvas Ticker Paused)</div>
        <span className="bw-badge">ZERO GPU DRAW</span>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ textAlign: 'left', borderBottom: '1px solid var(--bw-border)', color: 'var(--bw-text-muted)' }}>
            <th style={{ padding: '8px 6px' }}>Agent</th>
            <th style={{ padding: '8px 6px' }}>Role</th>
            <th style={{ padding: '8px 6px' }}>Mode</th>
            <th style={{ padding: '8px 6px' }}>State</th>
            <th style={{ padding: '8px 6px' }}>Guard</th>
            <th style={{ padding: '8px 6px', textAlign: 'right' }}>Actions</th>
          </tr>
        </thead>
        <tbody>
          {roster.map((agent) => {
            const stream = agentStreams[agent.agentId];
            const role = findRoleTemplate(agent.roleId);
            return (
              <tr
                key={agent.agentId}
                onClick={() => selectAgent(agent.agentId, true)}
                style={{ borderBottom: '1px solid var(--bw-border)', cursor: 'pointer' }}
              >
                <td style={{ padding: '8px 6px', fontWeight: 500 }}>{agent.displayName}</td>
                <td style={{ padding: '8px 6px', color: 'var(--bw-text-muted)' }}>{role?.title ?? agent.roleId}</td>
                <td style={{ padding: '8px 6px', fontFamily: 'var(--bw-font-mono)' }}>{agent.executionMode}</td>
                <td style={{ padding: '8px 6px' }}>{stream?.lifecycleState ?? 'idle'}</td>
                <td style={{ padding: '8px 6px', fontFamily: 'var(--bw-font-mono)' }}>{stream?.breakerTier ?? 'healthy'}</td>
                <td style={{ padding: '8px 6px', textAlign: 'right' }}>
                  <button
                    type="button"
                    className="bw-btn"
                    style={{ padding: '2px 8px', fontSize: 11, color: '#FCA5A5', borderColor: 'rgba(239,68,68,0.4)' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      void removeAgent(agent.agentId);
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

const StudioActiveSprintStrip: React.FC = () => {
  const {
    board,
    runningTaskIds,
    dispatchTask,
    stopAgent,
    mergeWorktree,
    upsertTask,
    setActiveNav,
  } = useWorkforceStore();

  const visibleTasks = board.tasks.filter((t) => t.column !== 'done').slice(0, 4);
  if (visibleTasks.length === 0) {
    return null;
  }

  const handleMarkDone = async (task: BoardTask): Promise<void> => {
    await upsertTask({
      id: task.id,
      title: task.title,
      description: task.description,
      column: 'done',
      priority: task.priority,
      assigneeId: task.assigneeId,
      reviewerId: task.reviewerId,
      dependsOn: task.dependsOn,
    });
  };

  return (
    <div
      className="bw-panel"
      style={{
        padding: '7px 10px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        flexShrink: 0,
        overflowX: 'auto',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0, overflowX: 'auto' }}>
        <span style={{ fontSize: 10, fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)', flexShrink: 0 }}>
          ACTIVE QUEUE
        </span>
        {visibleTasks.map((task) => {
          const isRunning = runningTaskIds.includes(task.id);
          return (
            <div
              key={task.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 8px',
                borderRadius: 5,
                border: '1px solid var(--bw-border)',
                background: '#0A0B0E',
                flexShrink: 0,
                fontSize: 11,
              }}
            >
              <span style={{ fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)' }}>{task.id}</span>
              <span style={{ maxWidth: 160, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {task.title}
              </span>
              {!isRunning ? (
                <button
                  type="button"
                  className="bw-btn bw-btn-primary"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={() => void dispatchTask({ taskId: task.id })}
                >
                  ▶ Run
                </button>
              ) : (
                task.assigneeId && (
                  <button
                    type="button"
                    className="bw-btn"
                    style={{ padding: '2px 7px', fontSize: 10, color: '#FCA5A5', borderColor: 'rgba(239,68,68,0.5)' }}
                    onClick={() => void stopAgent(task.assigneeId!)}
                  >
                    ■ Stop
                  </button>
                )
              )}
              {!isRunning && task.column === 'review' && task.worktreeBranch && (
                <button
                  type="button"
                  className="bw-btn"
                  style={{ padding: '2px 7px', fontSize: 10, color: '#34D399', borderColor: 'rgba(16,185,129,0.4)' }}
                  onClick={() => void mergeWorktree(task.id)}
                >
                  Merge
                </button>
              )}
              {task.column === 'review' && (
                <button
                  type="button"
                  className="bw-btn"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={() => void handleMarkDone(task)}
                >
                  Done
                </button>
              )}
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="bw-btn"
        style={{ padding: '3px 8px', fontSize: 11, flexShrink: 0 }}
        onClick={() => setActiveNav('tasks')}
      >
        Full Kanban →
      </button>
    </div>
  );
};

export const App: React.FC = () => {
  const {
    board,
    roster,
    events,
    preflight,
    workspaceInfo,
    activeNav,
    hydrated,
    activeTheme,
    dayNightMode,
    selectedAgentId,
    inspectorOpen,
    corruptNotice,
    boardError,
    lastActionNotice,
    selectAgent,
    hydrateFromBridge,
    applyWorkspaceChanged,
    ingestActivityEvent,
    setBoard,
    setCorruptNotice,
    dismissCorruptNotice,
    dismissActionNotice,
    clearBoardError,
    pickWorkspace,
    seedGuidedDemo,
    setHireModalOpen,
  } = useWorkforceStore();

  const needsGitSetup = Boolean(workspaceInfo && (!workspaceInfo.isGitRepo || !workspaceInfo.hasHeadCommit));

  useEffect(() => {
    const api = (window as unknown as { bhaaratxa?: WindowBhaaratxaApi }).bhaaratxa;
    if (!api) {
      void hydrateFromBridge();
      return;
    }

    void hydrateFromBridge(api);
    const offEvent = api.onWorkforceEvent((ev) => ingestActivityEvent(ev));
    const offBoard = api.onBoardChanged((b) => setBoard(b));
    const offCorrupt = api.onCorruptRecovered((n) => setCorruptNotice(n));
    const offWorkspace = api.onWorkspaceChanged((info) => {
      void applyWorkspaceChanged(info, api);
    });
    const offProbe = api.onTerminalProbe((req) => {
      api.sendTerminalProbeReply(buildTerminalProbeResponse(req.probeId, req.agentId));
    });
    return () => {
      offEvent();
      offBoard();
      offCorrupt();
      offWorkspace();
      offProbe();
    };
  }, [hydrateFromBridge, applyWorkspaceChanged, ingestActivityEvent, setBoard, setCorruptNotice]);

  return (
    <div className="bw-shell">
      <BootSplash ready={hydrated} />
      <LeftSidebar />

      <div className="bw-main-column">
        <CommandCenter />

        {corruptNotice && (
          <div
            style={{
              padding: '7px 16px',
              background: 'rgba(245, 158, 11, 0.12)',
              borderBottom: '1px solid rgba(245, 158, 11, 0.4)',
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: 12,
            }}
          >
            <span>
              Corrupt `{corruptNotice.file}` quarantined at `{corruptNotice.quarantinePath}` (
              {corruptNotice.restoredFromHistory ? 'restored from Git HEAD' : 'initialized clean schema'}).
            </span>
            <button type="button" className="bw-btn" onClick={dismissCorruptNotice}>
              Dismiss
            </button>
          </div>
        )}

        {preflight && (!preflight.git.available || preflight.startupError) && (
          <div
            style={{
              padding: '8px 16px',
              background: 'rgba(239, 68, 68, 0.12)',
              borderBottom: '1px solid rgba(239, 68, 68, 0.4)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              fontSize: 12,
              color: '#FCA5A5',
            }}
          >
            <span>
              {preflight.startupError
                ? `Workspace initialization alert: ${preflight.startupError}`
                : 'Git CLI not detected on PATH. Install Git so isolated per-task branches and worktrees can run.'}
            </span>
            <button type="button" className="bw-btn" onClick={() => void pickWorkspace()}>
              Open Repo…
            </button>
          </div>
        )}

        {boardError && activeNav !== 'tasks' && (
          <div
            style={{
              padding: '7px 16px',
              background: 'rgba(239, 68, 68, 0.12)',
              borderBottom: '1px solid rgba(239, 68, 68, 0.35)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              fontSize: 12,
              color: '#FCA5A5',
            }}
          >
            <span>{boardError}</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {needsGitSetup && <GitSetupActions />}
              <button type="button" className="bw-btn" onClick={clearBoardError}>
                Dismiss
              </button>
            </div>
          </div>
        )}

        {!boardError && activeNav !== 'tasks' && needsGitSetup && !(preflight && (!preflight.git.available || preflight.startupError)) && (
          <GitSetupNotice compact />
        )}

        {lastActionNotice && (
          <div
            style={{
              padding: '7px 16px',
              background: 'rgba(16, 185, 129, 0.1)',
              borderBottom: '1px solid rgba(16, 185, 129, 0.35)',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 12,
              color: '#6EE7B7',
            }}
          >
            <span>{lastActionNotice}</span>
            <button type="button" className="bw-btn" onClick={dismissActionNotice}>
              Dismiss
            </button>
          </div>
        )}

        <main style={{ flex: 1, display: 'flex', gap: 12, padding: 12, overflow: 'hidden', minHeight: 0 }}>
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0, minHeight: 0 }}>
            {activeNav === 'studio' && (
              <>
                {roster.length === 0 && board.tasks.length === 0 && (
                  <div
                    style={{
                      padding: '10px 14px',
                      borderRadius: 6,
                      border: '1px solid rgba(255,255,255,0.1)',
                      background: '#111218',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                      flexShrink: 0,
                    }}
                  >
                    <div style={{ fontSize: 12 }}>
                      <strong style={{ color: '#F4F4F5' }}>Welcome to Bhaaratxa Workforce.</strong>{' '}
                      <span style={{ color: 'var(--bw-text-muted)' }}>
                        Select your Git repository, hire AI engineers ({preflight?.agy.available ? 'Local AGY CLI ready' : 'BYOK / OpenCode / AGY'}), or load a 3-agent guided team.
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button type="button" className="bw-btn" onClick={() => void pickWorkspace()}>
                        Open Repo…
                      </button>
                      {needsGitSetup && <GitSetupActions onlyInit />}
                      <button type="button" className="bw-btn" onClick={() => setHireModalOpen(true)}>
                        + Hire Employee
                      </button>
                      <button type="button" className="bw-btn bw-btn-primary" onClick={() => void seedGuidedDemo()}>
                        Load Guided Starter Team
                      </button>
                    </div>
                  </div>
                )}

                {activeTheme === 'minimal_list' ? (
                  <StudioMinimalListTable />
                ) : (
                  <div
                    style={{
                      flex: 1,
                      minHeight: 0,
                      width: '100%',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      overflow: 'hidden',
                    }}
                  >
                    <OfficeCanvas
                      roster={roster}
                      events={events}
                      themeId={activeTheme}
                      selectedAgentId={selectedAgentId}
                      onSelectAgent={(id) => selectAgent(id, id !== null)}
                      paused={false}
                      dayNightMode={dayNightMode}
                    />
                  </div>
                )}

                <StudioActiveSprintStrip />
                <DirectSteerBar />
              </>
            )}

            {activeNav === 'tasks' && (
              <div style={{ flex: 1, overflowY: 'auto' }}>
                <KanbanBoard />
              </div>
            )}

            {activeNav === 'inbox' && (
              <div style={{ flex: 1, overflowY: 'auto' }}>
                <InboxMailView />
              </div>
            )}

            {activeNav === 'memory' && (
              <div style={{ flex: 1, overflowY: 'auto' }}>
                <WorkspaceMemoryView />
              </div>
            )}

            {activeNav === 'system' && (
              <div style={{ flex: 1, overflowY: 'auto' }}>
                <SystemPreflightView />
              </div>
            )}
          </div>

          {inspectorOpen && <InspectorDrawer />}
        </main>
      </div>

      <HireEmployeeModal />
      <SettingsVaultModal />
      <PermissionCard />
    </div>
  );
};
