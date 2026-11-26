/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React from 'react';
import { useWorkforceStore, type WorkspaceNavTab } from '../store/workforceStore';
import type { DayNightMode } from '../studio/OfficeCanvas';
import { STUDIO_THEMES, type StudioThemeId } from '../studio/themes';

const NAV_LABELS: Record<WorkspaceNavTab, string> = {
  studio: 'Studio Floor',
  tasks: 'Sprint Kanban',
  inbox: 'Inbox & TaskMail',
  memory: 'Memory Vault',
  system: 'Preflight & Keys',
};

export const CommandCenter: React.FC = () => {
  const {
    board,
    activeNav,
    activeTheme,
    dayNightMode,
    workspaceInfo,
    totalSessionWorkTokens,
    totalSessionUsd,
    isInitializingGit,
    setActiveNav,
    setTheme,
    setDayNightMode,
    setHireModalOpen,
    pickWorkspace,
    initGitWorkspace,
    toggleAutoSwarm,
  } = useWorkforceStore();

  const autoSwarmEnabled = workspaceInfo?.autoSwarmEnabled ?? false;

  const gitBadgeLabel = !workspaceInfo
    ? 'LOCAL'
    : !workspaceInfo.isGitRepo
      ? 'NO GIT'
      : !workspaceInfo.hasHeadCommit
        ? 'NO COMMITS'
        : `GIT: ${workspaceInfo.defaultBranch ?? 'HEAD'}`;

  const gitBadgeColor =
    workspaceInfo && (!workspaceInfo.isGitRepo || !workspaceInfo.hasHeadCommit)
      ? '#FCD34D'
      : '#34D399';

  return (
    <header className="bw-topbar">
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flexWrap: 'wrap' }}>
        <div
          style={{
            fontSize: 12.5,
            fontWeight: 600,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            maxWidth: 240,
          }}
          title={workspaceInfo?.workspaceRoot ?? board.projectName}
        >
          {NAV_LABELS[activeNav]} · {workspaceInfo?.projectName ?? board.projectName}
        </div>
        <button
          type="button"
          className="bw-btn"
          style={{ padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
          onClick={() => void pickWorkspace()}
          title={workspaceInfo?.workspaceRoot ?? 'Open a local Git repository'}
        >
          Open Repo…
        </button>
        <span className="bw-badge" style={{ color: gitBadgeColor, whiteSpace: 'nowrap' }} title={workspaceInfo?.workspaceRoot}>
          {gitBadgeLabel}
        </span>
        {workspaceInfo && (!workspaceInfo.isGitRepo || !workspaceInfo.hasHeadCommit) && (
          <button
            type="button"
            className="bw-btn"
            disabled={isInitializingGit}
            style={{
              padding: '3px 8px',
              fontSize: 11,
              whiteSpace: 'nowrap',
              borderColor: 'rgba(245, 158, 11, 0.55)',
              color: '#FCD34D',
              background: 'rgba(245, 158, 11, 0.1)',
            }}
            onClick={() => void initGitWorkspace()}
            title="Initialize Git repository and baseline commit for isolated agent worktrees"
          >
            {isInitializingGit ? 'Initializing Git…' : !workspaceInfo.isGitRepo ? 'Init Git' : 'Init Commit'}
          </button>
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        <button
          type="button"
          className="bw-btn"
          style={{ padding: '3px 8px', fontSize: 11, fontFamily: 'var(--bw-font-mono)', whiteSpace: 'nowrap' }}
          onClick={() => setActiveNav('system')}
          title="Live workspace session token & spend meter — click for preflight and key vault"
        >
          ⚡ {totalSessionWorkTokens.toLocaleString()} tok · ${totalSessionUsd.toFixed(3)}
        </button>

        <select
          aria-label="Office theme"
          className="bw-select"
          style={{ width: 145, padding: '3px 6px', fontSize: 11 }}
          value={activeTheme}
          onChange={(e) => setTheme(e.target.value as StudioThemeId)}
        >
          {Object.values(STUDIO_THEMES).map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Daylight ambient mode"
          className="bw-select"
          style={{ width: 88, padding: '3px 6px', fontSize: 11 }}
          value={dayNightMode}
          onChange={(e) => setDayNightMode(e.target.value as DayNightMode)}
        >
          <option value="auto">Glow: Auto</option>
          <option value="day">Glow: Day</option>
          <option value="night">Glow: Night</option>
        </select>

        <button
          type="button"
          className={`bw-btn ${autoSwarmEnabled ? 'bw-btn-primary' : ''}`}
          style={{ padding: '3px 8px', fontSize: 11, whiteSpace: 'nowrap' }}
          onClick={() => void toggleAutoSwarm()}
          title="Automatically trigger idle Mode A / AGY assignees on incoming TaskMail and launch newly unblocked dependent tasks"
        >
          Auto-Swarm: {autoSwarmEnabled ? 'ON' : 'OFF'}
        </button>

        <button
          type="button"
          className="bw-btn bw-btn-primary"
          style={{ padding: '3px 9px', fontSize: 11, whiteSpace: 'nowrap' }}
          onClick={() => setHireModalOpen(true)}
        >
          + Hire Employee
        </button>
      </div>
    </header>
  );
};
