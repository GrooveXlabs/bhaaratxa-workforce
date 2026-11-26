/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import * as ed from '@noble/ed25519';
import { z } from 'zod';

export type LicenseTier = 'starter' | 'pro' | 'agency';

export interface TierCapabilities {
  readonly tier: LicenseTier;
  readonly maxAgents: number;
  readonly freeOpenCode: boolean;
  readonly byokNativeApi: boolean;
  readonly multiProjectFloors: boolean;
  readonly scheduledWebhooks24x7: boolean;
  readonly floatingCaptureCompanion: boolean;
  readonly clientLiveShareLink: boolean;
}

export const TIER_MATRIX: Record<LicenseTier, TierCapabilities> = {
  starter: {
    tier: 'starter',
    maxAgents: 3,
    freeOpenCode: true,
    byokNativeApi: true,
    multiProjectFloors: false,
    scheduledWebhooks24x7: false,
    floatingCaptureCompanion: false,
    clientLiveShareLink: false,
  },
  pro: {
    tier: 'pro',
    maxAgents: Number.POSITIVE_INFINITY,
    freeOpenCode: true,
    byokNativeApi: true,
    multiProjectFloors: true,
    scheduledWebhooks24x7: true,
    floatingCaptureCompanion: true,
    clientLiveShareLink: true,
  },
  agency: {
    tier: 'agency',
    maxAgents: Number.POSITIVE_INFINITY,
    freeOpenCode: true,
    byokNativeApi: true,
    multiProjectFloors: true,
    scheduledWebhooks24x7: true,
    floatingCaptureCompanion: true,
    clientLiveShareLink: true,
  },
};

const LicenseTierSchema = z.enum(['starter', 'pro', 'agency']);
const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/i, 'Expected lowercase/uppercase 64-hex SHA-256 hash');
const IsoStringSchema = z
  .string()
  .refine((val) => !Number.isNaN(Date.parse(val)), 'Expected valid ISO-8601 date string');

export const SignedLicenseEnvelopeSchema = z.strictObject({
  v: z.literal(1),
  licenseId: z.string().min(1).max(128),
  tier: LicenseTierSchema,
  customerEmailHash: Sha256HexSchema,
  issuedAt: IsoStringSchema,
  expiresAt: IsoStringSchema.nullable(),
  leaseRequiredAfter: IsoStringSchema.optional(),
  signatureB64: z.string().min(64).max(256),
});

export type SignedLicenseEnvelope = z.infer<typeof SignedLicenseEnvelopeSchema>;
export type UnsignedLicensePayload = Omit<SignedLicenseEnvelope, 'signatureB64'>;

export type LicenseValidationReason =
  | 'none'
  | 'invalid_signature'
  | 'expired'
  | 'malformed'
  | 'lease_stale';

export interface LicenseValidationResult {
  readonly valid: boolean;
  readonly tier: LicenseTier;
  readonly capabilities: TierCapabilities;
  readonly reason?: LicenseValidationReason;
}

export interface VerifyLicenseOptions {
  /** Override public Ed25519 verifying key (base64, 32 bytes). Defaults to embedded production key. */
  publicKeyB64?: string;
  /** Override current timestamp (epoch ms) for deterministic expiration checks. */
  nowMs?: number;
  /** When true, enforces `leaseRequiredAfter` freshness for cloud-gated capabilities. */
  requireFreshCloudLease?: boolean;
}

/**
 * Embedded Bhaaratxa Workforce Ed25519 production verifying public key (32 bytes, base64).
 * Corresponding offline signing private key is never bundled in client artifacts.
 */
export const DEFAULT_BHAARATXA_PUBLIC_KEY_B64 = '11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=';

const textEncoder = new TextEncoder();

/** Encodes raw bytes to Base64 using strictly isomorphic Web/JS primitives (zero Node globals). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/** Decodes strict Base64 into bytes without Node built-ins; returns null on invalid encoding. */
export function base64ToBytes(encoded: string): Uint8Array | null {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length % 4 !== 0) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    return null;
  }
  try {
    const binary = atob(encoded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Produces deterministic UTF-8 canonical bytes for the signed fields of a license envelope.
 */
export function serializeLicenseSigningPayload(payload: UnsignedLicensePayload): Uint8Array {
  const canonical: Record<string, unknown> = {
    customerEmailHash: payload.customerEmailHash,
    expiresAt: payload.expiresAt,
    issuedAt: payload.issuedAt,
    licenseId: payload.licenseId,
    tier: payload.tier,
    v: payload.v,
  };
  if (payload.leaseRequiredAfter !== undefined) {
    canonical.leaseRequiredAfter = payload.leaseRequiredAfter;
  }
  const sortedKeys = Object.keys(canonical).sort((a, b) => a.localeCompare(b));
  const encodedParts = sortedKeys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(canonical[k])}`);
  return textEncoder.encode(`{${encodedParts.join(',')}}`);
}

function failClosed(reason: LicenseValidationReason): LicenseValidationResult {
  return {
    valid: false,
    tier: 'starter',
    capabilities: TIER_MATRIX.starter,
    reason,
  };
}

/**
 * Cryptographically validates a `SignedLicenseEnvelope` via pure-ESM `@noble/ed25519` (zero `node:*` imports).
 * Any missing, malformed, tampered, signature-invalid, expired, or lease-stale envelope
 * ALWAYS fails closed to `starter` (`maxAgents: 3`).
 */
export async function verifyLicenseEnvelope(
  rawEnvelope: unknown,
  options: VerifyLicenseOptions = {},
): Promise<LicenseValidationResult> {
  if (rawEnvelope === null || rawEnvelope === undefined) {
    return failClosed('none');
  }

  let candidate: unknown = rawEnvelope;
  if (typeof rawEnvelope === 'string') {
    try {
      candidate = JSON.parse(rawEnvelope);
    } catch {
      return failClosed('malformed');
    }
  }

  const parsed = SignedLicenseEnvelopeSchema.safeParse(candidate);
  if (!parsed.success) {
    return failClosed('malformed');
  }

  const envelope = parsed.data;
  const sigBytes = base64ToBytes(envelope.signatureB64);
  const pubKeyBytes = base64ToBytes(options.publicKeyB64 ?? DEFAULT_BHAARATXA_PUBLIC_KEY_B64);

  if (!sigBytes || sigBytes.length !== 64 || !pubKeyBytes || pubKeyBytes.length !== 32) {
    return failClosed('malformed');
  }

  const signingPayload: UnsignedLicensePayload = {
    v: envelope.v,
    licenseId: envelope.licenseId,
    tier: envelope.tier,
    customerEmailHash: envelope.customerEmailHash,
    issuedAt: envelope.issuedAt,
    expiresAt: envelope.expiresAt,
    ...(envelope.leaseRequiredAfter !== undefined
      ? { leaseRequiredAfter: envelope.leaseRequiredAfter }
      : {}),
  };

  let signatureValid = false;
  try {
    const messageBytes = serializeLicenseSigningPayload(signingPayload);
    signatureValid = await ed.verifyAsync(sigBytes, messageBytes, pubKeyBytes, { zip215: false });
  } catch {
    return failClosed('invalid_signature');
  }

  if (!signatureValid) {
    return failClosed('invalid_signature');
  }

  const nowMs = options.nowMs ?? Date.now();
  if (envelope.expiresAt !== null) {
    const expiresAtMs = Date.parse(envelope.expiresAt);
    if (Number.isNaN(expiresAtMs) || nowMs >= expiresAtMs) {
      return failClosed('expired');
    }
  }

  if (options.requireFreshCloudLease && envelope.leaseRequiredAfter !== undefined) {
    const leaseDeadlineMs = Date.parse(envelope.leaseRequiredAfter);
    if (Number.isNaN(leaseDeadlineMs) || nowMs >= leaseDeadlineMs) {
      return failClosed('lease_stale');
    }
  }

  return {
    valid: true,
    tier: envelope.tier,
    capabilities: TIER_MATRIX[envelope.tier],
  };
}

/** Checks whether hiring another agent is allowed under validated license capabilities. */
export function canHireAnotherAgent(activeAgentCount: number, capabilities: TierCapabilities): boolean {
  if (!Number.isFinite(activeAgentCount) || activeAgentCount < 0) {
    return false;
  }
  return activeAgentCount < capabilities.maxAgents;
}
