/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as ed from '@noble/ed25519';
import {
  base64ToBytes,
  bytesToBase64,
  DEFAULT_BHAARATXA_PUBLIC_KEY_B64,
  serializeLicenseSigningPayload,
  verifyLicenseEnvelope,
  type LicenseTier,
  type SignedLicenseEnvelope,
  type UnsignedLicensePayload,
} from '../src/shared/licensing';

export interface MintLicenseParams {
  tier: LicenseTier;
  email?: string;
  customerEmailHash?: string;
  privateKeyB64: string;
  expectedPublicKeyB64?: string;
  licenseId?: string;
  daysValid?: number | null;
  leaseDays?: number;
  nowMs?: number;
}

export function hashCustomerEmailSha256(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) {
    throw new Error('Expected a valid customer email address for SHA-256 identity hashing.');
  }
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

export async function mintSignedLicenseEnvelope(params: MintLicenseParams): Promise<SignedLicenseEnvelope> {
  const secretKey = base64ToBytes(params.privateKeyB64.trim());
  if (!secretKey || secretKey.length !== 32) {
    throw new Error('Signing key must decode cleanly to 32 raw Ed25519 bytes.');
  }

  const derivedPublicKey = await ed.getPublicKeyAsync(secretKey);
  const derivedPublicKeyB64 = bytesToBase64(derivedPublicKey);
  if (params.expectedPublicKeyB64 && derivedPublicKeyB64 !== params.expectedPublicKeyB64) {
    throw new Error('Signing private key does not match the embedded public verifying key.');
  }

  const customerEmailHash = params.customerEmailHash
    ? params.customerEmailHash.trim().toLowerCase()
    : params.email
      ? hashCustomerEmailSha256(params.email)
      : (() => {
          throw new Error('Provide either email or 64-hex customerEmailHash.');
        })();

  if (!/^[0-9a-f]{64}$/.test(customerEmailHash)) {
    throw new Error('customerEmailHash must be a 64-character SHA-256 hex digest.');
  }

  const nowMs = params.nowMs ?? Date.now();
  const issuedAt = new Date(nowMs).toISOString();
  const expiresAt =
    params.daysValid === null
      ? null
      : new Date(nowMs + (params.daysValid ?? 365) * 86_400_000).toISOString();
  const leaseRequiredAfter =
    typeof params.leaseDays === 'number'
      ? new Date(nowMs + params.leaseDays * 86_400_000).toISOString()
      : undefined;

  const unsigned: UnsignedLicensePayload = {
    v: 1,
    licenseId: params.licenseId?.trim() || `lic_${crypto.randomUUID()}`,
    tier: params.tier,
    customerEmailHash,
    issuedAt,
    expiresAt,
    ...(leaseRequiredAfter !== undefined ? { leaseRequiredAfter } : {}),
  };

  const payloadBytes = serializeLicenseSigningPayload(unsigned);
  const signature = await ed.signAsync(payloadBytes, secretKey);
  const envelope: SignedLicenseEnvelope = {
    ...unsigned,
    signatureB64: bytesToBase64(signature),
  };

  const verifyTargetKey = params.expectedPublicKeyB64 ?? derivedPublicKeyB64;
  const verification = await verifyLicenseEnvelope(envelope, {
    publicKeyB64: verifyTargetKey,
    nowMs,
  });
  if (!verification.valid || verification.tier !== params.tier) {
    throw new Error(`Minted envelope failed self-verification (${verification.reason ?? 'unknown'}).`);
  }

  return envelope;
}

function getArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function resolveSigningKeyFromCli(args: string[]): string {
  const keyFile = getArgValue(args, '--key-file');
  if (keyFile) {
    const resolved = path.resolve(keyFile);
    const repoRoot = path.resolve(process.cwd());
    const rel = path.relative(repoRoot, resolved);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      throw new Error('Refusing --key-file stored inside the repository tree.');
    }
    return fs.readFileSync(resolved, 'utf8').trim();
  }
  const fromEnv = process.env.BHAARATXA_SIGNING_KEY_B64?.trim();
  if (!fromEnv) {
    throw new Error('Set BHAARATXA_SIGNING_KEY_B64 or pass --key-file <outside-repo-path>.');
  }
  return fromEnv;
}

async function runCli(): Promise<void> {
  const args = process.argv.slice(2);
  const tierRaw = getArgValue(args, '--tier') ?? 'pro';
  if (tierRaw !== 'starter' && tierRaw !== 'pro' && tierRaw !== 'agency') {
    throw new Error(`Invalid --tier "${tierRaw}". Expected starter, pro, or agency.`);
  }
  const email = getArgValue(args, '--email');
  const daysRaw = getArgValue(args, '--days');
  const perpetual = args.includes('--perpetual');
  const leaseDaysRaw = getArgValue(args, '--lease-days');
  const licenseId = getArgValue(args, '--license-id');
  const outPath = getArgValue(args, '--out');

  const envelope = await mintSignedLicenseEnvelope({
    tier: tierRaw,
    ...(email ? { email } : {}),
    privateKeyB64: resolveSigningKeyFromCli(args),
    expectedPublicKeyB64: DEFAULT_BHAARATXA_PUBLIC_KEY_B64,
    daysValid: perpetual ? null : daysRaw ? Number.parseInt(daysRaw, 10) : 365,
    ...(leaseDaysRaw ? { leaseDays: Number.parseInt(leaseDaysRaw, 10) } : {}),
    ...(licenseId ? { licenseId } : {}),
  });

  const serialized = `${JSON.stringify(envelope, null, 2)}\n`;
  if (outPath) {
    fs.writeFileSync(path.resolve(outPath), serialized, 'utf8');
    console.log(`Minted ${envelope.tier} license "${envelope.licenseId}" -> ${path.resolve(outPath)}`);
  } else {
    process.stdout.write(serialized);
  }
}

const isCli = path.basename(process.argv[1] ?? '').includes('mint-license');
if (isCli) {
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
