/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import fs from 'node:fs';
import path from 'node:path';
import * as ed from '@noble/ed25519';
import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  base64ToBytes,
  canHireAnotherAgent,
  DEFAULT_BHAARATXA_PUBLIC_KEY_B64,
  serializeLicenseSigningPayload,
  TIER_MATRIX,
  verifyLicenseEnvelope,
  type SignedLicenseEnvelope,
  type UnsignedLicensePayload,
} from '@shared/licensing';
import { hashCustomerEmailSha256, mintSignedLicenseEnvelope } from '../scripts/mint-license';

async function issueSignedTestEnvelope(
  secretKey: Uint8Array,
  overrides: Partial<UnsignedLicensePayload> = {},
): Promise<SignedLicenseEnvelope> {
  const unsigned: UnsignedLicensePayload = {
    v: 1,
    licenseId: 'lic_test_001',
    tier: 'pro',
    customerEmailHash: 'a'.repeat(64),
    issuedAt: '2026-11-01T00:00:00.000Z',
    expiresAt: '2027-11-01T00:00:00.000Z',
    ...overrides,
  };
  const payloadBytes = serializeLicenseSigningPayload(unsigned);
  const sig = await ed.signAsync(payloadBytes, secretKey);
  return {
    ...unsigned,
    signatureB64: bytesToBase64(sig),
  };
}

describe('Phase 2 Pure-ESM @noble/ed25519 Licensing Gate', () => {
  it('enforces zero node:* or electron imports anywhere inside src/shared/', () => {
    const sharedDir = path.resolve(process.cwd(), 'src/shared');
    const files = fs.readdirSync(sharedDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const content = fs.readFileSync(path.join(sharedDir, file), 'utf8');
      const codeOnly = content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      expect(codeOnly).not.toMatch(/from\s+['"](?:node:|electron|fs|path|crypto|child_process)/);
      expect(codeOnly).not.toMatch(/\bBuffer\b|\bprocess\.(?:env|argv|cwd|pid|platform|exit|versions|nextTick)\b/);
    }
  });

  it('unlocks Pro & Agency capabilities with a valid Ed25519 signed envelope', async () => {
    const { secretKey, publicKey } = await ed.keygenAsync();
    const publicKeyB64 = bytesToBase64(publicKey);
    const nowMs = Date.parse('2026-11-25T12:00:00.000Z');

    const proEnvelope = await issueSignedTestEnvelope(secretKey, { tier: 'pro' });
    const proRes = await verifyLicenseEnvelope(proEnvelope, { publicKeyB64, nowMs });
    expect(proRes.valid).toBe(true);
    expect(proRes.tier).toBe('pro');
    expect(proRes.capabilities.maxAgents).toBe(Number.POSITIVE_INFINITY);
    expect(proRes.capabilities.multiProjectFloors).toBe(true);
    expect(proRes.capabilities.scheduledWebhooks24x7).toBe(true);
    expect(proRes.capabilities.clientLiveShareLink).toBe(true);
    expect(canHireAnotherAgent(50, proRes.capabilities)).toBe(true);

    const agencyEnvelope = await issueSignedTestEnvelope(secretKey, { tier: 'agency', expiresAt: null });
    const agencyRes = await verifyLicenseEnvelope(JSON.stringify(agencyEnvelope), { publicKeyB64, nowMs });
    expect(agencyRes.valid).toBe(true);
    expect(agencyRes.tier).toBe('agency');
    expect(agencyRes.capabilities.floatingCaptureCompanion).toBe(true);
  });

  it('fails closed to starter (maxAgents: 3) on missing, tampered, malformed, wrong-key, or expired envelopes', async () => {
    const { secretKey, publicKey } = await ed.keygenAsync();
    const wrongKeys = await ed.keygenAsync();
    const publicKeyB64 = bytesToBase64(publicKey);
    const nowMs = Date.parse('2026-11-25T12:00:00.000Z');

    // Missing / null
    const noneRes = await verifyLicenseEnvelope(null, { publicKeyB64, nowMs });
    expect(noneRes).toEqual({
      valid: false,
      tier: 'starter',
      capabilities: TIER_MATRIX.starter,
      reason: 'none',
    });
    expect(canHireAnotherAgent(2, noneRes.capabilities)).toBe(true);
    expect(canHireAnotherAgent(3, noneRes.capabilities)).toBe(false);

    // Tampered tier claim without re-signing
    const validStarter = await issueSignedTestEnvelope(secretKey, { tier: 'starter' });
    const tampered = { ...validStarter, tier: 'pro' };
    const tamperedRes = await verifyLicenseEnvelope(tampered, { publicKeyB64, nowMs });
    expect(tamperedRes.valid).toBe(false);
    expect(tamperedRes.tier).toBe('starter');
    expect(tamperedRes.reason).toBe('invalid_signature');
    expect(tamperedRes.capabilities.maxAgents).toBe(3);

    // Signed by wrong private key
    const validPro = await issueSignedTestEnvelope(secretKey, { tier: 'pro' });
    const wrongKeyRes = await verifyLicenseEnvelope(validPro, {
      publicKeyB64: bytesToBase64(wrongKeys.publicKey),
      nowMs,
    });
    expect(wrongKeyRes.valid).toBe(false);
    expect(wrongKeyRes.reason).toBe('invalid_signature');

    // Malformed JSON / extra injected field (z.strictObject) / corrupted signature base64
    const malformedJson = await verifyLicenseEnvelope('{not valid json', { publicKeyB64, nowMs });
    expect(malformedJson.reason).toBe('malformed');
    expect(malformedJson.tier).toBe('starter');

    const extraField = await verifyLicenseEnvelope({ ...validPro, hacked: true }, { publicKeyB64, nowMs });
    expect(extraField.reason).toBe('malformed');
    expect(extraField.tier).toBe('starter');

    // Expired license
    const expiredEnv = await issueSignedTestEnvelope(secretKey, {
      tier: 'pro',
      expiresAt: '2026-11-20T00:00:00.000Z',
    });
    const expiredRes = await verifyLicenseEnvelope(expiredEnv, { publicKeyB64, nowMs });
    expect(expiredRes.valid).toBe(false);
    expect(expiredRes.tier).toBe('starter');
    expect(expiredRes.reason).toBe('expired');

    // Stale optional online cloud lease when cloud enforcement requested vs offline default
    const leaseEnv = await issueSignedTestEnvelope(secretKey, {
      tier: 'pro',
      expiresAt: null,
      leaseRequiredAfter: '2026-11-24T00:00:00.000Z',
    });
    const offlineOk = await verifyLicenseEnvelope(leaseEnv, { publicKeyB64, nowMs });
    expect(offlineOk.valid).toBe(true);
    expect(offlineOk.tier).toBe('pro');

    const cloudLeaseStale = await verifyLicenseEnvelope(leaseEnv, {
      publicKeyB64,
      nowMs,
      requireFreshCloudLease: true,
    });
    expect(cloudLeaseStale.valid).toBe(false);
    expect(cloudLeaseStale.tier).toBe('starter');
    expect(cloudLeaseStale.reason).toBe('lease_stale');
  });

  it('embeds a rotated non-RFC8032 production Ed25519 public key and validates minted envelopes round-trip', async () => {
    expect(DEFAULT_BHAARATXA_PUBLIC_KEY_B64).not.toBe('11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=');
    const decoded = base64ToBytes(DEFAULT_BHAARATXA_PUBLIC_KEY_B64);
    expect(decoded).not.toBeNull();
    expect(decoded?.length).toBe(32);

    const { secretKey, publicKey } = await ed.keygenAsync();
    const privateKeyB64 = bytesToBase64(secretKey);
    const publicKeyB64 = bytesToBase64(publicKey);
    const nowMs = Date.parse('2026-11-26T00:00:00.000Z');

    const minted = await mintSignedLicenseEnvelope({
      tier: 'pro',
      email: 'Enterprise.CISO@Example.com ',
      privateKeyB64,
      expectedPublicKeyB64: publicKeyB64,
      daysValid: 365,
      leaseDays: 14,
      nowMs,
    });

    expect(minted.customerEmailHash).toBe(hashCustomerEmailSha256('enterprise.ciso@example.com'));
    const verified = await verifyLicenseEnvelope(minted, { publicKeyB64, nowMs });
    expect(verified.valid).toBe(true);
    expect(verified.tier).toBe('pro');
    expect(verified.capabilities.maxAgents).toBe(Number.POSITIVE_INFINITY);

    await expect(
      mintSignedLicenseEnvelope({
        tier: 'pro',
        email: 'user@example.com',
        privateKeyB64,
        expectedPublicKeyB64: DEFAULT_BHAARATXA_PUBLIC_KEY_B64,
      }),
    ).rejects.toThrowError(/does not match/);
  });
});
