// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BhaaratxaError, scrubSecrets } from '@shared/errors';
import { writeAtomic } from '../bus/atomicFs';
import { withFileLock } from '../bus/fileLock';

export const EXEC_AUDIT_REL_PATH = '.bhaaratxa/audit/exec.jsonl';
const GENESIS_SHA256 = '0'.repeat(64);
const DEFAULT_HMAC_KEY_FILENAME = 'audit-hmac.key';
const WIN32_DPAPI_SCHEME = 'win32-dpapi-current-user';
const WIN32_DPAPI_ENTROPY_B64 = Buffer.from('Bhaaratxa.Workforce.ExecAudit.v1', 'utf8').toString('base64');
const DPAPI_EXEC_TIMEOUT_MS = 8_000;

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

export interface ExecAuditDpapiAdapter {
  protect(plainBytes: Buffer): Promise<Buffer>;
  unprotect(cipherBytes: Buffer): Promise<Buffer>;
}

export interface ExecAuditOptions {
  hmacKey?: Buffer | string;
  keyPath?: string;
  dpapi?: ExecAuditDpapiAdapter;
  platform?: NodeJS.Platform;
}

interface DpapiKeyEnvelope {
  schemaVersion: 1;
  scheme: typeof WIN32_DPAPI_SCHEME;
  ciphertextB64: string;
}

interface LoadedHmacKey {
  key: Buffer;
  callerOwned: boolean;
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

async function runWin32DpapiPowershell(operation: 'Protect' | 'Unprotect', inputBytes: Buffer): Promise<Buffer> {
  const script =
    operation === 'Protect'
      ? [
          'Add-Type -AssemblyName System.Security',
          '$raw = [Convert]::FromBase64String($env:BW_DPAPI_PAYLOAD_B64)',
          '$ent = [Convert]::FromBase64String($env:BW_DPAPI_ENTROPY_B64)',
          '$res = [System.Security.Cryptography.ProtectedData]::Protect($raw, $ent, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
          '[Console]::Out.Write([Convert]::ToBase64String($res))',
        ].join('; ')
      : [
          'Add-Type -AssemblyName System.Security',
          '$enc = [Convert]::FromBase64String($env:BW_DPAPI_PAYLOAD_B64)',
          '$ent = [Convert]::FromBase64String($env:BW_DPAPI_ENTROPY_B64)',
          '$res = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $ent, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
          '[Console]::Out.Write([Convert]::ToBase64String($res))',
        ].join('; ');

  const stdoutB64 = await new Promise<string>((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        timeout: DPAPI_EXEC_TIMEOUT_MS,
        windowsHide: true,
        env: {
          ...process.env,
          BW_DPAPI_PAYLOAD_B64: inputBytes.toString('base64'),
          BW_DPAPI_ENTROPY_B64: WIN32_DPAPI_ENTROPY_B64,
        },
      },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(stdout.trim());
      },
    );
  });

  if (!stdoutB64 || !/^[A-Za-z0-9+/=]+$/.test(stdoutB64)) {
    throw new BhaaratxaError({
      code: 'BW_AUDIT_KEY_UNAVAILABLE',
      what: `Windows DPAPI ${operation.toLowerCase()} returned an invalid or empty payload.`,
      fix: 'Verify local Windows user DPAPI profile access or re-provision the audit HMAC key outside the workspace.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
    });
  }
  const out = Buffer.from(stdoutB64, 'base64');
  if (out.length === 0) {
    throw new BhaaratxaError({
      code: 'BW_AUDIT_KEY_UNAVAILABLE',
      what: `Windows DPAPI ${operation.toLowerCase()} decoded zero bytes.`,
      fix: 'Verify local Windows user DPAPI profile access or remove the corrupted audit key file.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
    });
  }
  return out;
}

const DEFAULT_WIN32_DPAPI: ExecAuditDpapiAdapter = {
  protect: (plainBytes) => runWin32DpapiPowershell('Protect', plainBytes),
  unprotect: (cipherBytes) => runWin32DpapiPowershell('Unprotect', cipherBytes),
};

function makeAuditKeyError(what: string, cause?: unknown): BhaaratxaError {
  return new BhaaratxaError({
    code: 'BW_AUDIT_KEY_UNAVAILABLE',
    what,
    fix: 'Ensure local OS credential/DPAPI protection is functioning and inspect ~/.bhaaratxa/audit-hmac.key for corruption.',
    recovery: { safeToRetry: false, sideEffects: 'none' },
    cause,
  });
}

function parseDpapiEnvelope(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) {
    return null;
  }
  let parsed: Partial<DpapiKeyEnvelope>;
  try {
    parsed = JSON.parse(trimmed) as Partial<DpapiKeyEnvelope>;
  } catch (err) {
    throw makeAuditKeyError('Audit HMAC key envelope contains malformed JSON.', err);
  }
  if (
    parsed.schemaVersion !== 1 ||
    parsed.scheme !== WIN32_DPAPI_SCHEME ||
    typeof parsed.ciphertextB64 !== 'string'
  ) {
    throw makeAuditKeyError('Audit HMAC key JSON envelope failed schema validation.');
  }
  const cleanB64 = parsed.ciphertextB64.trim();
  if (!cleanB64 || !/^[A-Za-z0-9+/=]+$/.test(cleanB64)) {
    throw makeAuditKeyError('Audit HMAC key JSON envelope has empty or invalid base64 ciphertext.');
  }
  const cipherBytes = Buffer.from(cleanB64, 'base64');
  if (cipherBytes.length === 0) {
    throw makeAuditKeyError('Audit HMAC key JSON envelope decoded empty ciphertext.');
  }
  return cipherBytes;
}

function parseLegacyPlaintextKey(trimmed: string): Buffer {
  if (!trimmed) {
    throw makeAuditKeyError('Audit HMAC key file exists but is empty.');
  }
  if (/^[0-9a-f]{64,}$/i.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  return Buffer.from(trimmed, 'utf8');
}

async function unprotectKeyBytes(cipherBytes: Buffer, dpapi: ExecAuditDpapiAdapter): Promise<Buffer> {
  let plain: Buffer;
  try {
    plain = await dpapi.unprotect(cipherBytes);
  } catch (err) {
    if (err instanceof BhaaratxaError) throw err;
    throw makeAuditKeyError('Failed to decrypt DPAPI-protected audit HMAC key.', err);
  }
  if (plain.length === 0) {
    throw makeAuditKeyError('DPAPI-unprotected audit HMAC key is empty.');
  }
  return plain;
}

async function persistProtectedKeyEnvelope(
  keyPath: string,
  plainKey: Buffer,
  dpapi: ExecAuditDpapiAdapter,
): Promise<void> {
  let cipherBytes: Buffer;
  try {
    cipherBytes = await dpapi.protect(plainKey);
  } catch (err) {
    if (err instanceof BhaaratxaError) throw err;
    throw makeAuditKeyError('Failed to encrypt audit HMAC key with OS DPAPI.', err);
  }
  if (cipherBytes.length === 0) {
    throw makeAuditKeyError('OS DPAPI produced empty ciphertext for audit HMAC key.');
  }
  const envelope: DpapiKeyEnvelope = {
    schemaVersion: 1,
    scheme: WIN32_DPAPI_SCHEME,
    ciphertextB64: cipherBytes.toString('base64'),
  };
  await writeAtomic(keyPath, `${JSON.stringify(envelope, null, 2)}\n`);
}

function shouldUseDpapi(options?: ExecAuditOptions): boolean {
  if (options?.dpapi) return true;
  const platform = options?.platform ?? process.platform;
  return platform === 'win32';
}

async function loadOrCreateHmacKey(options?: ExecAuditOptions): Promise<LoadedHmacKey> {
  if (options?.hmacKey) {
    const key = typeof options.hmacKey === 'string' ? Buffer.from(options.hmacKey, 'utf8') : options.hmacKey;
    return { key, callerOwned: true };
  }
  const keyPath = options?.keyPath ?? resolveDefaultHmacKeyPath();
  const useDpapi = shouldUseDpapi(options);
  const dpapi = options?.dpapi ?? DEFAULT_WIN32_DPAPI;

  return withFileLock(`${keyPath}.lock`, async () => {
    if (fs.existsSync(keyPath)) {
      const raw = await fs.promises.readFile(keyPath, 'utf8');
      const trimmed = raw.trim();
      const envelopeCipher = parseDpapiEnvelope(trimmed);
      if (envelopeCipher) {
        if (!useDpapi) {
          throw makeAuditKeyError('DPAPI-protected audit HMAC key cannot be unwrapped on non-Win32 host.');
        }
        const key = await unprotectKeyBytes(envelopeCipher, dpapi);
        return { key, callerOwned: false };
      }

      const legacyKey = parseLegacyPlaintextKey(trimmed);
      if (useDpapi) {
        await persistProtectedKeyEnvelope(keyPath, legacyKey, dpapi);
      }
      return { key: legacyKey, callerOwned: false };
    }

    await fs.promises.mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 });
    const generated = crypto.randomBytes(32);
    if (useDpapi) {
      try {
        await persistProtectedKeyEnvelope(keyPath, generated, dpapi);
      } catch (err) {
        generated.fill(0);
        throw err;
      }
    } else {
      await fs.promises.writeFile(keyPath, `${generated.toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });
    }
    return { key: generated, callerOwned: false };
  });
}

async function loadExistingHmacKey(options?: ExecAuditOptions): Promise<LoadedHmacKey | null> {
  if (options?.hmacKey) {
    const key = typeof options.hmacKey === 'string' ? Buffer.from(options.hmacKey, 'utf8') : options.hmacKey;
    return { key, callerOwned: true };
  }
  const keyPath = options?.keyPath ?? resolveDefaultHmacKeyPath();
  if (!fs.existsSync(keyPath)) {
    return null;
  }
  const useDpapi = shouldUseDpapi(options);
  const dpapi = options?.dpapi ?? DEFAULT_WIN32_DPAPI;

  return withFileLock(`${keyPath}.lock`, async () => {
    if (!fs.existsSync(keyPath)) {
      return null;
    }
    const raw = await fs.promises.readFile(keyPath, 'utf8');
    const trimmed = raw.trim();
    const envelopeCipher = parseDpapiEnvelope(trimmed);
    if (envelopeCipher) {
      if (!useDpapi) {
        throw makeAuditKeyError('DPAPI-protected audit HMAC key cannot be unwrapped on non-Win32 host.');
      }
      const key = await unprotectKeyBytes(envelopeCipher, dpapi);
      return { key, callerOwned: false };
    }
    return { key: parseLegacyPlaintextKey(trimmed), callerOwned: false };
  });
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
  let loadedKey: LoadedHmacKey | null = null;
  try {
    loadedKey = await loadExistingHmacKey(options);
  } catch (err) {
    if (err instanceof BhaaratxaError) {
      return {
        valid: false,
        auditPath,
        entries,
        keyedHmacVerified: false,
        brokenAtSeq: 1,
        reason: err.envelope.what,
      };
    }
    throw err;
  }

  let expectedPrev = GENESIS_SHA256;
  let seenKeyedEntry = false;
  let keyedCount = 0;

  try {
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
        if (!loadedKey) {
          return {
            valid: false,
            auditPath,
            entries,
            keyedHmacVerified: false,
            brokenAtSeq: parsed.seq,
            reason: `Keyed HMAC signature present at seq=${parsed.seq} but local HMAC key (~/.bhaaratxa/${DEFAULT_HMAC_KEY_FILENAME}) is unavailable.`,
          };
        }
        const expectedMac = computeEntryHmac({ ...body, entrySha256 }, loadedKey.key);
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
  } finally {
    if (loadedKey && !loadedKey.callerOwned) {
      loadedKey.key.fill(0);
    }
  }
}

function parseLastValidChainTail(
  existingText: string,
  auditPath: string,
): { seq: number; prevSha256: string } {
  const nonEmpty = existingText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (nonEmpty.length === 0) {
    return { seq: 1, prevSha256: GENESIS_SHA256 };
  }
  let last: Partial<ExecAuditEntry>;
  try {
    last = JSON.parse(nonEmpty[nonEmpty.length - 1]!) as Partial<ExecAuditEntry>;
  } catch (err) {
    throw new BhaaratxaError({
      code: 'BW_AUDIT_CHAIN_INVALID',
      what: 'Execution audit ledger tail contains malformed JSON and cannot accept new entries safely.',
      fix: 'Inspect .bhaaratxa/audit/exec.jsonl with "bw audit --verify --json" and repair or archive the corrupted ledger.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
      context: { auditPath, lineCount: nonEmpty.length },
      cause: err,
    });
  }
  if (
    typeof last.seq !== 'number' ||
    !Number.isInteger(last.seq) ||
    last.seq < 1 ||
    typeof last.entrySha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(last.entrySha256)
  ) {
    throw new BhaaratxaError({
      code: 'BW_AUDIT_CHAIN_INVALID',
      what: 'Execution audit ledger tail entry is missing a valid seq or entrySha256 link.',
      fix: 'Inspect .bhaaratxa/audit/exec.jsonl with "bw audit --verify --json" before running commands.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
      context: { auditPath, lineCount: nonEmpty.length },
    });
  }
  return { seq: last.seq + 1, prevSha256: last.entrySha256 };
}

/**
 * Verifies pre-execution that `.bhaaratxa/audit/exec.jsonl` is writable, chain-intact,
 * and backed by an accessible DPAPI/OS-protected HMAC key before spawning commands.
 */
export async function prepareExecAuditWrite(
  projectRoot: string,
  options?: ExecAuditOptions,
): Promise<void> {
  const auditPath = resolveAuditPath(projectRoot);
  try {
    await withFileLock(`${auditPath}.lock`, async () => {
      await fs.promises.mkdir(path.dirname(auditPath), { recursive: true });
      const loadedKey = await loadOrCreateHmacKey(options);
      try {
        if (fs.existsSync(auditPath)) {
          const handle = await fs.promises.open(auditPath, 'a');
          await handle.close();
          const existing = await fs.promises.readFile(auditPath, 'utf8');
          parseLastValidChainTail(existing, auditPath);
        }
      } finally {
        if (!loadedKey.callerOwned) {
          loadedKey.key.fill(0);
        }
      }
    });
  } catch (err) {
    if (err instanceof BhaaratxaError) {
      throw err;
    }
    throw new BhaaratxaError({
      code: 'BW_AUDIT_WRITE_FAILED',
      what: `Pre-execution audit readiness check failed for "${auditPath}".`,
      fix: 'Ensure the .bhaaratxa/audit directory is writable and not blocked by read-only permissions or locks.',
      recovery: { safeToRetry: true, sideEffects: 'none' },
      context: { auditPath },
      cause: err,
    });
  }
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
  try {
    return await withFileLock(`${auditPath}.lock`, async () => {
      await fs.promises.mkdir(path.dirname(auditPath), { recursive: true });
      const loadedKey = await loadOrCreateHmacKey(options);
      try {
        let prevSha256 = GENESIS_SHA256;
        let seq = 1;

        if (fs.existsSync(auditPath)) {
          const existing = await fs.promises.readFile(auditPath, 'utf8');
          const tail = parseLastValidChainTail(existing, auditPath);
          seq = tail.seq;
          prevSha256 = tail.prevSha256;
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
        const hmacSha256 = computeEntryHmac({ ...base, entrySha256 }, loadedKey.key);
        const full: ExecAuditEntry = {
          ...base,
          entrySha256,
          hmacSha256,
        };
        await fs.promises.appendFile(auditPath, `${JSON.stringify(full)}\n`, 'utf8');
        return full;
      } finally {
        if (!loadedKey.callerOwned) {
          loadedKey.key.fill(0);
        }
      }
    });
  } catch (err) {
    if (err instanceof BhaaratxaError) {
      throw err;
    }
    throw new BhaaratxaError({
      code: 'BW_AUDIT_WRITE_FAILED',
      what: `Failed to append execution audit record to "${auditPath}".`,
      fix: 'Check disk space, file permissions, and lock ownership on .bhaaratxa/audit/exec.jsonl.',
      recovery: { safeToRetry: false, sideEffects: 'partial' },
      context: { auditPath },
      cause: err,
    });
  }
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
