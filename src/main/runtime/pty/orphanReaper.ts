/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFile, spawn } from 'node:child_process';
import type { PtyProcessIdentity } from '@shared/busTypes';
import { WorkspaceBus } from '../../bus/workspaceBus';

export interface LiveProcessRecord {
  pid: number;
  startedAtMs: number;
  executablePath: string;
}

export interface OrphanReaperDeps {
  platform?: NodeJS.Platform;
  probeProcess?: (pid: number, platform: NodeJS.Platform) => Promise<LiveProcessRecord | null>;
  terminateProcessTree?: (pid: number, platform: NodeJS.Platform) => Promise<void>;
  creationTimeToleranceMs?: number;
}

export interface OrphanReapOutcome {
  agentId: string;
  pid: number;
  action: 'reaped' | 'already_dead' | 'skipped_pid_reused';
  reason: string;
}

const PROBE_TIMEOUT_MS = 2_000;
const DEFAULT_CREATION_TOLERANCE_MS = 2_000;

/** Parses Win32 CIM `CreationDate` (WMI `/Date(ms)/`, ISO string, or DMTF) into epoch ms. */
export function parseWin32CimDate(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  const wmiMatch = /^\/Date\((\d+)\)\/$/.exec(trimmed);
  if (wmiMatch?.[1]) {
    return Number.parseInt(wmiMatch[1], 10);
  }
  const isoMs = Date.parse(trimmed);
  return Number.isNaN(isoMs) ? null : isoMs;
}

function normalizeExecPathForComparison(p: string, platform: NodeJS.Platform): string {
  const cleaned = p.trim().replace(/^["']|["']$/g, '');
  return platform === 'win32' ? cleaned.toLowerCase().replace(/\//g, '\\') : cleaned;
}

async function defaultProbeProcess(pid: number, platform: NodeJS.Platform): Promise<LiveProcessRecord | null> {
  if (pid <= 0) {
    return null;
  }

  if (platform === 'win32') {
    const psScript = `Get-CimInstance Win32_Process -Filter "ProcessId=${Math.floor(pid)}" | Select-Object ProcessId,CreationDate,ExecutablePath | ConvertTo-Json -Compress`;
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { timeout: PROBE_TIMEOUT_MS, windowsHide: true },
        (err, stdout) => {
          if (err || !stdout || !stdout.trim()) {
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(stdout.trim()) as {
              ProcessId?: number;
              CreationDate?: unknown;
              ExecutablePath?: string | null;
            };
            const startedAtMs = parseWin32CimDate(parsed.CreationDate);
            if (!parsed.ExecutablePath || startedAtMs === null) {
              resolve(null);
              return;
            }
            resolve({
              pid: parsed.ProcessId ?? pid,
              startedAtMs,
              executablePath: parsed.ExecutablePath,
            });
          } catch {
            resolve(null);
          }
        },
      );
    });
  }

  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-o', 'pid=,lstart=,comm=', '-p', String(Math.floor(pid))],
      { timeout: PROBE_TIMEOUT_MS },
      (err, stdout) => {
        if (err || !stdout || !stdout.trim()) {
          resolve(null);
          return;
        }
        const match = /^\s*(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/.exec(
          stdout.trim(),
        );
        if (!match) {
          resolve(null);
          return;
        }
        const startedAtMs = Date.parse(match[2]!);
        if (Number.isNaN(startedAtMs)) {
          resolve(null);
          return;
        }
        resolve({
          pid: Number.parseInt(match[1]!, 10),
          startedAtMs,
          executablePath: match[3]!,
        });
      },
    );
  });
}

async function defaultTerminateProcessTree(pid: number, platform: NodeJS.Platform): Promise<void> {
  if (platform === 'win32') {
    await new Promise<void>((resolve) => {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('close', () => resolve());
      killer.on('error', () => resolve());
    });
    return;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  await new Promise((r) => setTimeout(r, 300));
  try {
    process.kill(pid, 0);
    process.kill(pid, 'SIGKILL');
  } catch {
    // Terminated gracefully.
  }
}

/**
 * Verifies whether a live OS process matches a persisted `PtyProcessIdentity`
 * across both creation timestamp and executable path to prevent PID-reuse kills.
 */
export function isMatchingProcessIdentity(
  recorded: PtyProcessIdentity,
  live: LiveProcessRecord,
  platform: NodeJS.Platform,
  toleranceMs = DEFAULT_CREATION_TOLERANCE_MS,
): boolean {
  if (recorded.pid !== live.pid) {
    return false;
  }
  const recordedStartMs = Date.parse(recorded.startedAt);
  if (Number.isNaN(recordedStartMs)) {
    return false;
  }
  if (Math.abs(live.startedAtMs - recordedStartMs) > toleranceMs) {
    return false;
  }

  const expectedExec = normalizeExecPathForComparison(recorded.executablePath, platform);
  const actualExec = normalizeExecPathForComparison(live.executablePath, platform);

  if (platform === 'win32') {
    return expectedExec === actualExec;
  }
  // POSIX ps comm= often reports basename while recorded stores full path or basename
  return expectedExec === actualExec || expectedExec.endsWith(`/${actualExec}`) || actualExec.endsWith(`/${expectedExec}`);
}

/**
 * Queries persisted `ptyIdentity` records from agent cursors on startup and terminates
 * confirmed crashed ConPTY orphans without risking PID-reuse collateral damage.
 */
export async function reapOrphanedPtyProcesses(
  bus: WorkspaceBus,
  deps: OrphanReaperDeps = {},
): Promise<OrphanReapOutcome[]> {
  const platform = deps.platform ?? process.platform;
  const probeFn = deps.probeProcess ?? defaultProbeProcess;
  const killFn = deps.terminateProcessTree ?? defaultTerminateProcessTree;
  const toleranceMs = deps.creationTimeToleranceMs ?? DEFAULT_CREATION_TOLERANCE_MS;

  const roster = await bus.loadRoster();
  const outcomes: OrphanReapOutcome[] = [];

  for (const agent of roster.agents) {
    let cursor;
    try {
      cursor = await bus.getCursor(agent.agentId);
    } catch {
      continue;
    }
    const identity = cursor.ptyIdentity;
    if (!identity) {
      continue;
    }

    const live = await probeFn(identity.pid, platform);
    if (!live) {
      await bus.updateCursor(agent.agentId, { ptyIdentity: null });
      outcomes.push({
        agentId: agent.agentId,
        pid: identity.pid,
        action: 'already_dead',
        reason: 'Process no longer exists; cleared stale cursor identity.',
      });
      continue;
    }

    if (!isMatchingProcessIdentity(identity, live, platform, toleranceMs)) {
      await bus.updateCursor(agent.agentId, { ptyIdentity: null });
      outcomes.push({
        agentId: agent.agentId,
        pid: identity.pid,
        action: 'skipped_pid_reused',
        reason: `Identity mismatch (expected exec=${identity.executablePath} at ${identity.startedAt}, observed=${live.executablePath} at ${new Date(live.startedAtMs).toISOString()})`,
      });
      continue;
    }

    await killFn(identity.pid, platform);
    await bus.updateCursor(agent.agentId, { ptyIdentity: null });
    outcomes.push({
      agentId: agent.agentId,
      pid: identity.pid,
      action: 'reaped',
      reason: 'Verified CreationDate + ExecutablePath match; terminated orphaned process tree.',
    });
  }

  return outcomes;
}
