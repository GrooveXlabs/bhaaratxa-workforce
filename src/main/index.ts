// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import { z } from 'zod';
import { ProviderIdSchema, SafeEntityIdSchema } from '@shared/busTypes';
import {
  type DiagnosticBundleResult,
  DispatchSprintGoalInputSchema,
  DispatchTaskInputSchema,
  HireAgentInputSchema,
  IPC_CHANNELS,
  MergeSprintInputSchema,
  MergeWorktreeInputSchema,
  PtyResizeInputSchema,
  PtyWriteInputSchema,
  ResolveApprovalInputSchema,
  SetSecretKeyInputSchema,
  type TerminalProbeReply,
  TestProviderConnectionInputSchema,
  type UpdateStatusNotice,
  UpsertTaskInputSchema,
} from '@shared/ipc';
import { KeyVault } from './security/keyVault';
import { attachNavigationGuard, isSafeExternalHttpsUrl } from './security/navigationGuard';
import { OsConfigStore } from './security/osConfig';
import { getCliPathStatus, installCliToUserPath, runSystemPreflight } from './system/preflight';
import { resolveInitialWorkspace, WorkspaceController } from './workspaceController';

export const STRICT_RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const ALLOWED_RELEASE_URL_PREFIX = 'https://github.com/GrooveXlabs/bhaaratxa-workforce/releases/';

const ResolveQuestionInputSchema = z.object({
  taskId: SafeEntityIdSchema,
  questionId: SafeEntityIdSchema,
  answer: z.string().min(1).max(4096),
});

const ReadMemoryInputSchema = z.object({
  scope: z.enum(['company', 'agent']),
  agentId: SafeEntityIdSchema.optional(),
});

const SetUpdatePrefsInputSchema = z.object({
  allowPrerelease: z.boolean().optional(),
  skippedUpdateVersion: z.string().trim().min(1).max(64).nullable().optional(),
});

const ExportDiagnosticsInputSchema = z
  .object({
    outputPath: z.string().min(1).max(1024).optional(),
  })
  .optional();

function isAllowedReleaseUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && parsed.href.startsWith(ALLOWED_RELEASE_URL_PREFIX);
  } catch {
    return false;
  }
}

function normalizeSemverTuple(raw: string): [number, number, number] {
  const cleaned = raw.trim().replace(/^v/i, '').split('-')[0] ?? '0.0.0';
  const [maj = '0', min = '0', pat = '0'] = cleaned.split('.');
  return [Number.parseInt(maj, 10) || 0, Number.parseInt(min, 10) || 0, Number.parseInt(pat, 10) || 0];
}

function isNewerVersion(candidate: string, current: string): boolean {
  const [a1, a2, a3] = normalizeSemverTuple(candidate);
  const [b1, b2, b3] = normalizeSemverTuple(current);
  if (a1 !== b1) return a1 > b1;
  if (a2 !== b2) return a2 > b2;
  return a3 > b3;
}

/**
 * Checks for signed GitHub Releases non-destructively (autoDownload disabled).
 * Honors `BHAARATXA_NO_UPDATE_CHECK` and OS `allowPrerelease` (`false` default).
 */
export async function checkForAppUpdates(
  osConfig: OsConfigStore,
  options: { manual?: boolean } = {},
): Promise<UpdateStatusNotice> {
  const envDisable = (process.env.BHAARATXA_NO_UPDATE_CHECK ?? '').trim().toLowerCase();
  if (envDisable === '1' || envDisable === 'true') {
    return {
      status: 'disabled',
      detail: 'Automatic update checks are disabled via BHAARATXA_NO_UPDATE_CHECK.',
    };
  }

  const manual = options.manual === true;
  const currentVersion = typeof app?.getVersion === 'function' ? app.getVersion() : '0.3.0';
  const cfg = await osConfig.load();
  const allowPrerelease = cfg.allowPrerelease === true;

  try {
    if (typeof app?.isPackaged === 'boolean' && app.isPackaged) {
      const updaterMod = await import('electron-updater');
      const updater = updaterMod.autoUpdater;
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = false;
      updater.allowPrerelease = allowPrerelease;
      const result = await updater.checkForUpdates();
      const nextVersion = result?.updateInfo?.version?.trim();
      if (!nextVersion || !isNewerVersion(nextVersion, currentVersion)) {
        return {
          status: 'up_to_date',
          version: currentVersion,
          prerelease: allowPrerelease,
          releaseUrl: 'https://github.com/GrooveXlabs/bhaaratxa-workforce/releases',
          detail: allowPrerelease
            ? `Running latest version (${currentVersion}).`
            : `No newer stable release found for v${currentVersion}. Unsigned pre-release builds on GitHub require enabling Opt-In Pre-release Channels in Settings.`,
        };
      }
      if (!manual && cfg.skippedUpdateVersion === nextVersion) {
        return {
          status: 'up_to_date',
          version: currentVersion,
          prerelease: allowPrerelease,
          detail: `Update v${nextVersion} was skipped by user preference.`,
        };
      }
      const tagUrl = `https://github.com/GrooveXlabs/bhaaratxa-workforce/releases/tag/v${encodeURIComponent(nextVersion.replace(/^v/i, ''))}`;
      return {
        status: 'available',
        version: nextVersion,
        prerelease: nextVersion.includes('-'),
        ...(isAllowedReleaseUrl(tagUrl) ? { releaseUrl: tagUrl } : {}),
        detail: `Bhaaratxa Workforce v${nextVersion} is available for download.`,
      };
    }

    if (!manual) {
      return {
        status: 'up_to_date',
        version: currentVersion,
        prerelease: allowPrerelease,
        detail: 'Running local development build.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const response = await fetch('https://api.github.com/repos/GrooveXlabs/bhaaratxa-workforce/releases?per_page=8', {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `bhaaratxa-workforce/${currentVersion}`,
        },
        signal: controller.signal,
      });
      if (!response.ok) {
        return {
          status: 'error',
          version: currentVersion,
          detail: `Release feed returned HTTP ${response.status}.`,
        };
      }
      const releases = (await response.json()) as Array<{
        tag_name?: string;
        html_url?: string;
        prerelease?: boolean;
        draft?: boolean;
      }>;
      const eligible = Array.isArray(releases)
        ? releases.find((rel) => !rel.draft && (allowPrerelease || !rel.prerelease))
        : undefined;
      if (!eligible?.tag_name) {
        const newerPrereleaseExists =
          !allowPrerelease &&
          Array.isArray(releases) &&
          releases.some(
            (rel) =>
              !rel.draft &&
              Boolean(rel.prerelease) &&
              typeof rel.tag_name === 'string' &&
              isNewerVersion(rel.tag_name.replace(/^v/i, '').trim(), currentVersion),
          );
        return {
          status: 'up_to_date',
          version: currentVersion,
          prerelease: allowPrerelease,
          releaseUrl: 'https://github.com/GrooveXlabs/bhaaratxa-workforce/releases',
          detail: newerPrereleaseExists
            ? `Running v${currentVersion}. A newer pre-release exists on GitHub Releases; enable Opt-In Pre-release Channels below to track pre-releases.`
            : allowPrerelease
              ? `No newer release published beyond ${currentVersion}.`
              : `No newer stable release published beyond ${currentVersion}. Enable Opt-In Pre-release Channels to track unsigned preview releases.`,
        };
      }
      const nextVersion = eligible.tag_name.replace(/^v/i, '').trim();
      if (!isNewerVersion(nextVersion, currentVersion)) {
        return {
          status: 'up_to_date',
          version: currentVersion,
          prerelease: Boolean(eligible.prerelease),
          detail: `Running latest version (${currentVersion}).`,
        };
      }
      return {
        status: 'available',
        version: nextVersion,
        prerelease: Boolean(eligible.prerelease),
        ...(eligible.html_url && isAllowedReleaseUrl(eligible.html_url) ? { releaseUrl: eligible.html_url } : {}),
        detail: `Bhaaratxa Workforce v${nextVersion} is available on GitHub Releases.`,
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      status: 'error',
      version: currentVersion,
      detail: err instanceof Error ? err.message : 'Unable to reach GitHub Releases feed.',
    };
  }
}

const TerminalProbeReplySchema = z.object({
  probeId: z.string().min(1).max(128),
  agentId: SafeEntityIdSchema,
  cols: z.number().int().nonnegative(),
  rows: z.number().int().nonnegative(),
  hasHumanDraft: z.boolean(),
  hasInteractiveMenu: z.boolean(),
  hasPermissionPrompt: z.boolean(),
});

const pendingTerminalProbes = new Map<string, (reply: TerminalProbeReply) => void>();

function probeRendererTerminal(agentId: string): Promise<TerminalProbeReply | null> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
  if (!win || win.isDestroyed()) {
    return Promise.resolve(null);
  }
  const probeId = `tp_${crypto.randomUUID()}`;
  return new Promise<TerminalProbeReply | null>((resolve) => {
    const timer = setTimeout(() => {
      pendingTerminalProbes.delete(probeId);
      resolve(null);
    }, 300);
    pendingTerminalProbes.set(probeId, (reply) => {
      clearTimeout(timer);
      pendingTerminalProbes.delete(probeId);
      resolve(reply);
    });
    win.webContents.send(IPC_CHANNELS.TERMINAL_PROBE, { probeId, agentId });
  });
}

function broadcastToWindows(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

export interface IpcRegistrarLike {
  handle(channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown): void;
  on(channel: string, listener: (event: Electron.IpcMainEvent, ...args: any[]) => void): void;
}

export function registerIpcHandlers(
  controller: WorkspaceController,
  keyVault: KeyVault,
  getStartupError: () => string | null,
  ipc: IpcRegistrarLike = ipcMain,
): void {
  ipc.handle(IPC_CHANNELS.SYSTEM_PREFLIGHT, () =>
    runSystemPreflight({
      safeStorageAvailable: safeStorage.isEncryptionAvailable(),
      startupError: getStartupError(),
    }),
  );

  ipc.handle(IPC_CHANNELS.SYSTEM_GET_CLI_PATH_STATUS, () =>
    getCliPathStatus({
      isPackaged: typeof app?.isPackaged === 'boolean' ? app.isPackaged : false,
      resourcesPath: process.resourcesPath,
    }),
  );

  ipc.handle(IPC_CHANNELS.SYSTEM_INSTALL_CLI_PATH, () =>
    installCliToUserPath({
      isPackaged: typeof app?.isPackaged === 'boolean' ? app.isPackaged : false,
      resourcesPath: process.resourcesPath,
    }),
  );

  ipc.handle(IPC_CHANNELS.BOARD_GET, async () => (await controller.getRuntimeAsync()).bus.loadBoard());

  ipc.handle(IPC_CHANNELS.BOARD_UPSERT_TASK, async (_ev, raw) => {
    const runtime = await controller.getRuntimeAsync();
    const parsed = UpsertTaskInputSchema.parse(raw);
    const now = new Date().toISOString();
    const existingBoard = await runtime.bus.loadBoard();
    const existing = existingBoard.tasks.find((t) => t.id === parsed.id);
    const saved = await runtime.bus.upsertTask({
      ...parsed,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing?.worktreeBranch ? { worktreeBranch: existing.worktreeBranch } : {}),
      ...(existing?.worktreePath ? { worktreePath: existing.worktreePath } : {}),
      ...(existing?.worktreeRetained ? { worktreeRetained: existing.worktreeRetained } : {}),
      ...(existing?.humanQuestion ? { humanQuestion: existing.humanQuestion } : {}),
    });
    await runtime.notifyBoardChanged();
    return saved;
  });

  ipc.handle(IPC_CHANNELS.BOARD_DELETE_TASK, async (_ev, rawTaskId) => {
    const taskId = SafeEntityIdSchema.parse(rawTaskId);
    return (await controller.getRuntimeAsync()).deleteTask(taskId);
  });

  ipc.handle(IPC_CHANNELS.BOARD_RESOLVE_QUESTION, async (_ev, raw) => {
    const { taskId, questionId, answer } = ResolveQuestionInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).resolveHumanQuestion(taskId, questionId, answer);
  });

  ipc.handle(IPC_CHANNELS.ROSTER_LIST, async () => (await (await controller.getRuntimeAsync()).bus.loadRoster()).agents);

  ipc.handle(IPC_CHANNELS.MEMORY_READ, async (_ev, raw) => {
    const parsed = ReadMemoryInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).bus.readMemory(parsed.scope, parsed.agentId);
  });

  ipc.handle(IPC_CHANNELS.WORKSPACE_GET_INFO, () => controller.getWorkspaceInfo());

  ipc.handle(IPC_CHANNELS.WORKSPACE_INIT_GIT, () => controller.initializeGitRepo());

  ipc.handle(IPC_CHANNELS.WORKSPACE_PICK, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
    const dialogOpts = {
      title: 'Select Git Repository Workspace',
      properties: ['openDirectory'] as Array<'openDirectory'>,
    };
    const result = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return controller.switchWorkspace(result.filePaths[0]!);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_HIRE_AGENT, async (_ev, raw) => {
    const input = HireAgentInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).hireAgent(input);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_REMOVE_AGENT, async (_ev, rawAgentId) => {
    const agentId = SafeEntityIdSchema.parse(rawAgentId);
    return (await controller.getRuntimeAsync()).removeAgent(agentId);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_STOP_AGENT, async (_ev, rawAgentId) => {
    const agentId = SafeEntityIdSchema.parse(rawAgentId);
    return (await controller.getRuntimeAsync()).stopAgent(agentId);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_DISPATCH_TASK, async (_ev, raw) => {
    const input = DispatchTaskInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).dispatchTask(input);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_DISPATCH_SPRINT_GOAL, async (_ev, raw) => {
    const input = DispatchSprintGoalInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).dispatchSprintGoal(input);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_CANCEL_SPRINT, async (_ev, rawSprintId) => {
    const sprintId = SafeEntityIdSchema.parse(rawSprintId);
    return (await controller.getRuntimeAsync()).cancelSprint(sprintId);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_GET_SPRINT_DIFF, async (_ev, rawSprintId) => {
    const sprintId = SafeEntityIdSchema.parse(rawSprintId);
    return (await controller.getRuntimeAsync()).getSprintDiff(sprintId);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_MERGE_SPRINT, async (_ev, raw) => {
    const input = MergeSprintInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).mergeSprint(input.sprintId, input.targetBranch);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_DISCARD_SPRINT, async (_ev, rawSprintId) => {
    const sprintId = SafeEntityIdSchema.parse(rawSprintId);
    return (await controller.getRuntimeAsync()).discardSprint(sprintId);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_GET_WORKTREE_DIFF, async (_ev, rawTaskId) => {
    const taskId = SafeEntityIdSchema.parse(rawTaskId);
    return (await controller.getRuntimeAsync()).getWorktreeDiff(taskId);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_MERGE_WORKTREE, async (_ev, raw) => {
    const input = MergeWorktreeInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).mergeWorktree(input.taskId, input.targetBranch);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_DISCARD_WORKTREE, async (_ev, rawTaskId) => {
    const taskId = SafeEntityIdSchema.parse(rawTaskId);
    return (await controller.getRuntimeAsync()).discardWorktree(taskId);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_PTY_WRITE, async (_ev, raw) => {
    const input = PtyWriteInputSchema.parse(raw);
    (await controller.getRuntimeAsync()).writePtyInput(input.agentId, input.data);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_PTY_RESIZE, async (_ev, raw) => {
    const input = PtyResizeInputSchema.parse(raw);
    (await controller.getRuntimeAsync()).resizePty(input.agentId, input.cols, input.rows);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_SEED_DEMO, async () => (await controller.getRuntimeAsync()).seedGuidedDemo());

  ipc.handle(IPC_CHANNELS.RUNTIME_SET_AUTO_SWARM, async (_ev, rawEnabled) => {
    const enabled = z.boolean().parse(rawEnabled);
    const next = await (await controller.getRuntimeAsync()).setAutoSwarmEnabled(enabled);
    const info = await controller.getWorkspaceInfo();
    broadcastToWindows(IPC_CHANNELS.EVENT_WORKSPACE_CHANGED, info);
    return next;
  });

  ipc.handle(IPC_CHANNELS.TELEMETRY_GET_AGENT, async (_ev, rawAgentId) => {
    const agentId = SafeEntityIdSchema.parse(rawAgentId);
    return (await controller.getRuntimeAsync()).getAgentTelemetry(agentId);
  });

  ipc.on(IPC_CHANNELS.TERMINAL_PROBE_REPLY, (_ev, raw) => {
    const parsed = TerminalProbeReplySchema.safeParse(raw);
    if (!parsed.success) return;
    pendingTerminalProbes.get(parsed.data.probeId)?.(parsed.data);
  });

  ipc.handle(IPC_CHANNELS.RUNTIME_RESET_BREAKER, async (_ev, rawAgentId) => {
    const agentId = SafeEntityIdSchema.parse(rawAgentId);
    return (await controller.getRuntimeAsync()).resetBreaker(agentId);
  });

  ipc.handle(IPC_CHANNELS.APPROVAL_RESOLVE, async (_ev, raw) => {
    const input = ResolveApprovalInputSchema.parse(raw);
    const ok = (await controller.getRuntimeAsync()).approvalGate.resolve(input.requestId, input.decision, input.reason);
    if (!ok) {
      throw new Error(`Approval request "${input.requestId}" is no longer pending.`);
    }
  });

  // Strictly write-only secret IPC handlers — zero plaintext secret getters exist.
  ipc.handle(IPC_CHANNELS.SECRETS_SET_KEY, (_ev, raw) => {
    const input = SetSecretKeyInputSchema.parse(raw);
    return keyVault.setProviderKey(input.provider, input.apiKey);
  });

  ipc.handle(IPC_CHANNELS.SECRETS_LIST_CONFIGURED, () => keyVault.listConfigured());

  ipc.handle(IPC_CHANNELS.SECRETS_CLEAR_KEY, (_ev, rawProvider) => {
    const provider = ProviderIdSchema.parse(rawProvider);
    return keyVault.clearProviderKey(provider);
  });

  ipc.handle(IPC_CHANNELS.SECRETS_TEST_PROVIDER, async (_ev, raw) => {
    const input = TestProviderConnectionInputSchema.parse(raw);
    return (await controller.getRuntimeAsync()).testProviderConnection(input);
  });

  ipc.handle(IPC_CHANNELS.DIAGNOSTICS_EXPORT_BUNDLE, async (event, raw): Promise<DiagnosticBundleResult> => {
    const parsed = ExportDiagnosticsInputSchema.parse(raw);
    const runtime = await controller.getRuntimeAsync();
    if (parsed?.outputPath) {
      return runtime.exportDiagnosticBundle({ outputPath: parsed.outputPath });
    }
    const win = BrowserWindow.fromWebContents(event.sender) ?? BrowserWindow.getFocusedWindow();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dialogOpts = {
      title: 'Export Redacted Diagnostic Bundle',
      defaultPath: `bhaaratxa-diagnostics-${stamp}.json`,
      filters: [{ name: 'JSON Files', extensions: ['json'] }],
    };
    const saveResult = win
      ? await dialog.showSaveDialog(win, dialogOpts)
      : await dialog.showSaveDialog(dialogOpts);
    if (saveResult.canceled || !saveResult.filePath) {
      return { cancelled: true };
    }
    return runtime.exportDiagnosticBundle({ outputPath: saveResult.filePath });
  });

  ipc.handle(IPC_CHANNELS.CONFIG_GET_STATE, async () => {
    if (controller.hasRuntime()) {
      return (await controller.getRuntimeAsync()).getOsConfigState();
    }
    const cfg = await controller.osConfig.load();
    return {
      executionConsentAccepted: cfg.executionConsentAccepted,
      executionConsentAcceptedAt: cfg.executionConsentAcceptedAt,
      skippedUpdateVersion: cfg.skippedUpdateVersion,
      allowPrerelease: cfg.allowPrerelease,
      trustedRepoPaths: Object.keys(cfg.trustedRepos),
      safeCommands: cfg.safeCommands,
      configPath: controller.osConfig.configPath,
    };
  });

  ipc.handle(IPC_CHANNELS.CONFIG_SET_CONSENT, async (_ev, rawAccepted) => {
    const accepted = z.boolean().parse(rawAccepted);
    await controller.osConfig.setExecutionConsent(accepted);
    return (await controller.getRuntimeAsync()).getOsConfigState();
  });

  ipc.handle(IPC_CHANNELS.CONFIG_TRUST_REPO, async (_ev, rawTrusted) => {
    const trusted = z.boolean().parse(rawTrusted);
    const runtime = await controller.getRuntimeAsync();
    await controller.osConfig.setRepoTrustedForAutoTests(runtime.bus.projectRoot, trusted);
    return runtime.getOsConfigState();
  });

  ipc.handle(IPC_CHANNELS.CONFIG_SET_UPDATE_PREFS, async (_ev, raw) => {
    const prefs = SetUpdatePrefsInputSchema.parse(raw);
    await controller.osConfig.setUpdatePrefs(prefs);
    return (await controller.getRuntimeAsync()).getOsConfigState();
  });

  ipc.handle(IPC_CHANNELS.UPDATE_CHECK, async (_ev, rawManual) => {
    const manual = z.boolean().optional().parse(rawManual) ?? false;
    const notice = await checkForAppUpdates(controller.osConfig, { manual });
    broadcastToWindows(IPC_CHANNELS.EVENT_UPDATE_STATUS, notice);
    return notice;
  });

  ipc.handle(IPC_CHANNELS.LICENSE_GET_STATUS, async () => (await controller.getRuntimeAsync()).getLicenseStatus());

  ipc.handle(IPC_CHANNELS.LICENSE_SET_ENVELOPE, async (_ev, raw) => {
    const envelopeText = z.string().min(1).max(16_384).parse(raw);
    return (await controller.getRuntimeAsync()).setLicenseEnvelope(envelopeText);
  });

  ipc.handle(IPC_CHANNELS.LICENSE_CLEAR_ENVELOPE, async () => (await controller.getRuntimeAsync()).clearLicenseEnvelope());
}

function installStrictCspHeaders(): void {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [STRICT_RENDERER_CSP],
      },
    });
  });
}

function resolveWindowIconPath(): string | undefined {
  const moduleDir = typeof __dirname === 'string' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(process.resourcesPath ?? '', 'icon.ico'),
    path.resolve(moduleDir, '../../build/icon.ico'),
    path.resolve(moduleDir, '../../build/icon.png'),
  ];
  return candidates.find((p) => p.length > 0 && fs.existsSync(p));
}

function createMainWindow(preloadPath: string, entryHtmlPath: string, devServerUrl?: string): BrowserWindow {
  const iconPath = resolveWindowIconPath();
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0A0A0A',
    ...(iconPath ? { icon: iconPath } : {}),
    show: false,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    },
  });

  attachNavigationGuard(win.webContents, {
    devServerOrigin: devServerUrl ? new URL(devServerUrl).origin : null,
    entryHtmlPath,
    openExternalHttps: (url) => {
      if (isSafeExternalHttpsUrl(url)) {
        return shell.openExternal(url);
      }
      return undefined;
    },
  });

  const showTimer = setTimeout(() => {
    if (!win.isDestroyed() && !win.isVisible()) {
      win.show();
    }
  }, 1_800);

  win.once('ready-to-show', () => {
    clearTimeout(showTimer);
    win.show();
  });

  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    clearTimeout(showTimer);
    if (!win.isDestroyed()) {
      win.show();
      dialog.showErrorBox(
        'Bhaaratxa Workforce Renderer Error',
        `Failed to load desktop UI (${errorCode}): ${errorDescription}`,
      );
    }
  });

  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(entryHtmlPath);
  }
  return win;
}

if (typeof app?.requestSingleInstanceLock === 'function') {
  const lockAcquired = app.requestSingleInstanceLock();
  if (!lockAcquired) {
    app.quit();
  } else {
    let controller: WorkspaceController | null = null;
    let mainWindow: BrowserWindow | null = null;

    app.on('second-instance', () => {
      const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
      if (target) {
        if (target.isMinimized()) target.restore();
        target.show();
        target.focus();
      }
    });

    app.whenReady().then(async () => {
      try {
        installStrictCspHeaders();
        const userDataDir = app.getPath('userData');
        const keyVault = new KeyVault(userDataDir, safeStorage);
        const osConfig = new OsConfigStore();
        const workspaceCtrl = new WorkspaceController({
          userDataDir,
          keyVault,
          osConfig,
          probeTerminal: probeRendererTerminal,
          onEvent: (event) => broadcastToWindows(IPC_CHANNELS.EVENT_WORKFORCE_STREAM, event),
          onBoardChanged: (board) => broadcastToWindows(IPC_CHANNELS.EVENT_BOARD_CHANGED, board),
          onCorruptRecovered: (notice) => broadcastToWindows(IPC_CHANNELS.EVENT_CORRUPT_RECOVERED, notice),
          onWorkspaceChanged: (info) => broadcastToWindows(IPC_CHANNELS.EVENT_WORKSPACE_CHANGED, info),
        });
        controller = workspaceCtrl;

        let startupError: string | null = null;
        registerIpcHandlers(workspaceCtrl, keyVault, () => startupError);

        const moduleDir =
          typeof __dirname === 'string' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
        const preloadCandidate = path.resolve(moduleDir, '../preload/index.js');
        const preloadPath = fs.existsSync(preloadCandidate)
          ? preloadCandidate
          : path.resolve(moduleDir, '../preload/index.mjs');
        const entryHtmlPath = path.resolve(moduleDir, '../renderer/index.html');
        const devUrl = process.env.ELECTRON_RENDERER_URL;
        mainWindow = createMainWindow(preloadPath, entryHtmlPath, devUrl);

        const initialWorkspaceDir = resolveInitialWorkspace({
          envWorkspaceDir: process.env.BHAARATXA_WORKSPACE_DIR,
          userDataDir,
          isPackaged: app.isPackaged,
          fallbackCwd: process.cwd(),
        });
        await workspaceCtrl
          .init(initialWorkspaceDir)
          .then((info) => {
            broadcastToWindows(IPC_CHANNELS.EVENT_WORKSPACE_CHANGED, info);
          })
          .catch((err) => {
            startupError = err instanceof Error ? err.message : String(err);
          });

        app.on('activate', () => {
          if (BrowserWindow.getAllWindows().length === 0) {
            mainWindow = createMainWindow(preloadPath, entryHtmlPath, devUrl);
          }
        });

        setTimeout(() => {
          void checkForAppUpdates(osConfig, { manual: false }).then((notice) => {
            if (notice.status === 'available') {
              broadcastToWindows(IPC_CHANNELS.EVENT_UPDATE_STATUS, notice);
            }
          });
        }, 4_000);
      } catch (err) {
        const msg = err instanceof Error ? err.stack || err.message : String(err);
        dialog.showErrorBox('Bhaaratxa Workforce Startup Error', msg);
        app.quit();
      }
    });

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') {
        app.quit();
      }
    });

    app.on('before-quit', (event) => {
      if (!controller) {
        return;
      }
      const ctrl = controller;
      controller = null;
      event.preventDefault();
      void Promise.race([
        ctrl.shutdown(),
        new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
      ]).finally(() => app.exit(0));
    });
  }
}
