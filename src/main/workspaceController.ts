// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import path from 'node:path';
import type { BoardDocument } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import type { CorruptRecoveredNotice, TerminalProbeReply, WorkspaceInfo } from '@shared/ipc';
import type { VerifyLicenseOptions } from '@shared/licensing';
import { writeAtomic } from './bus/atomicFs';
import type { GitCommitterOptions } from './bus/gitCommitter';
import { WorkspaceBus } from './bus/workspaceBus';
import { initializeGitRepository, probeGitWorkspace } from './bus/worktreeManager';
import { resolveProviderApiKeyFromEnv } from './runtime/native/nativeApiRunner';
import { UnifiedAgentRuntime } from './runtime/unifiedRuntime';
import type { KeyVault } from './security/keyVault';
import { OsConfigStore } from './security/osConfig';

const PREFS_FILENAME = 'bhaaratxa-workspace.prefs.json';

interface WorkspacePrefs {
  lastWorkspaceDir?: string;
}

/** Canonicalizes and verifies that `candidate` is an accessible non-root directory. */
export function validateWorkspaceDirectory(candidate: string): string {
  if (typeof candidate !== 'string' || candidate.trim().length === 0) {
    throw new Error('Workspace path must be a non-empty directory path.');
  }
  const resolved = path.resolve(candidate);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolved);
  } catch (err) {
    throw new Error(`Workspace directory does not exist: "${resolved}" (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!stats.isDirectory()) {
    throw new Error(`Workspace path is not a directory: "${resolved}"`);
  }
  const canonical = fs.realpathSync(resolved);
  if (path.dirname(canonical) === canonical) {
    throw new Error(`Refusing to bind filesystem root directory "${canonical}" as an agent workspace.`);
  }
  return canonical;
}

export function tryValidateWorkspaceDirectory(candidate: string | undefined): string | null {
  if (!candidate) {
    return null;
  }
  try {
    return validateWorkspaceDirectory(candidate);
  } catch {
    return null;
  }
}

export function loadSavedWorkspaceDir(userDataDir: string): string | null {
  const prefPath = path.join(path.resolve(userDataDir), PREFS_FILENAME);
  try {
    const raw = fs.readFileSync(prefPath, 'utf8');
    const parsed = JSON.parse(raw) as WorkspacePrefs;
    return tryValidateWorkspaceDirectory(parsed.lastWorkspaceDir);
  } catch {
    return null;
  }
}

export async function saveWorkspaceDir(userDataDir: string, workspaceDir: string): Promise<void> {
  const prefPath = path.join(path.resolve(userDataDir), PREFS_FILENAME);
  await fs.promises.mkdir(path.dirname(prefPath), { recursive: true });
  await writeAtomic(prefPath, `${JSON.stringify({ lastWorkspaceDir: workspaceDir }, null, 2)}\n`);
}

export function resolveInitialWorkspace(options: {
  envWorkspaceDir?: string;
  userDataDir: string;
  isPackaged: boolean;
  fallbackCwd: string;
}): string {
  const fromEnv = tryValidateWorkspaceDirectory(options.envWorkspaceDir);
  if (fromEnv) {
    return fromEnv;
  }

  const fromPref = loadSavedWorkspaceDir(options.userDataDir);
  if (fromPref) {
    return fromPref;
  }

  if (!options.isPackaged) {
    const fromCwd = tryValidateWorkspaceDirectory(options.fallbackCwd);
    if (fromCwd) {
      return fromCwd;
    }
  }

  const sandboxDir = path.join(path.resolve(options.userDataDir), 'default-workspace');
  fs.mkdirSync(sandboxDir, { recursive: true });
  return validateWorkspaceDirectory(sandboxDir);
}

export interface WorkspaceControllerOptions {
  userDataDir: string;
  keyVault?: KeyVault;
  osConfig?: OsConfigStore;
  verifyLicenseOptions?: VerifyLicenseOptions;
  committerOptions?: GitCommitterOptions;
  prewarmPty?: boolean;
  probeTerminal?: (agentId: string) => Promise<TerminalProbeReply | null>;
  onEvent?: (event: AgentActivityEvent) => void;
  onBoardChanged?: (board: BoardDocument) => void;
  onCorruptRecovered?: (notice: CorruptRecoveredNotice) => void;
  onWorkspaceChanged?: (info: WorkspaceInfo) => void;
}

/**
 * Manages the active `WorkspaceBus` + `UnifiedAgentRuntime` across workspace folder switches,
 * persisting preferences cleanly and sharing one persistent encrypted `KeyVault`.
 */
export class WorkspaceController {
  private readonly userDataDir: string;
  private readonly keyVault?: KeyVault;
  readonly osConfig: OsConfigStore;
  private readonly verifyLicenseOptions?: VerifyLicenseOptions;
  private readonly committerOptions?: GitCommitterOptions;
  private readonly prewarmPty: boolean;
  private readonly probeTerminalCb?: (agentId: string) => Promise<TerminalProbeReply | null>;
  private readonly onEventCb?: (event: AgentActivityEvent) => void;
  private readonly onBoardChangedCb?: (board: BoardDocument) => void;
  private readonly onCorruptRecoveredCb?: (notice: CorruptRecoveredNotice) => void;
  private readonly onWorkspaceChangedCb?: (info: WorkspaceInfo) => void;

  private activeRuntime: UnifiedAgentRuntime | null = null;
  private activeUnsubscribes: Array<() => void> = [];
  private switchingChain: Promise<void> = Promise.resolve();

  constructor(options: WorkspaceControllerOptions) {
    this.userDataDir = path.resolve(options.userDataDir);
    this.keyVault = options.keyVault;
    this.osConfig = options.osConfig ?? new OsConfigStore();
    this.verifyLicenseOptions = options.verifyLicenseOptions;
    this.committerOptions = options.committerOptions;
    this.prewarmPty = options.prewarmPty ?? true;
    this.probeTerminalCb = options.probeTerminal;
    this.onEventCb = options.onEvent;
    this.onBoardChangedCb = options.onBoardChanged;
    this.onCorruptRecoveredCb = options.onCorruptRecovered;
    this.onWorkspaceChangedCb = options.onWorkspaceChanged;
  }

  getRuntime(): UnifiedAgentRuntime {
    if (!this.activeRuntime) {
      throw new Error('Workspace runtime has not been initialized yet.');
    }
    return this.activeRuntime;
  }

  hasRuntime(): boolean {
    return this.activeRuntime !== null;
  }

  async getRuntimeAsync(): Promise<UnifiedAgentRuntime> {
    await this.switchingChain;
    return this.getRuntime();
  }

  async init(initialWorkspaceDir: string, options: { persist?: boolean } = {}): Promise<WorkspaceInfo> {
    return this.switchWorkspace(initialWorkspaceDir, { persist: options.persist ?? false, emitChanged: false });
  }

  async getWorkspaceInfo(): Promise<WorkspaceInfo> {
    const rt = await this.getRuntimeAsync();
    return this.buildWorkspaceInfo(rt);
  }

  async initializeGitRepo(): Promise<WorkspaceInfo> {
    const rt = await this.getRuntimeAsync();
    await initializeGitRepository(rt.bus.projectRoot);
    const info = await this.buildWorkspaceInfo(rt);
    this.onWorkspaceChangedCb?.(info);
    return info;
  }

  private async buildWorkspaceInfo(rt: UnifiedAgentRuntime): Promise<WorkspaceInfo> {
    const [board, gitProbe] = await Promise.all([
      rt.bus.loadBoard(),
      probeGitWorkspace(rt.bus.projectRoot),
    ]);
    return {
      workspaceRoot: rt.bus.projectRoot,
      projectName: board.projectName,
      isGitRepo: gitProbe.isGitRepo,
      hasHeadCommit: gitProbe.hasHeadCommit,
      defaultBranch: gitProbe.defaultBranch,
      runningTaskIds: rt.getRunningTaskIds(),
      autoSwarmEnabled: rt.isAutoSwarmEnabled(),
    };
  }

  async switchWorkspace(
    candidateDir: string,
    options: { persist?: boolean; emitChanged?: boolean } = {},
  ): Promise<WorkspaceInfo> {
    const validatedDir = validateWorkspaceDirectory(candidateDir);

    let resultInfo!: WorkspaceInfo;
    const runSwitch = this.switchingChain.then(async () => {
      for (const unsub of this.activeUnsubscribes.splice(0)) {
        unsub();
      }
      if (this.activeRuntime) {
        await this.activeRuntime.shutdown();
        this.activeRuntime = null;
      }

      const bus = new WorkspaceBus(validatedDir, {
        ...(this.committerOptions ? { committerOptions: this.committerOptions } : {}),
        onCorruptRecovered: (notice) => this.onCorruptRecoveredCb?.(notice),
      });

      const runtime = new UnifiedAgentRuntime({
        bus,
        keyVault: this.keyVault,
        osConfig: this.osConfig,
        requireExecutionConsent: true,
        requireRepoTrustForSafeTests: true,
        resolveApiKey: (providerId) => resolveProviderApiKeyFromEnv(providerId),
        verifyLicenseOptions: this.verifyLicenseOptions,
        probeTerminal: this.probeTerminalCb,
      });

      this.activeUnsubscribes.push(
        runtime.onEvent((ev) => this.onEventCb?.(ev)),
        runtime.onBoardChanged((b) => this.onBoardChangedCb?.(b)),
      );

      await runtime.start();
      if (this.prewarmPty) {
        void runtime.ptyRunner.prewarm();
      }
      this.activeRuntime = runtime;

      if (options.persist !== false) {
        await saveWorkspaceDir(this.userDataDir, validatedDir).catch(() => undefined);
      }

      resultInfo = await this.buildWorkspaceInfo(runtime);
      if (options.emitChanged !== false) {
        this.onWorkspaceChangedCb?.(resultInfo);
      }
    });

    this.switchingChain = runSwitch.catch(() => undefined);
    await runSwitch;
    return resultInfo;
  }

  async shutdown(): Promise<void> {
    for (const unsub of this.activeUnsubscribes.splice(0)) {
      unsub();
    }
    if (this.activeRuntime) {
      const rt = this.activeRuntime;
      this.activeRuntime = null;
      await rt.shutdown();
    }
  }
}
