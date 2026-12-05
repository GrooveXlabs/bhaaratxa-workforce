// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import React, { useEffect, useState } from 'react';
import type { ProviderId } from '@shared/busTypes';
import type { ExecutionMode } from '@shared/events';
import { BHAARATXA_ROLE_TEMPLATES, type AvatarAccessory, type HairStyle, type OutfitStyle } from '@shared/roles';
import { useWorkforceStore } from '../store/workforceStore';

const DEFAULT_MODEL_BY_PROVIDER: Record<ProviderId, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
  openrouter: 'anthropic/claude-sonnet-4-5',
  groq: 'llama-3.3-70b-versatile',
  airouter: 'deepseek/deepseek-v4-flash-0731',
  ollama: 'qwen2.5-coder:7b',
};

export const HireEmployeeModal: React.FC = () => {
  const { hireModalOpen, licenseError, preflight, hireAgent, setHireModalOpen } = useWorkforceStore();

  const defaultRole = BHAARATXA_ROLE_TEMPLATES[2]!;
  const [roleId, setRoleId] = useState(defaultRole.roleId);
  const [displayName, setDisplayName] = useState(defaultRole.defaultPersona);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('native_byok');
  const [provider, setProvider] = useState<ProviderId>('airouter');
  const [model, setModel] = useState(DEFAULT_MODEL_BY_PROVIDER.airouter);
  const [agyModel, setAgyModel] = useState('');
  const [hairStyle, setHairStyle] = useState<HairStyle>(defaultRole.defaultAvatar.hairStyle);
  const [outfitStyle, setOutfitStyle] = useState<OutfitStyle>(defaultRole.defaultAvatar.outfitStyle);
  const [accessory, setAccessory] = useState<AvatarAccessory>(defaultRole.defaultAvatar.accessory);
  const [accentColor, setAccentColor] = useState(defaultRole.defaultAvatar.accentColor);

  useEffect(() => {
    if (!hireModalOpen) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setHireModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hireModalOpen, setHireModalOpen]);

  if (!hireModalOpen) {
    return null;
  }

  const handleProviderChange = (nextProvider: ProviderId): void => {
    setProvider(nextProvider);
    setModel(DEFAULT_MODEL_BY_PROVIDER[nextProvider]);
  };

  const handleRoleChange = (nextRoleId: string): void => {
    setRoleId(nextRoleId);
    const tpl = BHAARATXA_ROLE_TEMPLATES.find((r) => r.roleId === nextRoleId);
    if (tpl) {
      setDisplayName(tpl.defaultPersona);
      setHairStyle(tpl.defaultAvatar.hairStyle);
      setOutfitStyle(tpl.defaultAvatar.outfitStyle);
      setAccessory(tpl.defaultAvatar.accessory);
      setAccentColor(tpl.defaultAvatar.accentColor);
    }
  };

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const baseTpl = BHAARATXA_ROLE_TEMPLATES.find((r) => r.roleId === roleId) ?? defaultRole;
    const agentId = `${displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}-${Date.now().toString(36).slice(-4)}`;
    await hireAgent({
      agentId,
      displayName: displayName.trim() || baseTpl.defaultPersona,
      roleId,
      executionMode,
      ...(executionMode === 'native_byok'
        ? { provider, model: model.trim() || undefined }
        : executionMode === 'agy_cli' && agyModel.trim()
          ? { model: agyModel.trim() }
          : {}),
      avatar: {
        skinTone: baseTpl.defaultAvatar.skinTone,
        hairStyle,
        hairColor: baseTpl.defaultAvatar.hairColor,
        outfitStyle,
        accentColor,
        accessory,
      },
    });
  };

  return (
    <div
      role="dialog"
      aria-label="Hire AI Employee"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 50,
      }}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="bw-panel bw-modal-card"
        style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 12 }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Hire AI Engineering Employee</h3>
          <button type="button" className="bw-btn" onClick={() => setHireModalOpen(false)}>
            Close
          </button>
        </div>

        {licenseError && (
          <div style={{ padding: 10, borderRadius: 5, background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)', fontSize: 12, color: '#FCA5A5' }}>
            {licenseError}
          </div>
        )}

        <label style={{ fontSize: 12 }}>
          Engineering Role (12 Templates)
          <select className="bw-select" value={roleId} onChange={(e) => handleRoleChange(e.target.value)} style={{ marginTop: 4 }}>
            {BHAARATXA_ROLE_TEMPLATES.map((tpl) => (
              <option key={tpl.roleId} value={tpl.roleId}>
                {tpl.title} — {tpl.defaultPersona}
              </option>
            ))}
          </select>
        </label>

        <label style={{ fontSize: 12 }}>
          Employee Display Name
          <input className="bw-input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} style={{ marginTop: 4 }} />
        </label>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={{ fontSize: 12 }}>
            Execution Runtime Mode
            <select
              className="bw-select"
              value={executionMode}
              onChange={(e) => setExecutionMode(e.target.value as ExecutionMode)}
              style={{ marginTop: 4 }}
            >
              <option value="native_byok">BYOK Native API ($ User Key)</option>
              <option value="agy_cli">Antigravity AGY CLI (Local Authenticated)</option>
              <option value="opencode_pty">OpenCode CLI ($0 Interactive ConPTY)</option>
            </select>
          </label>

          {executionMode === 'native_byok' ? (
            <label style={{ fontSize: 12 }}>
              BYOK Provider
              <select
                className="bw-select"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value as ProviderId)}
                style={{ marginTop: 4 }}
              >
                <option value="airouter">AiRouter (DeepSeek V4 Flash)</option>
                <option value="gemini">Google Gemini</option>
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic Claude</option>
                <option value="openrouter">OpenRouter</option>
                <option value="groq">Groq</option>
                <option value="ollama">Local Ollama (127.0.0.1)</option>
              </select>
            </label>
          ) : executionMode === 'agy_cli' ? (
            <div style={{ fontSize: 11, color: preflight?.agy.available ? '#34D399' : '#FCD34D', alignSelf: 'end', paddingBottom: 6 }}>
              {preflight?.agy.available
                ? `Detected agy ${preflight.agy.version ?? 'CLI'} (${preflight.agy.path ?? 'PATH'}). Runs in worktree.`
                : 'agy.exe not detected in preflight — install Antigravity CLI to run this mode.'}
            </div>
          ) : (
            <div style={{ fontSize: 11, color: preflight?.opencode.available ? '#34D399' : 'var(--bw-text-muted)', alignSelf: 'end', paddingBottom: 6 }}>
              {preflight?.opencode.available
                ? `Detected ${preflight.opencode.version ?? 'opencode'}. Interactive ConPTY + SSE hooks.`
                : 'Auto-wires Windows-safe OpenCode + 127.0.0.1:4920 SSE hooks.'}
            </div>
          )}
        </div>

        {executionMode === 'native_byok' && (
          <label style={{ fontSize: 12 }}>
            Model ID
            <input className="bw-input" value={model} onChange={(e) => setModel(e.target.value)} style={{ marginTop: 4 }} />
          </label>
        )}

        {executionMode === 'agy_cli' && (
          <label style={{ fontSize: 12 }}>
            Optional AGY Model Override
            <input
              className="bw-input"
              placeholder="Leave blank for active Antigravity CLI default model"
              value={agyModel}
              onChange={(e) => setAgyModel(e.target.value)}
              style={{ marginTop: 4 }}
            />
          </label>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
          <label style={{ fontSize: 11 }}>
            Hair Style
            <select className="bw-select" value={hairStyle} onChange={(e) => setHairStyle(e.target.value as HairStyle)} style={{ marginTop: 4 }}>
              <option value="short">Short</option>
              <option value="parted">Parted</option>
              <option value="bob">Bob</option>
              <option value="curly">Curly</option>
              <option value="bun">Bun</option>
              <option value="fade">Fade</option>
            </select>
          </label>
          <label style={{ fontSize: 11 }}>
            Outfit
            <select className="bw-select" value={outfitStyle} onChange={(e) => setOutfitStyle(e.target.value as OutfitStyle)} style={{ marginTop: 4 }}>
              <option value="hoodie">Hoodie</option>
              <option value="blazer">Blazer</option>
              <option value="turtleneck">Turtleneck</option>
              <option value="vest">Vest</option>
              <option value="utility">Utility</option>
            </select>
          </label>
          <label style={{ fontSize: 11 }}>
            Accessory
            <select className="bw-select" value={accessory} onChange={(e) => setAccessory(e.target.value as AvatarAccessory)} style={{ marginTop: 4 }}>
              <option value="none">None</option>
              <option value="glasses">Glasses</option>
              <option value="headset">Headset</option>
              <option value="chai_mug">Chai Mug</option>
            </select>
          </label>
        </div>

        <button type="submit" className="bw-btn bw-btn-primary" style={{ justifyContent: 'center', marginTop: 6 }}>
          Provision Employee &amp; Assign Desk
        </button>
      </form>
    </div>
  );
};
