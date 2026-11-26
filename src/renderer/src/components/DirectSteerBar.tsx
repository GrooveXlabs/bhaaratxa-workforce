/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useState } from 'react';
import type { WindowBhaaratxaApi } from '@shared/ipc';
import { useWorkforceStore } from '../store/workforceStore';

/**
 * Pinned bottom direct-to-agent prompt bar on the Studio Floor.
 * Routes Enter directly into ConPTY stdin (live OpenCode), follow-up prompt steering
 * on an existing worktree task, or creates & dispatches a new isolated task in one step.
 */
export const DirectSteerBar: React.FC = () => {
  const {
    board,
    roster,
    selectedAgentId,
    agentStreams,
    runningTaskIds,
    selectAgent,
    upsertTask,
    dispatchTask,
    setHireModalOpen,
    seedGuidedDemo,
  } = useWorkforceStore();

  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  if (roster.length === 0) {
    return (
      <div
        className="bw-panel"
        style={{
          padding: '10px 14px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flexShrink: 0,
        }}
      >
        <span style={{ fontSize: 12, color: 'var(--bw-text-muted)' }}>
          Hire an AI employee or load the starter team to instruct engineers directly from the Studio Floor.
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="bw-btn" onClick={() => setHireModalOpen(true)}>
            + Hire Employee
          </button>
          <button type="button" className="bw-btn bw-btn-primary" onClick={() => void seedGuidedDemo()}>
            Load Starter Team
          </button>
        </div>
      </div>
    );
  }

  const targetAgent = roster.find((a) => a.agentId === selectedAgentId) ?? roster[0]!;
  const st = agentStreams[targetAgent.agentId]?.lifecycleState ?? 'idle';
  const isWorking = st === 'working' || st === 'spawning' || st === 'compacting';
  const isPreviewOnly = targetAgent.executionMode === 'demo_scripted';
  const openTasks = board.tasks.filter((t) => t.assigneeId === targetAgent.agentId && t.column !== 'done');
  const activeTask = openTasks.find((t) => runningTaskIds.includes(t.id));
  const reusableTask =
    openTasks.find((t) => t.column === 'review' || t.column === 'blocked') ??
    openTasks.find((t) => t.column === 'todo' || t.column === 'backlog') ??
    null;

  const submitCommand = async (): Promise<void> => {
    const text = draft.trim();
    if (!text || sending || isPreviewOnly) return;
    setSending(true);
    try {
      if (targetAgent.executionMode === 'opencode_pty' && activeTask) {
        const api = (window as unknown as { bhaaratxa?: WindowBhaaratxaApi }).bhaaratxa;
        if (api) {
          await api.sendPtyInput(targetAgent.agentId, `${text}\r`);
        }
        setDraft('');
        return;
      }

      if (reusableTask && !runningTaskIds.includes(reusableTask.id)) {
        await dispatchTask({
          taskId: reusableTask.id,
          agentId: targetAgent.agentId,
          promptOverride: text,
        });
        setDraft('');
        return;
      }

      const maxNum = board.tasks.reduce((max, t) => {
        const m = /^BW-(\d+)$/i.exec(t.id);
        const n = m?.[1] ? Number.parseInt(m[1], 10) : 0;
        return Number.isFinite(n) && n > max ? n : max;
      }, 100);
      const nextId = `BW-${maxNum + 1}`;
      await upsertTask({
        id: nextId,
        title: text.length > 72 ? `${text.slice(0, 72)}…` : text,
        description: text,
        column: 'todo',
        priority: 'P1',
        assigneeId: targetAgent.agentId,
        reviewerId: roster[0]?.agentId ?? null,
        dependsOn: [],
      });
      await dispatchTask({ taskId: nextId, agentId: targetAgent.agentId });
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  return (
    <form
      className="bw-panel"
      onSubmit={(e) => {
        e.preventDefault();
        void submitCommand();
      }}
      style={{
        padding: '9px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 11, color: 'var(--bw-text-muted)' }}>To</span>
          <select
            aria-label="Target employee for direct instruction"
            className="bw-select"
            style={{ width: 'auto', minWidth: 165, padding: '3px 8px', fontSize: 11, fontWeight: 500 }}
            value={targetAgent.agentId}
            onChange={(e) => selectAgent(e.target.value, false)}
          >
            {roster.map((a) => (
              <option key={a.agentId} value={a.agentId}>
                {a.displayName} ({a.executionMode})
              </option>
            ))}
          </select>
          <span
            className="bw-badge"
            style={{
              color: isWorking ? '#34D399' : 'var(--bw-text-muted)',
              borderColor: isWorking ? 'rgba(16,185,129,0.4)' : 'var(--bw-border)',
            }}
          >
            ● {isWorking ? 'Working' : 'Ready'}
          </span>
        </div>

        <span style={{ fontSize: 11, color: isPreviewOnly ? '#FCD34D' : 'var(--bw-text-muted)' }}>
          {isPreviewOnly
            ? 'Preview agent — hire AGY CLI, OpenCode PTY, or BYOK agent for live execution'
            : targetAgent.executionMode === 'opencode_pty' && activeTask
              ? `Streaming to active OpenCode ConPTY (${activeTask.id})`
              : reusableTask
                ? `Follows up in worktree (${reusableTask.id}) · Enter sends, Shift+Enter newline`
                : 'Creates isolated worktree task & runs · Enter sends'}
        </span>
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <textarea
          rows={1}
          className="bw-textarea"
          style={{ flex: 1, resize: 'none', minHeight: 34, maxHeight: 92 }}
          placeholder={
            isPreviewOnly
              ? `${targetAgent.displayName} is in preview mode (configure AGY CLI, OpenCode, or Key Vault)...`
              : `Instruct ${targetAgent.displayName} directly inside an isolated Git worktree…`
          }
          value={draft}
          disabled={isPreviewOnly}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void submitCommand();
            }
          }}
        />
        <button
          type="submit"
          className="bw-btn bw-btn-primary"
          style={{ height: 34 }}
          disabled={
            isPreviewOnly ||
            !draft.trim() ||
            sending ||
            (Boolean(activeTask) && targetAgent.executionMode !== 'opencode_pty')
          }
        >
          {sending ? 'Dispatching…' : 'Send ↵'}
        </button>
      </div>
    </form>
  );
};
