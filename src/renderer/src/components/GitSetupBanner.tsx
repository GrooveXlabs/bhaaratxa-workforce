/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React from 'react';
import { useWorkforceStore } from '../store/workforceStore';

export const GitSetupActions: React.FC<{ onlyInit?: boolean }> = ({ onlyInit = false }) => {
  const { workspaceInfo, isInitializingGit, initGitWorkspace, pickWorkspace } = useWorkforceStore();
  const label = isInitializingGit
    ? 'Initializing Git…'
    : !workspaceInfo?.isGitRepo
      ? 'Initialize Git Repo'
      : 'Create Baseline Commit';

  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      <button
        type="button"
        className="bw-btn"
        disabled={isInitializingGit}
        style={{
          borderColor: 'rgba(245, 158, 11, 0.6)',
          color: '#FDE68A',
          background: 'rgba(245, 158, 11, 0.14)',
        }}
        onClick={() => void initGitWorkspace()}
      >
        {label}
      </button>
      {!onlyInit && (
        <button type="button" className="bw-btn" onClick={() => void pickWorkspace()}>
          Open Repo…
        </button>
      )}
    </div>
  );
};

export const GitSetupNotice: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { workspaceInfo } = useWorkforceStore();
  if (!workspaceInfo || (workspaceInfo.isGitRepo && workspaceInfo.hasHeadCommit)) {
    return null;
  }

  return (
    <div
      style={{
        padding: compact ? '7px 16px' : '8px 10px',
        ...(compact
          ? { borderBottom: '1px solid rgba(245, 158, 11, 0.35)' }
          : { borderRadius: 5, border: '1px solid rgba(245, 158, 11, 0.38)' }),
        background: 'rgba(245, 158, 11, 0.1)',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        fontSize: 12,
        color: '#FDE68A',
      }}
    >
      <span>
        {!workspaceInfo.isGitRepo
          ? `Folder "${workspaceInfo.projectName}" is not a Git repository yet. Initialize Git with a baseline commit or open an existing repo so agents can run isolated task branches.`
          : `Git repository "${workspaceInfo.projectName}" has no commits yet. Create a baseline commit so isolated task branches can be created.`}
      </span>
      <GitSetupActions />
    </div>
  );
};
