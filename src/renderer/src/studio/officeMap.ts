/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import type { SpeechAct } from '@shared/busTypes';
import type { OfficeZoneId } from '@shared/roles';

export const OFFICE_GRID_COLS = 32;
export const OFFICE_GRID_ROWS = 20;
export const OFFICE_TILE_SIZE = 32;

export type AvatarFacing = 'N' | 'S' | 'E' | 'W';
export type AvatarPose = 'idle' | 'walk' | 'type' | 'blocked';
export type ToolBadgeKind = 'file' | 'edit' | 'terminal' | 'search' | 'mail' | 'shield';

export function speechActColor(act: SpeechAct): string {
  switch (act) {
    case 'assign':
    case 'handoff':
      return '#3B82F6';
    case 'question':
      return '#F59E0B';
    case 'approve':
      return '#10B981';
    case 'reject':
      return '#EF4444';
    case 'review_request':
      return '#8B5CF6';
    case 'status':
      return '#06B6D4';
  }
}

export function mapToolNameToBadgeKind(toolName: string): ToolBadgeKind {
  if (/write|read|list/.test(toolName)) return 'file';
  if (/edit/.test(toolName)) return 'edit';
  if (/shell|bash|pty/.test(toolName)) return 'terminal';
  if (/search|grep/.test(toolName)) return 'search';
  if (/mail/.test(toolName)) return 'mail';
  return 'shield';
}

export function tileCenterPx(coord: { x: number; y: number }): { x: number; y: number } {
  return {
    x: coord.x * OFFICE_TILE_SIZE + OFFICE_TILE_SIZE / 2,
    y: coord.y * OFFICE_TILE_SIZE + OFFICE_TILE_SIZE / 2,
  };
}

export type TileKind =
  | 'floor'
  | 'rug'
  | 'wall'
  | 'desk_exec'
  | 'desk_pod'
  | 'qa_rack'
  | 'qa_bench'
  | 'security_console'
  | 'chai_counter'
  | 'lounge_sofa'
  | 'arcade'
  | 'huddle_table';

export interface GridCoord {
  x: number;
  y: number;
}

export interface ZoneDefinition {
  id: OfficeZoneId;
  label: string;
  bounds: { x: number; y: number; w: number; h: number };
  seats: GridCoord[];
  waitSpots: GridCoord[];
}

export interface OfficeMapData {
  readonly cols: number;
  readonly rows: number;
  readonly tileSize: number;
  readonly tiles: TileKind[]; // row-major: y * cols + x
  readonly baseWeights: Float64Array; // Infinity = blocked, 1.0 = floor, 1.5 = rug
  readonly zones: readonly ZoneDefinition[];
}

function setTile(
  tiles: TileKind[],
  weights: Float64Array,
  x: number,
  y: number,
  kind: TileKind,
): void {
  if (x < 0 || x >= OFFICE_GRID_COLS || y < 0 || y >= OFFICE_GRID_ROWS) {
    return;
  }
  const idx = y * OFFICE_GRID_COLS + x;
  tiles[idx] = kind;
  if (kind === 'floor') {
    weights[idx] = 1.0;
  } else if (kind === 'rug') {
    weights[idx] = 1.5;
  } else {
    weights[idx] = Number.POSITIVE_INFINITY;
  }
}

function fillRect(
  tiles: TileKind[],
  weights: Float64Array,
  x: number,
  y: number,
  w: number,
  h: number,
  kind: TileKind,
): void {
  for (let row = y; row < y + h; row += 1) {
    for (let col = x; col < x + w; col += 1) {
      setTile(tiles, weights, col, row, kind);
    }
  }
}

/**
 * Generates the fixed `32 x 20` 5-zone Bhaaratxa Workforce floor grid:
 * - Command Suite (top-left)
 * - Engineering Pods (center 2x3 workstations)
 * - QA Test Lab (top-right)
 * - Security & Review Desk (bottom-right)
 * - Chai & Arcade Break Lounge (bottom-left)
 */
export function createBhaaratxaOfficeMap(): OfficeMapData {
  const size = OFFICE_GRID_COLS * OFFICE_GRID_ROWS;
  const tiles = new Array<TileKind>(size).fill('floor');
  const weights = new Float64Array(size).fill(1.0);

  // Outer perimeter walls
  fillRect(tiles, weights, 0, 0, OFFICE_GRID_COLS, 1, 'wall');
  fillRect(tiles, weights, 0, OFFICE_GRID_ROWS - 1, OFFICE_GRID_COLS, 1, 'wall');
  fillRect(tiles, weights, 0, 0, 1, OFFICE_GRID_ROWS, 'wall');
  fillRect(tiles, weights, OFFICE_GRID_COLS - 1, 0, 1, OFFICE_GRID_ROWS, 'wall');

  // Subtle internal glass partition pillars with generous doorways
  fillRect(tiles, weights, 9, 1, 1, 4, 'wall');
  fillRect(tiles, weights, 9, 7, 1, 2, 'wall');
  fillRect(tiles, weights, 21, 1, 1, 4, 'wall');
  fillRect(tiles, weights, 21, 7, 1, 2, 'wall');

  // 1. Command Suite (Top-Left: cols 1..8, rows 1..8)
  fillRect(tiles, weights, 3, 2, 3, 2, 'desk_exec'); // Orchestrator executive desk
  fillRect(tiles, weights, 2, 6, 3, 1, 'huddle_table');

  // 2. Engineering Pods (Center: cols 10..20, rows 1..12) — 2x3 dual-monitor desks
  fillRect(tiles, weights, 12, 3, 2, 1, 'desk_pod');
  fillRect(tiles, weights, 17, 3, 2, 1, 'desk_pod');
  fillRect(tiles, weights, 12, 7, 2, 1, 'desk_pod');
  fillRect(tiles, weights, 17, 7, 2, 1, 'desk_pod');
  fillRect(tiles, weights, 12, 11, 2, 1, 'desk_pod');
  fillRect(tiles, weights, 17, 11, 2, 1, 'desk_pod');

  // 3. QA Test Lab (Top-Right: cols 22..30, rows 1..9)
  fillRect(tiles, weights, 24, 2, 4, 1, 'qa_rack');
  fillRect(tiles, weights, 24, 5, 2, 1, 'qa_bench');
  fillRect(tiles, weights, 28, 5, 2, 1, 'qa_bench');

  // 4. Security & Review Desk (Bottom-Right: cols 21..30, rows 11..18)
  fillRect(tiles, weights, 23, 13, 3, 2, 'security_console');
  fillRect(tiles, weights, 27, 13, 2, 1, 'security_console');

  // 5. Chai & Arcade Break Lounge (Bottom-Left: cols 1..10, rows 11..18)
  fillRect(tiles, weights, 2, 13, 7, 4, 'rug'); // Weighted decorative rug (1.5)
  fillRect(tiles, weights, 2, 12, 3, 1, 'chai_counter');
  fillRect(tiles, weights, 3, 16, 4, 1, 'lounge_sofa');
  fillRect(tiles, weights, 8, 13, 1, 2, 'arcade');

  const zones: ZoneDefinition[] = [
    {
      id: 'command_suite',
      label: 'Command Suite',
      bounds: { x: 1, y: 1, w: 8, h: 8 },
      seats: [
        { x: 4, y: 4 },
        { x: 6, y: 3 },
      ],
      waitSpots: [
        { x: 3, y: 7 },
        { x: 7, y: 6 },
      ],
    },
    {
      id: 'engineering_pods',
      label: 'Engineering Pods',
      bounds: { x: 10, y: 1, w: 11, h: 13 },
      seats: [
        { x: 12, y: 4 },
        { x: 17, y: 4 },
        { x: 12, y: 8 },
        { x: 17, y: 8 },
        { x: 12, y: 12 },
        { x: 17, y: 12 },
      ],
      waitSpots: [
        { x: 15, y: 5 },
        { x: 15, y: 9 },
        { x: 15, y: 14 },
      ],
    },
    {
      id: 'qa_test_lab',
      label: 'QA Test Lab',
      bounds: { x: 22, y: 1, w: 9, h: 9 },
      seats: [
        { x: 24, y: 6 },
        { x: 28, y: 6 },
      ],
      waitSpots: [
        { x: 26, y: 7 },
        { x: 23, y: 8 },
      ],
    },
    {
      id: 'security_review_desk',
      label: 'Security & Review',
      bounds: { x: 21, y: 11, w: 10, h: 8 },
      seats: [
        { x: 24, y: 15 },
        { x: 27, y: 14 },
      ],
      waitSpots: [
        { x: 22, y: 16 },
        { x: 21, y: 14 },
      ],
    },
    {
      id: 'chai_arcade_lounge',
      label: 'Chai & Arcade Lounge',
      bounds: { x: 1, y: 11, w: 10, h: 8 },
      seats: [
        { x: 4, y: 15 },
        { x: 5, y: 15 },
        { x: 7, y: 14 },
        { x: 3, y: 13 },
      ],
      waitSpots: [
        { x: 6, y: 14 },
        { x: 2, y: 15 },
      ],
    },
  ];

  return {
    cols: OFFICE_GRID_COLS,
    rows: OFFICE_GRID_ROWS,
    tileSize: OFFICE_TILE_SIZE,
    tiles,
    baseWeights: weights,
    zones,
  };
}

export function tileCoordKey(c: GridCoord): string {
  return `${c.x},${c.y}`;
}
