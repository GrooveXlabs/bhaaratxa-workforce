/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface AtomicWriteFsOps {
  mkdir?: typeof fs.promises.mkdir;
  open?: typeof fs.promises.open;
  rename?: typeof fs.promises.rename;
  unlink?: typeof fs.promises.unlink;
}

export interface WriteAtomicOptions {
  retryDelaysMs?: readonly number[];
  fsOps?: AtomicWriteFsOps;
  sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_WIN32_RETRY_DELAYS_MS: readonly number[] = [20, 40, 80, 160, 320, 500];
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RETRYABLE_READ_CODES = new Set(['EBUSY', 'EMFILE', 'ENFILE']);
const READ_RETRY_DELAY_MS = 50;
const MAX_READ_RETRIES = 3;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrnoCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isIgnorableDatasyncError(code: string | undefined): boolean {
  return code === 'EINVAL' || code === 'ENOTSUP' || code === 'EBADF';
}

export interface RenameRetryOptions {
  retryDelaysMs?: readonly number[];
  renameFn?: typeof fs.promises.rename;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Executes `rename` with Windows-hardened exponential backoff (`EPERM` / `EBUSY` / `EACCES`),
 * mitigating transient antivirus/indexer locks across NTFS operations.
 */
export async function renameWithWin32Retry(
  sourcePath: string,
  targetPath: string,
  options: RenameRetryOptions = {},
): Promise<void> {
  const renameFn = options.renameFn ?? fs.promises.rename;
  const retryDelays = options.retryDelaysMs ?? DEFAULT_WIN32_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;

  for (let attempt = 0; attempt <= retryDelays.length; attempt += 1) {
    try {
      await renameFn(sourcePath, targetPath);
      return;
    } catch (err) {
      const code = getErrnoCode(err);
      const delayMs = retryDelays[attempt];
      if (code && RETRYABLE_RENAME_CODES.has(code) && delayMs !== undefined) {
        const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(delayMs * 0.2)));
        await sleep(delayMs + jitter);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Writes UTF-8 `data` atomically using a same-directory temporary file, `datasync()`,
 * and Windows-hardened `rename` retries (`EPERM` / `EBUSY` / `EACCES` backoff).
 */
export async function writeAtomic(
  targetPath: string,
  data: string,
  options: WriteAtomicOptions = {},
): Promise<void> {
  const mkdirFn = options.fsOps?.mkdir ?? fs.promises.mkdir;
  const openFn = options.fsOps?.open ?? fs.promises.open;
  const unlinkFn = options.fsOps?.unlink ?? fs.promises.unlink;

  const parentDir = path.dirname(targetPath);
  await mkdirFn(parentDir, { recursive: true });

  const suffix = crypto.randomUUID().slice(0, 8);
  const tmpPath = `${targetPath}.${process.pid}.${suffix}.tmp`;
  let renamed = false;

  try {
    const handle = await openFn(tmpPath, 'w', 0o600);
    try {
      await handle.writeFile(data, 'utf8');
      try {
        await handle.datasync();
      } catch (err) {
        if (!isIgnorableDatasyncError(getErrnoCode(err))) {
          throw err;
        }
      }
    } finally {
      await handle.close();
    }

    await renameWithWin32Retry(tmpPath, targetPath, {
      retryDelaysMs: options.retryDelaysMs,
      renameFn: options.fsOps?.rename,
      sleep: options.sleep,
    });
    renamed = true;
  } finally {
    if (!renamed) {
      try {
        await unlinkFn(tmpPath);
      } catch {
        // Best-effort temp cleanup.
      }
    }
  }
}

export type QuarantineRecoveryResult<T> =
  | { status: 'ok'; data: T }
  | { status: 'missing' }
  | { status: 'recovered_history'; data: T; quarantinePath: string; reason: string }
  | { status: 'recovered_default'; data: T; quarantinePath: string; reason: string };

export interface ReadJsonRecoveryOptions<T> {
  validate: (raw: unknown) => T;
  recoverFromHistory?: () => Promise<string | null>;
  createFallback?: () => T;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

async function readTextWithTransientRetry(
  filePath: string,
  sleep: (ms: number) => Promise<void>,
): Promise<string | null> {
  for (let attempt = 0; attempt <= MAX_READ_RETRIES; attempt += 1) {
    try {
      return await fs.promises.readFile(filePath, 'utf8');
    } catch (err) {
      const code = getErrnoCode(err);
      if (code === 'ENOENT') {
        return null;
      }
      if (code && RETRYABLE_READ_CODES.has(code) && attempt < MAX_READ_RETRIES) {
        await sleep(READ_RETRY_DELAY_MS);
        continue;
      }
      throw err;
    }
  }
  return null;
}

async function quarantineCorruptFile(targetPath: string, epochMs: number): Promise<string> {
  const baseQuarantine = `${targetPath}.corrupt.${epochMs}.json`;
  try {
    await fs.promises.rename(targetPath, baseQuarantine);
    return baseQuarantine;
  } catch (err) {
    if (getErrnoCode(err) !== 'EEXIST') {
      throw err;
    }
    const uniqueQuarantine = `${targetPath}.corrupt.${epochMs}.${crypto.randomUUID().slice(0, 6)}.json`;
    await fs.promises.rename(targetPath, uniqueQuarantine);
    return uniqueQuarantine;
  }
}

/**
 * Reads and schema-validates JSON from disk. On JSON corruption or schema failure,
 * quarantines the corrupt file, attempts restoration via Git history, and falls back
 * cleanly if history is unavailable.
 */
export async function readJsonWithQuarantine<T>(
  targetPath: string,
  options: ReadJsonRecoveryOptions<T>,
): Promise<QuarantineRecoveryResult<T>> {
  const sleep = options.sleep ?? defaultSleep;
  const nowMs = options.nowMs ?? (() => Date.now());
  const rawText = await readTextWithTransientRetry(targetPath, sleep);

  if (rawText === null) {
    return { status: 'missing' };
  }

  let failureReason: string;
  try {
    const parsed: unknown = JSON.parse(rawText);
    const validated = options.validate(parsed);
    return { status: 'ok', data: validated };
  } catch (err) {
    failureReason = err instanceof Error ? err.message : String(err);
  }

  const quarantinePath = await quarantineCorruptFile(targetPath, nowMs());

  if (options.recoverFromHistory) {
    const historicalText = await options.recoverFromHistory();
    if (historicalText !== null) {
      try {
        const parsedHistory: unknown = JSON.parse(historicalText);
        const validatedHistory = options.validate(parsedHistory);
        await writeAtomic(targetPath, `${JSON.stringify(validatedHistory, null, 2)}\n`);
        return {
          status: 'recovered_history',
          data: validatedHistory,
          quarantinePath,
          reason: failureReason,
        };
      } catch {
        // Historical snapshot invalid; proceed to clean fallback.
      }
    }
  }

  if (options.createFallback) {
    const fallbackData = options.createFallback();
    await writeAtomic(targetPath, `${JSON.stringify(fallbackData, null, 2)}\n`);
    return {
      status: 'recovered_default',
      data: fallbackData,
      quarantinePath,
      reason: failureReason,
    };
  }

  throw new Error(`Corrupt JSON quarantined at "${quarantinePath}" with no fallback: ${failureReason}`);
}
