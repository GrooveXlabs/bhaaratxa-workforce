// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import type { BoardTask } from '@shared/busTypes';
import type { AgentLifecycleState, GuardTier } from '@shared/events';
import type { AgentAvatarConfig } from '@shared/roles';
import {
  type AvatarFacing,
  type AvatarPose,
  type OfficeMapData,
  type TileKind,
  type ToolBadgeKind,
} from './officeMap';
import type { StudioThemePalette } from './themes';

export type { AvatarFacing, AvatarPose, ToolBadgeKind };

export const STUDIO_RENDER_SCALE = 2;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawChair(ctx: CanvasRenderingContext2D, cx: number, cy: number, theme: StudioThemePalette): void {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 5, 9, 5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#181B24';
  ctx.strokeStyle = theme.deskTrim;
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, cx - 7, cy - 5, 14, 10, 4);
  ctx.fill();
  ctx.stroke();

  // Ergonomic curved backrest below seat
  ctx.fillStyle = '#252A36';
  drawRoundedRect(ctx, cx - 6, cy + 4, 12, 3.5, 2);
  ctx.fill();
  ctx.restore();
}

function drawMonitorPair(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  theme: StudioThemePalette,
  glowAlpha: number,
): void {
  const panelW = Math.floor((w - 10) / 2);
  const gap = 4;
  for (let i = 0; i < 2; i += 1) {
    const mx = x + 3 + i * (panelW + gap);
    const my = y + 4;
    // Stand + bezel
    ctx.fillStyle = '#090B10';
    drawRoundedRect(ctx, mx, my, panelW, 9, 2);
    ctx.fill();
    ctx.strokeStyle = theme.wallStroke;
    ctx.lineWidth = 0.8;
    ctx.stroke();
    // Active screen glow
    ctx.fillStyle = theme.monitorIdle;
    ctx.fillRect(mx + 1.5, my + 1.5, panelW - 3, 6);
    ctx.save();
    ctx.globalAlpha = glowAlpha;
    ctx.fillStyle = i === 0 ? theme.accentPrimary : theme.monitorActive;
    ctx.fillRect(mx + 2, my + 2.5, Math.max(4, panelW - 8), 1.5);
    ctx.fillRect(mx + 2, my + 5, Math.max(3, panelW - 11), 1.2);
    ctx.restore();
  }
}

function drawBotanicalPlanter(ctx: CanvasRenderingContext2D, cx: number, cy: number, theme: StudioThemePalette): void {
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.4)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 5, 9, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#1E222D';
  ctx.strokeStyle = theme.wallStroke;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(cx, cy, 7.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const leafAngles = [0, 1.1, 2.2, 3.3, 4.4, 5.5];
  for (let i = 0; i < leafAngles.length; i += 1) {
    const a = leafAngles[i]!;
    ctx.fillStyle = i % 2 === 0 ? '#15803D' : '#16A34A';
    ctx.beginPath();
    ctx.ellipse(cx + Math.cos(a) * 5, cy + Math.sin(a) * 4.2, 4.2, 2.1, a, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#22C55E';
  ctx.beginPath();
  ctx.arc(cx, cy - 0.5, 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Synthesizes the complete 32x20 architectural tile floor, multi-tile unified workstations,
 * glass partitions, skylight beams, and zone placards at 2x resolution onto an offscreen canvas.
 */
export function buildStaticOfficeBackdropCanvas(
  map: OfficeMapData,
  theme: StudioThemePalette,
  nightTintAlpha: number,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const worldW = map.cols * map.tileSize;
  const worldH = map.rows * map.tileSize;
  const canvas = document.createElement('canvas');
  canvas.width = worldW * STUDIO_RENDER_SCALE;
  canvas.height = worldH * STUDIO_RENDER_SCALE;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return null;
  }

  ctx.save();
  ctx.scale(STUDIO_RENDER_SCALE, STUDIO_RENDER_SCALE);

  const ts = map.tileSize;
  ctx.fillStyle = theme.background;
  ctx.fillRect(0, 0, worldW, worldH);

  // 1. Base architectural tile floor + subtle zone ambient glow
  for (let row = 0; row < map.rows; row += 1) {
    for (let col = 0; col < map.cols; col += 1) {
      const px = col * ts;
      const py = row * ts;
      ctx.fillStyle = (row + col) % 2 === 0 ? theme.floorPrimary : theme.floorSecondary;
      ctx.fillRect(px, py, ts, ts);
      ctx.strokeStyle = theme.gridStroke;
      ctx.lineWidth = 0.75;
      ctx.strokeRect(px + 0.5, py + 0.5, ts - 1, ts - 1);
    }
  }

  // Subtle zone tint washes so each functional department reads effortlessly
  const zoneWashColors: Record<string, string> = {
    command_suite: 'rgba(59, 130, 246, 0.045)',
    engineering_pods: 'rgba(255, 255, 255, 0.015)',
    qa_test_lab: 'rgba(16, 185, 129, 0.04)',
    security_review_desk: 'rgba(245, 158, 11, 0.04)',
    chai_arcade_lounge: 'rgba(217, 119, 6, 0.045)',
  };
  for (const z of map.zones) {
    const wash = zoneWashColors[z.id];
    if (wash) {
      ctx.fillStyle = wash;
      ctx.fillRect(z.bounds.x * ts, z.bounds.y * ts, z.bounds.w * ts, z.bounds.h * ts);
    }
  }

  // Soft skylight floor reflections along northern corridor (Daylight responds nicely)
  const skylightAlpha = Math.max(0.025, 0.09 - nightTintAlpha * 0.06);
  for (const skylightCol of [4, 14, 26]) {
    const grad = ctx.createLinearGradient(skylightCol * ts, ts, skylightCol * ts + ts * 2, ts * 4);
    grad.addColorStop(0, `rgba(226, 232, 240, ${skylightAlpha})`);
    grad.addColorStop(1, 'rgba(226, 232, 240, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(skylightCol * ts, ts);
    ctx.lineTo((skylightCol + 2) * ts, ts);
    ctx.lineTo((skylightCol + 2.8) * ts, ts * 4.2);
    ctx.lineTo((skylightCol + 0.6) * ts, ts * 4.2);
    ctx.closePath();
    ctx.fill();
  }

  // 2. Perimeter structural walls + interior glass-and-aluminum partitions
  for (let row = 0; row < map.rows; row += 1) {
    for (let col = 0; col < map.cols; col += 1) {
      const kind: TileKind = map.tiles[row * map.cols + col] ?? 'floor';
      if (kind !== 'wall') continue;
      const px = col * ts;
      const py = row * ts;
      const isPerimeter = row === 0 || row === map.rows - 1 || col === 0 || col === map.cols - 1;
      if (isPerimeter) {
        ctx.fillStyle = theme.wallFill;
        ctx.fillRect(px, py, ts, ts);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
        ctx.fillRect(px, py, ts, 4);
        ctx.strokeStyle = theme.wallStroke;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(px + 0.5, py + 0.5, ts - 1, ts - 1);
      } else {
        // Interior frosted architectural glass partition with brushed frame
        ctx.fillStyle = 'rgba(20, 24, 34, 0.72)';
        ctx.fillRect(px + 10, py, 12, ts);
        ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
        ctx.fillRect(px + 13, py + 1, 6, ts - 2);
        ctx.strokeStyle = theme.wallStroke;
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 10.5, py + 0.5, 11, ts - 1);
      }
    }
  }

  // Wall-mounted skylight frames + clock & sprint calendar on top north wall
  for (const skylightCol of [4, 14, 26]) {
    ctx.fillStyle = nightTintAlpha > 0.5 ? '#0B1324' : '#334155';
    drawRoundedRect(ctx, skylightCol * ts + 4, 8, ts * 2 - 8, 14, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.stroke();
  }
  // Studio analog clock on wall at col 2
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.arc(2 * ts + 16, 16, 8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#94A3B8';
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(2 * ts + 16, 16);
  ctx.lineTo(2 * ts + 16, 11);
  ctx.moveTo(2 * ts + 16, 16);
  ctx.lineTo(2 * ts + 20, 16);
  ctx.stroke();

  // Wall-mounted release calendar at col 7
  ctx.fillStyle = '#18181B';
  drawRoundedRect(ctx, 7 * ts + 6, 7, 20, 18, 2);
  ctx.fill();
  ctx.fillStyle = theme.accentDanger;
  ctx.fillRect(7 * ts + 6, 7, 20, 5);
  ctx.fillStyle = '#E4E4E7';
  ctx.font = '700 8px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('26', 7 * ts + 16, 21);
  ctx.textAlign = 'left';

  // Doorway architectural sill plates at internal portal gaps (col 9 & col 21, rows 5-6)
  for (const portalCol of [9, 21]) {
    ctx.fillStyle = 'rgba(255,255,255,0.06)';
    ctx.fillRect(portalCol * ts + 12, 5 * ts + 2, 8, ts * 2 - 4);
  }

  // 3. Chai Lounge Textured Area Rug (7x4 at cols 2..8, rows 13..16)
  ctx.save();
  ctx.fillStyle = theme.rugFill;
  drawRoundedRect(ctx, 2 * ts + 4, 13 * ts + 4, 7 * ts - 8, 4 * ts - 8, 8);
  ctx.fill();
  ctx.strokeStyle = theme.rugBorder;
  ctx.lineWidth = 1.4;
  ctx.stroke();
  // Inner architectural stitch rectangle
  ctx.strokeStyle = 'rgba(255,255,255,0.06)';
  ctx.lineWidth = 1;
  drawRoundedRect(ctx, 2 * ts + 12, 13 * ts + 12, 7 * ts - 24, 4 * ts - 24, 4);
  ctx.stroke();
  ctx.restore();

  // 4. Unified Multi-Tile Furnishings & Ergonomic Chairs
  const baseGlow = 0.45 + nightTintAlpha * 0.4;

  // 4A. Executive Command Desk (cols 3..5, rows 2..3) + seat at (4,4) & (6,3)
  drawChair(ctx, 4 * ts + 16, 4 * ts + 16, theme);
  drawChair(ctx, 6 * ts + 16, 3 * ts + 16, theme);
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  drawRoundedRect(ctx, 3 * ts + 4, 2 * ts + 8, 3 * ts - 8, 2 * ts - 10, 8);
  ctx.fill();
  ctx.fillStyle = '#202431';
  drawRoundedRect(ctx, 3 * ts + 3, 2 * ts + 5, 3 * ts - 6, 2 * ts - 12, 7);
  ctx.fill();
  ctx.strokeStyle = theme.deskTrim;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  // Desk mat & ultrawide curved monitor
  ctx.fillStyle = '#11141C';
  drawRoundedRect(ctx, 3 * ts + 20, 2 * ts + 28, 3 * ts - 40, 18, 3);
  ctx.fill();
  ctx.fillStyle = '#090C12';
  drawRoundedRect(ctx, 3 * ts + 24, 2 * ts + 10, 3 * ts - 48, 12, 3);
  ctx.fill();
  ctx.fillStyle = theme.accentPrimary;
  ctx.globalAlpha = baseGlow;
  ctx.fillRect(3 * ts + 28, 2 * ts + 13, 3 * ts - 56, 3);
  ctx.restore();

  // Command Huddle Table (cols 2..4, row 6)
  ctx.save();
  ctx.fillStyle = theme.deskBody;
  drawRoundedRect(ctx, 2 * ts + 3, 6 * ts + 5, 3 * ts - 6, ts - 10, 8);
  ctx.fill();
  ctx.strokeStyle = theme.deskTrim;
  ctx.stroke();
  // Architectural blueprint pad on table
  ctx.fillStyle = '#1E3A8A';
  ctx.fillRect(3 * ts + 2, 6 * ts + 9, 26, 14);
  ctx.strokeStyle = 'rgba(147,197,253,0.45)';
  ctx.strokeRect(3 * ts + 2, 6 * ts + 9, 26, 14);
  ctx.restore();

  // 4B. Engineering Pods (6 unified 2x1 dual workstations + ergonomic chairs below on seat tiles)
  const podCoords = [
    { col: 12, row: 3 },
    { col: 17, row: 3 },
    { col: 12, row: 7 },
    { col: 17, row: 7 },
    { col: 12, row: 11 },
    { col: 17, row: 11 },
  ];
  for (const pod of podCoords) {
    drawChair(ctx, pod.col * ts + 16, (pod.row + 1) * ts + 16, theme);
    const x = pod.col * ts + 2;
    const y = pod.row * ts + 3;
    const w = 2 * ts - 4;
    const h = ts - 6;

    ctx.fillStyle = 'rgba(0,0,0,0.38)';
    drawRoundedRect(ctx, x + 2, y + 4, w, h, 5);
    ctx.fill();

    ctx.fillStyle = theme.deskBody;
    drawRoundedRect(ctx, x, y, w, h, 5);
    ctx.fill();
    ctx.strokeStyle = theme.deskTrim;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Desk mat & compact mechanical keyboard
    ctx.fillStyle = '#12141B';
    ctx.fillRect(x + 12, y + 16, w - 24, 6);
    ctx.fillStyle = '#272A36';
    ctx.fillRect(x + 18, y + 17, w - 36, 4);

    drawMonitorPair(ctx, x, y, w, theme, baseGlow);
  }

  // 4C. QA Test Lab — Unified 4-Tile OTLP/CI Server Rack (24..27, row 2) + 2 Test Benches
  ctx.save();
  ctx.fillStyle = '#12151E';
  drawRoundedRect(ctx, 24 * ts + 2, 2 * ts + 3, 4 * ts - 4, ts - 6, 4);
  ctx.fill();
  ctx.strokeStyle = theme.wallStroke;
  ctx.stroke();
  for (let unit = 0; unit < 4; unit += 1) {
    const ux = (24 + unit) * ts + 6;
    ctx.fillStyle = '#0B0D14';
    ctx.fillRect(ux, 2 * ts + 7, ts - 12, ts - 14);
    ctx.fillStyle = theme.accentSuccess;
    ctx.fillRect(ux + 3, 2 * ts + 10, 4, 2.5);
    ctx.fillStyle = unit % 2 === 0 ? theme.accentPrimary : theme.accentWarning;
    ctx.fillRect(ux + 9, 2 * ts + 10, 4, 2.5);
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(ux + 3, 2 * ts + 15, ts - 18, 2);
    ctx.fillRect(ux + 3, 2 * ts + 19, ts - 22, 2);
  }
  ctx.restore();

  for (const benchCol of [24, 28]) {
    drawChair(ctx, benchCol * ts + 16, 6 * ts + 16, theme);
    const x = benchCol * ts + 2;
    const y = 5 * ts + 4;
    const w = 2 * ts - 4;
    const h = ts - 8;
    ctx.fillStyle = theme.deskBody;
    drawRoundedRect(ctx, x, y, w, h, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.35)';
    ctx.stroke();
    drawMonitorPair(ctx, x, y - 1, w, theme, baseGlow);
  }

  // 4D. Security & Review Console (cols 23..25 rows 13..14 + cols 27..28 row 13)
  drawChair(ctx, 24 * ts + 16, 15 * ts + 16, theme);
  drawChair(ctx, 27 * ts + 16, 14 * ts + 16, theme);
  ctx.save();
  ctx.fillStyle = '#151822';
  drawRoundedRect(ctx, 23 * ts + 3, 13 * ts + 4, 3 * ts - 6, 2 * ts - 8, 7);
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.4)';
  ctx.stroke();
  // Triple SOC display array
  for (let m = 0; m < 3; m += 1) {
    ctx.fillStyle = '#090C12';
    ctx.fillRect(23 * ts + 10 + m * 26, 13 * ts + 12, 22, 11);
    ctx.fillStyle = m === 1 ? theme.accentWarning : theme.accentPrimary;
    ctx.globalAlpha = baseGlow;
    ctx.fillRect(23 * ts + 12 + m * 26, 13 * ts + 15, 18, 4);
  }
  ctx.globalAlpha = 1;

  ctx.fillStyle = '#151822';
  drawRoundedRect(ctx, 27 * ts + 2, 13 * ts + 4, 2 * ts - 4, ts - 8, 5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.32)';
  ctx.stroke();
  drawMonitorPair(ctx, 27 * ts + 2, 13 * ts + 3, 2 * ts - 4, theme, baseGlow);
  ctx.restore();

  // 4E. Artisanal Chai & Espresso Counter (cols 2..4, row 12)
  ctx.save();
  ctx.fillStyle = '#241B15';
  drawRoundedRect(ctx, 2 * ts + 2, 12 * ts + 4, 3 * ts - 4, ts - 8, 5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(217, 119, 6, 0.35)';
  ctx.stroke();
  // Brushed brass chai kettle + porcelain cup tray
  ctx.fillStyle = '#D97706';
  ctx.beginPath();
  ctx.arc(2 * ts + 20, 12 * ts + 16, 6.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#F59E0B';
  ctx.beginPath();
  ctx.arc(2 * ts + 20, 12 * ts + 15, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#18181B';
  ctx.fillRect(3 * ts + 12, 12 * ts + 9, 28, 14);
  ctx.fillStyle = '#E4E4E7';
  ctx.beginPath();
  ctx.arc(4 * ts + 10, 12 * ts + 14, 3, 0, Math.PI * 2);
  ctx.arc(4 * ts + 20, 12 * ts + 18, 3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Lounge Sectional Sofa (cols 3..6, row 16) + Arcade/Synth Terminal (col 8, rows 13..14)
  ctx.save();
  ctx.fillStyle = '#1E222E';
  drawRoundedRect(ctx, 3 * ts + 2, 16 * ts + 4, 4 * ts - 4, ts - 6, 6);
  ctx.fill();
  ctx.strokeStyle = theme.deskTrim;
  ctx.stroke();
  for (let c = 0; c < 4; c += 1) {
    ctx.fillStyle = '#262B3A';
    drawRoundedRect(ctx, (3 + c) * ts + 4, 16 * ts + 7, ts - 8, ts - 14, 4);
    ctx.fill();
  }

  ctx.fillStyle = '#151621';
  drawRoundedRect(ctx, 8 * ts + 4, 13 * ts + 4, ts - 8, 2 * ts - 8, 5);
  ctx.fill();
  ctx.strokeStyle = theme.accentPrimary;
  ctx.stroke();
  ctx.fillStyle = '#090D16';
  ctx.fillRect(8 * ts + 8, 13 * ts + 10, ts - 16, 18);
  ctx.fillStyle = theme.accentSuccess;
  ctx.fillRect(8 * ts + 10, 13 * ts + 13, ts - 20, 4);
  ctx.fillStyle = theme.accentPrimary;
  ctx.fillRect(8 * ts + 10, 13 * ts + 20, ts - 24, 3);
  ctx.restore();

  // Corner botanical planters tucked safely in perimeter corner wall edges
  drawBotanicalPlanter(ctx, 1 * ts + 16, 1 * ts + 16, theme);
  drawBotanicalPlanter(ctx, 8 * ts + 16, 1 * ts + 16, theme);
  drawBotanicalPlanter(ctx, 20 * ts + 16, 1 * ts + 16, theme);
  drawBotanicalPlanter(ctx, 30 * ts + 16, 1 * ts + 16, theme);
  drawBotanicalPlanter(ctx, 30 * ts + 16, 18 * ts + 16, theme);

  // 5. Crisp Glass Placard Zone Headers
  const zoneNumbers = ['01', '02', '03', '04', '05'];
  ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  for (let i = 0; i < map.zones.length; i += 1) {
    const zone = map.zones[i]!;
    const label = `${zoneNumbers[i] ?? '00'} · ${zone.label.toUpperCase()}`;
    const tw = ctx.measureText(label).width + 12;
    const zx = zone.bounds.x * ts + 8;
    const zy = zone.bounds.y * ts + 5;
    ctx.fillStyle = 'rgba(10, 11, 16, 0.84)';
    drawRoundedRect(ctx, zx, zy, tw, 15, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.fillStyle = theme.labelText;
    ctx.fillText(label, zx + 6, zy + 10.5);
  }

  ctx.restore();
  return canvas;
}

/**
 * Renders live monitor glow pulse + scrolling dual-screen IDE syntax lines on occupied workstations.
 */
export function drawActiveDeskMonitorGlow(
  ctx: CanvasRenderingContext2D,
  seatTileX: number,
  seatTileY: number,
  tileSize: number,
  animPhase: number,
  theme: StudioThemePalette,
  lifecycleState: AgentLifecycleState = 'working',
): void {
  const deskRow = seatTileY - 1;
  if (deskRow < 1) return;
  const px = seatTileX * tileSize;
  const py = deskRow * tileSize;
  const pulse = 0.52 + Math.sin(animPhase * 4) * 0.18;
  const isWaiting = lifecycleState === 'waiting_approval' || lifecycleState === 'blocked';
  const beamColor = isWaiting ? theme.accentWarning : theme.monitorActive;

  ctx.save();
  ctx.globalAlpha = pulse;
  const grad = ctx.createRadialGradient(px + 16, py + 14, 2, px + 16, py + 14, 24);
  grad.addColorStop(0, beamColor);
  grad.addColorStop(1, 'rgba(16, 185, 129, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(px - 8, py - 4, 48, 34);

  // Scrolling live syntax bars across left & right monitors on 2-tile desk
  const scrollOffset = Math.floor(animPhase * 8) % 3;
  const panelW = Math.floor((2 * tileSize - 14) / 2);
  for (let m = 0; m < 2; m += 1) {
    const mx = px + 6 + m * (panelW + 4);
    const my = py + 8;
    for (let lineIdx = 0; lineIdx < 3; lineIdx += 1) {
      const segLen = 5 + ((lineIdx + scrollOffset + m) % 3) * 4;
      ctx.fillStyle =
        isWaiting
          ? theme.accentWarning
          : m === 0 && lineIdx === 1
            ? '#38BDF8'
            : theme.monitorActive;
      ctx.globalAlpha = 0.72;
      ctx.fillRect(mx + 2, my + lineIdx * 2, Math.min(panelW - 4, segLen), 1.2);
    }
  }
  ctx.restore();
}

/**
 * Renders animated studio details at 30 FPS: wall Sprint Kanban board, blinking QA racks,
 * Security SOC waveform, chai kettle steam, desk mugs, and arcade equalizer display.
 */
export function drawLiveStudioEnvironment(
  ctx: CanvasRenderingContext2D,
  simClockSec: number,
  tileSize: number,
  theme: StudioThemePalette,
  tasks: readonly BoardTask[],
  deskMugCoords: ReadonlyArray<{ x: number; y: number }>,
): void {
  const ts = tileSize;
  ctx.save();

  // 1. North-Wall Live Sprint Kanban Whiteboard over Engineering Corridor (cols 12..19, top wall)
  const wbX = 12 * ts;
  const wbY = 3;
  const wbW = 8 * ts;
  const wbH = 26;
  ctx.fillStyle = '#0E1118';
  drawRoundedRect(ctx, wbX, wbY, wbW, wbH, 4);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 0.9;
  ctx.stroke();

  const laneSpecs = [
    { label: 'TODO', cols: ['backlog', 'todo'] as const, color: '#71717A' },
    { label: 'LIVE', cols: ['in_progress'] as const, color: theme.accentPrimary },
    { label: 'REV', cols: ['review', 'blocked'] as const, color: theme.accentWarning },
    { label: 'DONE', cols: ['done'] as const, color: theme.accentSuccess },
  ];
  const laneW = Math.floor((wbW - 14) / laneSpecs.length);
  for (let i = 0; i < laneSpecs.length; i += 1) {
    const lane = laneSpecs[i]!;
    const lx = wbX + 5 + i * (laneW + 1.5);
    const count = tasks.filter((t) => (lane.cols as readonly string[]).includes(t.column)).length;
    ctx.fillStyle = '#161923';
    drawRoundedRect(ctx, lx, wbY + 3, laneW - 2, wbH - 6, 2);
    ctx.fill();
    ctx.fillStyle = lane.color;
    ctx.fillRect(lx + 2, wbY + 4.5, laneW - 6, 1.8);

    const cardPips = Math.min(5, count);
    for (let c = 0; c < cardPips; c += 1) {
      ctx.fillStyle = lane.color;
      ctx.globalAlpha = 0.82;
      ctx.fillRect(lx + 3 + (c % 3) * 14, wbY + 9 + Math.floor(c / 3) * 5, 11, 3.5);
    }
    ctx.globalAlpha = 1;
    ctx.font = '700 6.5px ui-monospace, monospace';
    ctx.fillStyle = '#D4D4D8';
    ctx.fillText(`${lane.label}:${count}`, lx + 3, wbY + wbH - 5);
  }

  // 2. Blinking QA Server Rack LEDs (row 2, cols 24..27)
  for (let unit = 0; unit < 4; unit += 1) {
    const ux = (24 + unit) * ts + 6;
    const phase = Math.floor(simClockSec * 3.5 + unit * 1.7) % 3;
    ctx.fillStyle = phase === 0 ? theme.accentSuccess : phase === 1 ? '#38BDF8' : theme.accentWarning;
    ctx.globalAlpha = 0.85;
    ctx.fillRect(ux + 15, 2 * ts + 10, 3, 2.5);
  }
  ctx.globalAlpha = 1;

  // 3. Security & Review SOC Oscilloscope Bar Matrix (row 13, cols 23..25)
  for (let bar = 0; bar < 9; bar += 1) {
    const bx = 23 * ts + 12 + bar * 7.5;
    const h = 2 + Math.abs(Math.sin(simClockSec * 2.8 + bar * 0.9)) * 6;
    ctx.fillStyle = bar % 3 === 1 ? theme.accentWarning : theme.accentSuccess;
    ctx.globalAlpha = 0.72;
    ctx.fillRect(bx, 13 * ts + 22 - h, 4, h);
  }
  ctx.globalAlpha = 1;

  // 4. Arcade Cabinet Animated Retro Graph (col 8, row 13)
  for (let b = 0; b < 4; b += 1) {
    const bh = 2 + Math.abs(Math.sin(simClockSec * 4.1 + b * 1.3)) * 5;
    ctx.fillStyle = b % 2 === 0 ? '#38BDF8' : '#10B981';
    ctx.fillRect(8 * ts + 10 + b * 3.2, 13 * ts + 26 - bh, 2.2, bh);
  }

  // 5. Gentle Steam Wisps Rising Above Brass Chai Kettle (col 2, row 12)
  for (let s = 0; s < 3; s += 1) {
    const cycle = (simClockSec * 0.7 + s * 0.33) % 1;
    const sx = 2 * ts + 20 + Math.sin(simClockSec * 2 + s * 2.1) * 2.5;
    const sy = 12 * ts + 11 - cycle * 11;
    ctx.fillStyle = `rgba(244, 244, 245, ${(1 - cycle) * 0.36})`;
    ctx.beginPath();
    ctx.arc(sx, sy, 1.4 + cycle * 1.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // 6. Ceramic Chai Mugs Parked at Owner Desks
  for (const deskPos of deskMugCoords) {
    ctx.fillStyle = '#D97706';
    drawRoundedRect(ctx, deskPos.x + 11, deskPos.y - 10, 4.5, 5, 1);
    ctx.fill();
    ctx.fillStyle = '#FDE68A';
    ctx.fillRect(deskPos.x + 12, deskPos.y - 9.5, 2.5, 1.5);
  }

  ctx.restore();
}

/** Procedurally renders a crisp 2x vector engineer avatar at world coords `(cx, cy)` without external sprite sheets. */
export function drawProceduralAvatar(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  avatar: AgentAvatarConfig,
  displayName: string,
  opts: {
    facing: AvatarFacing;
    pose: AvatarPose;
    animPhase: number;
    selected: boolean;
    hovered?: boolean;
    breakerTier: GuardTier;
    lifecycleState?: AgentLifecycleState;
    hasChaiMug?: boolean;
    cheerRemainingSec?: number;
    quipText?: string | null;
    eventBubbleText?: string | null;
    toolBadge: ToolBadgeKind | null;
    activeToolLabel?: string | null;
    theme: StudioThemePalette;
  },
): void {
  const cheerBounce = opts.cheerRemainingSec && opts.cheerRemainingSec > 0 ? Math.abs(Math.sin(opts.animPhase * 10)) * 3.5 : 0;
  const bobOffset = (opts.pose === 'walk' ? Math.sin(opts.animPhase * 12) * 1.8 : 0) - cheerBounce;
  const typingPulse = opts.pose === 'type' ? Math.sin(opts.animPhase * 14) * 1.2 : 0;
  const y = cy + bobOffset;

  ctx.save();

  // Floor status halo under working / waiting / selected agents
  const isWorking = opts.lifecycleState === 'working' || opts.lifecycleState === 'spawning' || opts.lifecycleState === 'compacting';
  if (opts.selected || opts.hovered) {
    ctx.strokeStyle = opts.selected ? '#FFFFFF' : 'rgba(255,255,255,0.45)';
    ctx.lineWidth = opts.selected ? 1.8 : 1.1;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 10, 13.5, 6.5, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (isWorking) {
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.55)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 10, 12, 5.5, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (opts.breakerTier !== 'healthy') {
    ctx.strokeStyle = opts.breakerTier === 'stopped' ? opts.theme.accentDanger : opts.theme.accentWarning;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 10, 12.5, 5.8, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Ambient drop shadow
  ctx.fillStyle = 'rgba(0, 0, 0, 0.5)';
  ctx.beginPath();
  ctx.ellipse(cx, cy + 11, 9.5, 4.2, 0, 0, Math.PI * 2);
  ctx.fill();

  // Seated typing lean + shoe stride dots while walking
  const typeLeanY = opts.pose === 'type' ? -1.1 : 0;
  const walkY = y + typeLeanY;
  if (opts.pose === 'walk') {
    const stride = Math.sin(opts.animPhase * 12) * 3.2;
    ctx.fillStyle = '#09090B';
    ctx.beginPath();
    ctx.arc(cx - 3.5, y + 11 + stride * 0.4, 1.8, 0, Math.PI * 2);
    ctx.arc(cx + 3.5, y + 11 - stride * 0.4, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  // Shoulders / outfit silhouette with clean dark stroke
  ctx.fillStyle = avatar.accentColor;
  drawRoundedRect(ctx, cx - 8.5, walkY + 0.5, 17, 10.5, 4.5);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.5)';
  ctx.lineWidth = 0.8;
  ctx.stroke();

  if (avatar.outfitStyle === 'blazer' || avatar.outfitStyle === 'turtleneck') {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.fillRect(cx - 2.8, walkY + 1, 5.6, 4.2);
  }

  // Animated typing hands
  if (opts.pose === 'type') {
    ctx.fillStyle = avatar.skinTone;
    ctx.beginPath();
    ctx.arc(cx - 6, walkY + 5 + typingPulse, 2.1, 0, Math.PI * 2);
    ctx.arc(cx + 6, walkY + 5 - typingPulse, 2.1, 0, Math.PI * 2);
    ctx.fill();
  }

  // Head
  ctx.fillStyle = avatar.skinTone;
  ctx.beginPath();
  ctx.arc(cx, walkY - 5, 6.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.45)';
  ctx.lineWidth = 0.7;
  ctx.stroke();

  // Hair styles
  ctx.fillStyle = avatar.hairColor;
  ctx.beginPath();
  ctx.arc(cx, walkY - 6.6, 7.0, Math.PI, Math.PI * 2);
  ctx.fill();
  if (avatar.hairStyle === 'bun') {
    ctx.beginPath();
    ctx.arc(cx, walkY - 13, 3.1, 0, Math.PI * 2);
    ctx.fill();
  } else if (avatar.hairStyle === 'bob') {
    ctx.fillRect(cx - 6.8, walkY - 7, 2.2, 6.4);
    ctx.fillRect(cx + 4.6, walkY - 7, 2.2, 6.4);
  } else if (avatar.hairStyle === 'curly') {
    ctx.beginPath();
    ctx.arc(cx - 5, walkY - 9, 2.5, 0, Math.PI * 2);
    ctx.arc(cx + 5, walkY - 9, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Natural blinking eyes oriented by facing
  if (opts.facing !== 'N') {
    const eyeDx = opts.facing === 'E' ? 1.5 : opts.facing === 'W' ? -1.5 : 0;
    const isBlink = Math.sin(opts.animPhase * 1.9 + cx * 0.05) > 0.965;
    ctx.fillStyle = '#0A0A0A';
    if (isBlink) {
      ctx.fillRect(cx - 2.6 + eyeDx, walkY - 4.3, 1.6, 0.7);
      ctx.fillRect(cx + 1.1 + eyeDx, walkY - 4.3, 1.6, 0.7);
    } else {
      ctx.fillRect(cx - 2.6 + eyeDx, walkY - 5, 1.5, 1.8);
      ctx.fillRect(cx + 1.1 + eyeDx, walkY - 5, 1.5, 1.8);
    }

    if (avatar.accessory === 'glasses') {
      ctx.strokeStyle = '#E4E4E7';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(cx - 4.2 + eyeDx, walkY - 6.3, 3.6, 3.1);
      ctx.strokeRect(cx + 0.6 + eyeDx, walkY - 6.3, 3.6, 3.1);
    }
  }

  if (avatar.accessory === 'headset') {
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, walkY - 5.5, 7.5, Math.PI, 0);
    ctx.stroke();
  } else if ((avatar.accessory === 'chai_mug' || opts.hasChaiMug) && opts.pose !== 'type') {
    ctx.fillStyle = '#D97706';
    drawRoundedRect(ctx, cx + 6, walkY + 3.5, 4, 4.5, 1);
    ctx.fill();
  }

  // Crisp glass nameplate pill below avatar with status indicator dot
  const firstName = displayName.split(' ')[0] ?? displayName;
  ctx.font = '600 9px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  const textW = ctx.measureText(firstName).width;
  const pillW = textW + 16;
  ctx.fillStyle = opts.selected ? 'rgba(244, 244, 245, 0.96)' : 'rgba(10, 11, 15, 0.88)';
  drawRoundedRect(ctx, cx - pillW / 2, y + 13, pillW, 13.5, 4);
  ctx.fill();
  ctx.strokeStyle = opts.selected ? '#FFFFFF' : 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // Status dot inside nameplate
  const dotColor = isWorking
    ? opts.theme.accentSuccess
    : opts.lifecycleState === 'waiting_approval'
      ? opts.theme.accentWarning
      : opts.lifecycleState === 'error'
        ? opts.theme.accentDanger
        : '#71717A';
  ctx.fillStyle = dotColor;
  ctx.beginPath();
  ctx.arc(cx - pillW / 2 + 6, y + 19.8, 2.1, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = opts.selected ? '#09090B' : '#F4F4F5';
  ctx.fillText(firstName, cx + 3, y + 22.5);

  // Floating HUD capsule above avatar (live tool label, compact, wait gate, event speech, or ambient quip)
  const pillLabel =
    opts.lifecycleState === 'compacting'
      ? 'COMPACTING'
      : opts.activeToolLabel
        ? opts.activeToolLabel
        : opts.toolBadge
          ? opts.toolBadge.toUpperCase()
          : opts.eventBubbleText ?? opts.quipText ?? null;

  if (pillLabel) {
    const borderCol =
      opts.lifecycleState === 'compacting'
        ? '#38BDF8'
        : opts.toolBadge === 'shield' || opts.lifecycleState === 'waiting_approval'
          ? opts.theme.accentWarning
          : opts.toolBadge === 'mail' || opts.eventBubbleText
            ? opts.theme.accentPrimary
            : opts.toolBadge === 'terminal'
              ? '#38BDF8'
              : opts.toolBadge === 'edit'
                ? '#A855F7'
                : opts.toolBadge
                  ? opts.theme.accentSuccess
                  : 'rgba(255, 255, 255, 0.22)';

    ctx.font = '600 8px ui-monospace, monospace';
    const pw = Math.min(138, ctx.measureText(pillLabel).width + 14);
    ctx.fillStyle = 'rgba(13, 14, 19, 0.95)';
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, cx - pw / 2, walkY - 29, pw, 13.5, 6);
    ctx.fill();
    ctx.stroke();

    // Minimal pointer notch tying capsule cleanly to avatar
    ctx.fillStyle = 'rgba(13, 14, 19, 0.95)';
    ctx.beginPath();
    ctx.moveTo(cx - 2.5, walkY - 15.8);
    ctx.lineTo(cx, walkY - 12.8);
    ctx.lineTo(cx + 2.5, walkY - 15.8);
    ctx.fill();

    ctx.fillStyle = opts.toolBadge || opts.lifecycleState === 'compacting' || opts.eventBubbleText ? '#F4F4F5' : '#D4D4D8';
    ctx.fillText(pillLabel, cx, walkY - 19.5);
  }

  ctx.restore();
}

/** Renders a dashed curved trajectory connecting sender and recipient desks during mail flight. */
export function drawCourierTrajectory(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.34;
  ctx.lineWidth = 1.1;
  ctx.setLineDash([4, 4]);
  const midX = (fromX + toX) / 2;
  const midY = Math.min(fromY, toY) - 42;
  ctx.beginPath();
  ctx.moveTo(fromX, fromY - 16);
  ctx.quadraticCurveTo(midX, midY, toX, toY - 16);
  ctx.stroke();
  ctx.restore();
}

/** Renders subtle arrival ripple burst at envelope touchdown. */
export function drawEnvelopeArrivalBurst(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  progress: number,
): void {
  const p = Math.max(0, Math.min(1, progress));
  ctx.save();
  ctx.globalAlpha = 1 - p;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.arc(x, y, 4 + p * 14, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/** Renders a flying parabolic task-folder envelope along an arc with optional task tag. */
export function drawFlyingTaskFolder(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  alpha: number,
  label?: string,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  drawRoundedRect(ctx, x - 7, y - 5, 14, 10, 2);
  ctx.fill();
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(x - 7, y - 3);
  ctx.lineTo(x, y + 1);
  ctx.lineTo(x + 7, y - 3);
  ctx.stroke();

  if (label) {
    ctx.font = '600 7.5px ui-monospace, monospace';
    const tw = ctx.measureText(label).width + 8;
    ctx.fillStyle = 'rgba(9, 10, 14, 0.9)';
    drawRoundedRect(ctx, x - tw / 2, y - 18, tw, 11, 3);
    ctx.fill();
    ctx.fillStyle = '#F4F4F5';
    ctx.textAlign = 'center';
    ctx.fillText(label, x, y - 10);
  }
  ctx.restore();
}
