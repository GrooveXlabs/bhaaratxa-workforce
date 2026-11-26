/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useMemo, useState } from 'react';
import type { AgentRosterEntry } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import { TIER_MATRIX } from '@shared/licensing';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { OfficeCanvas, type DayNightMode } from '@studio/OfficeCanvas';
import { STUDIO_THEMES, type StudioThemeId } from '@studio/themes';
import { ReelDirector } from './ReelDirector';

export const App: React.FC = () => {
  const isReelMode = useMemo(() => {
    if (typeof window === 'undefined') return false;
    return new URLSearchParams(window.location.search).get('reel') === '1';
  }, []);

  const [runtimeMode, setRuntimeMode] = useState<'native_byok' | 'opencode_pty'>('native_byok');
  const [themeId, setThemeId] = useState<StudioThemeId>('bhaaratxa_modern');
  const [dayNight, setDayNight] = useState<DayNightMode>('auto');
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>('kabir');
  const [selectedRoleIdx, setSelectedRoleIdx] = useState(2);
  const [events, setEvents] = useState<AgentActivityEvent[]>([]);

  if (isReelMode) {
    return <ReelDirector />;
  }

  const demoRoster: AgentRosterEntry[] = [0, 1, 2, 4, 3].map((idx) => {
    const tpl = BHAARATXA_ROLE_TEMPLATES[idx]!;
    return {
      agentId: tpl.defaultPersona.split(' ')[0]!.toLowerCase(),
      displayName: tpl.defaultPersona,
      roleId: tpl.roleId,
      executionMode: runtimeMode,
      ...(runtimeMode === 'native_byok' ? { provider: 'gemini' as const, model: 'gemini-3.8-flash' } : {}),
      avatar: tpl.defaultAvatar,
      hiredAt: '2026-11-25T10:00:00.000Z',
    };
  });

  const dispatchSimulatedSprint = (): void => {
    const now = new Date().toISOString();
    const seq: AgentActivityEvent[] = [
      { type: 'agent.lifecycle', ts: now, agentId: 'arjun', mode: runtimeMode, state: 'working' },
      { type: 'mail.sent', ts: now, fromAgentId: 'arjun', toAgentId: 'kabir', taskId: 'BW-101', speechAct: 'assign' },
      { type: 'tool.started', ts: now, agentId: 'kabir', callId: `c_${Date.now()}`, toolName: 'edit_file', summary: 'Isolated worktree edit' },
      { type: 'mail.sent', ts: now, fromAgentId: 'kabir', toAgentId: 'ananya', taskId: 'BW-101', speechAct: 'review_request' },
      { type: 'mail.sent', ts: now, fromAgentId: 'ananya', toAgentId: 'vikram', taskId: 'BW-101', speechAct: 'approve' },
    ];
    setEvents((prev) => [...prev, ...seq]);
  };

  const activeRole = BHAARATXA_ROLE_TEMPLATES[selectedRoleIdx]!;
  const tiers = [TIER_MATRIX.starter, TIER_MATRIX.pro, TIER_MATRIX.agency] as const;

  return (
    <div className="wl-container">
      {/* Executive Header */}
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 40, borderBottom: '1px solid var(--border)', paddingBottom: 16 }}>
        <div>
          <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--muted)', letterSpacing: '0.08em' }}>
            BHAARATXA TECHNOLOGIES · WORKFORCE STUDIO
          </div>
          <div style={{ fontSize: 16, fontWeight: 600, marginTop: 2 }}>Bhaaratxa Workforce</div>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <a href="?reel=1" className="wl-btn" style={{ textDecoration: 'none' }}>
            Watch 9:16 Launch Reel
          </a>
          <a href="#pricing" className="wl-btn wl-btn-primary" style={{ textDecoration: 'none' }}>
            View Tiers
          </a>
        </div>
      </header>

      {/* Hero + Playable Mini-Office */}
      <section style={{ display: 'flex', flexDirection: 'column', gap: 20, marginBottom: 56 }}>
        <div style={{ maxWidth: 760 }}>
          <span className="wl-badge">DESKTOP WIN64 · GIT WORKTREES · ZERO EXTERNAL ASSETS</span>
          <h1 style={{ fontSize: 40, lineHeight: 1.12, letterSpacing: '-0.03em', margin: '14px 0 12px' }}>
            Autonomous engineering teams inside isolated Git worktrees.
          </h1>
          <p style={{ fontSize: 15, lineHeight: 1.6, color: 'var(--muted)', margin: 0 }}>
            Orchestrate up to unlimited AI engineering specialists using direct encrypted BYOK API keys (Gemini, OpenAI, Anthropic, Groq, Ollama) or $0 OpenCode CLI ConPTY sessions — backed by a deterministic filesystem bus and a 100% procedural 2D operations floor.
          </p>
        </div>

        {/* Live Interactive Controls */}
        <div className="wl-card" style={{ padding: 14, display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className={`wl-btn ${runtimeMode === 'native_byok' ? 'wl-btn-primary' : ''}`}
              onClick={() => setRuntimeMode('native_byok')}
            >
              Mode A: BYOK Direct API
            </button>
            <button
              type="button"
              className={`wl-btn ${runtimeMode === 'opencode_pty' ? 'wl-btn-primary' : ''}`}
              onClick={() => setRuntimeMode('opencode_pty')}
            >
              Mode B: $0 Free OpenCode CLI
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <select
              aria-label="Preview office theme"
              className="wl-btn"
              value={themeId}
              onChange={(e) => setThemeId(e.target.value as StudioThemeId)}
            >
              {Object.values(STUDIO_THEMES).map((t) => (
                <option key={t.id} value={t.id}>
                  Theme: {t.label}
                </option>
              ))}
            </select>
            <select
              aria-label="Day/Night glow"
              className="wl-btn"
              value={dayNight}
              onChange={(e) => setDayNight(e.target.value as DayNightMode)}
            >
              <option value="auto">Glow: Auto</option>
              <option value="day">Glow: Day</option>
              <option value="night">Glow: Night</option>
            </select>
            <button type="button" className="wl-btn wl-btn-primary" onClick={dispatchSimulatedSprint}>
              Dispatch Simulated Sprint
            </button>
          </div>
        </div>

        {STUDIO_THEMES[themeId].isCanvasEnabled ? (
          <OfficeCanvas
            roster={demoRoster}
            events={events}
            themeId={themeId}
            selectedAgentId={selectedAgentId}
            onSelectAgent={(id) => setSelectedAgentId(id)}
            dayNightMode={dayNight}
          />
        ) : (
          <div className="wl-card" style={{ padding: 18 }}>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--muted)', marginBottom: 10 }}>
              MINIMAL LIST THEME · ZERO CANVAS DRAW
            </div>
            {demoRoster.map((agent) => (
              <div key={agent.agentId} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
                <span>{agent.displayName}</span>
                <span style={{ fontFamily: 'var(--mono)', color: 'var(--muted)' }}>{agent.executionMode}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 12 Engineering Role Switcher */}
      <section style={{ marginBottom: 56 }}>
        <h2 style={{ fontSize: 22, letterSpacing: '-0.02em', marginBottom: 14 }}>12 Built-In Engineering Personas</h2>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 16 }}>
          <div className="wl-card" style={{ padding: 10, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {BHAARATXA_ROLE_TEMPLATES.map((role, idx) => (
              <button
                key={role.roleId}
                type="button"
                className={`wl-btn ${selectedRoleIdx === idx ? 'wl-btn-primary' : ''}`}
                style={{ justifyContent: 'flex-start', textAlign: 'left', fontSize: 12 }}
                onClick={() => setSelectedRoleIdx(idx)}
              >
                {role.defaultPersona}
              </button>
            ))}
          </div>

          <div className="wl-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 10, justifyContent: 'center' }}>
            <span className="wl-badge" style={{ width: 'fit-content' }}>
              ZONE: {activeRole.zone.toUpperCase()}
            </span>
            <h3 style={{ margin: 0, fontSize: 18 }}>{activeRole.defaultPersona} — {activeRole.title}</h3>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.55, color: 'var(--muted)' }}>{activeRole.summary}</p>
            <div style={{ fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--muted)' }}>
              Default Rig: {activeRole.defaultAvatar.outfitStyle} · {activeRole.defaultAvatar.accessory}
            </div>
          </div>
        </div>
      </section>

      {/* Tier Matrix Driven Directly from @shared/licensing */}
      <section id="pricing">
        <h2 style={{ fontSize: 22, letterSpacing: '-0.02em', marginBottom: 14 }}>
          Offline-First Ed25519 Commercial Licensing
        </h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 16 }}>
          {tiers.map((tier) => (
            <div key={tier.tier} className="wl-card" style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: 16, fontWeight: 600, textTransform: 'capitalize' }}>{tier.tier}</span>
                <span className="wl-badge">
                  {Number.isFinite(tier.maxAgents) ? `MAX ${tier.maxAgents} AGENTS` : 'UNLIMITED AGENTS'}
                </span>
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, lineHeight: 1.7, color: 'var(--muted)' }}>
                <li>BYOK API Keys + Free OpenCode CLI: {tier.byokNativeApi && tier.freeOpenCode ? 'Included' : 'No'}</li>
                <li>Multi-Project Workspace Floors: {tier.multiProjectFloors ? 'Included' : 'Starter locked'}</li>
                <li>24×7 Scheduled Webhooks: {tier.scheduledWebhooks24x7 ? 'Included' : 'Pro/Agency'}</li>
                <li>Client Live Share Links: {tier.clientLiveShareLink ? 'Included' : 'Pro/Agency'}</li>
              </ul>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
