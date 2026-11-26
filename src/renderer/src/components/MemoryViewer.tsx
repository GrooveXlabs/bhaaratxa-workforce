/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useEffect, useState } from 'react';
import type { WindowBhaaratxaApi } from '@shared/ipc';

export interface MemoryViewerProps {
  agentId: string;
}

export const MemoryViewer: React.FC<MemoryViewerProps> = ({ agentId }) => {
  const [scope, setScope] = useState<'company' | 'agent'>('agent');
  const [content, setContent] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  const loadMemory = async (): Promise<void> => {
    const api = (window as unknown as { bhaaratxa?: WindowBhaaratxaApi }).bhaaratxa;
    if (!api) {
      setContent(`# ${scope === 'company' ? 'company.md' : `${agentId}/memory.md`}\n\nPreview outside Electron shell.`);
      return;
    }
    try {
      const text = await api.readMemory(scope, scope === 'agent' ? agentId : undefined);
      setContent(text);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void loadMemory();
  }, [agentId, scope]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className={`bw-btn ${scope === 'agent' ? 'bw-btn-primary' : ''}`}
            onClick={() => setScope('agent')}
          >
            agents/{agentId}/memory.md
          </button>
          <button
            type="button"
            className={`bw-btn ${scope === 'company' ? 'bw-btn-primary' : ''}`}
            onClick={() => setScope('company')}
          >
            memory/company.md
          </button>
        </div>
        <button type="button" className="bw-btn" onClick={() => void loadMemory()}>
          Refresh
        </button>
      </div>

      {error && <div style={{ color: 'var(--bw-danger)', fontSize: 12 }}>{error}</div>}

      <pre
        style={{
          margin: 0,
          padding: 12,
          borderRadius: 5,
          border: '1px solid var(--bw-border)',
          background: '#09090B',
          fontFamily: 'var(--bw-font-mono)',
          fontSize: 11,
          whiteSpace: 'pre-wrap',
          color: '#D4D4D8',
        }}
      >
        {content}
      </pre>
    </div>
  );
};
