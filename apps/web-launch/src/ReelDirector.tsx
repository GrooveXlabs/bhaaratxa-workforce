/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useEffect, useState } from 'react';
import type { AgentRosterEntry } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { OfficeCanvas } from '@studio/OfficeCanvas';
import type { StudioThemeId } from '@studio/themes';

const REEL_ROSTER: AgentRosterEntry[] = [0, 1, 2, 4, 3].map((idx) => {
  const tpl = BHAARATXA_ROLE_TEMPLATES[idx]!;
  return {
    agentId: tpl.defaultPersona.split(' ')[0]!.toLowerCase(),
    displayName: tpl.defaultPersona,
    roleId: tpl.roleId,
    executionMode: idx % 2 === 0 ? 'opencode_pty' : 'native_byok',
    provider: 'gemini',
    avatar: tpl.defaultAvatar,
    hiredAt: '2026-11-25T10:00:00.000Z',
  };
});

interface ReelCue {
  tMs: number;
  caption: string;
  sublabel: string;
  theme?: StudioThemeId;
  permissionCard?: string | null;
  qaBeacon?: 'pending' | 'running' | 'passed';
  event?: AgentActivityEvent;
}

const CHOREOGRAPHY: readonly ReelCue[] = [
  {
    tMs: 0,
    caption: 'Sprint Goal Decomposed',
    sublabel: 'Command Suite -> 3 Git Worktrees Provisioned',
    theme: 'bhaaratxa_modern',
    permissionCard: null,
    qaBeacon: 'pending',
    event: { type: 'agent.lifecycle', ts: '2026-11-25T10:00:00Z', agentId: 'arjun', mode: 'opencode_pty', state: 'working' },
  },
  {
    tMs: 3_000,
    caption: 'Task Mail Dispatched',
    sublabel: 'Arjun assigns BW-101 & BW-102 to Engineering Pods',
    event: { type: 'mail.sent', ts: '2026-11-25T10:00:03Z', fromAgentId: 'arjun', toAgentId: 'priya', taskId: 'BW-101', speechAct: 'assign' },
  },
  {
    tMs: 5_500,
    caption: 'Isolated Worktree Authoring',
    sublabel: 'Priya edits UI component · Kabir implements HMAC verifier',
    event: { type: 'tool.started', ts: '2026-11-25T10:00:05Z', agentId: 'kabir', callId: 'c_1', toolName: 'edit_file', summary: 'hmacVerifier.ts' },
  },
  {
    tMs: 9_000,
    caption: 'Human-in-the-Loop Gate',
    sublabel: 'Scoped Approve-for-Session: vitest run (secrets scrubbed)',
    permissionCard: 'run_shell: vitest run test/hmac.test.ts',
    event: { type: 'agent.lifecycle', ts: '2026-11-25T10:00:09Z', agentId: 'kabir', mode: 'opencode_pty', state: 'waiting_approval' },
  },
  {
    tMs: 12_500,
    caption: 'Approval Granted · Resuming ConPTY',
    sublabel: '127.0.0.1:4920 SSE long-poll released cleanly',
    permissionCard: null,
    qaBeacon: 'running',
    event: { type: 'mail.sent', ts: '2026-11-25T10:00:12Z', fromAgentId: 'kabir', toAgentId: 'ananya', taskId: 'BW-103', speechAct: 'review_request' },
  },
  {
    tMs: 16_500,
    caption: 'Cyber SOC · AppSec Verification',
    sublabel: 'Ananya runs QA suite · Vikram signs off compliance',
    theme: 'cyber_soc',
    qaBeacon: 'passed',
    event: { type: 'tool.started', ts: '2026-11-25T10:00:16Z', agentId: 'vikram', callId: 'c_2', toolName: 'shield_audit', summary: 'CSP & secret audit' },
  },
  {
    tMs: 21_000,
    caption: 'Sprint Shipped · Zero Token Drift',
    sublabel: 'All 3 tasks merged · .bhaaratxa ledger committed',
    theme: 'bhaaratxa_modern',
    event: { type: 'mail.sent', ts: '2026-11-25T10:00:21Z', fromAgentId: 'vikram', toAgentId: 'arjun', taskId: 'BW-103', speechAct: 'approve' },
  },
];

const REEL_CYCLE_MS = 25_000;

/**
 * Centered 9:16 vertical auto-demo controller activated via `?reel=1` for crisp
 * 25-second choreographed launch reel recording.
 */
export const ReelDirector: React.FC = () => {
  const [events, setEvents] = useState<AgentActivityEvent[]>([]);
  const [themeId, setThemeId] = useState<StudioThemeId>('bhaaratxa_modern');
  const [caption, setCaption] = useState(CHOREOGRAPHY[0]!.caption);
  const [sublabel, setSublabel] = useState(CHOREOGRAPHY[0]!.sublabel);
  const [permissionCard, setPermissionCard] = useState<string | null>(null);
  const [qaBeacon, setQaBeacon] = useState<'pending' | 'running' | 'passed'>('pending');

  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];

    const scheduleCycle = (): void => {
      setEvents([]);
      for (const cue of CHOREOGRAPHY) {
        timers.push(
          setTimeout(() => {
            setCaption(cue.caption);
            setSublabel(cue.sublabel);
            if (cue.theme) setThemeId(cue.theme);
            if (cue.permissionCard !== undefined) setPermissionCard(cue.permissionCard);
            if (cue.qaBeacon) setQaBeacon(cue.qaBeacon);
            if (cue.event) {
              setEvents((prev) => [...prev, cue.event!]);
            }
          }, cue.tMs),
        );
      }
      timers.push(setTimeout(scheduleCycle, REEL_CYCLE_MS));
    };

    scheduleCycle();
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, []);

  return (
    <div className="wl-reel-viewport" data-testid="reel-mode-9-16">
      <div className="wl-reel-frame">
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <span className="wl-badge">BHAARATXA WORKFORCE</span>
            <span className="wl-badge">
              QA BEACON: {qaBeacon.toUpperCase()}
            </span>
          </div>
          <div style={{ fontSize: 18, fontWeight: 600, letterSpacing: '-0.02em' }}>{caption}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{sublabel}</div>
        </div>

        <div style={{ margin: '12px 0' }}>
          <OfficeCanvas
            roster={REEL_ROSTER}
            events={events}
            themeId={themeId}
            selectedAgentId="kabir"
          />
        </div>

        <div className="wl-card" style={{ padding: 12, fontSize: 12 }}>
          {permissionCard ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontFamily: 'var(--mono)', color: '#FDE68A' }}>{permissionCard}</span>
              <span className="wl-badge" style={{ color: '#10B981', borderColor: 'rgba(16,185,129,0.5)' }}>
                APPROVE
              </span>
            </div>
          ) : (
            <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--muted)', fontFamily: 'var(--mono)', fontSize: 11 }}>
              <span>5 AGENTS · DUAL ENGINE</span>
              <span>BYOK OR $0 OPENCODE</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
