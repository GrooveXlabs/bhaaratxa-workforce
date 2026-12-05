// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { writeAtomic } from '../bus/atomicFs';
import { withFileLock } from '../bus/fileLock';

export interface TrustedRepoRecord {
  canonicalPath: string;
  allowRepoTests: boolean;
  trustedAt: string;
}

export interface ModelPricingOverride {
  inputPerM: number;
  outputPerM: number;
}

export interface OsUserConfigDocument {
  schemaVersion: 1;
  executionConsentAccepted: boolean;
  executionConsentAcceptedAt?: string;
  skippedUpdateVersion?: string;
  allowPrerelease: boolean;
  trustedRepos: Record<string, TrustedRepoRecord>;
  safeCommands: string[];
  pricingOverrides: Record<string, ModelPricingOverride>;
}

const TrustedRepoSchema = z.object({
  canonicalPath: z.string().min(1),
  allowRepoTests: z.boolean(),
  trustedAt: z.string().min(1),
});

const PricingOverrideSchema = z.object({
  inputPerM: z.number().nonnegative(),
  outputPerM: z.number().nonnegative(),
});

const OsUserConfigSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  executionConsentAccepted: z.boolean().default(false),
  executionConsentAcceptedAt: z.string().optional(),
  skippedUpdateVersion: z.string().optional(),
  allowPrerelease: z.boolean().default(false),
  trustedRepos: z.record(z.string(), TrustedRepoSchema).default({}),
  safeCommands: z.array(z.string().min(1)).default([]),
  pricingOverrides: z.record(z.string(), PricingOverrideSchema).default({}),
});

function defaultOsConfig(): OsUserConfigDocument {
  return {
    schemaVersion: 1,
    executionConsentAccepted: false,
    allowPrerelease: false,
    trustedRepos: {},
    safeCommands: [],
    pricingOverrides: {},
  };
}

export function resolveOsConfigDir(overrideDir?: string): string {
  if (overrideDir && overrideDir.trim().length > 0) {
    return path.resolve(overrideDir.trim());
  }
  const envDir = process.env.BHAARATXA_CONFIG_DIR?.trim();
  if (envDir && envDir.length > 0) {
    return path.resolve(envDir);
  }
  return path.join(os.homedir(), '.bhaaratxa');
}

export function canonicalizeRepoPath(repoRoot: string): string {
  const abs = path.resolve(repoRoot);
  let real = abs;
  try {
    real = fs.realpathSync.native(abs);
  } catch {
    // Directory may not exist yet in synthetic tests.
  }
  const parsedRoot = path.parse(real).root;
  const trimmed = real.length > parsedRoot.length ? real.replace(/[\\/]+$/, '') : real;
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/**
 * Cross-process locked store for OS-level non-secret preferences (`executionConsentAccepted`,
 * per-repo test auto-approval trust, user `safeCommands`, update preferences, pricing overrides).
 * Stored exclusively in user OS config (`~/.bhaaratxa/config.json` or `BHAARATXA_CONFIG_DIR`),
 * NEVER read from repository `.bhaaratxa/` so cloned repos cannot escalate privileges.
 */
export class OsConfigStore {
  readonly configDir: string;
  readonly configPath: string;

  constructor(overrideConfigDir?: string) {
    this.configDir = resolveOsConfigDir(overrideConfigDir);
    this.configPath = path.join(this.configDir, 'config.json');
  }

  async load(): Promise<OsUserConfigDocument> {
    if (!fs.existsSync(this.configPath)) {
      return defaultOsConfig();
    }
    try {
      const raw = await fs.promises.readFile(this.configPath, 'utf8');
      return OsUserConfigSchema.parse(JSON.parse(raw));
    } catch {
      return defaultOsConfig();
    }
  }

  private async update(mutator: (doc: OsUserConfigDocument) => OsUserConfigDocument): Promise<OsUserConfigDocument> {
    return withFileLock(`${this.configPath}.lock`, async () => {
      const current = await this.load();
      const next = OsUserConfigSchema.parse(mutator(current));
      await fs.promises.mkdir(this.configDir, { recursive: true });
      await writeAtomic(this.configPath, `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }

  async isExecutionConsentAccepted(): Promise<boolean> {
    if (process.env.BHAARATXA_ACCEPT_EXECUTION_CONSENT === '1') {
      return true;
    }
    const doc = await this.load();
    return doc.executionConsentAccepted;
  }

  async setExecutionConsent(accepted: boolean): Promise<OsUserConfigDocument> {
    return this.update((doc) => ({
      ...doc,
      executionConsentAccepted: accepted,
      executionConsentAcceptedAt: accepted ? new Date().toISOString() : undefined,
    }));
  }

  async isRepoTrustedForAutoTests(repoRoot: string): Promise<boolean> {
    const key = canonicalizeRepoPath(repoRoot);
    const doc = await this.load();
    return Boolean(doc.trustedRepos[key]?.allowRepoTests);
  }

  async setRepoTrustedForAutoTests(repoRoot: string, trusted: boolean): Promise<OsUserConfigDocument> {
    const key = canonicalizeRepoPath(repoRoot);
    return this.update((doc) => {
      const nextTrusted = { ...doc.trustedRepos };
      if (trusted) {
        nextTrusted[key] = {
          canonicalPath: key,
          allowRepoTests: true,
          trustedAt: new Date().toISOString(),
        };
      } else {
        delete nextTrusted[key];
      }
      return {
        ...doc,
        trustedRepos: nextTrusted,
      };
    });
  }

  async setUpdatePrefs(prefs: { allowPrerelease?: boolean; skippedUpdateVersion?: string | null }): Promise<OsUserConfigDocument> {
    return this.update((doc) => ({
      ...doc,
      ...(prefs.allowPrerelease !== undefined ? { allowPrerelease: prefs.allowPrerelease } : {}),
      ...(prefs.skippedUpdateVersion === null
        ? { skippedUpdateVersion: undefined }
        : prefs.skippedUpdateVersion !== undefined
          ? { skippedUpdateVersion: prefs.skippedUpdateVersion }
          : {}),
    }));
  }
}
