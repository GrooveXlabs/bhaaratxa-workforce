/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import React, { useEffect, useMemo, useRef } from 'react';
import { Application, Sprite, Texture, Ticker } from 'pixi.js';
import type { AgentRosterEntry } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import {
  applyActivityEventToSimulation,
  createSimulationWorld,
  evaluateEnvelopePosition,
  stepOfficeSimulation,
  syncRosterToSimulation,
  type OfficeSimulationWorld,
} from './entities';
import { createBhaaratxaOfficeMap } from './officeMap';
import {
  buildStaticOfficeBackdropCanvas,
  drawActiveDeskMonitorGlow,
  drawEnvelopeArrivalBurst,
  drawFlyingTaskFolder,
  drawProceduralAvatar,
  STUDIO_RENDER_SCALE,
} from './proceduralArt';
import { STUDIO_THEMES, type StudioThemeId } from './themes';

export type DayNightMode = 'auto' | 'day' | 'night';

export interface OfficeCanvasProps {
  roster: readonly AgentRosterEntry[];
  events: readonly AgentActivityEvent[];
  themeId: StudioThemeId;
  selectedAgentId: string | null;
  onSelectAgent?: (agentId: string | null) => void;
  paused?: boolean;
  dayNightMode?: DayNightMode;
  className?: string;
}

export const FLOOR_MAX_FPS = 30;

function computeNightGlowFactor(mode: DayNightMode): number {
  if (mode === 'day') return 0;
  if (mode === 'night') return 1;
  const hour = new Date().getHours();
  return hour >= 19 || hour < 7 ? 0.85 : 0.15;
}

/**
 * Pure React + PixiJS v8 / Canvas2D 2D Procedural Virtual Office canvas.
 * Zero external image sprites, zero Electron imports, `maxFPS = 30`, and auto-pause
 * on `document.hidden`, `Minimal List` theme, or fullscreen inspector cover.
 */
export const OfficeCanvas: React.FC<OfficeCanvasProps> = ({
  roster,
  events,
  themeId,
  selectedAgentId,
  onSelectAgent,
  paused = false,
  dayNightMode = 'auto',
  className,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const map = useMemo(() => createBhaaratxaOfficeMap(), []);
  const worldRef = useRef<OfficeSimulationWorld | null>(null);
  if (!worldRef.current) {
    worldRef.current = createSimulationWorld(map);
  }
  const processedEventsCountRef = useRef<number>(0);

  const selectedRef = useRef<string | null>(selectedAgentId);
  selectedRef.current = selectedAgentId;

  const theme = STUDIO_THEMES[themeId];
  const nightFactor = computeNightGlowFactor(dayNightMode);

  // Sync roster incrementally
  useEffect(() => {
    if (worldRef.current) {
      syncRosterToSimulation(worldRef.current, roster);
    }
  }, [roster]);

  // Apply only unseen activity events deterministically
  useEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    if (events.length < processedEventsCountRef.current) {
      processedEventsCountRef.current = 0;
    }
    for (let i = processedEventsCountRef.current; i < events.length; i += 1) {
      const ev = events[i];
      if (ev) applyActivityEventToSimulation(world, ev);
    }
    processedEventsCountRef.current = events.length;
  }, [events]);

  useEffect(() => {
    const container = hostRef.current;
    const world = worldRef.current;
    if (!container || !world) return;

    const width = map.cols * map.tileSize;
    const height = map.rows * map.tileSize;
    const aspect = width / height;
    const backdropCanvas = buildStaticOfficeBackdropCanvas(map, theme, nightFactor);

    const surfaceCanvas = document.createElement('canvas');
    surfaceCanvas.width = width * STUDIO_RENDER_SCALE;
    surfaceCanvas.height = height * STUDIO_RENDER_SCALE;
    surfaceCanvas.style.display = 'block';
    surfaceCanvas.style.borderRadius = '6px';
    const ctx2d = surfaceCanvas.getContext('2d');
    let hoveredAgentId: string | null = null;

    let activeDisplayCanvas: HTMLCanvasElement | null = null;
    const syncCanvasDisplaySize = (): void => {
      if (!activeDisplayCanvas || !container) return;
      const availW = container.clientWidth;
      const availH = container.clientHeight;
      if (availW <= 0 || availH <= 0) return;
      const fitW = Math.floor(Math.min(availW, availH * aspect));
      const fitH = Math.floor(fitW / aspect);
      activeDisplayCanvas.style.width = `${fitW}px`;
      activeDisplayCanvas.style.height = `${fitH}px`;
    };
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => syncCanvasDisplaySize()) : null;
    resizeObserver?.observe(container);

    const drawCompositeFrame = (): void => {
      if (!ctx2d) return;
      ctx2d.save();
      ctx2d.setTransform(1, 0, 0, 1, 0, 0);
      ctx2d.clearRect(0, 0, surfaceCanvas.width, surfaceCanvas.height);
      if (backdropCanvas) {
        ctx2d.drawImage(backdropCanvas, 0, 0, surfaceCanvas.width, surfaceCanvas.height);
      } else {
        ctx2d.fillStyle = theme.background;
        ctx2d.fillRect(0, 0, surfaceCanvas.width, surfaceCanvas.height);
      }
      ctx2d.scale(STUDIO_RENDER_SCALE, STUDIO_RENDER_SCALE);

      // Draw active monitor pulse on occupied workstations before drawing seated engineers
      for (const agent of world.agents.values()) {
        if (agent.pose === 'type' || agent.lifecycleState === 'working') {
          drawActiveDeskMonitorGlow(ctx2d, agent.seatTile.x, agent.seatTile.y, map.tileSize, agent.animPhase, theme);
        }
      }

      // Draw entities sorted back-to-front by Y for clean depth overlap
      const sortedAgents = [...world.agents.values()].sort((a, b) => a.posPx.y - b.posPx.y);
      for (const agent of sortedAgents) {
        const holdsMug = world.mugs.some((m) => m.ownerAgentId === agent.agentId && m.location === 'agent');
        drawProceduralAvatar(ctx2d, agent.posPx.x, agent.posPx.y, agent.avatar, agent.displayName, {
          facing: agent.facing,
          pose: agent.pose,
          animPhase: agent.animPhase,
          selected: selectedRef.current === agent.agentId,
          hovered: hoveredAgentId === agent.agentId,
          breakerTier: agent.breakerTier,
          lifecycleState: agent.lifecycleState,
          hasChaiMug: holdsMug,
          cheerRemainingSec: agent.cheerRemainingSec,
          quipText: agent.quipText,
          toolBadge: agent.toolBadge,
          activeToolLabel: agent.activeToolLabel,
          theme,
        });
      }

      for (const env of world.envelopes) {
        const { x, y, alpha } = evaluateEnvelopePosition(env);
        drawFlyingTaskFolder(ctx2d, x, y, env.color, alpha);
      }

      for (const burst of world.bursts) {
        drawEnvelopeArrivalBurst(ctx2d, burst.x, burst.y, burst.color, burst.elapsedSec / burst.durationSec);
      }

      for (const p of world.particles) {
        ctx2d.save();
        ctx2d.globalAlpha = Math.max(0, 1 - p.lifeSec / p.maxLifeSec);
        ctx2d.fillStyle = p.color;
        ctx2d.fillRect(p.x, p.y, 2.5, 2.5);
        ctx2d.restore();
      }

      ctx2d.restore();
    };

    let destroyed = false;
    let rafId: number | null = null;
    let pixiApp: Application | null = null;
    let pixiTexture: Texture | null = null;
    let lastFrameMs = performance.now();
    const frameIntervalMs = 1000 / FLOOR_MAX_FPS;

    const isPausedEffective = (): boolean =>
      destroyed || paused || !theme.isCanvasEnabled || (typeof document !== 'undefined' && document.hidden);

    const pickAgentAtPoint = (clientX: number, clientY: number, rect: DOMRect): string | null => {
      if (rect.width <= 0 || rect.height <= 0) return null;
      const worldX = ((clientX - rect.left) / rect.width) * width;
      const worldY = ((clientY - rect.top) / rect.height) * height;
      let hitId: string | null = null;
      let bestDist = 26;
      for (const agent of world.agents.values()) {
        const d = Math.hypot(agent.posPx.x - worldX, agent.posPx.y - worldY);
        if (d < bestDist) {
          bestDist = d;
          hitId = agent.agentId;
        }
      }
      return hitId;
    };

    const handleCanvasClick = (clientX: number, clientY: number, rect: DOMRect): void => {
      if (!onSelectAgent) return;
      onSelectAgent(pickAgentAtPoint(clientX, clientY, rect));
    };

    const attachPointerHandlers = (canvasEl: HTMLCanvasElement): void => {
      canvasEl.onclick = (e) => handleCanvasClick(e.clientX, e.clientY, canvasEl.getBoundingClientRect());
      canvasEl.onmousemove = (e) => {
        const nextHover = pickAgentAtPoint(e.clientX, e.clientY, canvasEl.getBoundingClientRect());
        if (nextHover !== hoveredAgentId) {
          hoveredAgentId = nextHover;
          canvasEl.style.cursor = nextHover ? 'pointer' : 'default';
          if (isPausedEffective()) {
            drawCompositeFrame();
            pixiTexture?.source.update();
          }
        }
      };
    };

    const startFallbackLoop = (): void => {
      container.innerHTML = '';
      activeDisplayCanvas = surfaceCanvas;
      syncCanvasDisplaySize();
      attachPointerHandlers(surfaceCanvas);
      container.appendChild(surfaceCanvas);
      drawCompositeFrame();

      const loop = (now: number): void => {
        if (destroyed) return;
        if (isPausedEffective()) {
          rafId = null;
          return;
        }
        const elapsed = now - lastFrameMs;
        if (elapsed >= frameIntervalMs) {
          lastFrameMs = now;
          stepOfficeSimulation(world, elapsed / 1000);
          drawCompositeFrame();
        }
        rafId = window.requestAnimationFrame(loop);
      };

      if (!isPausedEffective()) {
        rafId = window.requestAnimationFrame(loop);
      }
    };

    const bootPixi = async (): Promise<void> => {
      drawCompositeFrame();
      try {
        const app = new Application();
        await app.init({
          width,
          height,
          backgroundColor: theme.background,
          antialias: true,
          preference: 'webgl',
          resolution: 1,
        });
        if (destroyed) {
          app.destroy(true);
          return;
        }
        pixiApp = app;
        app.ticker.maxFPS = FLOOR_MAX_FPS;
        pixiTexture = Texture.from(surfaceCanvas);
        const sprite = new Sprite(pixiTexture);
        sprite.width = width;
        sprite.height = height;
        app.stage.addChild(sprite);

        const pixiCanvas = app.canvas;
        pixiCanvas.style.display = 'block';
        pixiCanvas.style.borderRadius = '6px';
        activeDisplayCanvas = pixiCanvas;
        syncCanvasDisplaySize();
        attachPointerHandlers(pixiCanvas);

        container.innerHTML = '';
        container.appendChild(pixiCanvas);

        app.ticker.add((ticker: Ticker) => {
          if (isPausedEffective()) {
            app.ticker.stop();
            return;
          }
          stepOfficeSimulation(world, ticker.deltaMS / 1000);
          drawCompositeFrame();
          pixiTexture?.source.update();
        });

        // Draw one clean settled frame even when starting paused
        if (isPausedEffective()) {
          app.ticker.stop();
          drawCompositeFrame();
          pixiTexture.source.update();
          app.renderer.render(app.stage);
        }
      } catch {
        // Automatic Canvas2D fallback when WebGL2 is unavailable (e.g. headless browsers/CI)
        if (!destroyed) {
          startFallbackLoop();
        }
      }
    };

    const onVisibilityChange = (): void => {
      if (isPausedEffective()) {
        if (pixiApp) {
          pixiApp.ticker.stop();
        }
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else if (pixiApp) {
        pixiApp.ticker.start();
      } else if (rafId === null) {
        lastFrameMs = performance.now();
        startFallbackLoop();
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    void bootPixi();

    return () => {
      destroyed = true;
      resizeObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      if (pixiApp) {
        pixiApp.destroy(true, { children: true });
      }
      container.innerHTML = '';
    };
  }, [map, theme, nightFactor, paused, onSelectAgent]);

  if (!theme.isCanvasEnabled) {
    return null;
  }

  return (
    <div
      ref={hostRef}
      className={className}
      data-testid="bhaaratxa-office-canvas"
      style={{
        width: '100%',
        height: '100%',
        minHeight: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 6,
        overflow: 'hidden',
        backgroundColor: theme.background,
      }}
    />
  );
};
