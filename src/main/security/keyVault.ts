// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ProviderIdSchema, type ProviderId } from '@shared/busTypes';
import type { ConfiguredSecretSummary } from '@shared/ipc';
import { writeAtomic } from '../bus/atomicFs';
import { withFileLock } from '../bus/fileLock';

export interface SafeStorageBackend {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

const VaultRecordSchema = z.object({
  ciphertextB64: z.string().min(1),
  maskedLast4: z.string().max(8),
  updatedAt: z.string().min(1),
});

const KeyVaultDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  providerKeys: z.record(z.string(), VaultRecordSchema).default({}),
  licenseEnvelopeCiphertextB64: z.string().min(1).optional(),
  cloudLeaseCiphertextB64: z.string().min(1).optional(),
});

type KeyVaultDocument = z.infer<typeof KeyVaultDocumentSchema>;

const KNOWN_PROVIDERS: readonly ProviderId[] = [
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'groq',
  'airouter',
  'ollama',
];

function computeMaskedTail(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) {
    return '****';
  }
  return `••••${trimmed.slice(-4)}`;
}

/**
 * Write-only Electron `safeStorage`-backed vault for provider API keys, license envelopes,
 * and optional cloud leases. Zero public APIs ever expose plaintext secrets to preload/renderer.
 */
export class KeyVault {
  readonly vaultFilePath: string;
  private readonly backend: SafeStorageBackend;
  private doc: KeyVaultDocument | null = null;
  private docMtimeMs: number | null = null;
  private docSize: number | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(userDataDir: string, backend: SafeStorageBackend, filename = 'bhaaratxa-keys.vault.json') {
    this.vaultFilePath = path.join(path.resolve(userDataDir), filename);
    this.backend = backend;
  }

  private assertEncryptionReady(): void {
    if (!this.backend.isEncryptionAvailable()) {
      throw new Error(
        'OS safeStorage encryption is unavailable; refusing insecure plaintext credential persistence.',
      );
    }
  }

  private async loadDoc(): Promise<KeyVaultDocument> {
    let stat: fs.Stats | null = null;
    try {
      stat = await fs.promises.stat(this.vaultFilePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error(
          `Failed reading key vault "${this.vaultFilePath}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (stat === null) {
      const fresh: KeyVaultDocument = {
        schemaVersion: 1,
        providerKeys: {},
      };
      this.doc = fresh;
      this.docMtimeMs = null;
      this.docSize = null;
      return fresh;
    }

    if (this.doc !== null && this.docMtimeMs === stat.mtimeMs && this.docSize === stat.size) {
      return this.doc;
    }

    try {
      const rawText = await fs.promises.readFile(this.vaultFilePath, 'utf8');
      const parsed = KeyVaultDocumentSchema.parse(JSON.parse(rawText));
      this.doc = parsed;
      this.docMtimeMs = stat.mtimeMs;
      this.docSize = stat.size;
      return parsed;
    } catch (err) {
      throw new Error(`Failed reading key vault "${this.vaultFilePath}": ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private enqueueWrite(fn: (doc: KeyVaultDocument) => void): Promise<void> {
    const task = this.writeChain.then(async () => {
      await withFileLock(`${this.vaultFilePath}.lock`, async () => {
        // Re-read inside the cross-process lock so Desktop and CLI writers never
        // clobber each other's encrypted records.
        this.doc = null;
        this.docMtimeMs = null;
        this.docSize = null;
        const doc = await this.loadDoc();
        fn(doc);
        await writeAtomic(this.vaultFilePath, `${JSON.stringify(doc, null, 2)}\n`);
        this.doc = doc;
        this.docMtimeMs = null;
        this.docSize = null;
      });
    });
    this.writeChain = task.catch(() => undefined);
    return task;
  }

  /** Encrypts and persists an API key for `provider`; caller retains write-only guarantees. */
  async setProviderKey(provider: ProviderId, plaintextApiKey: string): Promise<void> {
    ProviderIdSchema.parse(provider);
    if (typeof plaintextApiKey !== 'string' || plaintextApiKey.trim().length === 0) {
      throw new Error('API key must be a non-empty string.');
    }
    this.assertEncryptionReady();
    const cipherBuf = this.backend.encryptString(plaintextApiKey.trim());
    const maskedLast4 = computeMaskedTail(plaintextApiKey);
    const updatedAt = new Date().toISOString();

    await this.enqueueWrite((doc) => {
      doc.providerKeys[provider] = {
        ciphertextB64: cipherBuf.toString('base64'),
        maskedLast4,
        updatedAt,
      };
    });
  }

  /** Returns true when a secret record exists for `provider` without decrypting it. */
  async hasProviderKey(provider: ProviderId): Promise<boolean> {
    ProviderIdSchema.parse(provider);
    const doc = await this.loadDoc();
    return doc.providerKeys[provider] !== undefined;
  }

  /** Returns strictly masked configuration summaries safe for renderer IPC exposure. */
  async listConfigured(): Promise<ConfiguredSecretSummary[]> {
    const doc = await this.loadDoc();
    const encrypted = this.backend.isEncryptionAvailable();
    const results: ConfiguredSecretSummary[] = [];
    for (const provider of KNOWN_PROVIDERS) {
      const rec = doc.providerKeys[provider];
      if (rec) {
        results.push({
          provider,
          maskedLast4: rec.maskedLast4,
          isEncrypted: encrypted,
        });
      }
    }
    return results;
  }

  async clearProviderKey(provider: ProviderId): Promise<void> {
    ProviderIdSchema.parse(provider);
    await this.enqueueWrite((doc) => {
      delete doc.providerKeys[provider];
    });
  }

  /**
   * Internal Main-process-only decryption helper used transiently immediately prior
   * to outbound HTTPS requests. Never bind to an IPC handler.
   */
  async getDecryptedProviderKey(provider: ProviderId): Promise<string | null> {
    ProviderIdSchema.parse(provider);
    const doc = await this.loadDoc();
    const rec = doc.providerKeys[provider];
    if (!rec) {
      return null;
    }
    this.assertEncryptionReady();
    const cipherBuf = Buffer.from(rec.ciphertextB64, 'base64');
    return this.backend.decryptString(cipherBuf);
  }

  async setLicenseEnvelope(rawEnvelopeJson: string): Promise<void> {
    this.assertEncryptionReady();
    const cipherBuf = this.backend.encryptString(rawEnvelopeJson);
    await this.enqueueWrite((doc) => {
      doc.licenseEnvelopeCiphertextB64 = cipherBuf.toString('base64');
    });
  }

  async getLicenseEnvelope(): Promise<string | null> {
    const doc = await this.loadDoc();
    if (!doc.licenseEnvelopeCiphertextB64) {
      return null;
    }
    this.assertEncryptionReady();
    return this.backend.decryptString(Buffer.from(doc.licenseEnvelopeCiphertextB64, 'base64'));
  }

  async clearLicenseEnvelope(): Promise<void> {
    await this.enqueueWrite((doc) => {
      delete doc.licenseEnvelopeCiphertextB64;
    });
  }
}
