// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import type { AgentRosterEntry, SpeechAct } from '@shared/busTypes';
import type { AgentActivityEvent, AgentLifecycleState, GuardTier } from '@shared/events';
import { findRoleTemplate, type AgentAvatarConfig, type OfficeZoneId } from '@shared/roles';
import {
  mapToolNameToBadgeKind,
  speechActColor,
  tileCenterPx,
  tileCoordKey,
  type AvatarFacing,
  type AvatarPose,
  type GridCoord,
  type OfficeMapData,
  type ToolBadgeKind,
} from './officeMap';
import { advanceAlongPixelWaypoints, findPathAStar, type PixelPoint } from './pathfinding';

export interface ChaiMugToken {
  id: number;
  location: 'sideboard' | 'agent' | 'desk';
  ownerAgentId: string | null;
}

export interface CheerParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  lifeSec: number;
  maxLifeSec: number;
  color: string;
}

export interface SimAgentEntity {
  agentId: string;
  displayName: string;
  roleId: string;
  avatar: AgentAvatarConfig;
  homeZone: OfficeZoneId;
  seatTile: GridCoord;
  waitTile: GridCoord;
  posPx: PixelPoint;
  waypointsPx: PixelPoint[];
  facing: AvatarFacing;
  pose: AvatarPose;
  lifecycleState: AgentLifecycleState;
  breakerTier: GuardTier;
  toolBadge: ToolBadgeKind | null;
  activeToolLabel: string | null;
  animPhase: number;
  idlePhase: 'at_desk' | 'break_walk';
  idleTimerSec: number;
  breakTargetDurationSec: number;
  busyStartSimSec: number | null;
  cheerRemainingSec: number;
  quipText: string | null;
  quipCooldownSec: number;
  eventBubbleText: string | null;
  eventBubbleSec: number;
}

export interface FlyingEnvelopeEntity {
  id: string;
  fromPx: PixelPoint;
  toPx: PixelPoint;
  elapsedSec: number;
  durationSec: number;
  color: string;
  label?: string;
}

export interface StudioSnapshotMetrics {
  readonly total: number;
  readonly working: number;
  readonly lounge: number;
  readonly waitingGate: number;
  readonly inFlightMail: number;
}

export interface ArrivalBurstEffect {
  x: number;
  y: number;
  color: string;
  elapsedSec: number;
  durationSec: number;
}

export interface OfficeSimulationWorld {
  readonly map: OfficeMapData;
  readonly agents: Map<string, SimAgentEntity>;
  readonly envelopes: FlyingEnvelopeEntity[];
  readonly bursts: ArrivalBurstEffect[];
  readonly particles: CheerParticle[];
  readonly mugs: ChaiMugToken[];
  envelopeSeq: number;
  simClockSec: number;
}

const DEFAULT_WALK_SPEED_PX_SEC = 84;
export const IDLE_DESK_REST_SEC = 30;
export const IDLE_LOUNGE_MIN_SEC = 8;
export const IDLE_LOUNGE_MAX_SEC = 16;
export const MAX_CAFE_CONCURRENT = 4;
export const MAX_CHAI_MUGS = 6;
export const CHEER_MIN_BUSY_SEC = 60;
const QUIP_CYCLE_SEC = 2.4;
const CAFE_QUIPS: readonly string[] = [
  'checking diff...',
  'worktree clean',
  'tests green',
  'chai refill',
  'reviewing PR',
];

export function createSimulationWorld(map: OfficeMapData): OfficeSimulationWorld {
  const mugs: ChaiMugToken[] = Array.from({ length: MAX_CHAI_MUGS }, (_, idx) => ({
    id: idx + 1,
    location: 'sideboard',
    ownerAgentId: null,
  }));
  return {
    map,
    agents: new Map<string, SimAgentEntity>(),
    envelopes: [],
    bursts: [],
    particles: [],
    mugs,
    envelopeSeq: 0,
    simClockSec: 0,
  };
}

function claimFreeMug(world: OfficeSimulationWorld, agentId: string): void {
  if (world.mugs.some((m) => m.ownerAgentId === agentId)) return;
  const free = world.mugs.find((m) => m.ownerAgentId === null);
  if (free) {
    free.ownerAgentId = agentId;
    free.location = 'agent';
  }
}

function releaseAgentMug(world: OfficeSimulationWorld, agentId: string): void {
  for (const m of world.mugs) {
    if (m.ownerAgentId === agentId) {
      m.ownerAgentId = null;
      m.location = 'sideboard';
    }
  }
}

function spawnCheerParticles(world: OfficeSimulationWorld, x: number, y: number): void {
  const palette = ['#10B981', '#38BDF8', '#F4F4F5', '#F59E0B'];
  for (let i = 0; i < 8; i += 1) {
    const angle = (Math.PI * 2 * i) / 8;
    world.particles.push({
      x,
      y: y - 10,
      vx: Math.cos(angle) * (18 + (i % 3) * 8),
      vy: Math.sin(angle) * 14 - 22,
      lifeSec: 0,
      maxLifeSec: 1.4,
      color: palette[i % palette.length]!,
    });
  }
}

function claimZoneSeat(world: OfficeSimulationWorld, zoneId: OfficeZoneId): { seat: GridCoord; wait: GridCoord } {
  const zone = world.map.zones.find((z) => z.id === zoneId) ?? world.map.zones[1]!;
  const usedSeats = new Set<string>([...world.agents.values()].map((a) => tileCoordKey(a.seatTile)));
  const freeSeat = zone.seats.find((s) => !usedSeats.has(tileCoordKey(s))) ?? zone.seats[0]!;
  const wait = zone.waitSpots[world.agents.size % zone.waitSpots.length] ?? zone.waitSpots[0]!;
  return { seat: freeSeat, wait };
}

function setAgentPathToTile(world: OfficeSimulationWorld, entity: SimAgentEntity, goal: GridCoord): void {
  const curTile: GridCoord = {
    x: Math.max(0, Math.min(world.map.cols - 1, Math.floor(entity.posPx.x / world.map.tileSize))),
    y: Math.max(0, Math.min(world.map.rows - 1, Math.floor(entity.posPx.y / world.map.tileSize))),
  };
  const occupied = new Set<string>();
  for (const other of world.agents.values()) {
    if (other.agentId !== entity.agentId) {
      occupied.add(tileCoordKey(other.seatTile));
    }
  }
  const tilePath = findPathAStar(world.map, curTile, goal, occupied);
  if (tilePath.length <= 1) {
    entity.waypointsPx = [];
    return;
  }
  entity.waypointsPx = tilePath.slice(1).map((coord) => tileCenterPx(coord));
  entity.pose = 'walk';
}

/** Synchronizes agent roster into deterministic office avatars without recreating active entities. */
export function syncRosterToSimulation(
  world: OfficeSimulationWorld,
  roster: readonly AgentRosterEntry[],
): void {
  const activeIds = new Set(roster.map((r) => r.agentId));
  for (const existingId of [...world.agents.keys()]) {
    if (!activeIds.has(existingId)) {
      releaseAgentMug(world, existingId);
      world.agents.delete(existingId);
    }
  }

  for (const entry of roster) {
    if (world.agents.has(entry.agentId)) {
      continue;
    }
    const role = findRoleTemplate(entry.roleId);
    const homeZone: OfficeZoneId = role?.zone ?? 'engineering_pods';
    const { seat, wait } = claimZoneSeat(world, homeZone);
    world.agents.set(entry.agentId, {
      agentId: entry.agentId,
      displayName: entry.displayName,
      roleId: entry.roleId,
      avatar: entry.avatar,
      homeZone,
      seatTile: seat,
      waitTile: wait,
      posPx: tileCenterPx(seat),
      waypointsPx: [],
      facing: 'N',
      pose: 'idle',
      lifecycleState: 'idle',
      breakerTier: 'healthy',
      toolBadge: null,
      activeToolLabel: null,
      animPhase: (world.agents.size * 0.7) % (Math.PI * 2),
      idlePhase: 'at_desk',
      idleTimerSec: 0,
      breakTargetDurationSec: 12,
      busyStartSimSec: null,
      cheerRemainingSec: 0,
      quipText: null,
      quipCooldownSec: 0,
      eventBubbleText: null,
      eventBubbleSec: 0,
    });
  }
}

/**
 * Applies a canonical `AgentActivityEvent` deterministically to the 2D visual simulation,
 * consuming zero LLM tokens.
 */
export function applyActivityEventToSimulation(
  world: OfficeSimulationWorld,
  event: AgentActivityEvent,
): void {
  switch (event.type) {
    case 'agent.lifecycle': {
      const entity = world.agents.get(event.agentId);
      if (!entity) return;
      const prevState = entity.lifecycleState;
      entity.lifecycleState = event.state;
      entity.quipText = null;
      if (event.state === 'working' || event.state === 'spawning' || event.state === 'compacting') {
        if (entity.busyStartSimSec === null) {
          entity.busyStartSimSec = world.simClockSec;
        }
        entity.idlePhase = 'at_desk';
        entity.idleTimerSec = 0;
        if (event.state === 'spawning') {
          entity.eventBubbleText = 'booting worktree';
          entity.eventBubbleSec = 2.4;
        }
        for (const m of world.mugs) {
          if (m.ownerAgentId === entity.agentId) m.location = 'desk';
        }
        setAgentPathToTile(world, entity, entity.seatTile);
      } else if (event.state === 'blocked' || event.state === 'waiting_approval') {
        entity.toolBadge = 'shield';
        entity.activeToolLabel = event.state === 'waiting_approval' ? 'awaiting gate' : 'blocked';
        setAgentPathToTile(world, entity, entity.waitTile);
      } else if (event.state === 'idle' || event.state === 'stopped' || event.state === 'error') {
        entity.toolBadge = null;
        entity.activeToolLabel = null;
        if (
          event.state === 'idle' &&
          (prevState === 'working' || prevState === 'compacting') &&
          entity.busyStartSimSec !== null &&
          world.simClockSec - entity.busyStartSimSec >= CHEER_MIN_BUSY_SEC
        ) {
          entity.cheerRemainingSec = 3.2;
          entity.eventBubbleText = 'sprint shipped!';
          entity.eventBubbleSec = 3.2;
          spawnCheerParticles(world, entity.posPx.x, entity.posPx.y);
        }
        entity.busyStartSimSec = null;
        if (event.state === 'stopped') {
          releaseAgentMug(world, entity.agentId);
        }
        if (entity.waypointsPx.length === 0) {
          entity.pose = 'idle';
        }
      }
      return;
    }

    case 'agent.thought': {
      const entity = world.agents.get(event.agentId);
      if (!entity || event.streaming) return;
      const snippet = event.text.replace(/\s+/g, ' ').trim();
      if (snippet.length > 0 && !entity.toolBadge) {
        entity.eventBubbleText = snippet.length > 22 ? `${snippet.slice(0, 21)}…` : snippet;
        entity.eventBubbleSec = 2.6;
      }
      return;
    }

    case 'permission.requested': {
      const entity = world.agents.get(event.agentId);
      if (!entity) return;
      entity.toolBadge = 'shield';
      entity.activeToolLabel = 'awaiting gate';
      entity.eventBubbleText = `gate: ${event.action}`.slice(0, 22);
      entity.eventBubbleSec = 4.0;
      return;
    }

    case 'permission.resolved': {
      const entity = world.agents.get(event.agentId);
      if (!entity) return;
      entity.eventBubbleText = event.decision === 'reject' ? 'gate denied' : 'gate approved ✓';
      entity.eventBubbleSec = 2.4;
      return;
    }

    case 'swarm.handoff': {
      const fromEnt = world.agents.get(event.fromAgentId);
      const toEnt = world.agents.get(event.toAgentId);
      if (fromEnt && toEnt) {
        const targetFirst = toEnt.displayName.split(' ')[0] ?? toEnt.agentId;
        fromEnt.eventBubbleText = `handoff → ${targetFirst}`.slice(0, 22);
        fromEnt.eventBubbleSec = 2.6;
        world.envelopeSeq += 1;
        world.envelopes.push({
          id: `env_${world.envelopeSeq}`,
          fromPx: { ...fromEnt.posPx },
          toPx: { ...toEnt.posPx },
          elapsedSec: 0,
          durationSec: 1.0,
          color: '#38BDF8',
          label: 'handoff',
        });
      }
      return;
    }

    case 'tool.started': {
      const entity = world.agents.get(event.agentId);
      if (!entity) return;
      entity.lifecycleState = 'working';
      if (entity.busyStartSimSec === null) entity.busyStartSimSec = world.simClockSec;
      entity.toolBadge = mapToolNameToBadgeKind(event.toolName);
      entity.activeToolLabel = `using ${event.toolName}`.slice(0, 24);
      setAgentPathToTile(world, entity, entity.seatTile);
      return;
    }

    case 'tool.finished': {
      const entity = world.agents.get(event.agentId);
      if (!entity) return;
      entity.toolBadge = null;
      entity.activeToolLabel = null;
      entity.eventBubbleText = event.ok ? `${event.toolName} ✓`.slice(0, 22) : `${event.toolName} !`.slice(0, 22);
      entity.eventBubbleSec = 2.0;
      return;
    }

    case 'breaker.transition': {
      const entity = world.agents.get(event.agentId);
      if (!entity) return;
      entity.breakerTier = event.to;
      if (event.to === 'stopped' || event.to === 'constrained') {
        entity.waypointsPx = [];
        entity.pose = 'blocked';
      }
      return;
    }

    case 'mail.sent': {
      const fromEnt = world.agents.get(event.fromAgentId);
      const toEnt = world.agents.get(event.toAgentId);
      if (!fromEnt || !toEnt) return;
      const targetFirst = toEnt.displayName.split(' ')[0] ?? toEnt.agentId;
      fromEnt.eventBubbleText = `@${targetFirst} ${event.speechAct}`.slice(0, 22);
      fromEnt.eventBubbleSec = 2.6;
      const fromPx = { ...fromEnt.posPx };
      const toPx = { ...toEnt.posPx };
      const dist = Math.hypot(toPx.x - fromPx.x, toPx.y - fromPx.y);
      const durationSec = Math.min(2.0, Math.max(0.8, dist / 230));
      world.envelopeSeq += 1;
      world.envelopes.push({
        id: `env_${world.envelopeSeq}`,
        fromPx,
        toPx,
        elapsedSec: 0,
        durationSec,
        color: speechActColor(event.speechAct as SpeechAct),
        label: event.taskId,
      });
      return;
    }

    default:
      return;
  }
}

/** Advances avatar movement, idle chai-lounge loops, and flying task-folder curves by `dtSec`. */
export function stepOfficeSimulation(world: OfficeSimulationWorld, dtSec: number): void {
  const clampedDt = Math.min(Math.max(0, dtSec), 0.05);
  world.simClockSec += clampedDt;

  const loungeZone = world.map.zones.find((z) => z.id === 'chai_arcade_lounge');
  const activeBreakCount = [...world.agents.values()].filter((a) => a.idlePhase === 'break_walk').length;
  let remainingBreakSlots = Math.max(0, MAX_CAFE_CONCURRENT - activeBreakCount);

  for (const entity of world.agents.values()) {
    entity.animPhase += clampedDt;
    if (entity.cheerRemainingSec > 0) {
      entity.cheerRemainingSec = Math.max(0, entity.cheerRemainingSec - clampedDt);
    }
    if (entity.eventBubbleSec > 0) {
      entity.eventBubbleSec = Math.max(0, entity.eventBubbleSec - clampedDt);
      if (entity.eventBubbleSec === 0) {
        entity.eventBubbleText = null;
      }
    }

    if (entity.waypointsPx.length > 0) {
      const step = advanceAlongPixelWaypoints(
        entity.posPx,
        entity.waypointsPx,
        clampedDt,
        DEFAULT_WALK_SPEED_PX_SEC,
      );
      entity.posPx = step.position;
      if (step.facing) {
        entity.facing = step.facing;
      }
      if (entity.waypointsPx.length === 0) {
        entity.facing = 'N';
        if (entity.lifecycleState === 'working' || entity.lifecycleState === 'compacting') {
          entity.pose = 'type';
        } else if (entity.lifecycleState === 'blocked' || entity.lifecycleState === 'waiting_approval' || entity.breakerTier === 'stopped') {
          entity.pose = 'blocked';
        } else {
          entity.pose = 'idle';
        }
      }
    } else if (entity.lifecycleState === 'idle' && entity.breakerTier === 'healthy') {
      entity.idleTimerSec += clampedDt;
      if (entity.idlePhase === 'at_desk' && entity.idleTimerSec >= IDLE_DESK_REST_SEC && loungeZone && remainingBreakSlots > 0) {
        entity.idlePhase = 'break_walk';
        entity.idleTimerSec = 0;
        entity.breakTargetDurationSec =
          IDLE_LOUNGE_MIN_SEC + ((entity.displayName.length * 3) % (IDLE_LOUNGE_MAX_SEC - IDLE_LOUNGE_MIN_SEC + 1));
        remainingBreakSlots -= 1;
        claimFreeMug(world, entity.agentId);
        const loungeSpot = loungeZone.seats[Math.floor(world.simClockSec + entity.displayName.length) % loungeZone.seats.length]!;
        setAgentPathToTile(world, entity, loungeSpot);
      } else if (entity.idlePhase === 'break_walk') {
        if (activeBreakCount >= 2) {
          entity.quipCooldownSec -= clampedDt;
          if (entity.quipCooldownSec <= 0) {
            entity.quipCooldownSec = QUIP_CYCLE_SEC;
            const pairEligible = (entity.agentId.charCodeAt(0) + Math.floor(world.simClockSec)) % 100 < 55;
            entity.quipText = pairEligible
              ? CAFE_QUIPS[Math.floor(world.simClockSec + entity.displayName.length) % CAFE_QUIPS.length]!
              : null;
          }
        }
        if (entity.idleTimerSec >= entity.breakTargetDurationSec) {
          entity.idlePhase = 'at_desk';
          entity.idleTimerSec = 0;
          entity.quipText = null;
          setAgentPathToTile(world, entity, entity.seatTile);
        }
      }
    }
  }

  for (let i = world.envelopes.length - 1; i >= 0; i -= 1) {
    const env = world.envelopes[i]!;
    env.elapsedSec += clampedDt;
    if (env.elapsedSec >= env.durationSec) {
      world.bursts.push({
        x: env.toPx.x,
        y: env.toPx.y - 18,
        color: env.color,
        elapsedSec: 0,
        durationSec: 0.34,
      });
      world.envelopes.splice(i, 1);
    }
  }

  for (let i = world.bursts.length - 1; i >= 0; i -= 1) {
    const b = world.bursts[i]!;
    b.elapsedSec += clampedDt;
    if (b.elapsedSec >= b.durationSec) {
      world.bursts.splice(i, 1);
    }
  }

  for (let i = world.particles.length - 1; i >= 0; i -= 1) {
    const p = world.particles[i]!;
    p.lifeSec += clampedDt;
    p.x += p.vx * clampedDt;
    p.y += p.vy * clampedDt;
    p.vy += 32 * clampedDt;
    if (p.lifeSec >= p.maxLifeSec) {
      world.particles.splice(i, 1);
    }
  }
}

/** Evaluates parabolic quadratic ease-in-out envelope coordinates matching arc lift invariant. */
export function evaluateEnvelopePosition(env: FlyingEnvelopeEntity): { x: number; y: number; alpha: number } {
  const t = Math.min(1, Math.max(0, env.elapsedSec / env.durationSec));
  const ease = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  const x = env.fromPx.x + (env.toPx.x - env.fromPx.x) * ease;
  const arcLift = 38 * Math.sin(Math.PI * ease);
  const y = env.fromPx.y - 22 + (env.toPx.y - env.fromPx.y) * ease - arcLift;
  const alpha = t < 0.14 ? t / 0.14 : t > 0.8 ? (1 - t) / 0.2 : 1;
  return { x, y, alpha: Math.max(0, Math.min(1, alpha)) };
}

/** Computes aggregate floor activity counts for Studio HUD telemetry chips. */
export function computeStudioSnapshotMetrics(world: OfficeSimulationWorld): StudioSnapshotMetrics {
  let working = 0;
  let lounge = 0;
  let waitingGate = 0;
  for (const agent of world.agents.values()) {
    if (agent.lifecycleState === 'working' || agent.lifecycleState === 'spawning' || agent.lifecycleState === 'compacting') {
      working += 1;
    } else if (agent.lifecycleState === 'waiting_approval' || agent.lifecycleState === 'blocked') {
      waitingGate += 1;
    } else if (agent.idlePhase === 'break_walk') {
      lounge += 1;
    }
  }
  return {
    total: world.agents.size,
    working,
    lounge,
    waitingGate,
    inFlightMail: world.envelopes.length,
  };
}
