// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BhaaratxaError, scrubSecrets } from '@shared/errors';
import { withFileLock } from '../bus/fileLock';

export const EXEC_AUDIT_REL_PATH = '.bhaaratxa/audit/exec.jsonl';
const GENESIS_SHA256 = '0'.repeat(64);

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
  prevSha256: string;
  entrySha256: string;
}

export interface ExecAuditVerification {
  valid: boolean;
  auditPath: string;
  entries: ExecAuditEntry[];
  brokenAtSeq?: number;
  reason?: string;
}

function resolveAuditPath(projectRoot: string): string {
  return path.join(projectRoot, '.bhaaratxa', 'audit', 'exec.jsonl');
}

function computeEntryHash(payload: Omit<ExecAuditEntry, 'entrySha256'>): string {
  const canonical = JSON.stringify([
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
  ]);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Verifies the SHA-256 hash chain and parses every entry in `.bhaaratxa/audit/exec.jsonl`.
 */
export async function verifyExecAuditChain(projectRoot: string): Promise<ExecAuditVerification> {
  const auditPath = resolveAuditPath(projectRoot);
  if (!fs.existsSync(auditPath)) {
    return { valid: true, auditPath, entries: [] };
  }

  const raw = await fs.promises.readFile(auditPath, 'utf8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const entries: ExecAuditEntry[] = [];
  let expectedPrev = GENESIS_SHA256;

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
        brokenAtSeq: lineNum,
        reason: `Malformed JSON at line ${lineNum}.`,
      };
    }

    if (parsed.seq !== lineNum) {
      return {
        valid: false,
        auditPath,
        entries,
        brokenAtSeq: lineNum,
        reason: `Sequence gap at line ${lineNum}: expected seq=${lineNum}, got seq=${String(parsed.seq)}.`,
      };
    }

    if (parsed.prevSha256 !== expectedPrev) {
      return {
        valid: false,
        auditPath,
        entries,
        brokenAtSeq: parsed.seq,
        reason: `Broken prevSha256 link at seq=${parsed.seq}.`,
      };
    }

    const { entrySha256, ...body } = parsed;
    const expectedHash = computeEntryHash(body);
    if (entrySha256 !== expectedHash) {
      return {
        valid: false,
        auditPath,
        entries,
        brokenAtSeq: parsed.seq,
        reason: `Hash mismatch at seq=${parsed.seq} (entry modified or truncated).`,
      };
    }

    entries.push(parsed);
    expectedPrev = parsed.entrySha256;
  }

  return { valid: true, auditPath, entries };
}

/**
 * Atomically appends one secret-scrubbed, hash-chained execution record under cross-process lock.
 */
export async function appendExecAuditEntry(
  projectRoot: string,
  input: ExecAuditInput,
): Promise<ExecAuditEntry> {
  const auditPath = resolveAuditPath(projectRoot);
  return withFileLock(`${auditPath}.lock`, async () => {
    await fs.promises.mkdir(path.dirname(auditPath), { recursive: true });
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

    const base: Omit<ExecAuditEntry, 'entrySha256'> = {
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
      prevSha256,
    };

    const full: ExecAuditEntry = {
      ...base,
      entrySha256: computeEntryHash(base),
    };
    await fs.promises.appendFile(auditPath, `${JSON.stringify(full)}\n`, 'utf8');
    return full;
  });
}

/** Reads verified entries or throws `BW_AUDIT_CHAIN_INVALID` fail-closed when tampering is detected. */
export async function assertVerifiedExecAuditEntries(
  projectRoot: string,
  allowTampered = false,
): Promise<ExecAuditVerification> {
  const result = await verifyExecAuditChain(projectRoot);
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
