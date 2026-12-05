// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import React, { useState } from 'react';
import { areTaskDependenciesMet, type BoardTask, type TaskColumn } from '@shared/busTypes';
import type { WorktreeDiffSummary } from '@shared/ipc';
import { useWorkforceStore } from '../store/workforceStore';
import { GitSetupActions, GitSetupNotice } from './GitSetupBanner';

const COLUMNS: ReadonlyArray<{ id: TaskColumn; label: string }> = [
  { id: 'backlog', label: 'Backlog' },
  { id: 'todo', label: 'To Do' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'review', label: 'Review' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'done', label: 'Done' },
];

export const KanbanBoard: React.FC = () => {
  const {
    board,
    roster,
    workspaceInfo,
    runningTaskIds,
    boardError,
    upsertTask,
    deleteTask,
    dispatchTask,
    mergeWorktree,
    discardWorktree,
    getSprintDiff,
    mergeSprint,
    discardSprint,
    stopAgent,
    resolveQuestion,
    selectAgent,
    clearBoardError,
  } = useWorkforceStore();
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [assigneeId, setAssigneeId] = useState<string>('');
  const [answerDrafts, setAnswerDrafts] = useState<Record<string, string>>({});
  const [sprintDiffs, setSprintDiffs] = useState<Record<string, WorktreeDiffSummary>>({});

  const handleCreate = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const maxNum = board.tasks.reduce((max, t) => {
      const m = /^BW-(\d+)$/i.exec(t.id);
      const n = m?.[1] ? Number.parseInt(m[1], 10) : 0;
      return Number.isFinite(n) && n > max ? n : max;
    }, 100);
    const id = `BW-${maxNum + 1}`;
    await upsertTask({
      id,
      title: newTitle.trim(),
      description: newDescription.trim(),
      column: 'todo',
      priority: 'P1',
      assigneeId: assigneeId || (roster[0]?.agentId ?? null),
      reviewerId: roster[0]?.agentId ?? null,
      dependsOn: [],
    });
    setNewTitle('');
    setNewDescription('');
  };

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

  const handleReassign = async (task: BoardTask, nextAssigneeId: string): Promise<void> => {
    await upsertTask({
      id: task.id,
      title: task.title,
      description: task.description,
      column: task.column,
      priority: task.priority,
      assigneeId: nextAssigneeId || null,
      reviewerId: task.reviewerId,
      dependsOn: task.dependsOn,
    });
  };

  const renderTaskCard = (task: BoardTask): React.ReactNode => {
    const assignee = roster.find((r) => r.agentId === task.assigneeId);
    const isRunning = runningTaskIds.includes(task.id);
    const openQuestion = task.humanQuestion && !task.humanQuestion.resolvedAt ? task.humanQuestion : null;
    const unmetDeps = areTaskDependenciesMet(task, board.tasks).missingIds;
    const isBlockedByDep = unmetDeps.length > 0;

    return (
      <div
        key={task.id}
        style={{
          padding: 9,
          borderRadius: 5,
          background: '#0B0B0E',
          border: '1px solid var(--bw-border)',
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
          <span style={{ fontFamily: 'var(--bw-font-mono)', color: 'var(--bw-text-muted)' }}>{task.id}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span className="bw-badge">{task.priority}</span>
            <button
              type="button"
              className="bw-btn"
              title="Delete task"
              style={{ padding: '1px 5px', fontSize: 10, color: 'var(--bw-text-muted)' }}
              onClick={() => void deleteTask(task.id)}
            >
              ✕
            </button>
          </div>
        </div>
        <div style={{ fontSize: 12, fontWeight: 500 }}>{task.title}</div>
        {task.description && (
          <div style={{ fontSize: 11, color: 'var(--bw-text-muted)', lineHeight: 1.35 }}>
            {task.description.length > 120 ? `${task.description.slice(0, 120)}…` : task.description}
          </div>
        )}

        {task.dependsOn.length > 0 && (
          <div
            style={{
              fontSize: 10,
              fontFamily: 'var(--bw-font-mono)',
              color: isBlockedByDep ? 'var(--bw-warn)' : '#34D399',
            }}
          >
            {isBlockedByDep
              ? `Waiting on: ${unmetDeps.join(', ')}`
              : `Dependencies met: ${task.dependsOn.join(', ')}`}
          </div>
        )}

        {task.worktreeBranch && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="bw-badge">{task.worktreeBranch}</span>
            {task.worktreeRetained && (
              <span className="bw-badge" style={{ borderColor: 'rgba(245,158,11,0.5)', color: '#FCD34D' }}>
                Worktree Retained
              </span>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <select
            aria-label={`Assign ${task.id}`}
            className="bw-select"
            style={{ fontSize: 11, padding: '3px 6px', flex: 1 }}
            value={task.assigneeId ?? ''}
            onChange={(e) => void handleReassign(task, e.target.value)}
            disabled={isRunning}
          >
            <option value="">Unassigned</option>
            {roster.map((r) => (
              <option key={r.agentId} value={r.agentId}>
                @{r.displayName}
              </option>
            ))}
          </select>
          {assignee && (
            <button
              type="button"
              className="bw-btn"
              title="Open agent inspector"
              style={{ padding: '3px 7px', fontSize: 11 }}
              onClick={() => selectAgent(assignee.agentId, true)}
            >
              Inspect
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 2 }}>
          {task.column !== 'done' && !isRunning && (
            <button
              type="button"
              className="bw-btn bw-btn-primary"
              disabled={isBlockedByDep}
              title={
                isBlockedByDep
                  ? `Blocked until ${unmetDeps.join(', ')} reaches Done`
                  : 'Dispatch task into isolated worktree'
              }
              style={{
                padding: '3px 8px',
                fontSize: 11,
                ...(isBlockedByDep ? { opacity: 0.42, cursor: 'not-allowed' } : {}),
              }}
              onClick={() => void dispatchTask({ taskId: task.id })}
            >
              {task.worktreeBranch ? '▶ Re-run' : '▶ Run'}
            </button>
          )}
          {isRunning && task.assigneeId && (
            <button
              type="button"
              className="bw-btn"
              style={{ padding: '3px 8px', fontSize: 11, borderColor: 'rgba(239,68,68,0.5)', color: '#FCA5A5' }}
              onClick={() => void stopAgent(task.assigneeId!)}
            >
              ■ Stop
            </button>
          )}
          {!isRunning && (task.column === 'review' || task.column === 'blocked') && task.worktreeBranch && (
            <>
              <button
                type="button"
                className="bw-btn"
                style={{ padding: '3px 8px', fontSize: 11, borderColor: 'rgba(16,185,129,0.5)', color: '#34D399' }}
                onClick={() => void mergeWorktree(task.id)}
              >
                Merge Branch
              </button>
              <button
                type="button"
                className="bw-btn"
                style={{ padding: '3px 7px', fontSize: 11, borderColor: 'rgba(239,68,68,0.4)', color: '#FCA5A5' }}
                onClick={() => void discardWorktree(task.id)}
              >
                Discard
              </button>
            </>
          )}
          {task.column === 'review' && !task.worktreeBranch && (
            <button
              type="button"
              className="bw-btn"
              style={{ padding: '3px 8px', fontSize: 11, borderColor: 'rgba(16,185,129,0.4)', color: '#6EE7B7' }}
              onClick={() => void handleMarkDone(task)}
            >
              Mark Done
            </button>
          )}
        </div>

        {openQuestion && (
          <div style={{ padding: 7, borderRadius: 4, border: '1px solid rgba(245,158,11,0.4)', background: 'rgba(245,158,11,0.08)' }}>
            <div style={{ fontSize: 11, color: '#FDE68A', marginBottom: 4 }}>{openQuestion.prompt}</div>
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                className="bw-input"
                placeholder="Type reply..."
                value={answerDrafts[task.id] ?? ''}
                onChange={(e) => setAnswerDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))}
              />
              <button
                type="button"
                className="bw-btn bw-btn-primary"
                onClick={() => {
                  const ans = (answerDrafts[task.id] ?? '').trim();
                  if (ans) void resolveQuestion(task.id, openQuestion.id, ans);
                }}
              >
                Reply
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const needsGitSetup = Boolean(workspaceInfo && (!workspaceInfo.isGitRepo || !workspaceInfo.hasHeadCommit));
  const activeSprints = Array.from(
    board.tasks.reduce((acc, t) => {
      if (t.sprintId) {
        const list = acc.get(t.sprintId) ?? [];
        list.push(t);
        acc.set(t.sprintId, list);
      }
      return acc;
    }, new Map<string, BoardTask[]>()),
  );

  return (
    <section className="bw-panel" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10, minHeight: 210 }}>
      {activeSprints.map(([sprintId, tasks]) => {
        const anyRunning = tasks.some((t) => runningTaskIds.includes(t.id) || t.column === 'in_progress');
        const allSettled = tasks.every((t) => t.column === 'review' || t.column === 'done');
        const hasPendingMerge = tasks.some((t) => t.column !== 'done');
        if (!hasPendingMerge) return null;
        const preview = sprintDiffs[sprintId];
        return (
          <div
            key={sprintId}
            style={{
              padding: 10,
              borderRadius: 5,
              border: '1px solid var(--bw-border-strong)',
              background: '#0D1017',
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <div style={{ fontSize: 12 }}>
                <strong>Sprint Review · {sprintId}</strong>{' '}
                <span style={{ color: 'var(--bw-text-muted)', fontFamily: 'var(--bw-font-mono)', fontSize: 11 }}>
                  (bw/sprint/{sprintId} · {tasks.filter((t) => t.column === 'review' || t.column === 'done').length}/{tasks.length} tasks ready)
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="bw-btn"
                  style={{ padding: '3px 9px', fontSize: 11 }}
                  onClick={() => {
                    void getSprintDiff(sprintId).then((diff) => {
                      if (diff) setSprintDiffs((prev) => ({ ...prev, [sprintId]: diff }));
                    });
                  }}
                >
                  {preview ? 'Refresh Sprint Diff' : 'Preview Sprint Diff'}
                </button>
                <button
                  type="button"
                  className="bw-btn bw-btn-primary"
                  disabled={anyRunning || !allSettled}
                  title={anyRunning ? 'Wait for running tasks to finish' : 'Merge stacked sprint branch into base'}
                  style={{ padding: '3px 10px', fontSize: 11 }}
                  onClick={() => void mergeSprint(sprintId, workspaceInfo?.defaultBranch ?? undefined)}
                >
                  Merge Sprint → {workspaceInfo?.defaultBranch ?? 'main'}
                </button>
                <button
                  type="button"
                  className="bw-btn"
                  disabled={anyRunning}
                  style={{ padding: '3px 9px', fontSize: 11, borderColor: 'rgba(239,68,68,0.45)', color: '#FCA5A5' }}
                  onClick={() => void discardSprint(sprintId)}
                >
                  Discard Sprint
                </button>
              </div>
            </div>
            {preview && (
              <pre
                style={{
                  margin: 0,
                  padding: 8,
                  borderRadius: 4,
                  background: '#070709',
                  border: '1px solid var(--bw-border)',
                  fontFamily: 'var(--bw-font-mono)',
                  fontSize: 10.5,
                  maxHeight: 180,
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {preview.statusShort ? `${preview.statusShort}\n\n` : ''}
                {preview.diffText || 'No delta yet on sprint branch.'}
              </pre>
            )}
          </div>
        );
      })}
      {boardError && (
        <div
          style={{
            padding: '8px 10px',
            borderRadius: 5,
            background: 'rgba(239,68,68,0.12)',
            border: '1px solid rgba(239,68,68,0.4)',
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
      {!boardError && needsGitSetup && <GitSetupNotice />}
      <form onSubmit={(e) => void handleCreate(e)} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 600, minWidth: 96 }}>Sprint Kanban</span>
        <input
          className="bw-input"
          style={{ flex: '1 1 200px' }}
          placeholder="Add sprint task title..."
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
        />
        <input
          className="bw-input"
          style={{ flex: '1.2 1 240px' }}
          placeholder="Instructions / context (optional)..."
          value={newDescription}
          onChange={(e) => setNewDescription(e.target.value)}
        />
        <select className="bw-select" style={{ width: 170 }} value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
          <option value="">Auto-assign</option>
          {roster.map((r) => (
            <option key={r.agentId} value={r.agentId}>
              {r.displayName}
            </option>
          ))}
        </select>
        <button type="submit" className="bw-btn bw-btn-primary">
          Create Task
        </button>
      </form>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(205px, 1fr))', gap: 8, overflowX: 'auto' }}>
        {COLUMNS.map((col) => {
          const colTasks = board.tasks.filter((t) => t.column === col.id);
          return (
            <div
              key={col.id}
              style={{
                background: '#0F0F12',
                border: '1px solid var(--bw-border)',
                borderRadius: 5,
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                minHeight: 140,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--bw-text-muted)' }}>
                <span>{col.label}</span>
                <span style={{ fontFamily: 'var(--bw-font-mono)' }}>{colTasks.length}</span>
              </div>
              {colTasks.map(renderTaskCard)}
            </div>
          );
        })}
      </div>
    </section>
  );
};
