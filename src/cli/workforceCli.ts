/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
  BoardDocumentSchema,
  ProviderIdSchema,
  SafeEntityIdSchema,
  TaskPrioritySchema,
  type BoardTask,
  type ProviderId,
} from '@shared/busTypes';
import type { AgentActivityEvent, ExecutionMode } from '@shared/events';
import { BHAARATXA_ROLE_TEMPLATES, findRoleTemplate } from '@shared/roles';
import { WorkspaceBus } from '../main/bus/workspaceBus';
import { initializeGitRepository, probeGitWorkspace } from '../main/bus/worktreeManager';
import {
  PROVIDER_ENV_KEY_NAMES,
  resolveProviderApiKeyFromEnv,
} from '../main/runtime/native/nativeApiRunner';
import type { ProviderAdapter } from '../main/runtime/native/providers/types';
import {
  buildDefaultAdapters,
  DEFAULT_MODEL_BY_PROVIDER,
  UnifiedAgentRuntime,
} from '../main/runtime/unifiedRuntime';
import { runSystemPreflight } from '../main/system/preflight';
import { validateWorkspaceDirectory } from '../main/workspaceController';

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  promptApproval?: (action: string, preview: string) => Promise<boolean>;
  isInteractive?: boolean;
}

export interface CliRuntimeOverrides {
  adapters?: Map<ProviderId, ProviderAdapter>;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  version?: string;
}

export interface ParsedCliArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
}

const VALID_EXECUTION_MODES: readonly ExecutionMode[] = [
  'native_byok',
  'agy_cli',
  'opencode_pty',
];

const SHORT_FLAGS: Record<string, string> = {
  '-h': 'help',
  '-v': 'version',
  '-y': 'approve-all',
  '-r': 'repo',
  '-p': 'provider',
  '-m': 'model',
  '-a': 'agent',
  '-j': 'json',
};

const BOOLEAN_FLAGS = new Set([
  'help',
  'version',
  'json',
  'starter',
  'git-init',
  'approve-all',
  'with-board',
]);

/** Parses CLI flags (`--key value`, `--key=value`, `-y`) cleanly without shell interpretation. */
export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i]!;
    if (raw === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }

    if (raw.startsWith('--')) {
      const eqIdx = raw.indexOf('=');
      if (eqIdx !== -1) {
        const key = raw.slice(2, eqIdx);
        flags[key] = raw.slice(eqIdx + 1);
        continue;
      }
      const key = raw.slice(2);
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }

    if (raw.startsWith('-') && raw.length > 1) {
      const mapped = SHORT_FLAGS[raw];
      if (!mapped) {
        throw new Error(`Unknown flag "${raw}". Run "bw help" for supported flags.`);
      }
      if (BOOLEAN_FLAGS.has(mapped)) {
        flags[mapped] = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('-')) {
          throw new Error(`Flag "${raw}" requires a value.`);
        }
        flags[mapped] = next;
        i += 1;
      }
      continue;
    }

    positionals.push(raw);
  }

  return { positionals, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, name: string): string | undefined {
  const val = flags[name];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function getBoolFlag(flags: Record<string, string | boolean>, name: string): boolean {
  return flags[name] === true;
}

export function formatCliHelp(version = '0.2.2'): string {
  return [
    `Bhaaratxa Workforce CLI v${version} (Terminal Agent Orchestrator)`,
    '',
    'Usage:',
    '  bw <command> [options]',
    '',
    'Commands:',
    '  init [--repo DIR] [--git-init] [--starter]        Initialize .bhaaratxa workspace bus (and optional starter sprint)',
    '  status [--repo DIR] [--json]                      Show Git branch, binaries (agy/opencode), env keys, roster, and board',
    '  roles [--json]                                    List the 12 Bhaaratxa engineering role templates',
    '  hire --id ID [--name NAME] [--role ROLE]          Hire an agent (native_byok | agy_cli | opencode_pty)',
    '       [--mode MODE] [--provider PROV] [--model M]',
    '  task add --id BW-101 --title "..."                Create a Kanban sprint task cleanly',
    '       [--desc "..."] [--assign AGENT] [--reviewer AGENT] [--priority P0|P1|P2] [--depends ID1,ID2]',
    '  run <taskId> [--agent ID] [--prompt "..."]        Dispatch a task in an isolated Git worktree and stream live output',
    '       [-y | --approve-all] [--timeout SEC]',
    '  diff <taskId> [--repo DIR] [--json]               Inspect isolated worktree diff for a task',
    '  merge <taskId> [--target BRANCH] [--repo DIR]     Merge worktree changes (--no-ff) and mark task Done',
    '  discard <taskId> [--repo DIR]                     Discard isolated worktree/branch cleanly',
    '  ask <prompt...> [--provider PROV] [--model M]     Fast Mode A reasoning request via AiRouter / BYOK providers',
    '       [--system "..."] [--with-board] [--repo DIR]',
    '',
    'Providers (Mode A native HTTPS):',
    '  airouter (default when AIROUTER_API_KEY is set), gemini, openai, anthropic, openrouter, groq, ollama',
    '',
  ].join('\n');
}

function defaultProviderFromEnv(env: NodeJS.ProcessEnv): ProviderId {
  if (resolveProviderApiKeyFromEnv('airouter', env)) return 'airouter';
  if (resolveProviderApiKeyFromEnv('gemini', env)) return 'gemini';
  if (resolveProviderApiKeyFromEnv('openrouter', env)) return 'openrouter';
  if (resolveProviderApiKeyFromEnv('openai', env)) return 'openai';
  if (resolveProviderApiKeyFromEnv('anthropic', env)) return 'anthropic';
  if (resolveProviderApiKeyFromEnv('groq', env)) return 'groq';
  return 'airouter';
}

function resolveRepoDir(flags: Record<string, string | boolean>, baseCwd: string): string {
  const candidate = getStringFlag(flags, 'repo') ?? baseCwd;
  return validateWorkspaceDirectory(candidate);
}

async function defaultPromptApproval(action: string, preview: string, io: CliIo): Promise<boolean> {
  if (!io.isInteractive || !process.stdin.isTTY) {
    return false;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question(`[approval required] ${action}: ${preview} -> Approve once? [y/N]: `);
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

async function withCliRuntime<T>(
  repoDir: string,
  overrides: CliRuntimeOverrides,
  fn: (runtime: UnifiedAgentRuntime) => Promise<T>,
): Promise<T> {
  const env = overrides.env ?? process.env;
  const bus = new WorkspaceBus(repoDir, {
    committerOptions: { coalesceMs: 15, maxWaitMs: 60 },
  });
  const runtime = new UnifiedAgentRuntime({
    bus,
    hookPort: 0,
    otlpPort: 0,
    adapters: overrides.adapters,
    resolveApiKey: (providerId) => resolveProviderApiKeyFromEnv(providerId, env),
  });
  await runtime.start();
  try {
    return await fn(runtime);
  } finally {
    await runtime.shutdown();
  }
}

async function handleInit(flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  if (getBoolFlag(flags, 'git-init')) {
    await initializeGitRepository(repoDir);
  }

  return withCliRuntime(repoDir, overrides, async (runtime) => {
    const starter = getBoolFlag(flags, 'starter');
    if (starter) {
      const seeded = await runtime.seedGuidedDemo();
      io.stdout(`Initialized starter sprint in ${repoDir} (${seeded.agentsCreated} agents, ${seeded.tasksCreated} tasks).\n`);
    } else {
      io.stdout(`Initialized Bhaaratxa Workforce bus in ${repoDir}\\.bhaaratxa\n`);
    }
    return 0;
  });
}

async function handleStatus(flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const env = overrides.env ?? process.env;
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const busDir = path.join(repoDir, '.bhaaratxa');
  const initialized = fs.existsSync(path.join(busDir, 'board.json'));
  const bus = new WorkspaceBus(repoDir);

  const [gitProbe, preflight] = await Promise.all([
    probeGitWorkspace(repoDir),
    runSystemPreflight({ safeStorageAvailable: false }),
  ]);

  const board = initialized
    ? await bus.loadBoard()
    : {
        schemaVersion: 1 as const,
        projectName: path.basename(repoDir),
        sprintGoal: '',
        revision: 0,
        tasks: [],
      };
  const roster = initialized ? await bus.loadRoster() : { schemaVersion: 1 as const, agents: [] };

  const envProviders = (Object.keys(PROVIDER_ENV_KEY_NAMES) as ProviderId[]).map((provider) => ({
    provider,
    configured: provider === 'ollama' ? true : Boolean(resolveProviderApiKeyFromEnv(provider, env)),
  }));

  if (getBoolFlag(flags, 'json')) {
    io.stdout(
      `${JSON.stringify(
        {
          workspaceRoot: repoDir,
          git: gitProbe,
          runtimes: { agy: preflight.agy.available, opencode: preflight.opencode.available },
          envProviders,
          roster: roster.agents,
          board,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  const keySummary = envProviders
    .filter((p) => p.configured && p.provider !== 'ollama')
    .map((p) => p.provider)
    .join(', ') || 'none detected';

  const lines = [
    `Workspace: ${repoDir}`,
    `Bus State: ${initialized ? 'initialized (.bhaaratxa)' : 'not initialized (run: bw init)'}`,
    `Project:   ${board.projectName} (rev ${board.revision})`,
    `Git:       ${gitProbe.isGitRepo ? `${gitProbe.defaultBranch}${gitProbe.hasHeadCommit ? '' : ' (no commits yet)'}` : 'not initialized'}`,
    `Runtimes:  agy=${preflight.agy.available ? 'ready' : 'missing'} | opencode=${preflight.opencode.available ? 'ready' : 'missing'}`,
    `Env Keys:  ${keySummary}`,
    '',
    `Employees (${roster.agents.length}):`,
  ];

  if (roster.agents.length === 0) {
    lines.push('  (none) Run: bw hire --id arjun --role engineering-lead');
  } else {
    for (const a of roster.agents) {
      const target = a.executionMode === 'native_byok' ? `${a.provider ?? 'gemini'}/${a.model ?? 'default'}` : a.executionMode;
      lines.push(`  - ${a.agentId} (${a.displayName}) [${a.roleId}] -> ${target}`);
    }
  }

  lines.push('', `Tasks (${board.tasks.length}):`);
  if (board.tasks.length === 0) {
    lines.push('  (none) Run: bw task add --id BW-101 --title "Build feature" --assign arjun');
  } else {
    for (const t of board.tasks) {
      const assignee = t.assigneeId ? `@${t.assigneeId}` : '@unassigned';
      const wt = t.worktreeRetained ? ' [worktree ready]' : '';
      lines.push(`  - [${t.column}] ${t.id} (${t.priority}) ${t.title} ${assignee}${wt}`);
    }
  }

  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}

function handleRoles(flags: Record<string, string | boolean>, io: CliIo): number {
  if (getBoolFlag(flags, 'json')) {
    io.stdout(`${JSON.stringify(BHAARATXA_ROLE_TEMPLATES, null, 2)}\n`);
    return 0;
  }
  const lines = ['Bhaaratxa Role Templates:', ''];
  for (const r of BHAARATXA_ROLE_TEMPLATES) {
    lines.push(`  ${r.roleId.padEnd(28)} ${r.defaultPersona.padEnd(18)} ${r.title}`);
  }
  io.stdout(`${lines.join('\n')}\n`);
  return 0;
}

async function handleHire(flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const env = overrides.env ?? process.env;
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const agentId = SafeEntityIdSchema.parse(getStringFlag(flags, 'id') ?? '');
  const roleId = getStringFlag(flags, 'role') ?? 'backend-systems-engineer';
  const role = findRoleTemplate(roleId);
  if (!role) {
    throw new Error(`Unknown role "${roleId}". Run "bw roles" to inspect valid role IDs.`);
  }

  const modeRaw = (getStringFlag(flags, 'mode') ?? 'native_byok') as ExecutionMode;
  if (!VALID_EXECUTION_MODES.includes(modeRaw)) {
    throw new Error(`Unsupported mode "${modeRaw}". Choose one of: ${VALID_EXECUTION_MODES.join(', ')}.`);
  }

  const providerRaw = getStringFlag(flags, 'provider');
  const provider: ProviderId | undefined =
    modeRaw === 'native_byok'
      ? ProviderIdSchema.parse(providerRaw ?? defaultProviderFromEnv(env))
      : undefined;
  const model = getStringFlag(flags, 'model') ?? (provider ? DEFAULT_MODEL_BY_PROVIDER[provider] : undefined);
  const displayName = getStringFlag(flags, 'name') ?? role.defaultPersona;

  return withCliRuntime(repoDir, overrides, async (runtime) => {
    const hired = await runtime.hireAgent({
      agentId,
      displayName,
      roleId,
      executionMode: modeRaw,
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      avatar: role.defaultAvatar,
    });
    io.stdout(`Hired ${hired.agentId} (${hired.displayName}) in ${hired.executionMode}${hired.provider ? ` [${hired.provider}/${hired.model ?? ''}]` : ''}.\n`);
    return 0;
  });
}

async function handleTaskAdd(flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const taskId = SafeEntityIdSchema.parse(getStringFlag(flags, 'id') ?? '');
  const title = getStringFlag(flags, 'title');
  if (!title) {
    throw new Error('Task title is required (--title "...").');
  }
  const description = getStringFlag(flags, 'desc') ?? title;
  const priority = TaskPrioritySchema.parse(getStringFlag(flags, 'priority') ?? 'P1');
  const assignRaw = getStringFlag(flags, 'assign');
  const reviewerRaw = getStringFlag(flags, 'reviewer');
  const assigneeId = assignRaw ? SafeEntityIdSchema.parse(assignRaw) : null;
  const reviewerId = reviewerRaw ? SafeEntityIdSchema.parse(reviewerRaw) : null;
  const depsRaw = getStringFlag(flags, 'depends');
  const dependsOn = depsRaw
    ? depsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((d) => SafeEntityIdSchema.parse(d))
    : [];

  const bus = new WorkspaceBus(repoDir, { committerOptions: { coalesceMs: 10, maxWaitMs: 40 } });
  await bus.init();

  if (assigneeId) {
    const roster = await bus.loadRoster();
    if (!roster.agents.some((a) => a.agentId === assigneeId)) {
      throw new Error(`Assigned agent "${assigneeId}" is not hired yet. Run "bw hire --id ${assigneeId}" first.`);
    }
  }

  const now = new Date().toISOString();
  const task: BoardTask = BoardDocumentSchema.shape.tasks.element.parse({
    id: taskId,
    title,
    description,
    column: 'todo',
    priority,
    assigneeId,
    reviewerId,
    dependsOn,
    createdAt: now,
    updatedAt: now,
  });

  await bus.upsertTask(task);
  await bus.committer.flush();
  io.stdout(`Added task ${task.id} (${task.priority}): "${task.title}"${assigneeId ? ` -> @${assigneeId}` : ''}.\n`);
  return 0;
}

function printStreamedEvent(ev: AgentActivityEvent, io: CliIo, state: { streamingLine: boolean }): void {
  const closeStreamLine = (): void => {
    if (state.streamingLine) {
      io.stdout('\n');
      state.streamingLine = false;
    }
  };

  if (ev.type === 'agent.thought') {
    if (ev.streaming) {
      io.stdout(ev.text);
      state.streamingLine = true;
    } else {
      closeStreamLine();
      io.stdout(`[thought] ${ev.text}\n`);
    }
    return;
  }

  closeStreamLine();
  if (ev.type === 'agent.lifecycle') {
    io.stdout(`[${ev.agentId}] state=${ev.state}${ev.detail ? ` (${ev.detail})` : ''}\n`);
  } else if (ev.type === 'tool.started') {
    io.stdout(`[tool start] ${ev.toolName} ${ev.summary}\n`);
  } else if (ev.type === 'tool.finished') {
    io.stdout(`[tool ${ev.ok ? 'ok' : 'err'} ${ev.durationMs}ms] ${ev.toolName} ${ev.summary}\n`);
  } else if (ev.type === 'telemetry.usage') {
    io.stdout(
      `[usage] ${ev.provider}/${ev.model} in=${ev.inputTokens} out=${ev.outputTokens} est=$${ev.estimatedUsd.toFixed(5)}\n`,
    );
  }
}

async function handleRun(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const taskId = SafeEntityIdSchema.parse(positionals[1] ?? getStringFlag(flags, 'id') ?? '');
  const agentIdRaw = getStringFlag(flags, 'agent');
  const agentId = agentIdRaw ? SafeEntityIdSchema.parse(agentIdRaw) : undefined;
  const promptOverride = getStringFlag(flags, 'prompt');
  const approveAll = getBoolFlag(flags, 'approve-all');
  const timeoutSecRaw = Number(getStringFlag(flags, 'timeout') ?? '600');
  const timeoutMs = Number.isFinite(timeoutSecRaw) && timeoutSecRaw > 0 ? timeoutSecRaw * 1000 : 600_000;
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(repoDir, overrides, async (runtime) => {
    const streamState = { streamingLine: false };
    runtime.onEvent((ev) => {
      printStreamedEvent(ev, io, streamState);
      if (ev.type === 'permission.requested') {
        void (async () => {
          const allowed = approveAll
            ? true
            : io.promptApproval
              ? await io.promptApproval(ev.action, ev.preview)
              : await defaultPromptApproval(ev.action, ev.preview, io);
          if (approveAll) {
            io.stderr(`[approval] auto-approved (--approve-all): ${ev.action} ${ev.preview}\n`);
          } else if (!allowed) {
            io.stderr(`[approval] denied (pass --approve-all in non-interactive runs): ${ev.action}\n`);
          }
          runtime.approvalGate.resolve(ev.requestId, allowed ? 'approve_once' : 'reject');
        })();
      }
    });

    const dispatched = await runtime.dispatchTask({
      taskId,
      ...(agentId ? { agentId } : {}),
      ...(promptOverride ? { promptOverride } : {}),
    });
    io.stdout(
      `Dispatched ${dispatched.taskId} to @${dispatched.agentId} (${dispatched.mode}) in ${dispatched.branchName}\n`,
    );

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const stillRunning = runtime.getRunningTaskIds().includes(taskId);
      const board = await runtime.bus.loadBoard();
      const task = board.tasks.find((t) => t.id === taskId);
      if (!stillRunning && task && task.column !== 'in_progress') {
        if (streamState.streamingLine) io.stdout('\n');
        io.stdout(
          `\nFinished ${task.id}: column=${task.column}${task.worktreeRetained ? ' (worktree retained for diff/merge)' : ''}\n`,
        );
        return task.column === 'review' || task.column === 'done' ? 0 : 1;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }

    await runtime.stopAgent(dispatched.agentId).catch(() => undefined);
    throw new Error(`Task "${taskId}" timed out after ${Math.round(timeoutMs / 1000)}s.`);
  });
}

async function handleDiff(positionals: string[], flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const taskId = SafeEntityIdSchema.parse(positionals[1] ?? getStringFlag(flags, 'id') ?? '');
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(repoDir, overrides, async (runtime) => {
    const diff = await runtime.getWorktreeDiff(taskId);
    if (getBoolFlag(flags, 'json')) {
      io.stdout(`${JSON.stringify(diff, null, 2)}\n`);
      return 0;
    }
    if (!diff.exists) {
      io.stdout(`No active worktree found for ${taskId} (${diff.branchName}).\n`);
      return 0;
    }
    io.stdout(`Branch: ${diff.branchName}\nPath:   ${diff.worktreePath}\n`);
    if (diff.statusShort) io.stdout(`\n${diff.statusShort}\n`);
    if (diff.diffText) io.stdout(`\n${diff.diffText}\n`);
    if (!diff.statusShort && !diff.diffText) io.stdout('\nClean worktree (no diffs against base branch).\n');
    return 0;
  });
}

async function handleMerge(positionals: string[], flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const taskId = SafeEntityIdSchema.parse(positionals[1] ?? getStringFlag(flags, 'id') ?? '');
  const target = getStringFlag(flags, 'target');
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(repoDir, overrides, async (runtime) => {
    const res = await runtime.mergeWorktree(taskId, target);
    const summary = res.merged
      ? `Merged ${res.branchName} into ${res.targetBranch}${res.removed ? ' (worktree removed)' : ''}.`
      : `Merge failed for ${res.branchName} -> ${res.targetBranch}: ${res.conflict ? 'merge conflict' : res.reason ?? 'unknown reason'}.`;
    io.stdout(`${summary}\n`);
    return res.merged ? 0 : 1;
  });
}

async function handleDiscard(positionals: string[], flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const taskId = SafeEntityIdSchema.parse(positionals[1] ?? getStringFlag(flags, 'id') ?? '');
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(repoDir, overrides, async (runtime) => {
    const res = await runtime.discardWorktree(taskId);
    const summary = res.removed
      ? `Discarded worktree ${res.branchName} cleanly.`
      : `Worktree ${res.branchName} retain status=${res.worktreeRetained}${res.reason ? ` (${res.reason})` : ''}.`;
    io.stdout(`${summary}\n`);
    return res.removed ? 0 : 1;
  });
}

async function handleAsk(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const env = overrides.env ?? process.env;
  const promptText = positionals.slice(1).join(' ').trim() || getStringFlag(flags, 'prompt') || '';
  if (!promptText) {
    throw new Error('Provide a prompt: bw ask "Explain the sprint architecture"');
  }

  const providerId = ProviderIdSchema.parse(getStringFlag(flags, 'provider') ?? defaultProviderFromEnv(env));
  const model = getStringFlag(flags, 'model') ?? DEFAULT_MODEL_BY_PROVIDER[providerId];
  const adapters = overrides.adapters ?? buildDefaultAdapters();
  const adapter = adapters.get(providerId);
  if (!adapter) {
    throw new Error(`No provider adapter registered for "${providerId}".`);
  }

  const apiKey = resolveProviderApiKeyFromEnv(providerId, env);
  if (providerId !== 'ollama' && !apiKey) {
    const expectedVars = PROVIDER_ENV_KEY_NAMES[providerId].join(' or ');
    throw new Error(`Missing API key for provider "${providerId}". Set ${expectedVars} in your environment.`);
  }

  let systemPrompt =
    getStringFlag(flags, 'system') ??
    'You are Bhaaratxa Workforce CLI Assistant. Give direct, technically exact, security-aware engineering guidance.';

  if (getBoolFlag(flags, 'with-board')) {
    const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
    const bus = new WorkspaceBus(repoDir);
    const board = await bus.loadBoard().catch(() => null);
    if (board) {
      const compactTasks = board.tasks
        .map((t) => `- ${t.id} [${t.column}] ${t.title}`)
        .join('\n');
      systemPrompt += `\n\nWorkspace Project: ${board.projectName}\nTasks:\n${compactTasks || '(none)'}`;
    }
  }

  const controller = new AbortController();
  for await (const chunk of adapter.streamTurn(
    {
      model,
      systemPrompt,
      messages: [{ role: 'user', content: promptText }],
      tools: [],
    },
    apiKey,
    controller.signal,
  )) {
    if (chunk.textDelta) {
      io.stdout(chunk.textDelta);
    }
  }
  io.stdout('\n');
  return 0;
}

/** Runs the Bhaaratxa Workforce terminal CLI cleanly and returns a deterministic process exit code. */
export async function runWorkforceCli(
  argv: readonly string[],
  io: CliIo = {
    stdout: (chunk) => process.stdout.write(chunk),
    stderr: (chunk) => process.stderr.write(chunk),
    isInteractive: Boolean(process.stdin.isTTY),
  },
  overrides: CliRuntimeOverrides = {},
): Promise<number> {
  try {
    const { positionals, flags } = parseCliArgs(argv);
    if (getBoolFlag(flags, 'version')) {
      io.stdout(`bhaaratxa-workforce v${overrides.version ?? '0.2.2'}\n`);
      return 0;
    }

    const command = positionals[0] ?? 'help';
    if (getBoolFlag(flags, 'help') || command === 'help') {
      io.stdout(formatCliHelp(overrides.version));
      return 0;
    }

    switch (command) {
      case 'init':
        return await handleInit(flags, io, overrides);
      case 'status':
        return await handleStatus(flags, io, overrides);
      case 'roles':
        return handleRoles(flags, io);
      case 'hire':
        return await handleHire(flags, io, overrides);
      case 'task': {
        const sub = positionals[1];
        if (sub === 'add') {
          return await handleTaskAdd(flags, io, overrides);
        }
        throw new Error(`Unknown "task" subcommand "${sub ?? ''}". Expected: bw task add --id BW-101 --title "..."`);
      }
      case 'run':
        return await handleRun(positionals, flags, io, overrides);
      case 'diff':
        return await handleDiff(positionals, flags, io, overrides);
      case 'merge':
        return await handleMerge(positionals, flags, io, overrides);
      case 'discard':
        return await handleDiscard(positionals, flags, io, overrides);
      case 'ask':
        return await handleAsk(positionals, flags, io, overrides);
      default:
        throw new Error(`Unknown command "${command}". Run "bw help" to view available commands.`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`Error: ${msg}\n`);
    return 1;
  }
}
