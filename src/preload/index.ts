/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { BoardDocument } from '@shared/busTypes';
import type { AgentActivityEvent } from '@shared/events';
import type {
  AgentTelemetrySnapshot,
  CorruptRecoveredNotice,
  TerminalProbeReply,
  TerminalProbeRequest,
  WorkspaceInfo,
  WindowBhaaratxaApi,
} from '@shared/ipc';
import { IPC_CHANNELS } from '@shared/ipc';

export interface IpcRendererAdapter {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send?(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: IpcRendererEvent, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: IpcRendererEvent, ...args: unknown[]) => void): unknown;
}

/** Builds the strictly allowlisted `window.bhaaratxa` API bridge (zero raw IPC or Node built-in exposure). */
export function createPreloadApi(ipc: IpcRendererAdapter = ipcRenderer): WindowBhaaratxaApi {
  function subscribe<T>(channel: string, handler: (payload: T) => void): () => void {
    const wrapped = (_event: IpcRendererEvent, payload: unknown): void => {
      handler(payload as T);
    };
    ipc.on(channel, wrapped);
    return () => {
      ipc.removeListener(channel, wrapped);
    };
  }

  return {
    getPreflight: () => ipc.invoke(IPC_CHANNELS.SYSTEM_PREFLIGHT) as ReturnType<WindowBhaaratxaApi['getPreflight']>,
    getBoard: () => ipc.invoke(IPC_CHANNELS.BOARD_GET) as Promise<BoardDocument>,
    upsertTask: (input) => ipc.invoke(IPC_CHANNELS.BOARD_UPSERT_TASK, input) as ReturnType<WindowBhaaratxaApi['upsertTask']>,
    deleteTask: (taskId) => ipc.invoke(IPC_CHANNELS.BOARD_DELETE_TASK, taskId) as Promise<boolean>,
    resolveHumanQuestion: (taskId, questionId, answer) =>
      ipc.invoke(IPC_CHANNELS.BOARD_RESOLVE_QUESTION, { taskId, questionId, answer }) as ReturnType<WindowBhaaratxaApi['resolveHumanQuestion']>,
    listRoster: () => ipc.invoke(IPC_CHANNELS.ROSTER_LIST) as ReturnType<WindowBhaaratxaApi['listRoster']>,
    readMemory: (scope, agentId) =>
      ipc.invoke(IPC_CHANNELS.MEMORY_READ, { scope, agentId }) as Promise<string>,
    getWorkspaceInfo: () =>
      ipc.invoke(IPC_CHANNELS.WORKSPACE_GET_INFO) as ReturnType<WindowBhaaratxaApi['getWorkspaceInfo']>,
    pickWorkspace: () =>
      ipc.invoke(IPC_CHANNELS.WORKSPACE_PICK) as ReturnType<WindowBhaaratxaApi['pickWorkspace']>,
    initGitWorkspace: () =>
      ipc.invoke(IPC_CHANNELS.WORKSPACE_INIT_GIT) as ReturnType<WindowBhaaratxaApi['initGitWorkspace']>,
    hireAgent: (input) => ipc.invoke(IPC_CHANNELS.RUNTIME_HIRE_AGENT, input) as ReturnType<WindowBhaaratxaApi['hireAgent']>,
    removeAgent: (agentId) => ipc.invoke(IPC_CHANNELS.RUNTIME_REMOVE_AGENT, agentId) as Promise<boolean>,
    stopAgent: (agentId) => ipc.invoke(IPC_CHANNELS.RUNTIME_STOP_AGENT, agentId) as Promise<void>,
    dispatchTask: (input) =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_DISPATCH_TASK, input) as ReturnType<WindowBhaaratxaApi['dispatchTask']>,
    getWorktreeDiff: (taskId) =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_GET_WORKTREE_DIFF, taskId) as ReturnType<WindowBhaaratxaApi['getWorktreeDiff']>,
    mergeWorktree: (input) =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_MERGE_WORKTREE, input) as ReturnType<WindowBhaaratxaApi['mergeWorktree']>,
    discardWorktree: (taskId) =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_DISCARD_WORKTREE, taskId) as ReturnType<WindowBhaaratxaApi['discardWorktree']>,
    sendPtyInput: (agentId, data) =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_PTY_WRITE, { agentId, data }) as Promise<void>,
    resizePty: (agentId, cols, rows) =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_PTY_RESIZE, { agentId, cols, rows }) as Promise<void>,
    seedGuidedDemo: () =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_SEED_DEMO) as ReturnType<WindowBhaaratxaApi['seedGuidedDemo']>,
    setAutoSwarmEnabled: (enabled) =>
      ipc.invoke(IPC_CHANNELS.RUNTIME_SET_AUTO_SWARM, enabled) as Promise<boolean>,
    getAgentTelemetry: (agentId) =>
      ipc.invoke(IPC_CHANNELS.TELEMETRY_GET_AGENT, agentId) as Promise<AgentTelemetrySnapshot>,
    sendTerminalProbeReply: (reply: TerminalProbeReply) => {
      if (typeof ipc.send === 'function') {
        ipc.send(IPC_CHANNELS.TERMINAL_PROBE_REPLY, reply);
      }
    },
    resetBreaker: (agentId) => ipc.invoke(IPC_CHANNELS.RUNTIME_RESET_BREAKER, agentId) as ReturnType<WindowBhaaratxaApi['resetBreaker']>,
    resolveApproval: (input) => ipc.invoke(IPC_CHANNELS.APPROVAL_RESOLVE, input) as Promise<void>,
    setProviderKey: (input) => ipc.invoke(IPC_CHANNELS.SECRETS_SET_KEY, input) as Promise<void>,
    listConfiguredKeys: () =>
      ipc.invoke(IPC_CHANNELS.SECRETS_LIST_CONFIGURED) as ReturnType<WindowBhaaratxaApi['listConfiguredKeys']>,
    clearProviderKey: (provider) => ipc.invoke(IPC_CHANNELS.SECRETS_CLEAR_KEY, provider) as Promise<void>,
    getLicenseStatus: () =>
      ipc.invoke(IPC_CHANNELS.LICENSE_GET_STATUS) as ReturnType<WindowBhaaratxaApi['getLicenseStatus']>,
    setLicenseEnvelope: (rawEnvelope) =>
      ipc.invoke(IPC_CHANNELS.LICENSE_SET_ENVELOPE, rawEnvelope) as ReturnType<WindowBhaaratxaApi['setLicenseEnvelope']>,
    clearLicenseEnvelope: () =>
      ipc.invoke(IPC_CHANNELS.LICENSE_CLEAR_ENVELOPE) as ReturnType<WindowBhaaratxaApi['clearLicenseEnvelope']>,
    onWorkforceEvent: (handler) => subscribe<AgentActivityEvent>(IPC_CHANNELS.EVENT_WORKFORCE_STREAM, handler),
    onBoardChanged: (handler) => subscribe<BoardDocument>(IPC_CHANNELS.EVENT_BOARD_CHANGED, handler),
    onCorruptRecovered: (handler) => subscribe<CorruptRecoveredNotice>(IPC_CHANNELS.EVENT_CORRUPT_RECOVERED, handler),
    onWorkspaceChanged: (handler) => subscribe<WorkspaceInfo>(IPC_CHANNELS.EVENT_WORKSPACE_CHANGED, handler),
    onTerminalProbe: (handler) => subscribe<TerminalProbeRequest>(IPC_CHANNELS.TERMINAL_PROBE, handler),
  };
}

if (typeof contextBridge !== 'undefined' && typeof contextBridge.exposeInMainWorld === 'function') {
  contextBridge.exposeInMainWorld('bhaaratxa', createPreloadApi());
}
