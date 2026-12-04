/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { create } from 'zustand';
import type { AgentRosterEntry, BoardDocument, ProviderId } from '@shared/busTypes';
import type { AgentActivityEvent, GuardTier, PermissionAction, PermissionDecision } from '@shared/events';
import {
  formatIpcError,
  type ConfiguredSecretSummary,
  type CorruptRecoveredNotice,
  type DispatchTaskInput,
  type HireAgentInput,
  type PreflightReport,
  type UpsertTaskInput,
  type WorkspaceInfo,
  type WorktreeMergeResult,
  type WindowBhaaratxaApi,
} from '@shared/ipc';
import { TIER_MATRIX, type LicenseValidationResult } from '@shared/licensing';
import type { DayNightMode } from '../studio/OfficeCanvas';
import type { StudioThemeId } from '../studio/themes';

export type WorkspaceNavTab = 'studio' | 'tasks' | 'inbox' | 'memory' | 'system';

export { formatIpcError };

export interface PendingApprovalCard {
  requestId: string;
  agentId: string;
  action: PermissionAction;
  preview: string;
  cwd: string;
  ts: string;
}

export interface AgentStreamState {
  thoughts: string[];
  ptyChunks: string[];
  toolHistory: Array<{ callId: string; toolName: string; summary: string; ok?: boolean; durationMs?: number }>;
  breakerTier: GuardTier;
  lifecycleState: string;
  lifecycleDetail: string | null;
  lastError: string | null;
}

export interface WorkforceStoreState {
  board: BoardDocument;
  roster: AgentRosterEntry[];
  events: AgentActivityEvent[];
  pendingApprovals: PendingApprovalCard[];
  agentStreams: Record<string, AgentStreamState>;
  configuredSecrets: ConfiguredSecretSummary[];
  licenseStatus: LicenseValidationResult;
  preflight: PreflightReport | null;
  workspaceInfo: WorkspaceInfo | null;
  runningTaskIds: string[];
  corruptNotice: CorruptRecoveredNotice | null;
  selectedAgentId: string | null;
  activeNav: WorkspaceNavTab;
  sidebarCollapsed: boolean;
  hydrated: boolean;
  totalSessionWorkTokens: number;
  totalSessionUsd: number;
  activeTheme: StudioThemeId;
  dayNightMode: DayNightMode;
  inspectorOpen: boolean;
  hireModalOpen: boolean;
  settingsModalOpen: boolean;
  licenseError: string | null;
  boardError: string | null;
  lastActionNotice: string | null;
  isInitializingGit: boolean;

  setActiveNav: (nav: WorkspaceNavTab) => void;
  toggleSidebar: () => void;
  setTheme: (theme: StudioThemeId) => void;
  setDayNightMode: (mode: DayNightMode) => void;
  selectAgent: (agentId: string | null, openInspector?: boolean) => void;
  setInspectorOpen: (open: boolean) => void;
  setHireModalOpen: (open: boolean) => void;
  setSettingsModalOpen: (open: boolean) => void;
  dismissCorruptNotice: () => void;
  dismissActionNotice: () => void;
  clearLicenseError: () => void;
  clearBoardError: () => void;

  hydrateFromBridge: (bridge?: WindowBhaaratxaApi) => Promise<void>;
  applyWorkspaceChanged: (info: WorkspaceInfo, bridge?: WindowBhaaratxaApi) => Promise<void>;
  ingestActivityEvent: (event: AgentActivityEvent) => void;
  setBoard: (board: BoardDocument) => void;
  setCorruptNotice: (notice: CorruptRecoveredNotice) => void;

  pickWorkspace: (bridge?: WindowBhaaratxaApi) => Promise<void>;
  initGitWorkspace: (bridge?: WindowBhaaratxaApi) => Promise<void>;
  hireAgent: (input: HireAgentInput, bridge?: WindowBhaaratxaApi) => Promise<void>;
  removeAgent: (agentId: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  upsertTask: (input: UpsertTaskInput, bridge?: WindowBhaaratxaApi) => Promise<void>;
  deleteTask: (taskId: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  dispatchTask: (input: DispatchTaskInput, bridge?: WindowBhaaratxaApi) => Promise<void>;
  mergeWorktree: (taskId: string, targetBranch?: string, bridge?: WindowBhaaratxaApi) => Promise<WorktreeMergeResult | null>;
  discardWorktree: (taskId: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  seedGuidedDemo: (bridge?: WindowBhaaratxaApi) => Promise<void>;
  stopAgent: (agentId: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  toggleAutoSwarm: (bridge?: WindowBhaaratxaApi) => Promise<void>;
  resolveQuestion: (taskId: string, questionId: string, answer: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  resolveApproval: (requestId: string, decision: PermissionDecision, reason?: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  resetBreaker: (agentId: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  saveProviderKey: (provider: ProviderId, apiKey: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
  applyLicenseEnvelope: (rawEnvelope: string, bridge?: WindowBhaaratxaApi) => Promise<void>;
}

const xtermDimsRegistry = new Map<string, { cols: number; rows: number }>();

export function registerAgentTerminalDimensions(agentId: string, cols: number, rows: number): void {
  xtermDimsRegistry.set(agentId, { cols, rows });
}

export function clearAgentTerminalDimensions(agentId: string): void {
  xtermDimsRegistry.delete(agentId);
}

export function buildTerminalProbeResponse(
  probeId: string,
  agentId: string,
): {
  probeId: string;
  agentId: string;
  cols: number;
  rows: number;
  hasHumanDraft: boolean;
  hasInteractiveMenu: boolean;
  hasPermissionPrompt: boolean;
} {
  const state = useWorkforceStore.getState();
  const dims = xtermDimsRegistry.get(agentId) ?? { cols: 120, rows: 32 };
  return {
    probeId,
    agentId,
    cols: dims.cols,
    rows: dims.rows,
    hasHumanDraft: false,
    hasInteractiveMenu: state.hireModalOpen || state.settingsModalOpen,
    hasPermissionPrompt: state.pendingApprovals.some((p) => p.agentId === agentId),
  };
}

const EMPTY_STREAM: AgentStreamState = {
  thoughts: [],
  ptyChunks: [],
  toolHistory: [],
  breakerTier: 'healthy',
  lifecycleState: 'idle',
  lifecycleDetail: null,
  lastError: null,
};

function getBridge(explicit?: WindowBhaaratxaApi): WindowBhaaratxaApi | undefined {
  if (explicit) return explicit;
  if (typeof window !== 'undefined' && 'bhaaratxa' in window) {
    return (window as unknown as { bhaaratxa?: WindowBhaaratxaApi }).bhaaratxa;
  }
  return undefined;
}

export const useWorkforceStore = create<WorkforceStoreState>((set) => ({
  board: {
    schemaVersion: 1,
    projectName: 'Bhaaratxa Workforce',
    sprintGoal: 'Autonomous Engineering Studio',
    revision: 0,
    tasks: [],
  },
  roster: [],
  events: [],
  pendingApprovals: [],
  agentStreams: {},
  configuredSecrets: [],
  licenseStatus: {
    valid: false,
    tier: 'starter',
    capabilities: TIER_MATRIX.starter,
    reason: 'none',
  },
  preflight: null,
  workspaceInfo: null,
  runningTaskIds: [],
  corruptNotice: null,
  selectedAgentId: null,
  activeNav: 'studio',
  sidebarCollapsed: false,
  hydrated: false,
  totalSessionWorkTokens: 0,
  totalSessionUsd: 0,
  activeTheme: 'bhaaratxa_modern',
  dayNightMode: 'auto',
  inspectorOpen: false,
  hireModalOpen: false,
  settingsModalOpen: false,
  licenseError: null,
  boardError: null,
  lastActionNotice: null,
  isInitializingGit: false,

  setActiveNav: (activeNav) => set({ activeNav }),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),
  setTheme: (activeTheme) => set({ activeTheme }),
  setDayNightMode: (dayNightMode) => set({ dayNightMode }),
  selectAgent: (selectedAgentId, openInspector) =>
    set((state) => ({
      selectedAgentId,
      inspectorOpen: openInspector ?? (selectedAgentId !== null ? true : state.inspectorOpen),
    })),
  setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
  setHireModalOpen: (hireModalOpen) => set({ hireModalOpen, licenseError: null }),
  setSettingsModalOpen: (settingsModalOpen) => set({ settingsModalOpen }),
  dismissCorruptNotice: () => set({ corruptNotice: null }),
  dismissActionNotice: () => set({ lastActionNotice: null }),
  clearLicenseError: () => set({ licenseError: null }),
  clearBoardError: () => set({ boardError: null }),
  setBoard: (board) =>
    set((state) => ({
      board,
      runningTaskIds: state.runningTaskIds.filter((id) =>
        board.tasks.some((t) => t.id === id && t.column === 'in_progress'),
      ),
    })),
  setCorruptNotice: (corruptNotice) => set({ corruptNotice }),

  hydrateFromBridge: async (explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) {
      set({ hydrated: true });
      return;
    }
    const preflight = await api.getPreflight().catch(() => null);
    if (preflight) {
      set({ preflight });
    }
    const results = await Promise.allSettled([
      api.getBoard(),
      api.listRoster(),
      api.getLicenseStatus(),
      api.listConfiguredKeys(),
      api.getWorkspaceInfo(),
    ]);
    const [boardRes, rosterRes, licRes, keysRes, infoRes] = results;
    set((state) => ({
      hydrated: true,
      board: boardRes.status === 'fulfilled' ? boardRes.value : state.board,
      roster: rosterRes.status === 'fulfilled' ? rosterRes.value : state.roster,
      licenseStatus: licRes.status === 'fulfilled' ? licRes.value : state.licenseStatus,
      configuredSecrets: keysRes.status === 'fulfilled' ? keysRes.value : state.configuredSecrets,
      workspaceInfo: infoRes.status === 'fulfilled' ? infoRes.value : state.workspaceInfo,
      runningTaskIds: infoRes.status === 'fulfilled' ? infoRes.value.runningTaskIds : state.runningTaskIds,
      boardError:
        preflight?.startupError ??
        (boardRes.status === 'rejected'
          ? boardRes.reason instanceof Error
            ? boardRes.reason.message
            : String(boardRes.reason)
          : state.boardError),
    }));
  },

  applyWorkspaceChanged: async (workspaceInfo, explicitBridge) => {
    set({
      workspaceInfo,
      runningTaskIds: workspaceInfo.runningTaskIds,
      events: [],
      agentStreams: {},
      pendingApprovals: [],
      selectedAgentId: null,
      inspectorOpen: false,
      boardError: null,
    });
    const api = getBridge(explicitBridge);
    if (!api) return;
    const [board, roster] = await Promise.all([api.getBoard(), api.listRoster()]);
    set({ board, roster });
  },

  ingestActivityEvent: (event) =>
    set((state) => {
      const nextEvents = [...state.events.slice(-499), event];
      const nextStreams = { ...state.agentStreams };
      const ensureStream = (agentId: string): AgentStreamState => {
        const cur = nextStreams[agentId] ?? EMPTY_STREAM;
        return {
          thoughts: [...cur.thoughts],
          ptyChunks: [...cur.ptyChunks],
          toolHistory: [...cur.toolHistory],
          breakerTier: cur.breakerTier,
          lifecycleState: cur.lifecycleState,
          lifecycleDetail: cur.lifecycleDetail,
          lastError: cur.lastError,
        };
      };

      let nextApprovals = state.pendingApprovals;
      let nextWorkTokens = state.totalSessionWorkTokens;
      let nextUsd = state.totalSessionUsd;

      switch (event.type) {
        case 'agent.lifecycle': {
          const s = ensureStream(event.agentId);
          s.lifecycleState = event.state;
          s.lifecycleDetail = event.detail ?? null;
          if (event.state === 'error') {
            s.lastError = event.detail ?? 'Agent execution error';
          } else if (event.state === 'working' || event.state === 'idle') {
            s.lastError = null;
          }
          nextStreams[event.agentId] = s;
          break;
        }
        case 'agent.thought': {
          const s = ensureStream(event.agentId);
          s.thoughts = [...s.thoughts.slice(-199), event.text];
          nextStreams[event.agentId] = s;
          break;
        }
        case 'pty.output': {
          const s = ensureStream(event.agentId);
          s.ptyChunks = [...s.ptyChunks.slice(-399), event.chunk];
          nextStreams[event.agentId] = s;
          break;
        }
        case 'tool.started': {
          const s = ensureStream(event.agentId);
          s.lifecycleState = 'working';
          s.lastError = null;
          s.toolHistory = [...s.toolHistory.slice(-99), { callId: event.callId, toolName: event.toolName, summary: event.summary }];
          nextStreams[event.agentId] = s;
          break;
        }
        case 'tool.finished': {
          const s = ensureStream(event.agentId);
          s.toolHistory = s.toolHistory.map((item) =>
            item.callId === event.callId
              ? {
                  ...item,
                  ok: event.ok,
                  durationMs: event.durationMs,
                  summary: event.summary && event.summary.length > item.summary.length ? event.summary : item.summary,
                }
              : item,
          );
          nextStreams[event.agentId] = s;
          break;
        }
        case 'breaker.transition': {
          const s = ensureStream(event.agentId);
          s.breakerTier = event.to;
          nextStreams[event.agentId] = s;
          break;
        }
        case 'permission.requested': {
          nextApprovals = [
            ...state.pendingApprovals,
            {
              requestId: event.requestId,
              agentId: event.agentId,
              action: event.action,
              preview: event.preview,
              cwd: event.cwd,
              ts: event.ts,
            },
          ];
          break;
        }
        case 'permission.resolved': {
          nextApprovals = state.pendingApprovals.filter((p) => p.requestId !== event.requestId);
          break;
        }
        case 'telemetry.usage': {
          nextWorkTokens += Math.max(0, event.inputTokens + event.outputTokens);
          nextUsd += Math.max(0, event.estimatedUsd);
          break;
        }
        default:
          break;
      }

      return {
        events: nextEvents,
        agentStreams: nextStreams,
        pendingApprovals: nextApprovals,
        totalSessionWorkTokens: nextWorkTokens,
        totalSessionUsd: nextUsd,
      };
    }),

  pickWorkspace: async (explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    try {
      const info = await api.pickWorkspace();
      if (info) {
        set({
          workspaceInfo: info,
          runningTaskIds: info.runningTaskIds,
          events: [],
          agentStreams: {},
          pendingApprovals: [],
          selectedAgentId: null,
          inspectorOpen: false,
          boardError: null,
        });
        const [board, roster] = await Promise.all([api.getBoard(), api.listRoster()]);
        set({ board, roster });
      }
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  initGitWorkspace: async (explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    set({ isInitializingGit: true, boardError: null, lastActionNotice: null });
    try {
      const info = await api.initGitWorkspace();
      const [board, roster] = await Promise.all([api.getBoard(), api.listRoster()]);
      set({
        workspaceInfo: info,
        runningTaskIds: info.runningTaskIds,
        board,
        roster,
        isInitializingGit: false,
        boardError: null,
        lastActionNotice: `Initialized Git repository on branch "${info.defaultBranch ?? 'main'}". Agents can now run isolated task branches.`,
      });
    } catch (err) {
      set({
        isInitializingGit: false,
        boardError: formatIpcError(err),
      });
    }
  },

  hireAgent: async (input, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    try {
      const hired = await api.hireAgent(input);
      set((state) => ({
        roster: [...state.roster, hired],
        hireModalOpen: false,
        selectedAgentId: hired.agentId,
        licenseError: null,
      }));
    } catch (err) {
      set({ licenseError: formatIpcError(err) });
    }
  },

  removeAgent: async (agentId, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    set({ boardError: null });
    try {
      await api.removeAgent(agentId);
      const [board, roster, info] = await Promise.all([
        api.getBoard(),
        api.listRoster(),
        api.getWorkspaceInfo(),
      ]);
      set((state) => ({
        board,
        roster,
        workspaceInfo: info,
        runningTaskIds: info.runningTaskIds,
        selectedAgentId: state.selectedAgentId === agentId ? null : state.selectedAgentId,
        inspectorOpen: state.selectedAgentId === agentId ? false : state.inspectorOpen,
        lastActionNotice: `Removed agent "${agentId}" and freed slot cleanly.`,
      }));
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  upsertTask: async (input, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    await api.upsertTask(input);
    const board = await api.getBoard();
    set({ board, boardError: null });
  },

  deleteTask: async (taskId, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    set({ boardError: null });
    try {
      await api.deleteTask(taskId);
      const [board, info] = await Promise.all([api.getBoard(), api.getWorkspaceInfo()]);
      set({ board, workspaceInfo: info, runningTaskIds: info.runningTaskIds });
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  dispatchTask: async (input, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    set({ boardError: null });
    try {
      const result = await api.dispatchTask(input);
      const board = await api.getBoard();
      set((state) => ({
        board,
        runningTaskIds: state.runningTaskIds.includes(result.taskId)
          ? state.runningTaskIds
          : [...state.runningTaskIds, result.taskId],
        selectedAgentId: result.agentId,
        inspectorOpen: true,
      }));
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  mergeWorktree: async (taskId, targetBranch, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return null;
    set({ boardError: null, lastActionNotice: null });
    try {
      const res = await api.mergeWorktree({ taskId, ...(targetBranch ? { targetBranch } : {}) });
      const [board, info] = await Promise.all([api.getBoard(), api.getWorkspaceInfo()]);
      if (res.merged) {
        set({
          board,
          workspaceInfo: info,
          runningTaskIds: info.runningTaskIds,
          lastActionNotice: `Merged ${res.branchName} into ${res.targetBranch}${res.autoCommitted ? ' (auto-committed edits)' : ''} and moved ${taskId} to Done.`,
        });
      } else {
        set({
          board,
          workspaceInfo: info,
          boardError: res.reason ?? `Merge did not complete cleanly for ${taskId}.`,
        });
      }
      return res;
    } catch (err) {
      set({ boardError: formatIpcError(err) });
      return null;
    }
  },

  discardWorktree: async (taskId, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    set({ boardError: null, lastActionNotice: null });
    try {
      const res = await api.discardWorktree(taskId);
      const [board, info] = await Promise.all([api.getBoard(), api.getWorkspaceInfo()]);
      set({
        board,
        workspaceInfo: info,
        runningTaskIds: info.runningTaskIds,
        lastActionNotice: `Discarded worktree & branch ${res.branchName}.`,
      });
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  seedGuidedDemo: async (explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    set({ boardError: null, lastActionNotice: null });
    try {
      const res = await api.seedGuidedDemo();
      const [board, roster, info] = await Promise.all([
        api.getBoard(),
        api.listRoster(),
        api.getWorkspaceInfo(),
      ]);
      set({
        board,
        roster,
        workspaceInfo: info,
        runningTaskIds: info.runningTaskIds,
        lastActionNotice: `Loaded starter team (${res.agentsCreated} hired, ${res.tasksCreated} tasks created). Click ▶ Run on BW-101 to test.`,
      });
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  stopAgent: async (agentId, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    try {
      await api.stopAgent(agentId);
      const [board, info] = await Promise.all([api.getBoard(), api.getWorkspaceInfo()]);
      set({ board, workspaceInfo: info, runningTaskIds: info.runningTaskIds });
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  toggleAutoSwarm: async (explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    try {
      const current = useWorkforceStore.getState().workspaceInfo?.autoSwarmEnabled ?? false;
      const nextEnabled = await api.setAutoSwarmEnabled(!current);
      set((state) => ({
        workspaceInfo: state.workspaceInfo
          ? { ...state.workspaceInfo, autoSwarmEnabled: nextEnabled }
          : state.workspaceInfo,
      }));
    } catch (err) {
      set({ boardError: formatIpcError(err) });
    }
  },

  resolveQuestion: async (taskId, questionId, answer, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    await api.resolveHumanQuestion(taskId, questionId, answer);
    const board = await api.getBoard();
    set({ board });
  },

  resolveApproval: async (requestId, decision, reason, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    await api.resolveApproval({ requestId, decision, ...(reason ? { reason } : {}) });
    set((state) => ({
      pendingApprovals: state.pendingApprovals.filter((p) => p.requestId !== requestId),
    }));
  },

  resetBreaker: async (agentId, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    const tier = await api.resetBreaker(agentId);
    set((state) => {
      const existing = state.agentStreams[agentId] ?? EMPTY_STREAM;
      return {
        agentStreams: {
          ...state.agentStreams,
          [agentId]: { ...existing, breakerTier: tier },
        },
      };
    });
  },

  saveProviderKey: async (provider, apiKey, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    await api.setProviderKey({ provider, apiKey });
    const configuredSecrets = await api.listConfiguredKeys();
    set({ configuredSecrets });
  },

  applyLicenseEnvelope: async (rawEnvelope, explicitBridge) => {
    const api = getBridge(explicitBridge);
    if (!api) return;
    const licenseStatus = await api.setLicenseEnvelope(rawEnvelope);
    set({ licenseStatus, licenseError: null });
  },
}));
