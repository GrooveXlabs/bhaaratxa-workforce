// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Application, Sprite, Texture, Ticker } from 'pixi.js';
import type { AgentRosterEntry, BoardDocument } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import { findRoleTemplate } from '@shared/roles';
import {
  applyActivityEventToSimulation,
  computeStudioSnapshotMetrics,
  createSimulationWorld,
  evaluateEnvelopePosition,
  stepOfficeSimulation,
  syncRosterToSimulation,
  type OfficeSimulationWorld,
  type StudioSnapshotMetrics,
} from './entities';
import { createBhaaratxaOfficeMap, tileCenterPx } from './officeMap';
import {
  buildStaticOfficeBackdropCanvas,
  drawActiveDeskMonitorGlow,
  drawCourierTrajectory,
  drawEnvelopeArrivalBurst,
  drawFlyingTaskFolder,
  drawLiveStudioEnvironment,
  drawProceduralAvatar,
  STUDIO_RENDER_SCALE,
} from './proceduralArt';
import { STUDIO_THEMES, type StudioThemeId } from './themes';

export type DayNightMode = 'auto' | 'day' | 'night';

export interface OfficeCanvasProps {
  roster: readonly AgentRosterEntry[];
  events: readonly AgentActivityEvent[];
  board?: BoardDocument;
  themeId: StudioThemeId;
  selectedAgentId: string | null;
  onSelectAgent?: (agentId: string | null) => void;
  paused?: boolean;
  dayNightMode?: DayNightMode;
  className?: string;
}

export const FLOOR_MAX_FPS = 30;
const MIN_CAMERA_ZOOM = 1.0;
const MAX_CAMERA_ZOOM = 2.4;

function computeNightGlowFactor(mode: DayNightMode): number {
  if (mode === 'day') return 0;
  if (mode === 'night') return 1;
  const hour = new Date().getHours();
  return hour >= 19 || hour < 7 ? 0.85 : 0.15;
}

interface HoveredAgentTooltip {
  displayName: string;
  roleTitle: string;
  mode: string;
  statusLine: string;
}

function clampPan(pan: number, viewSpan: number, zoom: number): number {
  if (zoom <= 1.01) return 0;
  const maxOffset = (viewSpan * (zoom - 1)) / (2 * zoom);
  return Math.max(-maxOffset, Math.min(maxOffset, pan));
}

/**
 * Pure React + PixiJS v8 / Canvas2D 2D Procedural Virtual Office canvas.
 * Supports smooth zoom/pan, agent follow-cam, live Kanban wall board, animated code desks,
 * and courier trajectories at 30 FPS max without external sprite sheets or Electron imports.
 */
export const OfficeCanvas: React.FC<OfficeCanvasProps> = ({
  roster,
  events,
  board,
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

  const [cameraZoom, setCameraZoom] = useState<number>(1.0);
  const [followSelected, setFollowSelected] = useState<boolean>(false);
  const [metrics, setMetrics] = useState<StudioSnapshotMetrics>({
    total: 0,
    working: 0,
    lounge: 0,
    waitingGate: 0,
    inFlightMail: 0,
  });
  const [hoveredInfo, setHoveredInfo] = useState<HoveredAgentTooltip | null>(null);

  const cameraRef = useRef({ zoom: 1.0, panX: 0, panY: 0, follow: false });
  cameraRef.current.zoom = cameraZoom;
  cameraRef.current.follow = followSelected;

  const rosterRef = useRef(roster);
  rosterRef.current = roster;

  const boardTasksRef = useRef(board?.tasks ?? []);
  boardTasksRef.current = board?.tasks ?? [];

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

    let lastMetricsSyncMs = 0;

    const drawCompositeFrame = (): void => {
      if (!ctx2d) return;
      const cam = cameraRef.current;
      if (cam.follow && selectedRef.current) {
        const target = world.agents.get(selectedRef.current);
        if (target) {
          const desiredPanX = width / 2 - target.posPx.x;
          const desiredPanY = height / 2 - target.posPx.y;
          cam.panX += (clampPan(desiredPanX, width, cam.zoom) - cam.panX) * 0.16;
          cam.panY += (clampPan(desiredPanY, height, cam.zoom) - cam.panY) * 0.16;
        }
      }

      ctx2d.save();
      ctx2d.setTransform(1, 0, 0, 1, 0, 0);
      ctx2d.clearRect(0, 0, surfaceCanvas.width, surfaceCanvas.height);
      ctx2d.fillStyle = theme.background;
      ctx2d.fillRect(0, 0, surfaceCanvas.width, surfaceCanvas.height);

      ctx2d.scale(STUDIO_RENDER_SCALE, STUDIO_RENDER_SCALE);
      if (cam.zoom > 1.01) {
        ctx2d.translate(width / 2, height / 2);
        ctx2d.scale(cam.zoom, cam.zoom);
        ctx2d.translate(-width / 2 + cam.panX, -height / 2 + cam.panY);
      }

      if (backdropCanvas) {
        ctx2d.drawImage(backdropCanvas, 0, 0, width, height);
      }

      // Compute ceramic desk mug coordinates
      const deskMugCoords: Array<{ x: number; y: number }> = [];
      for (const m of world.mugs) {
        if (m.location === 'desk' && m.ownerAgentId) {
          const owner = world.agents.get(m.ownerAgentId);
          if (owner) {
            deskMugCoords.push(tileCenterPx(owner.seatTile));
          }
        }
      }

      // Live wall Kanban board, QA/SOC racks, chai kettle steam & desk mugs
      drawLiveStudioEnvironment(ctx2d, world.simClockSec, map.tileSize, theme, boardTasksRef.current, deskMugCoords);

      // Draw active monitor pulse + scrolling code streams on occupied workstations
      for (const agent of world.agents.values()) {
        if (agent.pose === 'type' || agent.lifecycleState === 'working' || agent.lifecycleState === 'waiting_approval') {
          drawActiveDeskMonitorGlow(
            ctx2d,
            agent.seatTile.x,
            agent.seatTile.y,
            map.tileSize,
            agent.animPhase,
            theme,
            agent.lifecycleState,
          );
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
          eventBubbleText: agent.eventBubbleText,
          toolBadge: agent.toolBadge,
          activeToolLabel: agent.activeToolLabel,
          theme,
        });
      }

      for (const env of world.envelopes) {
        drawCourierTrajectory(ctx2d, env.fromPx.x, env.fromPx.y, env.toPx.x, env.toPx.y, env.color);
        const { x, y, alpha } = evaluateEnvelopePosition(env);
        drawFlyingTaskFolder(ctx2d, x, y, env.color, alpha, env.label);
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

      const now = performance.now();
      if (now - lastMetricsSyncMs > 250) {
        lastMetricsSyncMs = now;
        const nextMetrics = computeStudioSnapshotMetrics(world);
        setMetrics((prev) =>
          prev.total === nextMetrics.total &&
          prev.working === nextMetrics.working &&
          prev.lounge === nextMetrics.lounge &&
          prev.waitingGate === nextMetrics.waitingGate &&
          prev.inFlightMail === nextMetrics.inFlightMail
            ? prev
            : nextMetrics,
        );
      }
    };

    let destroyed = false;
    let rafId: number | null = null;
    let pixiApp: Application | null = null;
    let pixiTexture: Texture | null = null;
    let lastFrameMs = performance.now();
    const frameIntervalMs = 1000 / FLOOR_MAX_FPS;
    let dragStart: { x: number; y: number; panX: number; panY: number; moved: boolean } | null = null;

    const isPausedEffective = (): boolean =>
      destroyed || paused || !theme.isCanvasEnabled || (typeof document !== 'undefined' && document.hidden);

    const screenToWorld = (clientX: number, clientY: number, rect: DOMRect): { x: number; y: number } => {
      const normX = ((clientX - rect.left) / rect.width) * width;
      const normY = ((clientY - rect.top) / rect.height) * height;
      const cam = cameraRef.current;
      if (cam.zoom <= 1.01) {
        return { x: normX, y: normY };
      }
      return {
        x: (normX - width / 2) / cam.zoom + width / 2 - cam.panX,
        y: (normY - height / 2) / cam.zoom + height / 2 - cam.panY,
      };
    };

    const pickAgentAtPoint = (clientX: number, clientY: number, rect: DOMRect): string | null => {
      if (rect.width <= 0 || rect.height <= 0) return null;
      const { x: worldX, y: worldY } = screenToWorld(clientX, clientY, rect);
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

    const attachPointerHandlers = (canvasEl: HTMLCanvasElement): void => {
      canvasEl.onmousedown = (e) => {
        if (e.button !== 0) return;
        dragStart = {
          x: e.clientX,
          y: e.clientY,
          panX: cameraRef.current.panX,
          panY: cameraRef.current.panY,
          moved: false,
        };
      };
      canvasEl.onmouseup = (e) => {
        const wasDrag = dragStart?.moved ?? false;
        dragStart = null;
        if (!wasDrag && onSelectAgent) {
          onSelectAgent(pickAgentAtPoint(e.clientX, e.clientY, canvasEl.getBoundingClientRect()));
        }
      };
      canvasEl.onmouseleave = () => {
        dragStart = null;
        if (hoveredAgentId !== null) {
          hoveredAgentId = null;
          setHoveredInfo(null);
        }
      };
      canvasEl.onwheel = (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        const nextZoom = Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, Number((cameraRef.current.zoom * factor).toFixed(2))));
        cameraRef.current.zoom = nextZoom;
        if (nextZoom <= 1.01) {
          cameraRef.current.panX = 0;
          cameraRef.current.panY = 0;
        } else {
          cameraRef.current.panX = clampPan(cameraRef.current.panX, width, nextZoom);
          cameraRef.current.panY = clampPan(cameraRef.current.panY, height, nextZoom);
        }
        setCameraZoom(nextZoom);
        if (isPausedEffective()) {
          drawCompositeFrame();
          pixiTexture?.source.update();
        }
      };
      canvasEl.onmousemove = (e) => {
        const rect = canvasEl.getBoundingClientRect();
        if (dragStart && cameraRef.current.zoom > 1.01 && rect.width > 0) {
          const dxPx = ((e.clientX - dragStart.x) / rect.width) * (width / cameraRef.current.zoom);
          const dyPx = ((e.clientY - dragStart.y) / rect.height) * (height / cameraRef.current.zoom);
          if (Math.hypot(e.clientX - dragStart.x, e.clientY - dragStart.y) > 4) {
            dragStart.moved = true;
            setFollowSelected(false);
          }
          cameraRef.current.panX = clampPan(dragStart.panX + dxPx, width, cameraRef.current.zoom);
          cameraRef.current.panY = clampPan(dragStart.panY + dyPx, height, cameraRef.current.zoom);
          canvasEl.style.cursor = 'grabbing';
          if (isPausedEffective()) {
            drawCompositeFrame();
            pixiTexture?.source.update();
          }
          return;
        }

        const nextHover = pickAgentAtPoint(e.clientX, e.clientY, rect);
        if (nextHover !== hoveredAgentId) {
          hoveredAgentId = nextHover;
          canvasEl.style.cursor = nextHover ? 'pointer' : cameraRef.current.zoom > 1.01 ? 'grab' : 'default';
          if (nextHover) {
            const simEnt = world.agents.get(nextHover);
            const rosterEntry = rosterRef.current.find((r) => r.agentId === nextHover);
            const roleTpl = rosterEntry ? findRoleTemplate(rosterEntry.roleId) : undefined;
            if (simEnt) {
              setHoveredInfo({
                displayName: simEnt.displayName,
                roleTitle: roleTpl?.title ?? simEnt.roleId,
                mode: rosterEntry?.executionMode ?? 'local',
                statusLine: simEnt.activeToolLabel ?? simEnt.eventBubbleText ?? simEnt.quipText ?? simEnt.lifecycleState,
              });
            }
          } else {
            setHoveredInfo(null);
          }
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

  const totalTasks = board?.tasks.length ?? 0;
  const doneTasks = board?.tasks.filter((t) => t.column === 'done').length ?? 0;

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: 0,
        border: '1px solid rgba(255,255,255,0.08)',
        borderRadius: 6,
        overflow: 'hidden',
        backgroundColor: theme.background,
      }}
    >
      {/* Top-Left Live Floor Telemetry Pill */}
      <div
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          zIndex: 4,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '4px 9px',
          borderRadius: 5,
          border: '1px solid rgba(255,255,255,0.1)',
          background: 'rgba(10, 11, 15, 0.84)',
          fontSize: 10.5,
          fontFamily: 'var(--bw-font-mono)',
          color: '#D4D4D8',
          pointerEvents: 'none',
        }}
      >
        <span style={{ color: metrics.working > 0 ? '#34D399' : '#71717A', fontWeight: 700 }}>
          {metrics.working > 0 ? '● LIVE' : '○ STANDBY'}
        </span>
        <span>{metrics.working}/{metrics.total} active</span>
        {metrics.lounge > 0 && <span style={{ color: '#FBBF24' }}>{metrics.lounge} chai</span>}
        {metrics.inFlightMail > 0 && <span style={{ color: '#60A5FA' }}>{metrics.inFlightMail} mail</span>}
        {metrics.waitingGate > 0 && <span style={{ color: '#F87171' }}>{metrics.waitingGate} gate</span>}
        {totalTasks > 0 && <span style={{ color: '#34D399' }}>board {doneTasks}/{totalTasks}</span>}
      </div>

      {/* Top-Right Studio Camera & Follow Controls */}
      <div
        style={{
          position: 'absolute',
          top: 8,
          right: 8,
          zIndex: 4,
          display: 'flex',
          alignItems: 'center',
          gap: 4,
          padding: 3,
          borderRadius: 5,
          border: '1px solid rgba(255,255,255,0.1)',
          background: 'rgba(10, 11, 15, 0.84)',
        }}
      >
        <button
          type="button"
          className="bw-btn"
          style={{ padding: '2px 6px', fontSize: 10 }}
          onClick={() => {
            cameraRef.current.zoom = 1.0;
            cameraRef.current.panX = 0;
            cameraRef.current.panY = 0;
            setFollowSelected(false);
            setCameraZoom(1.0);
          }}
          title="Fit full 5-zone studio in view"
        >
          1x Fit
        </button>
        <button
          type="button"
          className="bw-btn"
          style={{ padding: '2px 6px', fontSize: 10 }}
          onClick={() => {
            const z = Math.min(MAX_CAMERA_ZOOM, Number((cameraZoom + 0.35).toFixed(2)));
            cameraRef.current.zoom = z;
            setCameraZoom(z);
          }}
          title="Zoom in (or scroll wheel)"
        >
          +
        </button>
        <button
          type="button"
          className={`bw-btn ${followSelected ? 'bw-btn-primary' : ''}`}
          disabled={!selectedAgentId}
          style={{ padding: '2px 7px', fontSize: 10 }}
          onClick={() => {
            const next = !followSelected;
            setFollowSelected(next);
            if (next && cameraZoom < 1.55) {
              cameraRef.current.zoom = 1.65;
              setCameraZoom(1.65);
            }
          }}
          title={selectedAgentId ? 'Follow selected agent across rooms' : 'Click an agent avatar first to follow'}
        >
          {followSelected ? 'Following' : 'Follow'}
        </button>
      </div>

      {/* Bottom-Left Hover Card when Inspecting an Agent on Floor */}
      {hoveredInfo && (
        <div
          style={{
            position: 'absolute',
            bottom: 8,
            left: 8,
            zIndex: 4,
            padding: '5px 10px',
            borderRadius: 5,
            border: '1px solid rgba(255,255,255,0.14)',
            background: 'rgba(10, 11, 15, 0.9)',
            fontSize: 11,
            pointerEvents: 'none',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span style={{ fontWeight: 600, color: '#F4F4F5' }}>{hoveredInfo.displayName}</span>
          <span style={{ color: 'var(--bw-text-muted)' }}>{hoveredInfo.roleTitle}</span>
          <span style={{ fontFamily: 'var(--bw-font-mono)', fontSize: 10, color: '#60A5FA' }}>{hoveredInfo.mode}</span>
          <span style={{ fontFamily: 'var(--bw-font-mono)', fontSize: 10, color: '#34D399' }}>{hoveredInfo.statusLine}</span>
        </div>
      )}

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
        }}
      />
    </div>
  );
};
