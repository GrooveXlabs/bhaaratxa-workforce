// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import React, { useState } from 'react';
import type { WindowBhaaratxaApi } from '@shared/ipc';
import { useWorkforceStore } from '../store/workforceStore';

type SteerBarMode = 'sprint' | 'instruct';

/**
 * Pinned bottom command composer on the Studio Floor.
 * Supports switching seamlessly between Lead Sprint Goal orchestration (`bw/sprint/<id>`)
 * and targeted Direct Agent instruction while preserving operator draft text.
 */
export const DirectSteerBar: React.FC = () => {
  const {
    board,
    roster,
    selectedAgentId,
    agentStreams,
    runningTaskIds,
    workspaceInfo,
    osConfig,
    activeSprintId,
    sprintBusy,
    totalSessionUsd,
    selectAgent,
    upsertTask,
    dispatchTask,
    dispatchSprintGoal,
    cancelSprint,
    resolveQuestion,
    setExecutionConsent,
    setHireModalOpen,
    seedGuidedDemo,
  } = useWorkforceStore();

  const [mode, setMode] = useState<SteerBarMode>(roster.length === 0 ? 'sprint' : 'instruct');
  const [draft, setDraft] = useState('');
  const [answerDraft, setAnswerDraft] = useState('');
  const [sending, setSending] = useState(false);

  const needsGit = Boolean(workspaceInfo && (!workspaceInfo.isGitRepo || !workspaceInfo.hasHeadCommit));
  const consentMissing = osConfig !== null && !osConfig.executionConsentAccepted;

  const currentSprintId =
    activeSprintId ?? [...board.tasks].reverse().find((t) => Boolean(t.sprintId))?.sprintId ?? null;
  const sprintTasks = currentSprintId ? board.tasks.filter((t) => t.sprintId === currentSprintId) : [];
  const sprintRunning = sprintTasks.some((t) => runningTaskIds.includes(t.id) || t.column === 'in_progress');
  const sprintDoneCount = sprintTasks.filter((t) => t.column === 'done' || t.column === 'review').length;
  const sprintFailed = sprintTasks.length > 0 && sprintTasks.some((t) => t.column === 'blocked');
  const sprintQuestionTask = sprintTasks.find((t) => t.humanQuestion && !t.humanQuestion.resolvedAt) ??
    board.tasks.find((t) => t.humanQuestion && !t.humanQuestion.resolvedAt);

  const targetAgent = roster.find((a) => a.agentId === selectedAgentId) ?? roster[0] ?? null;
  const st = targetAgent ? agentStreams[targetAgent.agentId]?.lifecycleState ?? 'idle' : 'idle';
  const isWorking = st === 'working' || st === 'spawning' || st === 'compacting';
  const isPreviewOnly = targetAgent?.executionMode === 'demo_scripted';
  const openTasks = targetAgent ? board.tasks.filter((t) => t.assigneeId === targetAgent.agentId && t.column !== 'done') : [];
  const activeTask = openTasks.find((t) => runningTaskIds.includes(t.id));
  const reusableTask =
    openTasks.find((t) => t.column === 'review' || t.column === 'blocked') ??
    openTasks.find((t) => t.column === 'todo' || t.column === 'backlog') ??
    null;

  const submitCommand = async (): Promise<void> => {
    const text = draft.trim();
    if (!text || sending || needsGit || consentMissing) return;

    if (mode === 'sprint') {
      if (text.length < 3 || sprintBusy) return;
      setSending(true);
      try {
        const res = await dispatchSprintGoal({ goal: text });
        if (res) {
          setDraft('');
        }
      } finally {
        setSending(false);
      }
      return;
    }

    if (!targetAgent || isPreviewOnly) return;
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

  const canSubmit =
    mode === 'sprint'
      ? draft.trim().length >= 3 && !sending && !sprintBusy && !needsGit && !consentMissing
      : Boolean(targetAgent) &&
        !isPreviewOnly &&
        Boolean(draft.trim()) &&
        !sending &&
        !needsGit &&
        !consentMissing &&
        !(Boolean(activeTask) && targetAgent?.executionMode !== 'opencode_pty');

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
        gap: 7,
        flexShrink: 0,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="bw-segmented" role="tablist" aria-label="Studio composer mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'instruct'}
              className={`bw-segmented-btn ${mode === 'instruct' ? 'bw-segmented-btn-active' : ''}`}
              onClick={() => setMode('instruct')}
            >
              Instruct Agent
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'sprint'}
              className={`bw-segmented-btn ${mode === 'sprint' ? 'bw-segmented-btn-active' : ''}`}
              onClick={() => setMode('sprint')}
            >
              Sprint Goal (Lead)
            </button>
          </div>

          {mode === 'instruct' && targetAgent && (
            <>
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
            </>
          )}

          {mode === 'instruct' && roster.length === 0 && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="bw-btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setHireModalOpen(true)}>
                + Hire Employee
              </button>
              <button type="button" className="bw-btn" style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => void seedGuidedDemo()}>
                Load Starter Team
              </button>
            </div>
          )}

          {mode === 'sprint' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span className="bw-badge" style={{ color: '#93C5FD', borderColor: 'rgba(59,130,246,0.4)' }}>
                Cap ${totalSessionUsd.toFixed(2)} / $5.00
              </span>
              {currentSprintId && sprintTasks.length > 0 && (
                <span className="bw-badge">
                  {currentSprintId} · {sprintDoneCount}/{sprintTasks.length} ready
                </span>
              )}
              {currentSprintId && sprintRunning && (
                <button
                  type="button"
                  className="bw-btn"
                  style={{ padding: '2px 8px', fontSize: 11, borderColor: 'rgba(239,68,68,0.5)', color: '#FCA5A5' }}
                  onClick={() => void cancelSprint(currentSprintId)}
                >
                  Cancel Sprint
                </button>
              )}
              {sprintFailed && draft.trim().length < 3 && (
                <button
                  type="button"
                  className="bw-btn"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() => {
                    const lastGoal = sprintTasks[0]?.description || sprintTasks[0]?.title || '';
                    if (lastGoal) setDraft(lastGoal);
                  }}
                >
                  Retry Goal
                </button>
              )}
            </div>
          )}
        </div>

        <span style={{ fontSize: 11, color: consentMissing || needsGit ? '#FCD34D' : 'var(--bw-text-muted)' }}>
          {needsGit
            ? 'Initialize or select a Git repo with >=1 commit first'
            : consentMissing
              ? 'OS execution consent required before autonomous dispatch'
              : mode === 'sprint'
                ? 'Lead plans & decomposes isolated subtasks onto bw/sprint/<id> · >= 3 chars'
                : !targetAgent
                  ? 'Hire an engineer or switch to Sprint Goal (Lead)'
                  : isPreviewOnly
                    ? 'Preview agent — hire AGY CLI, OpenCode PTY, or BYOK agent'
                    : targetAgent.executionMode === 'opencode_pty' && activeTask
                      ? `Streaming to OpenCode ConPTY (${activeTask.id})`
                      : reusableTask
                        ? `Follows up in worktree (${reusableTask.id}) · Enter sends`
                        : 'Creates isolated worktree task & runs · Enter sends'}
        </span>
      </div>

      {consentMissing && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '5px 8px',
            borderRadius: 4,
            background: 'rgba(245,158,11,0.1)',
            border: '1px solid rgba(245,158,11,0.35)',
            fontSize: 11,
            color: '#FDE68A',
          }}
        >
          <span>Accept OS execution terms to allow agents to run tools inside isolated Git worktrees.</span>
          <button
            type="button"
            className="bw-btn bw-btn-primary"
            style={{ padding: '2px 9px', fontSize: 11 }}
            onClick={() => void setExecutionConsent(true)}
          >
            Accept Terms
          </button>
        </div>
      )}

      {sprintQuestionTask?.humanQuestion && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 8px',
            borderRadius: 4,
            background: 'rgba(245,158,11,0.08)',
            border: '1px solid rgba(245,158,11,0.4)',
          }}
        >
          <span style={{ fontSize: 11, color: '#FDE68A', flexShrink: 0 }}>
            [{sprintQuestionTask.id}] {sprintQuestionTask.humanQuestion.prompt}
          </span>
          <input
            aria-label={`Answer question for ${sprintQuestionTask.id}`}
            className="bw-input"
            style={{ flex: 1, padding: '3px 7px', fontSize: 11 }}
            placeholder="Reply to unblock sprint..."
            value={answerDraft}
            onChange={(e) => setAnswerDraft(e.target.value)}
          />
          <button
            type="button"
            className="bw-btn bw-btn-primary"
            style={{ padding: '3px 8px', fontSize: 11 }}
            disabled={!answerDraft.trim()}
            onClick={() => {
              const ans = answerDraft.trim();
              if (ans && sprintQuestionTask.humanQuestion) {
                void resolveQuestion(sprintQuestionTask.id, sprintQuestionTask.humanQuestion.id, ans);
                setAnswerDraft('');
              }
            }}
          >
            Answer
          </button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
        <textarea
          rows={1}
          aria-label={mode === 'sprint' ? 'Sprint engineering goal' : 'Direct agent instruction'}
          className="bw-textarea"
          style={{ flex: 1, resize: 'none', minHeight: 34, maxHeight: 92 }}
          placeholder={
            mode === 'sprint'
              ? 'Describe a software engineering goal for the Lead to plan and execute across isolated worktrees…'
              : !targetAgent
                ? 'Switch to Sprint Goal (Lead) or hire an engineer to instruct directly…'
                : isPreviewOnly
                  ? `${targetAgent.displayName} is in preview mode (configure AGY CLI, OpenCode, or Key Vault)…`
                  : `Instruct ${targetAgent.displayName} directly inside an isolated Git worktree…`
          }
          value={draft}
          disabled={mode === 'instruct' && (!targetAgent || isPreviewOnly)}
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
          style={{ height: 34, flexShrink: 0 }}
          disabled={!canSubmit}
        >
          {sending || sprintBusy ? 'Dispatching…' : mode === 'sprint' ? 'Run Sprint ↵' : 'Send ↵'}
        </button>
      </div>
    </form>
  );
};
