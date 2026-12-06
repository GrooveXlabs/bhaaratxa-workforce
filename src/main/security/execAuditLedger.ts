// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BhaaratxaError, scrubSecrets } from '@shared/errors';
import { withFileLock } from '../bus/fileLock';

export const EXEC_AUDIT_REL_PATH = '.bhaaratxa/audit/exec.jsonl';
const GENESIS_SHA256 = '0'.repeat(64);
const DEFAULT_HMAC_KEY_FILENAME = 'audit-hmac.key';

export interface ExecAuditInput {
  agentId: string;
  taskId?: string | null;
  sprintId?: string | null;
  command: string;
  argv: readonly string[];
  cwd: string;
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  treeSha256?: string | null;
  stdoutSha256?: string | null;
  stderrSha256?: string | null;
  approvalDecisionId?: string | null;
  resolvedCommandPath?: string | null;
}

export interface ExecAuditEntry {
  seq: number;
  ts: string;
  agentId: string;
  taskId: string | null;
  sprintId: string | null;
  command: string;
  argv: string[];
  cwd: string;
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  treeSha256?: string | null;
  stdoutSha256?: string | null;
  stderrSha256?: string | null;
  approvalDecisionId?: string | null;
  resolvedCommandPath?: string | null;
  prevSha256: string;
  entrySha256: string;
  hmacSha256?: string;
}

export interface ExecAuditOptions {
  hmacKey?: Buffer | string;
  keyPath?: string;
}

export interface ExecAuditVerification {
  valid: boolean;
  auditPath: string;
  entries: ExecAuditEntry[];
  keyedHmacVerified: boolean;
  brokenAtSeq?: number;
  reason?: string;
}

export function computeTextSha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function resolveAuditPath(projectRoot: string): string {
  return path.join(projectRoot, '.bhaaratxa', 'audit', 'exec.jsonl');
}

function resolveDefaultHmacKeyPath(): string {
  return path.join(os.homedir(), '.bhaaratxa', DEFAULT_HMAC_KEY_FILENAME);
}

async function loadOrCreateHmacKey(options?: ExecAuditOptions): Promise<Buffer> {
  if (options?.hmacKey) {
    return typeof options.hmacKey === 'string'
      ? Buffer.from(options.hmacKey, 'utf8')
      : options.hmacKey;
  }
  const keyPath = options?.keyPath ?? resolveDefaultHmacKeyPath();
  if (fs.existsSync(keyPath)) {
    const raw = (await fs.promises.readFile(keyPath, 'utf8')).trim();
    if (/^[0-9a-f]{64,}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    return Buffer.from(raw, 'utf8');
  }
  await fs.promises.mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  const generated = crypto.randomBytes(32);
  await fs.promises.writeFile(keyPath, `${generated.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

async function loadExistingHmacKey(options?: ExecAuditOptions): Promise<Buffer | null> {
  if (options?.hmacKey) {
    return typeof options.hmacKey === 'string'
      ? Buffer.from(options.hmacKey, 'utf8')
      : options.hmacKey;
  }
  const keyPath = options?.keyPath ?? resolveDefaultHmacKeyPath();
  if (!fs.existsSync(keyPath)) {
    return null;
  }
  const raw = (await fs.promises.readFile(keyPath, 'utf8')).trim();
  if (/^[0-9a-f]{64,}$/i.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  return Buffer.from(raw, 'utf8');
}

function computeCanonicalPayload(payload: Omit<ExecAuditEntry, 'entrySha256' | 'hmacSha256'>): string {
  const fields: unknown[] = [
    payload.seq,
    payload.ts,
    payload.agentId,
    payload.taskId,
    payload.sprintId,
    payload.command,
    payload.argv,
    payload.cwd,
    payload.exitCode,
    payload.durationMs,
    payload.timedOut,
    payload.prevSha256,
  ];
  if (
    payload.treeSha256 !== undefined ||
    payload.stdoutSha256 !== undefined ||
    payload.stderrSha256 !== undefined ||
    payload.approvalDecisionId !== undefined ||
    payload.resolvedCommandPath !== undefined
  ) {
    fields.push(
      payload.treeSha256 ?? null,
      payload.stdoutSha256 ?? null,
      payload.stderrSha256 ?? null,
      payload.approvalDecisionId ?? null,
      payload.resolvedCommandPath ?? null,
    );
  }
  return JSON.stringify(fields);
}

function computeEntryHash(payload: Omit<ExecAuditEntry, 'entrySha256' | 'hmacSha256'>): string {
  return crypto.createHash('sha256').update(computeCanonicalPayload(payload), 'utf8').digest('hex');
}

function computeEntryHmac(
  payload: Omit<ExecAuditEntry, 'entrySha256' | 'hmacSha256'> & { entrySha256: string },
  key: Buffer,
): string {
  return crypto
    .createHmac('sha256', key)
    .update(`${payload.entrySha256}:${computeCanonicalPayload(payload)}`, 'utf8')
    .digest('hex');
}

/**
 * Verifies SHA-256 hash chaining and outside-workspace HMAC-SHA256 signatures across `.bhaaratxa/audit/exec.jsonl`.
 */
export async function verifyExecAuditChain(
  projectRoot: string,
  options?: ExecAuditOptions,
): Promise<ExecAuditVerification> {
  const auditPath = resolveAuditPath(projectRoot);
  if (!fs.existsSync(auditPath)) {
    return { valid: true, auditPath, entries: [], keyedHmacVerified: false };
  }

  const raw = await fs.promises.readFile(auditPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const entries: ExecAuditEntry[] = [];
  const hmacKey = await loadExistingHmacKey(options);
  let expectedPrev = GENESIS_SHA256;
  let seenKeyedEntry = false;
  let keyedCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    let parsed: ExecAuditEntry;
    try {
      parsed = JSON.parse(lines[i]!) as ExecAuditEntry;
    } catch {
      return {
        valid: false,
        auditPath,
        entries,
        keyedHmacVerified: false,
        brokenAtSeq: lineNum,
        reason: `Malformed JSON at line ${lineNum}.`,
      };
    }

    if (parsed.seq !== lineNum) {
      return {
        valid: false,
        auditPath,
        entries,
        keyedHmacVerified: false,
        brokenAtSeq: lineNum,
        reason: `Sequence gap at line ${lineNum}: expected seq=${lineNum}, got seq=${String(parsed.seq)}.`,
      };
    }

    if (parsed.prevSha256 !== expectedPrev) {
      return {
        valid: false,
        auditPath,
        entries,
        keyedHmacVerified: false,
        brokenAtSeq: parsed.seq,
        reason: `Broken prevSha256 link at seq=${parsed.seq}.`,
      };
    }

    const { entrySha256, hmacSha256, ...body } = parsed;
    const expectedHash = computeEntryHash(body);
    if (entrySha256 !== expectedHash) {
      return {
        valid: false,
        auditPath,
        entries,
        keyedHmacVerified: false,
        brokenAtSeq: parsed.seq,
        reason: `Hash mismatch at seq=${parsed.seq} (entry modified or truncated).`,
      };
    }

    if (seenKeyedEntry && typeof hmacSha256 !== 'string') {
      return {
        valid: false,
        auditPath,
        entries,
        keyedHmacVerified: false,
        brokenAtSeq: parsed.seq,
        reason: `HMAC signature stripped after keyed chain began at seq=${parsed.seq}.`,
      };
    }

    if (typeof hmacSha256 === 'string') {
      seenKeyedEntry = true;
      if (!hmacKey) {
        return {
          valid: false,
          auditPath,
          entries,
          keyedHmacVerified: false,
          brokenAtSeq: parsed.seq,
          reason: `Keyed HMAC signature present at seq=${parsed.seq} but local HMAC key (~/.bhaaratxa/${DEFAULT_HMAC_KEY_FILENAME}) is unavailable.`,
        };
      }
      const expectedMac = computeEntryHmac({ ...body, entrySha256 }, hmacKey);
      const macBuf = Buffer.from(hmacSha256, 'hex');
      const expBuf = Buffer.from(expectedMac, 'hex');
      if (macBuf.length !== expBuf.length || !crypto.timingSafeEqual(macBuf, expBuf)) {
        return {
          valid: false,
          auditPath,
          entries,
          keyedHmacVerified: false,
          brokenAtSeq: parsed.seq,
          reason: `HMAC-SHA256 verification failed at seq=${parsed.seq} (forged or re-mined without host key).`,
        };
      }
      keyedCount += 1;
    }

    entries.push(parsed);
    expectedPrev = parsed.entrySha256;
  }

  return {
    valid: true,
    auditPath,
    entries,
    keyedHmacVerified: entries.length > 0 && keyedCount === entries.length,
  };
}

/**
 * Atomically appends one secret-scrubbed, hash-chained, and outside-workspace HMAC-signed execution record.
 */
export async function appendExecAuditEntry(
  projectRoot: string,
  input: ExecAuditInput,
  options?: ExecAuditOptions,
): Promise<ExecAuditEntry> {
  const auditPath = resolveAuditPath(projectRoot);
  return withFileLock(`${auditPath}.lock`, async () => {
    await fs.promises.mkdir(path.dirname(auditPath), { recursive: true });
    const hmacKey = await loadOrCreateHmacKey(options);
    let prevSha256 = GENESIS_SHA256;
    let seq = 1;

    if (fs.existsSync(auditPath)) {
      const existing = await fs.promises.readFile(auditPath, 'utf8');
      const nonEmpty = existing.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (nonEmpty.length > 0) {
        try {
          const last = JSON.parse(nonEmpty[nonEmpty.length - 1]!) as Partial<ExecAuditEntry>;
          if (typeof last.seq === 'number' && typeof last.entrySha256 === 'string') {
            seq = last.seq + 1;
            prevSha256 = last.entrySha256;
          } else {
            seq = nonEmpty.length + 1;
          }
        } catch {
          seq = nonEmpty.length + 1;
        }
      }
    }

    const base: Omit<ExecAuditEntry, 'entrySha256' | 'hmacSha256'> = {
      seq,
      ts: new Date().toISOString(),
      agentId: input.agentId,
      taskId: input.taskId ?? null,
      sprintId: input.sprintId ?? null,
      command: scrubSecrets(input.command),
      argv: input.argv.map((arg) => scrubSecrets(arg)),
      cwd: input.cwd,
      exitCode: input.exitCode,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      timedOut: input.timedOut,
      ...(input.treeSha256 !== undefined ? { treeSha256: input.treeSha256 } : {}),
      ...(input.stdoutSha256 !== undefined ? { stdoutSha256: input.stdoutSha256 } : {}),
      ...(input.stderrSha256 !== undefined ? { stderrSha256: input.stderrSha256 } : {}),
      ...(input.approvalDecisionId !== undefined ? { approvalDecisionId: input.approvalDecisionId } : {}),
      ...(input.resolvedCommandPath !== undefined ? { resolvedCommandPath: input.resolvedCommandPath } : {}),
      prevSha256,
    };

    const entrySha256 = computeEntryHash(base);
    const hmacSha256 = computeEntryHmac({ ...base, entrySha256 }, hmacKey);
    const full: ExecAuditEntry = {
      ...base,
      entrySha256,
      hmacSha256,
    };
    await fs.promises.appendFile(auditPath, `${JSON.stringify(full)}\n`, 'utf8');
    return full;
  });
}

/** Reads verified entries or throws `BW_AUDIT_CHAIN_INVALID` fail-closed when tampering is detected. */
export async function assertVerifiedExecAuditEntries(
  projectRoot: string,
  allowTampered = false,
  options?: ExecAuditOptions,
): Promise<ExecAuditVerification> {
  const result = await verifyExecAuditChain(projectRoot, options);
  if (!result.valid && !allowTampered) {
    throw new BhaaratxaError({
      code: 'BW_AUDIT_CHAIN_INVALID',
      what: `Execution audit chain verification failed at seq=${result.brokenAtSeq ?? 'unknown'}: ${result.reason ?? 'chain broken'}.`,
      fix: 'Inspect .bhaaratxa/audit/exec.jsonl with "bw audit --verify --json" or pass "--force" only after verifying local history.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
      context: { auditPath: result.auditPath, brokenAtSeq: result.brokenAtSeq },
    });
  }
  return result;
}
