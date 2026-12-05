// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import type { AgentTelemetrySnapshot, WindowBhaaratxaApi, WorktreeDiffSummary } from '@shared/ipc';
import {
  clearAgentTerminalDimensions,
  registerAgentTerminalDimensions,
  useWorkforceStore,
} from '../store/workforceStore';
import { MemoryViewer } from './MemoryViewer';

type InspectorTab = 'stream' | 'diff' | 'telemetry' | 'memory';

export const InspectorDrawer: React.FC = () => {
  const {
    selectedAgentId,
    inspectorOpen,
    roster,
    board,
    agentStreams,
    runningTaskIds,
    setInspectorOpen,
    resetBreaker,
    stopAgent,
    removeAgent,
    dispatchTask,
    mergeWorktree,
    discardWorktree,
  } = useWorkforceStore();

  const [activeTab, setActiveTab] = useState<InspectorTab>('stream');
  const [scrollLocked, setScrollLocked] = useState(false);
  const [diffMap, setDiffMap] = useState<Record<string, WorktreeDiffSummary>>({});
  const [telemetry, setTelemetry] = useState<AgentTelemetrySnapshot | null>(null);
  const [followUpDraft, setFollowUpDraft] = useState('');
  const [steerTaskId, setSteerTaskId] = useState('');

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const xtermHostRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const writtenChunkCountRef = useRef<number>(0);

  const agent = roster.find((a) => a.agentId === selectedAgentId) ?? null;
  const stream = agent ? agentStreams[agent.agentId] : undefined;
  const agentTasks = agent ? board.tasks.filter((t) => t.assigneeId === agent.agentId) : [];

  const refreshWorktreeDiffs = useCallback(async (): Promise<void> => {
    const api = (window as unknown as { bhaaratxa?: WindowBhaaratxaApi }).bhaaratxa;
    if (!api || !agent) return;
    const tasksWithBranches = board.tasks.filter((t) => t.assigneeId === agent.agentId && t.worktreeBranch);
    if (tasksWithBranches.length === 0) return;
    const entries = await Promise.all(
      tasksWithBranches.map(async (t) => [t.id, await api.getWorktreeDiff(t.id)] as const),
    );
    setDiffMap(Object.fromEntries(entries));
  }, [agent, board.tasks]);

  const refreshTelemetry = useCallback(async (): Promise<void> => {
    const api = (window as unknown as { bhaaratxa?: WindowBhaaratxaApi }).bhaaratxa;
    if (!api || !agent) return;
    const snap = await api.getAgentTelemetry(agent.agentId);
    setTelemetry(snap);
  }, [agent]);

  useEffect(() => {
    if (inspectorOpen && activeTab === 'diff') {
      void refreshWorktreeDiffs();
    } else if (inspectorOpen && activeTab === 'telemetry') {
      void refreshTelemetry();
    }
  }, [inspectorOpen, activeTab, refreshWorktreeDiffs, refreshTelemetry]);

  useEffect(() => {
    if (!inspectorOpen) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setInspectorOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [inspectorOpen, setInspectorOpen]);

  // Mount interactive @xterm/xterm for Mode B OpenCode ConPTY inspection & keyboard steering
  useEffect(() => {
    if (!inspectorOpen || !agent || agent.executionMode !== 'opencode_pty' || activeTab !== 'stream') {
      return;
    }
    const host = xtermHostRef.current;
    if (!host) return;

    const term = new Terminal({
      convertEol: true,
      disableStdin: false,
      fontSize: 12,
      fontFamily: 'JetBrains Mono, ui-monospace, monospace',
      theme: { background: '#09090B', foreground: '#E4E4E7' },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(host);
    fitAddon.fit();
    registerAgentTerminalDimensions(agent.agentId, term.cols, term.rows);
    terminalRef.current = term;
    writtenChunkCountRef.current = 0;

    const api = (window as unknown as { bhaaratxa?: WindowBhaaratxaApi }).bhaaratxa;
    const dataSub = term.onData((data) => {
      if (api) void api.sendPtyInput(agent.agentId, data);
    });
    const resizeSub = term.onResize(({ cols, rows }) => {
      registerAgentTerminalDimensions(agent.agentId, cols, rows);
      if (api) void api.resizePty(agent.agentId, cols, rows);
    });

    return () => {
      dataSub.dispose();
      resizeSub.dispose();
      clearAgentTerminalDimensions(agent.agentId);
      terminalRef.current = null;
      term.dispose();
    };
  }, [inspectorOpen, agent?.agentId, agent?.executionMode, activeTab]);

  // Write incremental PTY chunks into xterm.js without duplicating previous buffer
  useEffect(() => {
    const term = terminalRef.current;
    const chunks = stream?.ptyChunks ?? [];
    if (!term) return;
    if (chunks.length < writtenChunkCountRef.current) {
      writtenChunkCountRef.current = 0;
    }
    for (let i = writtenChunkCountRef.current; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      if (chunk) term.write(chunk);
    }
    writtenChunkCountRef.current = chunks.length;
  }, [stream?.ptyChunks]);

  // Scrollback Lock invariant: viewportScrollTop + clientHeight >= scrollHeight - 8
  useEffect(() => {
    const el = viewportRef.current;
    if (!el || scrollLocked) return;
    el.scrollTop = el.scrollHeight;
  }, [stream?.thoughts.length, stream?.toolHistory.length, scrollLocked]);

  if (!inspectorOpen || !agent) {
    return null;
  }

  const handleViewportScroll = (): void => {
    const el = viewportRef.current;
    if (!el) return;
    const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
    setScrollLocked(!atBottom);
  };

  const jumpToLive = (): void => {
    const el = viewportRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
    setScrollLocked(false);
  };

  return (
    <aside
      aria-label="Employee Inspector Drawer"
      className="bw-panel"
      style={{
        width: 460,
        minHeight: 0,
        maxHeight: '100%',
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        overflow: 'hidden',
        position: 'relative',
        flexShrink: 0,
      }}
    >
      <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--bw-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{agent.displayName}</div>
          <div style={{ fontSize: 11, fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)' }}>
            {agent.executionMode} · guard: {stream?.breakerTier ?? 'healthy'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {stream && (stream.lifecycleState === 'working' || stream.lifecycleState === 'spawning' || stream.lifecycleState === 'waiting_approval') && (
            <button
              type="button"
              className="bw-btn"
              style={{ borderColor: 'rgba(239,68,68,0.5)', color: '#FCA5A5' }}
              onClick={() => void stopAgent(agent.agentId)}
            >
              ■ Stop
            </button>
          )}
          {stream && stream.breakerTier !== 'healthy' && (
            <button type="button" className="bw-btn" onClick={() => void resetBreaker(agent.agentId)}>
              Resume Breaker
            </button>
          )}
          <button
            type="button"
            className="bw-btn"
            style={{ borderColor: 'rgba(239,68,68,0.4)', color: '#FCA5A5' }}
            title="Stop any active run and free this roster seat"
            onClick={() => void removeAgent(agent.agentId)}
          >
            Remove
          </button>
          <button type="button" className="bw-btn" onClick={() => setInspectorOpen(false)}>
            Close
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 6, padding: '8px 14px', borderBottom: '1px solid var(--bw-border)' }}>
        <button
          type="button"
          className={`bw-btn ${activeTab === 'stream' ? 'bw-btn-primary' : ''}`}
          onClick={() => setActiveTab('stream')}
        >
          {agent.executionMode === 'opencode_pty'
            ? 'xterm ConPTY'
            : agent.executionMode === 'agy_cli'
              ? 'AGY Stream & Tools'
              : 'API Thought & Tools'}
        </button>
        <button
          type="button"
          className={`bw-btn ${activeTab === 'diff' ? 'bw-btn-primary' : ''}`}
          onClick={() => setActiveTab('diff')}
        >
          Worktree &amp; Diff
        </button>
        <button
          type="button"
          className={`bw-btn ${activeTab === 'telemetry' ? 'bw-btn-primary' : ''}`}
          onClick={() => setActiveTab('telemetry')}
        >
          Telemetry &amp; OTLP
        </button>
        <button
          type="button"
          className={`bw-btn ${activeTab === 'memory' ? 'bw-btn-primary' : ''}`}
          onClick={() => setActiveTab('memory')}
        >
          Memory
        </button>
      </div>

      <div
        ref={viewportRef}
        onScroll={handleViewportScroll}
        style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}
      >
        {activeTab === 'stream' && agent.executionMode === 'opencode_pty' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              ref={xtermHostRef}
              style={{ width: '100%', minHeight: 340, background: '#09090B', borderRadius: 4, border: '1px solid var(--bw-border)' }}
            />
            <div style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>
              Interactive terminal enabled — click inside ConPTY viewport and type directly to answer OpenCode prompts.
            </div>
          </div>
        )}

        {activeTab === 'stream' && agent.executionMode !== 'opencode_pty' && (
          <>
            {stream?.lastError && (
              <div style={{ padding: 9, borderRadius: 4, border: '1px solid rgba(239,68,68,0.4)', background: 'rgba(239,68,68,0.1)', fontSize: 12, color: '#FCA5A5' }}>
                {stream.lastError}
              </div>
            )}
            {!stream?.lastError &&
              (stream?.thoughts.length ?? 0) === 0 &&
              (stream?.toolHistory.length ?? 0) === 0 && (
                <div
                  style={{
                    padding: 10,
                    borderRadius: 5,
                    border: '1px solid var(--bw-border)',
                    background: '#09090B',
                    fontSize: 12,
                    color: 'var(--bw-text-muted)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                  }}
                >
                  {stream?.lifecycleState === 'spawning' || stream?.lifecycleState === 'working' ? (
                    <>
                      <span style={{ color: '#E4E4E7', fontWeight: 500 }}>
                        {stream.lifecycleDetail ?? `Starting ${agent.executionMode === 'agy_cli' ? 'AGY CLI' : 'agent'} session...`}
                      </span>
                      <span style={{ fontSize: 11 }}>
                        Initializing CLI &amp; workspace tools — streamed steps usually appear within 10–55s.
                      </span>
                    </>
                  ) : (
                    <span>No turn stream yet — click ▶ Run on a task or send a direct instruction below.</span>
                  )}
                </div>
              )}
            {(stream?.thoughts ?? []).map((t, idx) => (
              <div key={`th_${idx}`} style={{ fontSize: 12, color: '#D4D4D8', whiteSpace: 'pre-wrap' }}>
                {t}
              </div>
            ))}
            {(stream?.toolHistory ?? []).map((tool) => (
              <div
                key={tool.callId}
                style={{
                  padding: 8,
                  borderRadius: 4,
                  border: '1px solid var(--bw-border)',
                  background: '#09090B',
                  fontSize: 11,
                  fontFamily: 'var(--bw-font-mono)',
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{tool.toolName}</span>
                  <span style={{ color: tool.ok === false ? 'var(--bw-danger)' : 'var(--bw-success)' }}>
                    {tool.ok === undefined ? 'running' : tool.ok ? `ok (${tool.durationMs ?? 0}ms)` : 'error'}
                  </span>
                </div>
                <div style={{ color: 'var(--bw-text-muted)', marginTop: 4, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{tool.summary}</div>
              </div>
            ))}
          </>
        )}

        {activeTab === 'diff' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>Isolated Git Worktrees</span>
              <button type="button" className="bw-btn" onClick={() => void refreshWorktreeDiffs()}>
                Refresh Diff
              </button>
            </div>
            {agentTasks.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--bw-text-muted)' }}>No active worktrees bound to {agent.displayName}.</div>
            ) : (
              agentTasks.map((t) => {
                const liveDiff = diffMap[t.id];
                const isTaskRunning = runningTaskIds.includes(t.id);
                return (
                  <div key={t.id} style={{ padding: 10, borderRadius: 5, border: '1px solid var(--bw-border)', background: '#09090B', fontSize: 12 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <div style={{ fontWeight: 600 }}>{t.id} — {t.title}</div>
                      {!isTaskRunning && t.worktreeBranch && t.column !== 'done' && (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="bw-btn"
                            style={{ padding: '2px 7px', fontSize: 11, borderColor: 'rgba(16,185,129,0.5)', color: '#34D399' }}
                            onClick={() => void mergeWorktree(t.id).then(() => refreshWorktreeDiffs())}
                          >
                            Merge
                          </button>
                          <button
                            type="button"
                            className="bw-btn"
                            style={{ padding: '2px 7px', fontSize: 11, borderColor: 'rgba(239,68,68,0.4)', color: '#FCA5A5' }}
                            onClick={() => void discardWorktree(t.id).then(() => refreshWorktreeDiffs())}
                          >
                            Discard
                          </button>
                        </div>
                      )}
                    </div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)', fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 4 }}>
                      Branch: {t.worktreeBranch ?? 'unassigned'}
                    </div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)', fontSize: 11, color: 'var(--bw-text-muted)', marginTop: 2 }}>
                      Path: {t.worktreePath ?? 'pending provision'}
                    </div>
                    {t.worktreeRetained && (
                      <div style={{ fontSize: 11, color: '#FCD34D', marginTop: 6 }}>
                        Dirty / unmerged changes preserved cleanly (`worktreeRetained: true`).
                      </div>
                    )}
                    {liveDiff && liveDiff.exists && (
                      <pre
                        style={{
                          margin: '8px 0 0',
                          padding: 8,
                          borderRadius: 4,
                          border: '1px solid var(--bw-border)',
                          background: '#050507',
                          fontFamily: 'var(--bw-font-mono)',
                          fontSize: 10,
                          whiteSpace: 'pre-wrap',
                          wordBreak: 'break-word',
                          maxHeight: 220,
                          overflowY: 'auto',
                        }}
                      >
                        {liveDiff.statusShort ? `${liveDiff.statusShort}\n\n` : ''}
                        {liveDiff.diffText || 'Clean working tree.'}
                        {liveDiff.truncated ? '\n... (truncated at 32 KB)' : ''}
                      </pre>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'telemetry' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>Loopback OTLP &amp; Multi-Window Budgets</span>
              <button type="button" className="bw-btn" onClick={() => void refreshTelemetry()}>
                Refresh
              </button>
            </div>
            {telemetry ? (
              <>
                <div style={{ padding: 10, borderRadius: 5, border: '1px solid var(--bw-border)', background: '#09090B', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--bw-text-muted)' }}>Agent Work Tokens</div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)' }}>{telemetry.cumulativeWorkTokens.toLocaleString()}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--bw-text-muted)' }}>Cache Read (Exempt)</div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)' }}>{telemetry.cumulativeCacheReadTokens.toLocaleString()}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--bw-text-muted)' }}>Workspace 5h / Daily Tokens</div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)' }}>
                      {telemetry.workspace5hTokens.toLocaleString()} / {telemetry.workspaceDailyTokens.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--bw-text-muted)' }}>Workspace Week / Month</div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)' }}>
                      {telemetry.workspaceWeeklyTokens.toLocaleString()} / {telemetry.workspaceMonthlyTokens.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--bw-text-muted)' }}>Agent USD / Workspace USD</div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)' }}>
                      ${telemetry.cumulativeUsd.toFixed(4)} / ${telemetry.workspaceDailyUsd.toFixed(4)}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: 10, color: 'var(--bw-text-muted)' }}>Compaction Grace</div>
                    <div style={{ fontFamily: 'var(--bw-font-mono)', color: telemetry.inCompactionGrace ? '#38BDF8' : 'var(--bw-text-muted)' }}>
                      {telemetry.inCompactionGrace ? 'ACTIVE' : 'OFF'}
                    </div>
                  </div>
                </div>
                <div style={{ fontSize: 11, fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)' }}>
                  OTLP Endpoint: {telemetry.otlpEndpoint ?? 'offline'}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>
                    OTLP Span Ring ({telemetry.recentSpans.length} / 200)
                  </div>
                  {telemetry.recentSpans.length === 0 ? (
                    <div style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>No spans ingested yet.</div>
                  ) : (
                    telemetry.recentSpans.slice(-20).reverse().map((sp) => (
                      <div key={sp.spanId} style={{ padding: 7, borderRadius: 4, border: '1px solid var(--bw-border)', background: '#09090B', fontFamily: 'var(--bw-font-mono)', fontSize: 11 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>{sp.spanName}</span>
                          <span style={{ color: sp.status === 'error' ? 'var(--bw-danger)' : 'var(--bw-success)' }}>
                            {sp.durationMs}ms
                          </span>
                        </div>
                        {(sp.toolName || sp.model) && (
                          <div style={{ fontSize: 10, color: 'var(--bw-text-muted)', marginTop: 3 }}>
                            {[sp.toolName, sp.model].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--bw-text-muted)' }}>Open inside Electron runtime to query live OTLP telemetry.</div>
            )}
          </div>
        )}

        {activeTab === 'memory' && <MemoryViewer agentId={agent.agentId} />}
      </div>

      {activeTab === 'stream' && agent.executionMode !== 'opencode_pty' && agent.executionMode !== 'demo_scripted' && agentTasks.some((t) => t.column !== 'done') && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const openTasks = agentTasks.filter((t) => t.column !== 'done');
            const target =
              openTasks.find((t) => t.id === steerTaskId) ??
              openTasks.find((t) => t.column === 'review' || t.column === 'blocked') ??
              openTasks[0];
            const prompt = followUpDraft.trim();
            if (!target || !prompt) return;
            setFollowUpDraft('');
            void dispatchTask({
              taskId: target.id,
              agentId: agent.agentId,
              promptOverride: prompt,
            });
          }}
          style={{
            flexShrink: 0,
            padding: '10px 14px',
            borderTop: '1px solid var(--bw-border)',
            background: '#0D0E12',
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11, color: 'var(--bw-text-muted)' }}>
            <span>Follow-Up / Steer Prompt (reuses task worktree &amp; diff)</span>
            <select
              aria-label="Target task for follow-up"
              className="bw-select"
              style={{ width: 120, padding: '2px 6px', fontSize: 11 }}
              value={
                agentTasks.some((t) => t.column !== 'done' && t.id === steerTaskId)
                  ? steerTaskId
                  : (agentTasks.find((t) => t.column !== 'done' && (t.column === 'review' || t.column === 'blocked'))?.id ??
                      agentTasks.find((t) => t.column !== 'done')?.id ??
                      '')
              }
              onChange={(e) => setSteerTaskId(e.target.value)}
            >
              {agentTasks
                .filter((t) => t.column !== 'done')
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id}
                  </option>
                ))}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <input
              className="bw-input"
              style={{ flex: 1, minWidth: 0 }}
              placeholder="Steer next turn or ask for a fix..."
              value={followUpDraft}
              onChange={(e) => setFollowUpDraft(e.target.value)}
            />
            <button
              type="submit"
              className="bw-btn bw-btn-primary"
              style={{ flexShrink: 0 }}
              disabled={
                !followUpDraft.trim() ||
                agentTasks.some((t) => runningTaskIds.includes(t.id))
              }
            >
              Send
            </button>
          </div>
        </form>
      )}

      {scrollLocked && activeTab === 'stream' && (
        <button
          type="button"
          className="bw-btn bw-btn-primary"
          onClick={jumpToLive}
          style={{
            position: 'absolute',
            bottom: 76,
            right: 16,
            border: '1px solid var(--bw-border-strong)',
          }}
        >
          Jump to Live ↓
        </button>
      )}
    </aside>
  );
};
