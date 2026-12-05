// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import React, { useEffect, useRef, useState } from 'react';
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

type SettingsTab = 'keys' | 'safety' | 'diagnostics' | 'license';

const DEFAULT_MODEL_BY_PROVIDER: Record<ProviderId, string> = {
  airouter: 'deepseek/deepseek-v4-flash-0731',
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
  openrouter: 'anthropic/claude-sonnet-4-5',
  groq: 'llama-3.3-70b-versatile',
  ollama: 'qwen2.5-coder:7b',
};

const SettingsVaultModal: React.FC = () => {
  const {
    settingsModalOpen,
    configuredSecrets,
    licenseStatus,
    licenseError,
    osConfig,
    preflight,
    cliPathStatus,
    workspaceInfo,
    updateStatus,
    providerTests,
    setSettingsModalOpen,
    saveProviderKey,
    clearProviderKey,
    testProviderConnection,
    exportDiagnosticBundle,
    setExecutionConsent,
    setRepoTrust,
    setUpdatePrefs,
    checkForUpdates,
    refreshCliPathStatus,
    installCliToPath,
    applyLicenseEnvelope,
    clearLicenseEnvelope,
  } = useWorkforceStore();

  const [tab, setTab] = useState<SettingsTab>('keys');
  const [provider, setProvider] = useState<ProviderId>('airouter');
  const [apiKey, setApiKey] = useState('');
  const [modelOverride, setModelOverride] = useState(DEFAULT_MODEL_BY_PROVIDER.airouter);
  const [testingProvider, setTestingProvider] = useState<ProviderId | null>(null);
  const [licenseInput, setLicenseInput] = useState('');
  const testSeqRef = useRef(0);

  useEffect(() => {
    if (!settingsModalOpen) return;
    void refreshCliPathStatus();
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        testSeqRef.current += 1;
        setTestingProvider(null);
        setSettingsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [settingsModalOpen, setSettingsModalOpen]);

  if (!settingsModalOpen) return null;

  const isOllama = provider === 'ollama';
  const activeTestResult = providerTests[provider];
  const currentRepoPath = workspaceInfo?.workspaceRoot ?? '';
  const isRepoTrusted = Boolean(
    currentRepoPath &&
      osConfig?.trustedRepoPaths.some((p) => p.toLowerCase() === currentRepoPath.toLowerCase()),
  );

  const runConnectionTest = async (targetProvider: ProviderId, draftKey?: string, model?: string): Promise<void> => {
    const seq = ++testSeqRef.current;
    setTestingProvider(targetProvider);
    await testProviderConnection({
      provider: targetProvider,
      ...(draftKey?.trim() ? { apiKey: draftKey.trim() } : {}),
      ...(model?.trim() ? { model: model.trim() } : {}),
    });
    if (testSeqRef.current === seq) {
      setTestingProvider(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="API Keys and Settings"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 55,
      }}
    >
      <div className="bw-panel bw-modal-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>API Keys &amp; Settings</h3>
          <button
            type="button"
            className="bw-btn"
            onClick={() => {
              testSeqRef.current += 1;
              setTestingProvider(null);
              setSettingsModalOpen(false);
            }}
          >
            Close
          </button>
        </div>

        <div className="bw-segmented" role="tablist" aria-label="Settings sections" style={{ width: 'fit-content' }}>
          {(
            [
              ['keys', 'API Keys'],
              ['safety', 'Runtime & Safety'],
              ['diagnostics', 'Diagnostics & Updates'],
              ['license', 'License'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`bw-segmented-btn ${tab === id ? 'bw-segmented-btn-active' : ''}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'keys' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--bw-text-muted)' }}>
              Write-only Electron safeStorage (Windows DPAPI). Secrets never return to UI; connectivity tests run in Main.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <div>
                <label htmlFor="bw-vault-provider" style={{ fontSize: 11, color: 'var(--bw-text-muted)', display: 'block', marginBottom: 4 }}>
                  Provider
                </label>
                <select
                  id="bw-vault-provider"
                  className="bw-select"
                  value={provider}
                  onChange={(e) => {
                    const next = e.target.value as ProviderId;
                    testSeqRef.current += 1;
                    setTestingProvider(null);
                    setProvider(next);
                    setModelOverride(DEFAULT_MODEL_BY_PROVIDER[next]);
                  }}
                >
                  <option value="airouter">AiRouter (DeepSeek V4 Flash)</option>
                  <option value="gemini">Google Gemini</option>
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="openrouter">OpenRouter</option>
                  <option value="groq">Groq</option>
                  <option value="ollama">Local Ollama (127.0.0.1)</option>
                </select>
              </div>
              <div>
                <label htmlFor="bw-vault-model" style={{ fontSize: 11, color: 'var(--bw-text-muted)', display: 'block', marginBottom: 4 }}>
                  Model ID (for tests &amp; runs)
                </label>
                <input
                  id="bw-vault-model"
                  className="bw-input"
                  value={modelOverride}
                  onChange={(e) => setModelOverride(e.target.value)}
                />
              </div>
            </div>

            {!isOllama && (
              <div>
                <label htmlFor="bw-vault-api-key" style={{ fontSize: 11, color: 'var(--bw-text-muted)', display: 'block', marginBottom: 4 }}>
                  Provider API Key (draft is tested directly or encrypted on Save)
                </label>
                <input
                  id="bw-vault-api-key"
                  type="password"
                  className="bw-input"
                  placeholder="Paste API key (or leave blank to test saved vault/env key)..."
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {!isOllama && (
                <button
                  type="button"
                  className="bw-btn bw-btn-primary"
                  disabled={!apiKey.trim()}
                  onClick={() => {
                    if (apiKey.trim()) {
                      void saveProviderKey(provider, apiKey.trim());
                      setApiKey('');
                    }
                  }}
                >
                  Encrypt &amp; Save
                </button>
              )}
              <button
                type="button"
                className="bw-btn"
                disabled={testingProvider === provider}
                onClick={() => void runConnectionTest(provider, apiKey, modelOverride)}
              >
                {testingProvider === provider ? 'Testing…' : 'Test Connection'}
              </button>
            </div>

            {activeTestResult && (
              <div
                aria-live="polite"
                style={{
                  padding: '7px 10px',
                  borderRadius: 5,
                  border: `1px solid ${activeTestResult.ok ? 'rgba(16,185,129,0.4)' : 'rgba(239,68,68,0.4)'}`,
                  background: activeTestResult.ok ? 'rgba(16,185,129,0.08)' : 'rgba(239,68,68,0.1)',
                  fontSize: 11,
                  color: activeTestResult.ok ? '#6EE7B7' : '#FCA5A5',
                }}
              >
                {activeTestResult.ok ? 'CONNECTED' : activeTestResult.code ?? 'FAILED'} · {activeTestResult.provider} ({activeTestResult.latencyMs}ms):{' '}
                {activeTestResult.detail}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
              <div style={{ fontSize: 11, fontWeight: 600 }}>Saved Vault Credentials</div>
              {configuredSecrets.length === 0 ? (
                <div style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>No API keys saved in vault yet (env variables also supported).</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {configuredSecrets.map((s) => (
                    <div
                      key={s.provider}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '5px 8px',
                        borderRadius: 4,
                        border: '1px solid var(--bw-border)',
                        background: '#09090B',
                        fontSize: 11,
                      }}
                    >
                      <span style={{ fontFamily: 'var(--bw-font-mono)' }}>
                        {s.provider}: {s.maskedLast4} ({s.isEncrypted ? 'DPAPI' : 'Local'})
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="bw-btn"
                          style={{ padding: '2px 7px', fontSize: 10 }}
                          disabled={testingProvider === s.provider}
                          onClick={() => void runConnectionTest(s.provider)}
                        >
                          {testingProvider === s.provider ? 'Testing…' : 'Test'}
                        </button>
                        <button
                          type="button"
                          className="bw-btn"
                          style={{ padding: '2px 7px', fontSize: 10, color: '#FCA5A5', borderColor: 'rgba(239,68,68,0.4)' }}
                          onClick={() => void clearProviderKey(s.provider)}
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'safety' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}>
            <div style={{ padding: 10, borderRadius: 5, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div>
                <div style={{ fontWeight: 600 }}>OS Execution Consent</div>
                <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 2 }}>
                  Stored outside repositories at {osConfig?.configPath ?? '~/.bhaaratxa/config.json'}. Required before agents invoke models or tools.
                </div>
              </div>
              <button
                type="button"
                className={`bw-btn ${osConfig?.executionConsentAccepted ? 'bw-btn-primary' : ''}`}
                onClick={() => void setExecutionConsent(!(osConfig?.executionConsentAccepted ?? false))}
              >
                {osConfig?.executionConsentAccepted ? 'Accepted ✓' : 'Accept Terms'}
              </button>
            </div>

            <div style={{ padding: 10, borderRadius: 5, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>Trust Active Repository for Safe Test Runners</div>
                <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 2, overflowWrap: 'anywhere' }}>
                  {currentRepoPath
                    ? `Repo: ${currentRepoPath}. Allows auto-running package test scripts without interactive prompts; destructive deletes still prompt.`
                    : 'Open a Git repository to toggle per-repo test trust.'}
                </div>
              </div>
              <button
                type="button"
                className={`bw-btn ${isRepoTrusted ? 'bw-btn-primary' : ''}`}
                disabled={!currentRepoPath}
                onClick={() => void setRepoTrust(!isRepoTrusted)}
              >
                {isRepoTrusted ? 'Trusted ✓' : 'Prompt Every Time'}
              </button>
            </div>

            <div style={{ padding: 10, borderRadius: 5, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>Terminal CLI (`bw`) PATH Registration</div>
                <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 2, overflowWrap: 'anywhere' }}>
                  {cliPathStatus?.detail ??
                    `Run bw sprint / bw ask from terminal without external Node.js (${preflight?.platform ?? 'win32'}).`}
                </div>
              </div>
              <button
                type="button"
                className={`bw-btn ${cliPathStatus?.onPath ? 'bw-btn-primary' : ''}`}
                disabled={!cliPathStatus?.supported || !cliPathStatus?.cliEntryExists || cliPathStatus.onPath}
                onClick={() => void installCliToPath()}
              >
                {cliPathStatus?.onPath ? 'On PATH ✓' : 'Add bw to User PATH'}
              </button>
            </div>
          </div>
        )}

        {tab === 'diagnostics' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 }}>
            <div style={{ padding: 10, borderRadius: 5, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              <div>
                <div style={{ fontWeight: 600 }}>Redacted Diagnostic Bundle</div>
                <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 2 }}>
                  Exports preflight, OS config metadata, board summary, and scrubbed recent logs (zero API keys).
                </div>
              </div>
              <button type="button" className="bw-btn bw-btn-primary" onClick={() => void exportDiagnosticBundle()}>
                Export Bundle…
              </button>
            </div>

            <div style={{ padding: 10, borderRadius: 5, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600 }}>Software Updates (Stable Default)</div>
                  <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 2 }}>
                    {updateStatus?.detail ?? 'Auto-download disabled; updates never interrupt active sprints.'}
                  </div>
                </div>
                <button type="button" className="bw-btn" onClick={() => void checkForUpdates(true)}>
                  Check for Updates
                </button>
              </div>
              {!osConfig?.allowPrerelease && (
                <div style={{ padding: '6px 8px', borderRadius: 4, border: '1px solid rgba(245,158,11,0.35)', background: 'rgba(245,158,11,0.08)', fontSize: 11, color: '#FDE68A' }}>
                  Unsigned GitHub preview builds (`prerelease`) stay hidden while tracking stable releases only. Enable opt-in pre-releases below or inspect{' '}
                  <a
                    href={updateStatus?.releaseUrl ?? 'https://github.com/GrooveXlabs/bhaaratxa-workforce/releases'}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: '#93C5FD', textDecoration: 'underline' }}
                  >
                    GitHub Releases
                  </a>
                  .
                </div>
              )}
              <label htmlFor="bw-allow-prerelease" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11, color: 'var(--bw-text-muted)', cursor: 'pointer' }}>
                <input
                  id="bw-allow-prerelease"
                  type="checkbox"
                  checked={osConfig?.allowPrerelease ?? false}
                  onChange={(e) => void setUpdatePrefs({ allowPrerelease: e.target.checked })}
                />
                Include Opt-In Pre-release Channels (`allowPrerelease`)
              </label>
            </div>
          </div>
        )}

        {tab === 'license' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ padding: 10, borderRadius: 5, border: '1px solid rgba(16,185,129,0.35)', background: 'rgba(16,185,129,0.06)' }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#6EE7B7' }}>
                Apache-2.0 Open-Core (All Core Capabilities Active)
              </div>
              <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 3 }}>
                Uncapped local concurrent agents, isolated Git worktrees, BYOK encrypted keys, and the `bw` CLI are free and unrestricted under Apache-2.0.
              </div>
            </div>

            <div style={{ fontSize: 12, fontWeight: 600, marginTop: 2 }}>
              Optional Commercial Support &amp; Enterprise Packs ({licenseStatus.tier.toUpperCase()} · {licenseStatus.valid ? 'VERIFIED' : 'OPEN-CORE STARTER'})
            </div>
            <div style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>
              Optional offline Ed25519 envelopes activate commercial OTLP export, custom enterprise role packs, and SLA support without modifying open-core features.
            </div>
            {licenseError && (
              <div style={{ padding: 8, borderRadius: 4, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.1)', fontSize: 11, color: '#FCA5A5' }}>
                {licenseError}
              </div>
            )}
            <label htmlFor="bw-license-envelope" style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>
              Signed JSON Envelope
            </label>
            <textarea
              id="bw-license-envelope"
              rows={3}
              className="bw-textarea"
              placeholder="Paste signed Bhaaratxa Pro/Agency JSON envelope..."
              value={licenseInput}
              onChange={(e) => setLicenseInput(e.target.value)}
            />
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="bw-btn bw-btn-primary"
                disabled={!licenseInput.trim()}
                onClick={() => {
                  if (licenseInput.trim()) void applyLicenseEnvelope(licenseInput.trim());
                }}
              >
                Verify &amp; Activate
              </button>
              {licenseStatus.valid && (
                <button type="button" className="bw-btn" onClick={() => void clearLicenseEnvelope()}>
                  Clear License
                </button>
              )}
            </div>
          </div>
        )}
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
              {task.column === 'review' && !task.worktreeBranch && (
                <button
                  type="button"
                  className="bw-btn"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={() => void handleMarkDone(task)}
                >
                  Done
                </button>
              )}
              {task.column === 'review' && task.worktreeBranch && (
                <button
                  type="button"
                  className="bw-btn"
                  style={{ padding: '2px 7px', fontSize: 10 }}
                  onClick={() => setActiveNav('tasks')}
                >
                  Review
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
    osConfig,
    configuredSecrets,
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
    setUpdateStatus,
    dismissCorruptNotice,
    dismissActionNotice,
    clearBoardError,
    pickWorkspace,
    setExecutionConsent,
    setSettingsModalOpen,
    seedGuidedDemo,
    setHireModalOpen,
  } = useWorkforceStore();

  const needsGitSetup = Boolean(workspaceInfo && (!workspaceInfo.isGitRepo || !workspaceInfo.hasHeadCommit));
  const consentReady = osConfig?.executionConsentAccepted === true;
  const providerReady =
    configuredSecrets.length > 0 || Boolean(preflight?.agy.available || preflight?.opencode.available);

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
    const offUpdate = api.onUpdateStatus((notice) => setUpdateStatus(notice));
    return () => {
      offEvent();
      offBoard();
      offCorrupt();
      offWorkspace();
      offProbe();
      offUpdate();
    };
  }, [hydrateFromBridge, applyWorkspaceChanged, ingestActivityEvent, setBoard, setCorruptNotice, setUpdateStatus]);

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
            role="status"
            aria-live="polite"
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
            role="status"
            aria-live="polite"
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
                      padding: '12px 14px',
                      borderRadius: 6,
                      border: '1px solid var(--bw-border-strong)',
                      background: '#111218',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      flexShrink: 0,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <div style={{ fontSize: 12 }}>
                        <strong style={{ color: '#F4F4F5' }}>Workspace Readiness</strong>{' '}
                        <span style={{ color: 'var(--bw-text-muted)' }}>
                          Complete 3 quick checks or type a goal in Sprint Goal mode below to launch isolated engineers.
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="bw-btn" onClick={() => setHireModalOpen(true)}>
                          + Hire Employee
                        </button>
                        <button type="button" className="bw-btn bw-btn-primary" onClick={() => void seedGuidedDemo()}>
                          Load Starter Demo
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                      <div style={{ padding: '7px 9px', borderRadius: 4, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 11 }}>
                        <span>1. Git Repo {!needsGitSetup ? 'Ready' : 'Needed'}</span>
                        {needsGitSetup ? <GitSetupActions onlyInit /> : <button type="button" className="bw-btn" style={{ padding: '2px 7px', fontSize: 10 }} onClick={() => void pickWorkspace()}>Switch</button>}
                      </div>
                      <div style={{ padding: '7px 9px', borderRadius: 4, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 11 }}>
                        <span>2. Execution Consent {consentReady ? 'Accepted' : 'Required'}</span>
                        {!consentReady && (
                          <button type="button" className="bw-btn bw-btn-primary" style={{ padding: '2px 8px', fontSize: 10 }} onClick={() => void setExecutionConsent(true)}>
                            Accept
                          </button>
                        )}
                      </div>
                      <div style={{ padding: '7px 9px', borderRadius: 4, border: '1px solid var(--bw-border)', background: '#09090B', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, fontSize: 11 }}>
                        <span>3. AI Key / CLI {providerReady ? 'Configured' : 'Setup'}</span>
                        <button type="button" className="bw-btn" style={{ padding: '2px 7px', fontSize: 10 }} onClick={() => setSettingsModalOpen(true)}>
                          API Keys
                        </button>
                      </div>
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
