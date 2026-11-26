/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useEffect, useState } from 'react';

export interface BootSplashProps {
  ready: boolean;
}

/**
 * Obsidian architectural startup curtain that settles out cleanly once Electron IPC
 * hydration completes (with a short non-blocking fallback timer).
 */
export const BootSplash: React.FC<BootSplashProps> = ({ ready }) => {
  const [fading, setFading] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!ready) {
      const safetyTimer = window.setTimeout(() => setFading(true), 850);
      return () => window.clearTimeout(safetyTimer);
    }
    const fadeTimer = window.setTimeout(() => setFading(true), 120);
    return () => window.clearTimeout(fadeTimer);
  }, [ready]);

  useEffect(() => {
    if (!fading) return;
    const hideTimer = window.setTimeout(() => setDismissed(true), 240);
    return () => window.clearTimeout(hideTimer);
  }, [fading]);

  if (dismissed) {
    return null;
  }

  return (
    <div
      aria-hidden={fading}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 80,
        background: '#08090C',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 14,
        opacity: fading ? 0 : 1,
        pointerEvents: fading ? 'none' : 'auto',
        transition: 'opacity 220ms ease',
      }}
    >
      <div
        style={{
          width: 48,
          height: 48,
          borderRadius: 10,
          border: '1px solid rgba(255,255,255,0.14)',
          background: '#111218',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M12 2.5L20 7.1V16.9L12 21.5L4 16.9V7.1L12 2.5Z"
            stroke="#F4F4F5"
            strokeWidth="1.5"
          />
          <path d="M12 7.2V16.8M7.8 9.6L16.2 14.4M16.2 9.6L7.8 14.4" stroke="#3B82F6" strokeWidth="1.4" />
        </svg>
      </div>

      <div style={{ textAlign: 'center' }}>
        <div
          style={{
            fontFamily: 'var(--bw-font-mono)',
            fontSize: 13,
            fontWeight: 700,
            letterSpacing: '0.16em',
            color: '#F4F4F5',
          }}
        >
          BHAARATXA WORKFORCE
        </div>
        <div style={{ fontSize: 11, color: '#71717A', marginTop: 4 }}>
          initializing isolated git worktrees &amp; preflight checks…
        </div>
      </div>

      <div
        style={{
          width: 148,
          height: 2,
          borderRadius: 2,
          background: 'rgba(255,255,255,0.08)',
          overflow: 'hidden',
          marginTop: 4,
        }}
      >
        <div className="bw-splash-bar" />
      </div>
    </div>
  );
};
