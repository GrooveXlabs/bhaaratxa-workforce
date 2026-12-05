// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface FileLockOptions {
  /** Maximum time to wait for the lock before failing. Defaults to 15s. */
  timeoutMs?: number;
  /** A lock whose owner process is no longer alive is reclaimed after this age. Defaults to 10s. */
  staleMs?: number;
  /** Base delay between acquisition attempts. Defaults to 40ms. */
  retryMs?: number;
  /** Interval for refreshing the lock mtime while work is running. Defaults to 5s. */
  heartbeatMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface LockRecord {
  pid: number;
  token: string;
  createdAt: string;
}

export class FileLockTimeoutError extends Error {
  readonly code = 'FILE_LOCK_TIMEOUT';
  readonly lockPath: string;
  readonly timeoutMs: number;

  constructor(lockPath: string, timeoutMs: number) {
    super(`Timed out after ${timeoutMs}ms waiting for workspace lock "${lockPath}".`);
    this.name = 'FileLockTimeoutError';
    this.lockPath = lockPath;
    this.timeoutMs = timeoutMs;
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_STALE_MS = 10_000;
const DEFAULT_RETRY_MS = 40;
const DEFAULT_HEARTBEAT_MS = 5_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means the process exists but belongs to another security context.
    return errnoCode(err) === 'EPERM';
  }
}

async function readLockRecord(lockPath: string): Promise<LockRecord | null> {
  try {
    const raw = await fs.promises.readFile(lockPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<LockRecord>;
    if (
      typeof parsed.pid === 'number' &&
      Number.isInteger(parsed.pid) &&
      parsed.pid > 0 &&
      typeof parsed.token === 'string' &&
      parsed.token.length > 0 &&
      typeof parsed.createdAt === 'string'
    ) {
      return parsed as LockRecord;
    }
  } catch {
    // Malformed or already removed.
  }
  return null;
}

/**
 * Reclaims a lock only when its owner is provably gone. A live owner always wins,
 * even if its heartbeat is late, so a busy process is never pre-empted by a peer.
 */
async function tryReclaimStaleLock(
  lockPath: string,
  staleMs: number,
  nowMs: number,
): Promise<boolean> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(lockPath);
  } catch (err) {
    if (errnoCode(err) === 'ENOENT') {
      return true;
    }
    return false;
  }

  const ageMs = nowMs - stat.mtimeMs;
  const record = await readLockRecord(lockPath);

  if (record === null) {
    // The owner may still be between `open()` and its first write; wait for
    // the lock to age out before reclaiming a malformed record.
    if (ageMs < staleMs) {
      return false;
    }
  } else if (isProcessAlive(record.pid)) {
    // A live owner always wins unless its heartbeat has been missing for a
    // long time (for example, a suspended process).
    if (ageMs < staleMs * 3) {
      return false;
    }
  }

  try {
    await fs.promises.unlink(lockPath);
    return true;
  } catch (err) {
    const code = errnoCode(err);
    return code === 'ENOENT';
  }
}

/**
 * Acquires a cross-process exclusive lock using an atomically created lock file,
 * then runs `fn`. The lock is released in `finally`, including when `fn` throws.
 *
 * This is intentionally a small, dependency-free primitive: Desktop, CLI and
 * tests can all coordinate on the same workspace without a daemon.
 */
export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;

  await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });

  const token = crypto.randomUUID();
  const startedAt = now();
  let handle: fs.promises.FileHandle | null = null;

  for (;;) {
    try {
      handle = await fs.promises.open(lockPath, 'wx', 0o600);
      break;
    } catch (err) {
      if (errnoCode(err) !== 'EEXIST') {
        throw err;
      }
      if (await tryReclaimStaleLock(lockPath, staleMs, now())) {
        continue;
      }
      if (now() - startedAt >= timeoutMs) {
        throw new FileLockTimeoutError(lockPath, timeoutMs);
      }
      const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(retryMs / 2)));
      await sleep(retryMs + jitter);
    }
  }

  let heartbeat: ReturnType<typeof setInterval> | null = null;
  try {
    const record: LockRecord = {
      pid: process.pid,
      token,
      createdAt: new Date(now()).toISOString(),
    };
    await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8');

    heartbeat = setInterval(() => {
      const stamp = new Date();
      void fs.promises.utimes(lockPath, stamp, stamp).catch(() => undefined);
    }, heartbeatMs);
    heartbeat.unref?.();

    return await fn();
  } finally {
    if (heartbeat !== null) {
      clearInterval(heartbeat);
    }
    await handle.close().catch(() => undefined);

    const record = await readLockRecord(lockPath);
    if (record?.token === token) {
      await fs.promises.unlink(lockPath).catch(() => undefined);
    }
  }
}
