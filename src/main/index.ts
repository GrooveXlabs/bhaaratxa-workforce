/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, safeStorage, session, shell } from 'electron';
import { z } from 'zod';
import { ProviderIdSchema, SafeEntityIdSchema } from '@shared/busTypes';
import {
  DispatchTaskInputSchema,
  HireAgentInputSchema,
  IPC_CHANNELS,
  MergeWorktreeInputSchema,
  PtyResizeInputSchema,
  PtyWriteInputSchema,
  ResolveApprovalInputSchema,
  SetSecretKeyInputSchema,
  type TerminalProbeReply,
  UpsertTaskInputSchema,
} from '@shared/ipc';
import { KeyVault } from './security/keyVault';
import { attachNavigationGuard, isSafeExternalHttpsUrl } from './security/navigationGuard';
import { runSystemPreflight } from './system/preflight';
import { resolveInitialWorkspace, WorkspaceController } from './workspaceController';

export const STRICT_RENDERER_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

const ResolveQuestionInputSchema = z.object({
  taskId: SafeEntityIdSchema,
  questionId: SafeEntityIdSchema,
  answer: z.string().min(1).max(4096),
});

const ReadMemoryInputSchema = z.object({
  scope: z.enum(['company', 'agent']),
  agentId: SafeEntityIdSchema.optional(),
});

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
    const runtime = await controller.getRuntimeAsync();
    const { taskId, questionId, answer } = ResolveQuestionInputSchema.parse(raw);
    const board = await runtime.bus.loadBoard();
    const task = board.tasks.find((t) => t.id === taskId);
    if (!task || !task.humanQuestion || task.humanQuestion.id !== questionId) {
      throw new Error(`Open humanQuestion "${questionId}" not found on task "${taskId}".`);
    }
    const saved = await runtime.bus.upsertTask({
      ...task,
      column: task.column === 'blocked' ? 'in_progress' : task.column,
      humanQuestion: {
        ...task.humanQuestion,
        answer,
        resolvedAt: new Date().toISOString(),
      },
      updatedAt: new Date().toISOString(),
    });
    await runtime.notifyBoardChanged();
    return saved;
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
        const workspaceCtrl = new WorkspaceController({
          userDataDir,
          keyVault,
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
      void ctrl.shutdown().finally(() => app.exit(0));
    });
  }
}
