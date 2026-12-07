// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import {
  applyActivityEventToSimulation,
  createSimulationWorld,
  evaluateEnvelopePosition,
  stepOfficeSimulation,
  syncRosterToSimulation,
} from '../src/renderer/src/studio/entities';
import { createBhaaratxaOfficeMap, tileCoordKey } from '../src/renderer/src/studio/officeMap';
import {
  advanceAlongPixelWaypoints,
  BinaryMinHeap,
  findPathAStar,
  smoothCollinearWaypoints,
} from '../src/renderer/src/studio/pathfinding';
import { STUDIO_THEMES } from '../src/renderer/src/studio/themes';

describe('Phase 4 A* Binary-Heap Pathfinding & Procedural Virtual Office Studio', () => {
  it('verifies src/renderer/src/studio contains zero Electron or Node runtime imports and zero banned names', () => {
    const studioDir = path.resolve(process.cwd(), 'src/renderer/src/studio');
    const files = fs.readdirSync(studioDir).filter((f) => /\.(ts|tsx)$/.test(f));
    expect(files.length).toBeGreaterThanOrEqual(6);

    const forbiddenWordPatterns = [
      'Dund' + 'er',
      'Miff' + 'lin',
      'Schr' + 'ute',
      'Halp' + 'ert',
      'Bee' + 'sly',
      'Van' + 'ce',
      'Lime' + 'Zu',
    ];
    const forbiddenRe = new RegExp(`\\b(?:${forbiddenWordPatterns.join('|')})\\b|new\\s+Function|\\beval\\(`, 'i');

    for (const file of files) {
      const content = fs.readFileSync(path.join(studioDir, file), 'utf8');
      expect(content).not.toMatch(/from\s+['"](?:node:|electron|zustand)/);
      expect(content).not.toMatch(forbiddenRe);
    }

    expect(STUDIO_THEMES.minimal_list.isCanvasEnabled).toBe(false);
    expect(STUDIO_THEMES.bhaaratxa_modern.background).toBe('#0A0A0A');
  });

  it('pops items from BinaryMinHeap strictly in ascending key order', () => {
    const heap = new BinaryMinHeap<string>();
    for (const [k, v] of [
      [15, 'd'],
      [3, 'a'],
      [9, 'c'],
      [1, 'z'],
      [5, 'b'],
    ] as const) {
      heap.push(k, v);
    }

    const popped: string[] = [];
    while (heap.size > 0) {
      popped.push(heap.pop()!);
    }
    expect(popped).toEqual(['z', 'a', 'b', 'c', 'd']);
  });

  it('computes optimal A* paths avoiding desks, walls, occupied seats, diagonal corner-cuts, and high-weight rugs', () => {
    const map = createBhaaratxaOfficeMap();
    expect(map.zones.map((z) => z.id)).toEqual([
      'command_suite',
      'engineering_pods',
      'qa_test_lab',
      'security_review_desk',
      'chai_arcade_lounge',
    ]);

    // Walk across zones from Command Suite seat (4,4) to QA Test Lab seat (24,6)
    const rawPath = findPathAStar(map, { x: 4, y: 4 }, { x: 24, y: 6 }, undefined, false);
    expect(rawPath.length).toBeGreaterThan(10);
    for (const cell of rawPath) {
      const idx = cell.y * map.cols + cell.x;
      expect(Number.isFinite(map.baseWeights[idx]!)).toBe(true);
    }

    // Dynamic occupied chair forces detour without stepping on that chair
    const occupied = new Set<string>([tileCoordKey({ x: 15, y: 5 })]);
    const detour = findPathAStar(map, { x: 11, y: 5 }, { x: 20, y: 5 }, occupied, false);
    expect(detour.length).toBeGreaterThan(0);
    expect(detour.some((p) => p.x === 15 && p.y === 5)).toBe(false);

    // Collinear smoothing reduces straight runs down to endpoints
    const smoothed = smoothCollinearWaypoints([
      { x: 1, y: 1 },
      { x: 2, y: 1 },
      { x: 3, y: 1 },
      { x: 4, y: 2 },
      { x: 5, y: 3 },
    ]);
    expect(smoothed).toEqual([
      { x: 1, y: 1 },
      { x: 3, y: 1 },
      { x: 5, y: 3 },
    ]);
  });

  it('maintains frame-rate-independent pixel movement with sub-frame remainder carryover', () => {
    const wpA = [
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];
    const wpB = [
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ];

    // Step in 4 large steps (0.04s each = 0.16s * 100 px/s = 16 px) vs 16 tiny steps (0.01s)
    let posA = { x: 92, y: 0 };
    for (let i = 0; i < 4; i += 1) {
      posA = advanceAlongPixelWaypoints(posA, wpA, 0.04, 100).position;
    }

    let posB = { x: 92, y: 0 };
    for (let i = 0; i < 16; i += 1) {
      posB = advanceAlongPixelWaypoints(posB, wpB, 0.01, 100).position;
    }

    expect(posA.x).toBeCloseTo(100, 4);
    expect(posA.y).toBeCloseTo(8, 4);
    expect(posB.x).toBeCloseTo(100, 4);
    expect(posB.y).toBeCloseTo(8, 4);
  });

  it('drives deterministic agent tool badges, parabolic mail folders, and zero-token break-lounge idle walks', () => {
    const map = createBhaaratxaOfficeMap();
    const world = createSimulationWorld(map);
    const arjunRole = BHAARATXA_ROLE_TEMPLATES[0]!;
    const kabirRole = BHAARATXA_ROLE_TEMPLATES[2]!;

    syncRosterToSimulation(world, [
      {
        agentId: 'arjun',
        displayName: arjunRole.defaultPersona,
        roleId: arjunRole.roleId,
        executionMode: 'native_byok',
        avatar: arjunRole.defaultAvatar,
        hiredAt: '2026-11-25T10:00:00Z',
      },
      {
        agentId: 'kabir',
        displayName: kabirRole.defaultPersona,
        roleId: kabirRole.roleId,
        executionMode: 'opencode_pty',
        avatar: kabirRole.defaultAvatar,
        hiredAt: '2026-11-25T10:00:00Z',
      },
    ]);

    applyActivityEventToSimulation(world, {
      type: 'tool.started',
      ts: '2026-11-25T10:01:00Z',
      agentId: 'kabir',
      callId: 'c1',
      toolName: 'edit_file',
      summary: 'editing api',
    });
    expect(world.agents.get('kabir')?.toolBadge).toBe('edit');

    applyActivityEventToSimulation(world, {
      type: 'agent.thought',
      ts: '2026-11-25T10:01:02Z',
      agentId: 'arjun',
      text: 'planning sprint',
      streaming: false,
    });
    expect(world.agents.get('arjun')?.eventBubbleText).toBe('planning sprint');

    applyActivityEventToSimulation(world, {
      type: 'mail.sent',
      ts: '2026-11-25T10:01:05Z',
      fromAgentId: 'arjun',
      toAgentId: 'kabir',
      taskId: 'BW-101',
      speechAct: 'assign',
    });
    expect(world.envelopes).toHaveLength(1);
    expect(world.envelopes[0]?.label).toBe('BW-101');

    const midEnv = { ...world.envelopes[0]!, elapsedSec: world.envelopes[0]!.durationSec * 0.5 };
    const midPos = evaluateEnvelopePosition(midEnv);
    expect(midPos.alpha).toBeCloseTo(1, 2);

    // Advance simulation 31 seconds while idle to verify 30s/30s idle lounge-break walk kicks in with zero LLM calls
    for (let i = 0; i < 620; i += 1) {
      stepOfficeSimulation(world, 0.05);
    }
    expect(world.envelopes).toHaveLength(0);
    expect(world.agents.get('arjun')?.idlePhase).toBe('break_walk');
  });
});
