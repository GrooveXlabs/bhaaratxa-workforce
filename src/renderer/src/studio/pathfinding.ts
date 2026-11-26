/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { tileCoordKey, type GridCoord, type OfficeMapData } from './officeMap';

/** Generic binary min-heap for deterministic `O(log n)` A* open-set pops. */
export class BinaryMinHeap<T> {
  private readonly items: Array<{ key: number; value: T }> = [];

  get size(): number {
    return this.items.length;
  }

  push(key: number, value: T): void {
    this.items.push({ key, value });
    this.bubbleUp(this.items.length - 1);
  }

  pop(): T | undefined {
    if (this.items.length === 0) {
      return undefined;
    }
    const top = this.items[0]!.value;
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      this.sinkDown(0);
    }
    return top;
  }

  private bubbleUp(idx: number): void {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent]!.key <= this.items[i]!.key) {
        break;
      }
      const tmp = this.items[parent]!;
      this.items[parent] = this.items[i]!;
      this.items[i] = tmp;
      i = parent;
    }
  }

  private sinkDown(idx: number): void {
    let i = idx;
    const len = this.items.length;
    while (true) {
      let smallest = i;
      const left = 2 * i + 1;
      const right = 2 * i + 2;
      if (left < len && this.items[left]!.key < this.items[smallest]!.key) {
        smallest = left;
      }
      if (right < len && this.items[right]!.key < this.items[smallest]!.key) {
        smallest = right;
      }
      if (smallest === i) {
        break;
      }
      const tmp = this.items[i]!;
      this.items[i] = this.items[smallest]!;
      this.items[smallest] = tmp;
      i = smallest;
    }
  }
}

const SQRT2 = Math.SQRT2;
const DIRS: ReadonlyArray<{ dx: number; dy: number; stepLen: number }> = [
  { dx: 1, dy: 0, stepLen: 1 },
  { dx: -1, dy: 0, stepLen: 1 },
  { dx: 0, dy: 1, stepLen: 1 },
  { dx: 0, dy: -1, stepLen: 1 },
  { dx: 1, dy: 1, stepLen: SQRT2 },
  { dx: -1, dy: 1, stepLen: SQRT2 },
  { dx: 1, dy: -1, stepLen: SQRT2 },
  { dx: -1, dy: -1, stepLen: SQRT2 },
];

function octileHeuristic(a: GridCoord, b: GridCoord): number {
  const dx = Math.abs(a.x - b.x);
  const dy = Math.abs(a.y - b.y);
  const minD = Math.min(dx, dy);
  const maxD = Math.max(dx, dy);
  return SQRT2 * minD + (maxD - minD);
}

function getTraversalWeight(
  map: OfficeMapData,
  x: number,
  y: number,
  occupiedTiles?: ReadonlySet<string>,
  startKey?: string,
  goalKey?: string,
): number {
  if (x < 0 || x >= map.cols || y < 0 || y >= map.rows) {
    return Number.POSITIVE_INFINITY;
  }
  const idx = y * map.cols + x;
  const base = map.baseWeights[idx] ?? Number.POSITIVE_INFINITY;
  if (!Number.isFinite(base)) {
    return Number.POSITIVE_INFINITY;
  }
  if (occupiedTiles) {
    const key = `${x},${y}`;
    if (key !== startKey && key !== goalKey && occupiedTiles.has(key)) {
      return Number.POSITIVE_INFINITY;
    }
  }
  return base;
}

/** Removes redundant intermediate waypoints along collinear grid segments. */
export function smoothCollinearWaypoints(path: readonly GridCoord[]): GridCoord[] {
  if (path.length <= 2) {
    return [...path];
  }
  const result: GridCoord[] = [path[0]!];
  for (let i = 1; i < path.length - 1; i += 1) {
    const prev = result[result.length - 1]!;
    const cur = path[i]!;
    const next = path[i + 1]!;
    const dx1 = Math.sign(cur.x - prev.x);
    const dy1 = Math.sign(cur.y - prev.y);
    const dx2 = Math.sign(next.x - cur.x);
    const dy2 = Math.sign(next.y - cur.y);
    if (dx1 !== dx2 || dy1 !== dy2) {
      result.push(cur);
    }
  }
  result.push(path[path.length - 1]!);
  return result;
}

/**
 * Finds the minimum-cost weighted path between `start` and `goal` via binary-heap A*
 * with octile heuristic, diagonal corner-cut prevention, and dynamic chair occupancy.
 */
export function findPathAStar(
  map: OfficeMapData,
  start: GridCoord,
  goal: GridCoord,
  occupiedTiles?: ReadonlySet<string>,
  smooth = true,
): GridCoord[] {
  const startKey = tileCoordKey(start);
  const goalKey = tileCoordKey(goal);

  if (start.x === goal.x && start.y === goal.y) {
    return [start];
  }

  const goalWeight = getTraversalWeight(map, goal.x, goal.y, occupiedTiles, startKey, startKey);
  if (!Number.isFinite(goalWeight)) {
    return [];
  }

  const totalCells = map.cols * map.rows;
  const gScore = new Float64Array(totalCells).fill(Number.POSITIVE_INFINITY);
  const cameFrom = new Int32Array(totalCells).fill(-1);
  const closed = new Uint8Array(totalCells);

  const startIdx = start.y * map.cols + start.x;
  const goalIdx = goal.y * map.cols + goal.x;
  gScore[startIdx] = 0;

  const open = new BinaryMinHeap<number>();
  open.push(octileHeuristic(start, goal), startIdx);

  while (open.size > 0) {
    const currentIdx = open.pop()!;
    if (currentIdx === goalIdx) {
      const rawPath: GridCoord[] = [];
      let trace = goalIdx;
      while (trace !== -1) {
        const y = Math.floor(trace / map.cols);
        const x = trace % map.cols;
        rawPath.push({ x, y });
        trace = cameFrom[trace]!;
      }
      rawPath.reverse();
      return smooth ? smoothCollinearWaypoints(rawPath) : rawPath;
    }

    if (closed[currentIdx] === 1) {
      continue;
    }
    closed[currentIdx] = 1;

    const cx = currentIdx % map.cols;
    const cy = Math.floor(currentIdx / map.cols);
    const currentG = gScore[currentIdx]!;

    for (const dir of DIRS) {
      const nx = cx + dir.dx;
      const ny = cy + dir.dy;
      const nWeight = getTraversalWeight(map, nx, ny, occupiedTiles, startKey, goalKey);
      if (!Number.isFinite(nWeight)) {
        continue;
      }

      // Prevent diagonal corner cutting around opaque furniture/walls
      if (dir.dx !== 0 && dir.dy !== 0) {
        const w1 = getTraversalWeight(map, cx + dir.dx, cy, occupiedTiles, startKey, goalKey);
        const w2 = getTraversalWeight(map, cx, cy + dir.dy, occupiedTiles, startKey, goalKey);
        if (!Number.isFinite(w1) || !Number.isFinite(w2)) {
          continue;
        }
      }

      const nIdx = ny * map.cols + nx;
      if (closed[nIdx] === 1) {
        continue;
      }

      const tentativeG = currentG + dir.stepLen * nWeight;
      if (tentativeG < gScore[nIdx]!) {
        cameFrom[nIdx] = currentIdx;
        gScore[nIdx] = tentativeG;
        const f = tentativeG + octileHeuristic({ x: nx, y: ny }, goal);
        open.push(f, nIdx);
      }
    }
  }

  return [];
}

export interface PixelPoint {
  x: number;
  y: number;
}

/**
 * Advances a world-space pixel position smoothly across a waypoint queue using
 * clamped frame delta (`Math.min(dt, 0.05)`) and carrying remainder pixels across corners.
 */
export function advanceAlongPixelWaypoints(
  pos: PixelPoint,
  waypoints: PixelPoint[],
  dtSec: number,
  speedPxPerSec = 96,
): { position: PixelPoint; facing: 'N' | 'S' | 'E' | 'W' | null } {
  let budget = speedPxPerSec * Math.min(Math.max(0, dtSec), 0.05);
  let x = pos.x;
  let y = pos.y;
  let facing: 'N' | 'S' | 'E' | 'W' | null = null;

  while (budget > 0 && waypoints.length > 0) {
    const target = waypoints[0]!;
    const dx = target.x - x;
    const dy = target.y - y;
    const dist = Math.hypot(dx, dy);

    if (dist > 0.001) {
      if (Math.abs(dx) >= Math.abs(dy)) {
        facing = dx >= 0 ? 'E' : 'W';
      } else {
        facing = dy >= 0 ? 'S' : 'N';
      }
    }

    if (dist <= budget) {
      x = target.x;
      y = target.y;
      budget -= dist;
      waypoints.shift();
    } else {
      const ratio = budget / dist;
      x += dx * ratio;
      y += dy * ratio;
      budget = 0;
    }
  }

  return { position: { x, y }, facing };
}
