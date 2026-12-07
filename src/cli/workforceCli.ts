// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import crypto from 'node:crypto';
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
import { BhaaratxaError, formatCliErrorText, scrubSecrets, toCliErrorEnvelope } from '@shared/errors';
import type { AgentActivityEvent, ExecutionMode } from '@shared/events';
import { BHAARATXA_ROLE_TEMPLATES, findRoleTemplate } from '@shared/roles';
import { WorkspaceBus } from '../main/bus/workspaceBus';
import {
  buildSprintBranchName,
  initializeGitRepository,
  parseWorktreeBranch,
  probeGitWorkspace,
  WorktreeManager,
} from '../main/bus/worktreeManager';
import { ApprovalGate, tokenizeCommandArgv } from '../main/runtime/approvalGate';
import {
  NativeApiRunner,
  PROVIDER_ENV_KEY_NAMES,
  resolveProviderApiKeyFromEnv,
} from '../main/runtime/native/nativeApiRunner';
import { execContainedShell } from '../main/runtime/native/toolExecutor';
import type { ProviderAdapter, ProviderMessage } from '../main/runtime/native/providers/types';
import {
  buildDefaultAdapters,
  DEFAULT_MODEL_BY_PROVIDER,
  UnifiedAgentRuntime,
} from '../main/runtime/unifiedRuntime';
import { assertAllowedProviderEgress, sanitizeOutboundTurn } from '../main/security/egressPolicy';
import {
  appendExecAuditEntry,
  assertVerifiedExecAuditEntries,
  prepareExecAuditWrite,
  verifyExecAuditChain,
} from '../main/security/execAuditLedger';
import { OsConfigStore } from '../main/security/osConfig';
import { runSystemPreflight } from '../main/system/preflight';
import { validateWorkspaceDirectory } from '../main/workspaceController';

export interface CliIo {
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  promptApproval?: (action: string, preview: string) => Promise<boolean>;
  promptLine?: (promptText: string) => Promise<string | null>;
  isInteractive?: boolean;
}

export interface CliRuntimeOverrides {
  adapters?: Map<ProviderId, ProviderAdapter>;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  version?: string;
  configDir?: string;
  requireExecutionConsent?: boolean;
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
  'allow-destructive',
  'accept-execution-consent',
  'no-budget',
  'with-board',
  'local-only',
  'dry-run',
  'verify',
  'force',
]);

const VALUE_FLAGS = new Set([
  'repo',
  'provider',
  'model',
  'agent',
  'id',
  'name',
  'role',
  'mode',
  'title',
  'desc',
  'assign',
  'reviewer',
  'priority',
  'depends',
  'prompt',
  'timeout',
  'target',
  'system',
  'max-usd',
  'max-tokens',
  'max-concurrent',
  'max-turns',
  'on-question',
  'reply',
  'question-id',
  'config-dir',
  'task',
]);

const ALL_KNOWN_FLAGS = new Set([...BOOLEAN_FLAGS, ...VALUE_FLAGS]);

/** Parses CLI flags (`--key value`, `--key=value`, `-y`) strictly rejecting unknown flags. */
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
        if (!ALL_KNOWN_FLAGS.has(key)) {
          throw new BhaaratxaError({
            code: 'BW_UNKNOWN_FLAG',
            what: `Unknown flag "--${key}".`,
            fix: 'Run "bw help" or "bw <command> --help" to list valid flags.',
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
        }
        flags[key] = raw.slice(eqIdx + 1);
        continue;
      }
      const key = raw.slice(2);
      if (!ALL_KNOWN_FLAGS.has(key)) {
        throw new BhaaratxaError({
          code: 'BW_UNKNOWN_FLAG',
          what: `Unknown flag "--${key}".`,
          fix: 'Run "bw help" or "bw <command> --help" to list valid flags.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('-')) {
        throw new BhaaratxaError({
          code: 'BW_MISSING_FLAG_VALUE',
          what: `Flag "--${key}" requires a value.`,
          fix: `Provide a value after --${key} (for example --${key}=value).`,
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      flags[key] = next;
      i += 1;
      continue;
    }

    if (raw.startsWith('-') && raw.length > 1) {
      const mapped = SHORT_FLAGS[raw];
      if (!mapped) {
        throw new BhaaratxaError({
          code: 'BW_UNKNOWN_FLAG',
          what: `Unknown short flag "${raw}". Run "bw help" for supported flags.`,
          fix: 'Run "bw help" to inspect valid short and long flags.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      if (BOOLEAN_FLAGS.has(mapped)) {
        flags[mapped] = true;
      } else {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('-')) {
          throw new BhaaratxaError({
            code: 'BW_MISSING_FLAG_VALUE',
            what: `Flag "${raw}" requires a value.`,
            fix: `Provide a value after ${raw}.`,
            recovery: { safeToRetry: true, sideEffects: 'none' },
          });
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

const COMMAND_HELP_TEXT: Record<string, string> = {
  sprint: [
    'Usage: bw sprint "<goal>" [options]',
    '',
    'Dispatches an autonomous multi-agent sprint inside isolated Git worktrees integrated onto bw/sprint/<sprintId>.',
    '',
    'Options:',
    '  --repo DIR                      Target Git repository (defaults to cwd)',
    '  -p, --provider PROV             Provider (airouter | gemini | openai | anthropic | openrouter | groq | ollama)',
    '  -m, --model MODEL               Model override for Lead / worker agents',
    '  -y, --approve-all               Auto-approve non-destructive shell commands (delete_file still requires --allow-destructive)',
    '  --allow-destructive             Allow delete_file auto-approval alongside -y',
    '  --accept-execution-consent      Accept OS execution consent for this shell / save in OS config',
    '  --max-usd N                     Hard sprint USD cap (default: 5.00)',
    '  --no-budget                     Disable USD cap explicitly',
    '  --max-tokens N                  Hard sprint token cap',
    '  --max-concurrent N              Max parallel sprint workers (default: 3)',
    '  --max-turns N                   Max turns per agent run',
    '  --local-only                    Strict loopback lock (blocks remote providers & remote OLLAMA_HOST)',
    '  --dry-run                       Propose-only mode: read/plan only, zero writes or shell execution',
    '  --timeout SEC                   Wait timeout in seconds (default: 600)',
    '  --on-question prompt|fail       Behavior when an agent asks a humanQuestion (default: prompt if TTY, fail otherwise)',
    '  -j, --json                      Emit machine-readable JSON sprint scorecard & error envelopes',
  ].join('\n'),
  chat: [
    'Usage: bw chat [--repo DIR] [-p PROV] [-m MODEL] [--local-only] [--dry-run] [--accept-execution-consent] [-y] [--allow-destructive]',
    '',
    'Starts an interactive multi-turn coding REPL in an isolated bw/chat/<id> Git worktree (requires TTY).',
    '',
    'Slash commands inside chat:',
    '  /help                           List available slash commands',
    '  /status                         Show session worktree, branch, and turn stats',
    '  /diff                           Inspect git diff against base branch',
    '  /merge                          Commit and merge chat branch into base branch',
    '  /discard                        Discard chat worktree without touching base branch',
    '  /model <prov>/<model>           Switch provider/model mid-session',
    '  /exit                           Exit REPL cleanly (prompts if unmerged changes remain)',
  ].join('\n'),
  audit: [
    'Usage: bw audit [--repo DIR] [--task ID] [--verify] [--json]',
    'Inspect and cryptographically verify .bhaaratxa/audit/exec.jsonl shell execution logs.',
  ].join('\n'),
  replay: [
    'Usage: bw replay <seq|taskId> [--repo DIR] [--dry-run] [-y] [--force] [--json]',
    'Re-run a previously audited command safely (shell:false) after verifying hash-chain integrity.',
  ].join('\n'),
  undo: [
    'Usage: bw undo <sprintId|taskId> [--repo DIR] [--json]',
    'Safely discard an unmerged sprint or task worktree/branch; blocks rollback of already-merged commits.',
  ].join('\n'),
  consent: [
    'Usage: bw consent <accept|status|revoke> [--config-dir DIR] [--json]',
    'Manage persistent OS-level execution safety consent (~/.bhaaratxa/config.json).',
  ].join('\n'),
  answer: [
    'Usage: bw answer <taskId> --reply "<answer>" [--question-id ID] [--repo DIR] [--json]',
    'Resolve a pending humanQuestion on a blocked task so execution can resume.',
  ].join('\n'),
};

export function formatCliHelp(version = '0.3.2', subcommand?: string): string {
  if (subcommand && COMMAND_HELP_TEXT[subcommand]) {
    return `${COMMAND_HELP_TEXT[subcommand]}\n`;
  }
  return [
    `Bhaaratxa Workforce CLI v${version} (Terminal Agent Orchestrator)`,
    '',
    'Usage:',
    '  bw <command> [options]',
    '',
    'Commands:',
    '  init [--repo DIR] [--git-init] [--starter]        Initialize .bhaaratxa workspace bus (and optional starter demo)',
    '  status [--repo DIR] [--json]                      Show Git branch, binaries (agy/opencode), env keys, roster, and board',
    '  consent <accept|status|revoke> [--json]           Manage OS execution consent (~/.bhaaratxa/config.json)',
    '  roles [--json]                                    List the 12 Bhaaratxa engineering role templates',
    '  hire --id ID [--name NAME] [--role ROLE]          Hire an agent (native_byok | agy_cli | opencode_pty)',
    '       [--mode MODE] [--provider PROV] [--model M]',
    '  task add --id BW-101 --title "..."                Create a Kanban sprint task cleanly',
    '       [--desc "..."] [--assign AGENT] [--reviewer AGENT] [--priority P0|P1|P2] [--depends ID1,ID2]',
    '  sprint "<goal>" [-y] [--accept-execution-consent]  Run autonomous multi-agent sprint integrated onto bw/sprint/<id>',
    '       [--provider P] [--model M] [--local-only] [--dry-run] [--max-usd 5] [--max-concurrent 3] [--timeout 600] [--json]',
    '  chat [--repo DIR] [--provider P] [--model M]      Interactive multi-turn coding REPL in an isolated worktree',
    '       [--local-only] [--dry-run]',
    '  run <taskId> [--agent ID] [--prompt "..."]        Dispatch a task in an isolated Git worktree and stream live output',
    '       [--local-only] [--dry-run] [-y | --approve-all] [--accept-execution-consent] [--timeout SEC]',
    '  answer <taskId> --reply "..." [--question-id ID]  Resolve an open agent humanQuestion',
    '  diff <taskId|sprintId> [--repo DIR] [--json]      Inspect isolated task or sprint diff against base branch',
    '  merge <taskId|sprintId> [--target BRANCH]         Merge worktree/sprint changes (--no-ff) and mark Done',
    '  discard <taskId|sprintId> [--repo DIR]            Discard isolated worktree/sprint branch cleanly',
    '  undo <sprintId|taskId> [--repo DIR] [--json]      Safely revert/discard unmerged sprint or task worktree',
    '  audit [--repo DIR] [--task ID] [--verify] [--json] Verify SHA-256 chained shell audit ledger (.bhaaratxa/audit/exec.jsonl)',
    '  replay <seq|taskId> [--repo DIR] [--dry-run] [-y] Replay an audited shell command safely after chain verification',
    '  ask <prompt...> [--provider PROV] [--model M]     Fast Mode A reasoning request via AiRouter / BYOK providers',
    '       [--system "..."] [--with-board] [--local-only] [--repo DIR]',
    '',
    'Providers (Mode A native HTTPS):',
    '  airouter (default deepseek/deepseek-v4-flash-0731), gemini, openai, anthropic, openrouter, groq, ollama',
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

class SerializedPromptQueue {
  private chain: Promise<unknown> = Promise.resolve();
  private paused = false;

  isPaused(): boolean {
    return this.paused;
  }

  enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.chain.then(async () => {
      this.paused = true;
      try {
        return await fn();
      } finally {
        this.paused = false;
      }
    });
    this.chain = task.catch(() => undefined);
    return task;
  }
}

async function readInteractiveLine(promptText: string, io: CliIo): Promise<string | null> {
  if (io.promptLine) {
    return io.promptLine(promptText);
  }
  if (!io.isInteractive || !process.stdin.isTTY) {
    return null;
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question(promptText);
  } finally {
    rl.close();
  }
}

async function resolveConsentIfRequested(
  flags: Record<string, string | boolean>,
  overrides: CliRuntimeOverrides,
): Promise<OsConfigStore> {
  const env = overrides.env ?? process.env;
  const store = new OsConfigStore(getStringFlag(flags, 'config-dir') ?? overrides.configDir ?? env.BHAARATXA_CONFIG_DIR);
  if (getBoolFlag(flags, 'accept-execution-consent') || env.BHAARATXA_ACCEPT_EXECUTION_CONSENT === '1') {
    await store.setExecutionConsent(true);
  }
  return store;
}

async function defaultPromptApproval(action: string, preview: string, io: CliIo): Promise<boolean> {
  if (!io.isInteractive || (!process.stdin.isTTY && !io.promptLine)) {
    return false;
  }
  const answer = await readInteractiveLine(`[approval required] ${action}: ${preview} -> Approve once? [y/N]: `, io);
  return answer !== null && /^y(?:es)?$/i.test(answer.trim());
}

async function withCliRuntime<T>(
  repoDir: string,
  flags: Record<string, string | boolean>,
  overrides: CliRuntimeOverrides,
  fn: (runtime: UnifiedAgentRuntime, osConfig: OsConfigStore) => Promise<T>,
  runtimeOpts: { requireConsent?: boolean } = {},
): Promise<T> {
  const env = overrides.env ?? process.env;
  const osConfig = await resolveConsentIfRequested(flags, overrides);
  const approveAll = getBoolFlag(flags, 'approve-all');
  const allowDestructive = getBoolFlag(flags, 'allow-destructive');

  const bus = new WorkspaceBus(repoDir, {
    committerOptions: { coalesceMs: 15, maxWaitMs: 60 },
  });
  const approvalGate = new ApprovalGate({
    headlessAutoApprove: approveAll,
    allowDestructiveAutoApprove: approveAll && allowDestructive,
    isRepoTrustedForAutoTests: () => osConfig.isRepoTrustedForAutoTests(repoDir),
    getExtraSafeCommands: async () => (await osConfig.load()).safeCommands,
  });

  const requireExecutionConsent =
    overrides.requireExecutionConsent !== undefined
      ? overrides.requireExecutionConsent
      : (runtimeOpts.requireConsent ?? false);

  const runtime = new UnifiedAgentRuntime({
    bus,
    osConfig,
    approvalGate,
    requireExecutionConsent,
    requireRepoTrustForSafeTests: true,
    hookPort: 0,
    otlpPort: 0,
    adapters: overrides.adapters,
    resolveApiKey: (providerId) => resolveProviderApiKeyFromEnv(providerId, env),
  });
  await runtime.start();
  try {
    return await fn(runtime, osConfig);
  } finally {
    await runtime.shutdown();
  }
}

async function handleConsent(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const action = (positionals[1] ?? 'status').toLowerCase();
  const env = overrides.env ?? process.env;
  const store = new OsConfigStore(getStringFlag(flags, 'config-dir') ?? overrides.configDir ?? env.BHAARATXA_CONFIG_DIR);
  if (action === 'accept') {
    const doc = await store.setExecutionConsent(true);
    if (getBoolFlag(flags, 'json')) {
      io.stdout(`${JSON.stringify({ ok: true, executionConsentAccepted: doc.executionConsentAccepted, acceptedAt: doc.executionConsentAcceptedAt, configPath: store.configPath })}\n`);
    } else {
      io.stdout(`Execution consent accepted and saved to ${store.configPath}\n`);
    }
    return 0;
  }
  if (action === 'revoke') {
    await store.setExecutionConsent(false);
    if (getBoolFlag(flags, 'json')) {
      io.stdout(`${JSON.stringify({ ok: true, executionConsentAccepted: false, configPath: store.configPath })}\n`);
    } else {
      io.stdout(`Execution consent revoked in ${store.configPath}\n`);
    }
    return 0;
  }
  if (action === 'status') {
    const doc = await store.load();
    if (getBoolFlag(flags, 'json')) {
      io.stdout(`${JSON.stringify({ ok: true, executionConsentAccepted: doc.executionConsentAccepted, acceptedAt: doc.executionConsentAcceptedAt, configPath: store.configPath })}\n`);
    } else {
      io.stdout(`Execution consent: ${doc.executionConsentAccepted ? 'accepted' : 'not accepted'} (${store.configPath})\n`);
    }
    return 0;
  }
  throw new BhaaratxaError({
    code: 'BW_UNKNOWN_SUBCOMMAND',
    what: `Unknown consent action "${action}". Expected accept, status, or revoke.`,
    fix: 'Run "bw consent accept" or "bw consent status".',
    recovery: { safeToRetry: true, sideEffects: 'none' },
  });
}

async function handleInit(flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  if (getBoolFlag(flags, 'git-init')) {
    await initializeGitRepository(repoDir);
  }

  return withCliRuntime(repoDir, flags, overrides, async (runtime) => {
    const starter = getBoolFlag(flags, 'starter');
    if (starter) {
      const seeded = await runtime.seedGuidedDemo();
      io.stdout(`Initialized starter sprint in ${repoDir} (${seeded.agentsCreated} agents, ${seeded.tasksCreated} tasks).\n`);
    } else {
      io.stdout(`Initialized Bhaaratxa Workforce bus in ${path.join(repoDir, '.bhaaratxa')}\n`);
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
      const sp = t.sprintId ? ` (${t.sprintId})` : '';
      lines.push(`  - [${t.column}] ${t.id} (${t.priority}) ${t.title} ${assignee}${sp}${wt}`);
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

  return withCliRuntime(repoDir, flags, overrides, async (runtime) => {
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

async function handleAnswer(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const taskId = SafeEntityIdSchema.parse(positionals[1] ?? getStringFlag(flags, 'id') ?? '');
  const answer = getStringFlag(flags, 'reply');
  if (!answer) {
    throw new BhaaratxaError({
      code: 'BW_MISSING_FLAG_VALUE',
      what: 'bw answer requires --reply "<answer>".',
      fix: `Run "bw answer ${taskId} --reply \\"your answer\\"".`,
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  return withCliRuntime(repoDir, flags, overrides, async (runtime) => {
    const board = await runtime.bus.loadBoard();
    const task = board.tasks.find((t) => t.id === taskId);
    const qId = getStringFlag(flags, 'question-id') ?? task?.humanQuestion?.id;
    if (!qId) {
      throw new BhaaratxaError({
        code: 'BW_QUESTION_NOT_FOUND',
        what: `Task "${taskId}" has no open humanQuestion.`,
        fix: 'Inspect bw status to verify task state.',
        recovery: { safeToRetry: false, sideEffects: 'none' },
      });
    }
    const updated = await runtime.resolveHumanQuestion(taskId, qId, answer);
    if (getBoolFlag(flags, 'json')) {
      io.stdout(`${JSON.stringify({ ok: true, task: updated }, null, 2)}\n`);
    } else {
      io.stdout(`Resolved question ${qId} on ${taskId}; column=${updated.column}.\n`);
    }
    return 0;
  });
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
    io.stdout(`[${ev.agentId}] state=${ev.state}${ev.detail ? ` (${scrubSecrets(ev.detail)})` : ''}\n`);
  } else if (ev.type === 'tool.started') {
    io.stdout(`[tool start] ${ev.toolName} ${scrubSecrets(ev.summary)}\n`);
  } else if (ev.type === 'tool.finished') {
    io.stdout(`[tool ${ev.ok ? 'ok' : 'err'} ${ev.durationMs}ms] ${ev.toolName} ${scrubSecrets(ev.summary)}\n`);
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
  const allowDestructive = getBoolFlag(flags, 'allow-destructive');
  const localOnly = getBoolFlag(flags, 'local-only');
  const dryRun = getBoolFlag(flags, 'dry-run');
  const timeoutSecRaw = Number(getStringFlag(flags, 'timeout') ?? '600');
  const timeoutMs = Number.isFinite(timeoutSecRaw) && timeoutSecRaw > 0 ? timeoutSecRaw * 1000 : 600_000;
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(
    repoDir,
    flags,
    overrides,
    async (runtime) => {
      const streamState = { streamingLine: false };
      const promptQueue = new SerializedPromptQueue();
      let terminalApprovalError: BhaaratxaError | null = null;

      runtime.onEvent((ev) => {
        if (!promptQueue.isPaused()) {
          printStreamedEvent(ev, io, streamState);
        }
        if (ev.type === 'permission.requested') {
          void promptQueue.enqueue(async () => {
            const isDestructive = ev.action === 'destructive_write';
            const autoGranted = approveAll && (!isDestructive || allowDestructive);
            if (autoGranted) {
              io.stderr(`[approval] auto-approved (--approve-all): ${ev.action} ${ev.preview}\n`);
              runtime.approvalGate.resolve(ev.requestId, 'approve_once');
              return;
            }
            const canPrompt = Boolean(io.isInteractive && (io.promptApproval || process.stdin.isTTY));
            if (!canPrompt) {
              terminalApprovalError = new BhaaratxaError({
                code: 'BW_APPROVAL_REQUIRED_NON_TTY',
                what: `${ev.action} approval required in non-interactive shell: ${ev.preview}`,
                fix: isDestructive
                  ? 'Re-run interactively or pass "-y --allow-destructive".'
                  : 'Re-run interactively or pass "-y" (--approve-all) to auto-approve safe commands.',
                recovery: { safeToRetry: true, sideEffects: 'partial' },
              });
              runtime.approvalGate.resolve(ev.requestId, 'reject', terminalApprovalError.message);
              return;
            }
            const allowed = io.promptApproval
              ? await io.promptApproval(ev.action, ev.preview)
              : await defaultPromptApproval(ev.action, ev.preview, io);
            runtime.approvalGate.resolve(ev.requestId, allowed ? 'approve_once' : 'reject');
          });
        }
      });

      const dispatched = await runtime.dispatchTask({
        taskId,
        ...(agentId ? { agentId } : {}),
        ...(promptOverride ? { promptOverride } : {}),
        ...(localOnly ? { localOnly: true } : {}),
        ...(dryRun ? { dryRun: true } : {}),
      });
      io.stdout(
        `Dispatched ${dispatched.taskId} to @${dispatched.agentId} (${dispatched.mode}) in ${dispatched.branchName}\n`,
      );

      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (terminalApprovalError) {
          await runtime.stopAgent(dispatched.agentId).catch(() => undefined);
          throw terminalApprovalError;
        }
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
        await new Promise((resolve) => setTimeout(resolve, 100));
      }

      await runtime.stopAgent(dispatched.agentId).catch(() => undefined);
      throw new BhaaratxaError({
        code: 'BW_TIMEOUT',
        what: `Task "${taskId}" timed out after ${Math.round(timeoutMs / 1000)}s.`,
        fix: 'Increase --timeout <seconds> or inspect .bhaaratxa/board.json.',
        recovery: { safeToRetry: true, sideEffects: 'partial' },
      });
    },
    { requireConsent: true },
  );
}

async function handleSprint(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const goal = positionals.slice(1).join(' ').trim() || getStringFlag(flags, 'prompt') || '';
  if (goal.length < 3) {
    throw new BhaaratxaError({
      code: 'BW_INVALID_SPRINT_GOAL',
      what: 'Provide a sprint goal of at least 3 characters.',
      fix: 'Run: bw sprint "Implement feature X and add unit tests"',
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }

  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const providerRaw = getStringFlag(flags, 'provider');
  const provider = providerRaw ? ProviderIdSchema.parse(providerRaw) : undefined;
  const model = getStringFlag(flags, 'model');
  const maxUsdRaw = getStringFlag(flags, 'max-usd');
  const noBudget = getBoolFlag(flags, 'no-budget');
  const maxUsd = maxUsdRaw !== undefined ? Number(maxUsdRaw) : undefined;
  const maxTokensRaw = getStringFlag(flags, 'max-tokens');
  const maxTokens = maxTokensRaw !== undefined ? Number(maxTokensRaw) : undefined;
  const maxConcRaw = getStringFlag(flags, 'max-concurrent');
  const maxConcurrentAgents = maxConcRaw !== undefined ? Number(maxConcRaw) : undefined;
  const maxTurnsRaw = getStringFlag(flags, 'max-turns');
  const maxTurns = maxTurnsRaw !== undefined ? Number(maxTurnsRaw) : undefined;
  const approveAll = getBoolFlag(flags, 'approve-all');
  const allowDestructive = getBoolFlag(flags, 'allow-destructive');
  const localOnly = getBoolFlag(flags, 'local-only');
  const dryRun = getBoolFlag(flags, 'dry-run');
  const onQuestion = (getStringFlag(flags, 'on-question') ?? 'prompt').toLowerCase();
  const timeoutSecRaw = Number(getStringFlag(flags, 'timeout') ?? '600');
  const timeoutMs = Number.isFinite(timeoutSecRaw) && timeoutSecRaw > 0 ? timeoutSecRaw * 1000 : 600_000;
  const jsonMode = getBoolFlag(flags, 'json');

  return withCliRuntime(
    repoDir,
    flags,
    overrides,
    async (runtime) => {
      const startedAt = Date.now();
      const promptQueue = new SerializedPromptQueue();
      const thoughtBufByAgent = new Map<string, string>();
      const traceLines: string[] = [];
      let totalInputTokens = 0;
      let totalOutputTokens = 0;
      let totalUsd = 0;
      let fatalError: BhaaratxaError | null = null;
      let interruptedSignal: string | null = null;
      let notifyCheck: (() => void) | null = null;
      const handledQuestions = new Set<string>();

      const flushThoughtBuffer = (agentId: string, taskLabel: string): void => {
        const chunk = thoughtBufByAgent.get(agentId);
        if (chunk && chunk.trim().length > 0 && !jsonMode && !promptQueue.isPaused()) {
          for (const line of chunk.split(/\r?\n/)) {
            if (line.trim().length > 0) {
              io.stdout(`[${taskLabel} @${agentId}] ${scrubSecrets(line)}\n`);
            }
          }
        }
        thoughtBufByAgent.set(agentId, '');
      };

      const startedSprint = await runtime.dispatchSprintGoal({
        goal,
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(maxUsd !== undefined && Number.isFinite(maxUsd) ? { maxUsd } : {}),
        ...(noBudget ? { noBudget: true } : {}),
        ...(maxTokens !== undefined && Number.isFinite(maxTokens) ? { maxTokens } : {}),
        ...(maxConcurrentAgents !== undefined && Number.isFinite(maxConcurrentAgents)
          ? { maxConcurrentAgents }
          : {}),
        ...(maxTurns !== undefined && Number.isFinite(maxTurns) ? { maxTurns } : {}),
        ...(localOnly ? { localOnly: true } : {}),
        ...(dryRun ? { dryRun: true } : {}),
      });

      const logsDir = path.join(repoDir, '.bhaaratxa', 'logs');
      await fs.promises.mkdir(logsDir, { recursive: true });
      const tracePath = path.join(logsDir, `sprint-${startedSprint.sprintId}.log`);

      if (!jsonMode) {
        io.stdout(
          `Started sprint ${startedSprint.sprintId} (root=${startedSprint.rootTaskId}, lead=@${startedSprint.leadAgentId}, branch=${buildSprintBranchName(startedSprint.sprintId)})\n`,
        );
      }

      const offEvent = runtime.onEvent((ev) => {
        traceLines.push(scrubSecrets(JSON.stringify(ev)));
        if (ev.type === 'telemetry.usage') {
          totalInputTokens += ev.inputTokens;
          totalOutputTokens += ev.outputTokens;
          totalUsd += ev.estimatedUsd;
        }
        if (ev.type === 'agent.thought') {
          const cur = (thoughtBufByAgent.get(ev.agentId) ?? '') + ev.text;
          thoughtBufByAgent.set(ev.agentId, cur);
          if (!ev.streaming || cur.includes('\n')) {
            flushThoughtBuffer(ev.agentId, startedSprint.sprintId);
          }
        } else if (!jsonMode && !promptQueue.isPaused()) {
          if (ev.type === 'agent.lifecycle') {
            io.stdout(`[${ev.agentId}] ${ev.state}${ev.detail ? `: ${scrubSecrets(ev.detail)}` : ''}\n`);
          } else if (ev.type === 'tool.finished') {
            io.stdout(`[tool ${ev.ok ? 'ok' : 'err'}] ${ev.toolName} (${ev.durationMs}ms)\n`);
          }
        }

        if (ev.type === 'permission.requested') {
          void promptQueue.enqueue(async () => {
            const isDestructive = ev.action === 'destructive_write';
            if (approveAll && (!isDestructive || allowDestructive)) {
              runtime.approvalGate.resolve(ev.requestId, 'approve_once');
              return;
            }
            const canPrompt = Boolean(io.isInteractive && (io.promptApproval || process.stdin.isTTY));
            if (!canPrompt) {
              fatalError = new BhaaratxaError({
                code: 'BW_APPROVAL_REQUIRED_NON_TTY',
                what: `${ev.action} approval required in non-interactive shell: ${ev.preview}`,
                fix: isDestructive
                  ? 'Re-run interactively or pass "-y --allow-destructive".'
                  : 'Re-run interactively or pass "-y" (--approve-all).',
                tracePath,
                recovery: { safeToRetry: true, sideEffects: 'partial' },
              });
              runtime.approvalGate.resolve(ev.requestId, 'reject', fatalError.message);
              notifyCheck?.();
              return;
            }
            const approved = io.promptApproval
              ? await io.promptApproval(ev.action, ev.preview)
              : await defaultPromptApproval(ev.action, ev.preview, io);
            runtime.approvalGate.resolve(ev.requestId, approved ? 'approve_once' : 'reject');
          });
        }
        notifyCheck?.();
      });

      const offBoard = runtime.onBoardChanged(() => {
        notifyCheck?.();
      });

      const onSignal = (sig: string): void => {
        interruptedSignal = sig;
        notifyCheck?.();
      };
      process.once('SIGINT', () => onSignal('SIGINT'));
      process.once('SIGTERM', () => onSignal('SIGTERM'));

      try {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline && !interruptedSignal && !fatalError) {
          const board = await runtime.bus.loadBoard();
          const sprintTasks = board.tasks.filter((t) => t.sprintId === startedSprint.sprintId);

          // Handle unresolved human questions sequentially via SerializedPromptQueue
          for (const t of sprintTasks) {
            if (t.humanQuestion && !t.humanQuestion.resolvedAt && !handledQuestions.has(t.humanQuestion.id)) {
              handledQuestions.add(t.humanQuestion.id);
              const q = t.humanQuestion;
              const canPrompt =
                onQuestion !== 'fail' && Boolean(io.isInteractive && (io.promptLine || process.stdin.isTTY));
              if (!canPrompt) {
                fatalError = new BhaaratxaError({
                  code: 'BW_HUMAN_INPUT_REQUIRED',
                  what: `Task "${t.id}" blocked awaiting human input (${q.id}): ${q.prompt}`,
                  fix: `Answer via "bw answer ${t.id} --reply \\"...\\" --question-id ${q.id}" or run interactively.`,
                  tracePath,
                  recovery: { safeToRetry: true, sideEffects: 'partial' },
                });
                break;
              }
              await promptQueue.enqueue(async () => {
                const reply = await readInteractiveLine(
                  `[question ${t.id}/${q.id}] ${q.prompt}${q.choices ? ` [${q.choices.join(' | ')}]` : ''}: `,
                  io,
                );
                if (reply && reply.trim().length > 0) {
                  await runtime.resolveHumanQuestion(t.id, q.id, reply.trim());
                } else {
                  fatalError = new BhaaratxaError({
                    code: 'BW_HUMAN_INPUT_REQUIRED',
                    what: `Empty answer for task "${t.id}" question "${q.id}".`,
                    fix: `Run "bw answer ${t.id} --reply \\"...\\"" cleanly.`,
                    tracePath,
                    recovery: { safeToRetry: true, sideEffects: 'partial' },
                  });
                }
              });
            }
          }
          if (fatalError) break;

          const activeInSprint = sprintTasks.some((t) => runtime.getRunningTaskIds().includes(t.id));
          const anyWaitingWork = sprintTasks.some((t) => t.column === 'todo' || t.column === 'in_progress');
          if (sprintTasks.length > 0 && !activeInSprint && !anyWaitingWork) {
            break;
          }

          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 150);
            notifyCheck = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }

        if (interruptedSignal || fatalError || Date.now() >= deadline) {
          await runtime.cancelSprint(
            startedSprint.sprintId,
            interruptedSignal
              ? `Aborted by ${interruptedSignal}`
              : fatalError
                ? fatalError.code
                : 'Sprint timeout reached',
          );
        }

        for (const agentId of thoughtBufByAgent.keys()) {
          flushThoughtBuffer(agentId, startedSprint.sprintId);
        }

        await fs.promises.writeFile(tracePath, `${traceLines.join('\n')}\n`, 'utf8').catch(() => undefined);

        const finalBoard = await runtime.bus.loadBoard();
        const sprintTasks = finalBoard.tasks.filter((t) => t.sprintId === startedSprint.sprintId);
        const allSettledInReviewOrDone =
          sprintTasks.length > 0 &&
          sprintTasks.every((t) => t.column === 'review' || t.column === 'done');
        const sprintBranch = buildSprintBranchName(startedSprint.sprintId);
        const sprintDiff = await runtime.getSprintDiff(startedSprint.sprintId).catch(() => null);

        const scorecard = {
          sprintId: startedSprint.sprintId,
          branchName: sprintBranch,
          dryRun,
          localOnly,
          elapsedMs: Date.now() - startedAt,
          totalInputTokens,
          totalOutputTokens,
          estimatedUsd: Number(totalUsd.toFixed(6)),
          status: fatalError
            ? 'error'
            : interruptedSignal
              ? 'interrupted'
              : allSettledInReviewOrDone
                ? 'awaiting_operator_merge'
                : 'incomplete',
          tracePath,
          tasks: sprintTasks.map((t) => ({
            id: t.id,
            title: t.title,
            column: t.column,
            assigneeId: t.assigneeId,
            branch: t.worktreeBranch ?? null,
          })),
          diffSummary: sprintDiff?.statusShort ?? '',
          nextCommands: [
            `bw diff ${startedSprint.sprintId}`,
            `bw merge ${startedSprint.sprintId}`,
            `bw discard ${startedSprint.sprintId}`,
          ],
          ...(fatalError ? { error: fatalError.envelope } : {}),
        };

        if (jsonMode) {
          io.stdout(`${JSON.stringify(scorecard, null, 2)}\n`);
        } else {
          io.stdout('\n=== Sprint Scorecard ===\n');
          io.stdout(
            `Sprint:   ${scorecard.sprintId} (${scorecard.status})\nBranch:   ${sprintBranch}\nTokens:   in=${totalInputTokens} out=${totalOutputTokens} | est=$${totalUsd.toFixed(4)} | time=${scorecard.elapsedMs}ms\nTrace:    ${tracePath}\n`,
          );
          for (const st of scorecard.tasks) {
            io.stdout(`  - [${st.column}] ${st.id} (@${st.assigneeId ?? 'unassigned'}) ${st.title}\n`);
          }
          io.stdout(`\nNext (operator merge owns done):\n  bw diff ${startedSprint.sprintId}\n  bw merge ${startedSprint.sprintId}\n  bw discard ${startedSprint.sprintId}\n`);
        }

        if (fatalError) {
          io.stderr(`${formatCliErrorText(fatalError.envelope)}\n`);
          return 1;
        }
        return allSettledInReviewOrDone && !interruptedSignal ? 0 : 1;
      } finally {
        offEvent();
        offBoard();
        process.removeAllListeners('SIGINT');
        process.removeAllListeners('SIGTERM');
      }
    },
    { requireConsent: true },
  );
}

async function handleChat(
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  if (!io.isInteractive || (!process.stdin.isTTY && !io.promptLine)) {
    throw new BhaaratxaError({
      code: 'BW_TTY_REQUIRED',
      what: 'bw chat requires an interactive terminal (TTY).',
      fix: 'Use "bw sprint \\"<goal>\\" -y" or "bw ask \\"<prompt>\\"" in non-interactive shells.',
      recovery: { safeToRetry: false, sideEffects: 'none' },
    });
  }

  const env = overrides.env ?? process.env;
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const gitProbe = await probeGitWorkspace(repoDir);
  if (!gitProbe.isGitRepo || !gitProbe.hasHeadCommit || !gitProbe.defaultBranch || gitProbe.defaultBranch === 'HEAD') {
    throw new BhaaratxaError({
      code: !gitProbe.isGitRepo ? 'BW_NOT_GIT_REPO' : 'BW_GIT_DETACHED_OR_UNBORN',
      what: !gitProbe.isGitRepo
        ? 'bw chat requires an initialized Git repository.'
        : 'bw chat requires a named checked-out branch with at least one baseline commit (detached or unborn HEAD is unsupported).',
      fix: !gitProbe.isGitRepo
        ? 'Run "bw init --git-init" before launching bw chat.'
        : 'Check out a branch (e.g. git checkout -b main) or create an initial commit before launching bw chat.',
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }

  const localOnly = getBoolFlag(flags, 'local-only');
  const dryRun = getBoolFlag(flags, 'dry-run');
  let currentProvider = ProviderIdSchema.parse(
    getStringFlag(flags, 'provider') ?? (localOnly ? 'ollama' : defaultProviderFromEnv(env)),
  );
  assertAllowedProviderEgress({ providerId: currentProvider, localOnly, env });
  let currentModel = getStringFlag(flags, 'model') ?? DEFAULT_MODEL_BY_PROVIDER[currentProvider];

  return withCliRuntime(
    repoDir,
    flags,
    overrides,
    async (runtime) => {
      const chatAgentId = 'cli-chat';
      const chatTaskId = `chat-${crypto.randomUUID().slice(0, 6)}`;
      const baseBranch = gitProbe.defaultBranch && gitProbe.defaultBranch !== 'HEAD' ? gitProbe.defaultBranch : 'HEAD';
      const wt = await runtime.worktrees.ensureWorktree(chatAgentId, chatTaskId, baseBranch);

      let history: ProviderMessage[] = [];
      const systemPrompt = [
        'You are Bhaaratxa Workforce interactive terminal engineer working inside an isolated Git worktree.',
        `Worktree path: ${wt.worktreePath} (branch ${wt.branchName}).`,
        'Use read_file, write_file, edit_file, search_code, git_status, git_diff, and single run_shell checks responsibly.',
      ].join('\n');

      io.stdout(
        `Interactive bw chat session ready in ${wt.branchName} (${currentProvider}/${currentModel}). Type /help for commands.\n`,
      );

      while (true) {
        const rawLine = await readInteractiveLine('\nbw> ', io);
        if (rawLine === null) {
          break;
        }
        const trimmed = rawLine.trim();
        if (trimmed.length === 0) {
          continue;
        }

        if (trimmed.startsWith('/')) {
          const [cmd, arg] = trimmed.split(/\s+/, 2);
          if (cmd === '/help') {
            io.stdout(`${COMMAND_HELP_TEXT.chat}\n`);
            continue;
          }
          if (cmd === '/status') {
            const diff = await runtime.worktrees.readWorktreeDiff(chatAgentId, chatTaskId);
            io.stdout(
              `Provider: ${currentProvider}/${currentModel}\nBranch:   ${diff.branchName}\nPath:     ${diff.worktreePath}\nStatus:\n${diff.statusShort || '(clean)'}\n`,
            );
            continue;
          }
          if (cmd === '/diff') {
            const diff = await runtime.worktrees.readWorktreeDiff(chatAgentId, chatTaskId);
            io.stdout(`${diff.statusShort ? `${diff.statusShort}\n` : ''}${diff.diffText || '(no diff)'}\n`);
            continue;
          }
          if (cmd === '/model' && arg) {
            const slash = arg.indexOf('/');
            if (slash !== -1) {
              currentProvider = ProviderIdSchema.parse(arg.slice(0, slash));
              currentModel = arg.slice(slash + 1);
            } else {
              currentModel = arg;
            }
            io.stdout(`Switched model to ${currentProvider}/${currentModel}\n`);
            continue;
          }
          if (cmd === '/merge') {
            const merged = await runtime.worktrees.mergeWorktreeToBase(chatAgentId, chatTaskId, arg || undefined);
            if (merged.merged) {
              io.stdout(`Merged ${merged.branchName} into ${merged.targetBranch} cleanly.\n`);
              return 0;
            }
            io.stderr(`Merge did not complete (${merged.conflict ? 'conflict' : merged.reason ?? 'error'}). Worktree kept intact at ${wt.worktreePath}.\n`);
            continue;
          }
          if (cmd === '/discard') {
            await runtime.worktrees.discardWorktree(chatAgentId, chatTaskId);
            io.stdout(`Discarded chat branch ${wt.branchName}.\n`);
            return 0;
          }
          if (cmd === '/exit' || cmd === '/quit') {
            const diff = await runtime.worktrees.readWorktreeDiff(chatAgentId, chatTaskId);
            if (diff.exists && diff.statusShort) {
              io.stdout(`Note: uncommitted/unmerged changes retained in ${diff.branchName} (${diff.worktreePath}). Run bw merge or bw discard if needed.\n`);
            }
            return 0;
          }
          io.stderr(`Unknown slash command "${cmd}". Type /help.\n`);
          continue;
        }

        const off = runtime.onEvent((ev) => {
          if (ev.type === 'agent.thought' && ev.agentId === chatAgentId && ev.streaming) {
            io.stdout(ev.text);
          } else if (ev.type === 'permission.requested' && ev.agentId === chatAgentId) {
            void (async () => {
              const isDestructive = ev.action === 'destructive_write';
              if (getBoolFlag(flags, 'approve-all') && (!isDestructive || getBoolFlag(flags, 'allow-destructive'))) {
                runtime.approvalGate.resolve(ev.requestId, 'approve_once');
                return;
              }
              const ok = io.promptApproval
                ? await io.promptApproval(ev.action, ev.preview)
                : await defaultPromptApproval(ev.action, ev.preview, io);
              runtime.approvalGate.resolve(ev.requestId, ok ? 'approve_once' : 'reject');
            })();
          }
        });

        try {
          const run = await runtime.nativeRunner.runTask(currentProvider, {
            agentId: chatAgentId,
            taskId: chatTaskId,
            worktreeRoot: wt.worktreePath,
            model: currentModel,
            systemPrompt,
            initialPrompt: trimmed,
            priorMessages: history,
            localOnly,
            dryRun,
          });
          if (run.messages) {
            history = run.messages;
          }
          io.stdout('\n');
        } finally {
          off();
        }
      }
      return 0;
    },
    { requireConsent: true },
  );
}

async function resolveSprintOrTaskTarget(runtime: UnifiedAgentRuntime, targetId: string): Promise<'sprint' | 'task'> {
  const parsedBranch = parseWorktreeBranch(`bw/sprint/${targetId}`);
  const board = await runtime.bus.loadBoard();
  const matchesTask = board.tasks.some((t) => t.id === targetId);
  if (!matchesTask && (board.tasks.some((t) => t.sprintId === targetId) || (parsedBranch?.kind === 'sprint' && targetId.startsWith('sp_')))) {
    return 'sprint';
  }
  const wtMgr = new WorktreeManager(runtime.bus.projectRoot);
  void wtMgr;
  return matchesTask ? 'task' : 'sprint';
}

async function handleDiff(positionals: string[], flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const rawId = positionals[1] ?? getStringFlag(flags, 'id') ?? '';
  const targetId = SafeEntityIdSchema.parse(rawId.replace(/^bw\/sprint\//, ''));
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(repoDir, flags, overrides, async (runtime) => {
    const kind = await resolveSprintOrTaskTarget(runtime, targetId);
    const diff = kind === 'sprint'
      ? await runtime.getSprintDiff(targetId)
      : await runtime.getWorktreeDiff(targetId);

    if (getBoolFlag(flags, 'json')) {
      io.stdout(`${JSON.stringify(diff, null, 2)}\n`);
      return 0;
    }
    if (!diff.exists) {
      io.stdout(`No active worktree found for ${targetId} (${diff.branchName}).\n`);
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
  const rawId = positionals[1] ?? getStringFlag(flags, 'id') ?? '';
  const targetId = SafeEntityIdSchema.parse(rawId.replace(/^bw\/sprint\//, ''));
  const target = getStringFlag(flags, 'target');
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(repoDir, flags, overrides, async (runtime) => {
    const kind = await resolveSprintOrTaskTarget(runtime, targetId);
    const res = kind === 'sprint'
      ? await runtime.mergeSprint(targetId, target)
      : await runtime.mergeWorktree(targetId, target);

    if (getBoolFlag(flags, 'json')) {
      io.stdout(`${JSON.stringify(res, null, 2)}\n`);
      return res.merged ? 0 : 1;
    }
    const summary = res.merged
      ? `Merged ${res.branchName} into ${res.targetBranch}${res.removed ? ' (worktree removed)' : ''}.`
      : `Merge failed for ${res.branchName} -> ${res.targetBranch}: ${res.conflict ? 'merge conflict' : res.reason ?? 'unknown reason'}.`;
    io.stdout(`${summary}\n`);
    return res.merged ? 0 : 1;
  });
}

async function handleDiscard(positionals: string[], flags: Record<string, string | boolean>, io: CliIo, overrides: CliRuntimeOverrides): Promise<number> {
  const rawId = positionals[1] ?? getStringFlag(flags, 'id') ?? '';
  const targetId = SafeEntityIdSchema.parse(rawId.replace(/^bw\/sprint\//, ''));
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());

  return withCliRuntime(repoDir, flags, overrides, async (runtime) => {
    const kind = await resolveSprintOrTaskTarget(runtime, targetId);
    const res = kind === 'sprint'
      ? await runtime.discardSprint(targetId)
      : await runtime.discardWorktree(targetId);

    const summary = res.removed
      ? `Discarded worktree ${res.branchName} cleanly.`
      : `Worktree ${res.branchName} retain status=${res.worktreeRetained}${res.reason ? ` (${res.reason})` : ''}.`;
    io.stdout(`${summary}\n`);
    return res.removed ? 0 : 1;
  });
}

async function handleAudit(
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const taskFilterRaw = getStringFlag(flags, 'task');
  const taskFilter = taskFilterRaw ? SafeEntityIdSchema.parse(taskFilterRaw) : undefined;
  const jsonMode = getBoolFlag(flags, 'json');

  const verification = await verifyExecAuditChain(repoDir);
  const filteredEntries = taskFilter
    ? verification.entries.filter((entry) => entry.taskId === taskFilter)
    : verification.entries;

  const payload = {
    valid: verification.valid,
    auditPath: verification.auditPath,
    ...(verification.brokenAtSeq !== undefined ? { brokenAtSeq: verification.brokenAtSeq } : {}),
    ...(verification.reason ? { reason: verification.reason } : {}),
    count: filteredEntries.length,
    entries: filteredEntries,
  };

  if (jsonMode) {
    io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    io.stdout(
      `Audit Ledger: ${verification.auditPath}\nIntegrity:    ${verification.valid ? 'VALID' : `INVALID (seq=${verification.brokenAtSeq ?? 'unknown'}: ${verification.reason ?? 'chain error'})`}\nEntries:      ${filteredEntries.length}\n`,
    );
    for (const entry of filteredEntries) {
      io.stdout(
        `  #${entry.seq} [${entry.ts}] @${entry.agentId} task=${entry.taskId ?? '-'} exit=${entry.exitCode} ${entry.durationMs}ms :: ${entry.command}\n`,
      );
    }
  }

  return verification.valid ? 0 : 1;
}

function resolveContainedReplayCwd(repoDir: string, recordedCwd: string): string {
  try {
    const realRoot = fs.realpathSync(repoDir);
    if (fs.existsSync(recordedCwd)) {
      const realRecorded = fs.realpathSync(recordedCwd);
      const rel = path.relative(realRoot, realRecorded);
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return realRecorded;
      }
    }
  } catch {
    // Fallback cleanly to workspace root when original worktree directory was discarded.
  }
  return repoDir;
}

async function handleReplay(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const rawTarget = (positionals[1] ?? getStringFlag(flags, 'id') ?? getStringFlag(flags, 'task') ?? '').trim();
  if (!rawTarget) {
    throw new BhaaratxaError({
      code: 'BW_REPLAY_TARGET_REQUIRED',
      what: 'Missing target <seq|taskId> for bw replay.',
      fix: 'Run "bw audit" to list entries, then run "bw replay <seq|taskId>".',
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }

  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const dryRun = getBoolFlag(flags, 'dry-run');
  const approveAll = getBoolFlag(flags, 'approve-all');
  const force = getBoolFlag(flags, 'force');
  const jsonMode = getBoolFlag(flags, 'json');

  const verified = await assertVerifiedExecAuditEntries(repoDir, force);
  const seqTarget = /^\d+$/.test(rawTarget) ? Number(rawTarget) : null;
  const targets =
    seqTarget !== null
      ? verified.entries.filter((e) => e.seq === seqTarget)
      : (() => {
          const safeTaskId = SafeEntityIdSchema.parse(rawTarget);
          return verified.entries.filter((e) => e.taskId === safeTaskId);
        })();

  if (targets.length === 0) {
    throw new BhaaratxaError({
      code: 'BW_AUDIT_ENTRY_NOT_FOUND',
      what: `No audited command entry matched "${rawTarget}".`,
      fix: 'Run "bw audit" to inspect recorded entries cleanly.',
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
  }

  if (dryRun) {
    const plan = targets.map((entry) => ({
      seq: entry.seq,
      taskId: entry.taskId,
      command: entry.command,
      cwd: resolveContainedReplayCwd(repoDir, entry.cwd),
      executed: false,
      dryRun: true,
    }));
    if (jsonMode) {
      io.stdout(`${JSON.stringify({ dryRun: true, entries: plan }, null, 2)}\n`);
    } else {
      for (const item of plan) {
        io.stdout(`[dry-run] replay #${item.seq}: ${item.command} (cwd=${item.cwd})\n`);
      }
    }
    return 0;
  }

  const results: Array<{ seq: number; command: string; exitCode: number; timedOut: boolean }> = [];
  for (const entry of targets) {
    const argv = tokenizeCommandArgv(entry.command);
    if (!argv || argv.length === 0) {
      throw new BhaaratxaError({
        code: 'BW_SHELL_OPERATORS_BLOCKED',
        what: `Audited command #${entry.seq} contains disallowed shell operators and cannot be replayed safely.`,
        fix: 'Inspect .bhaaratxa/audit/exec.jsonl and execute clean argv commands manually.',
        recovery: { safeToRetry: false, sideEffects: 'none' },
      });
    }

    const replayCwd = resolveContainedReplayCwd(repoDir, entry.cwd);
    if (!approveAll) {
      const canPrompt = Boolean(io.isInteractive && (io.promptApproval || process.stdin.isTTY));
      if (!canPrompt) {
        throw new BhaaratxaError({
          code: 'BW_APPROVAL_REQUIRED_NON_TTY',
          what: `Replay approval required in non-interactive shell for #${entry.seq}: ${entry.command}`,
          fix: 'Re-run interactively or pass "-y" (--approve-all) to confirm replay execution.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
      const allowed = io.promptApproval
        ? await io.promptApproval('run_shell', `[replay #${entry.seq}] ${entry.command}`)
        : await defaultPromptApproval('run_shell', `[replay #${entry.seq}] ${entry.command}`, io);
      if (!allowed) {
        throw new BhaaratxaError({
          code: 'BW_REPLAY_REJECTED',
          what: `Operator rejected replay of command #${entry.seq}.`,
          fix: 'Approve interactively or run cleanly with explicit target seq.',
          recovery: { safeToRetry: true, sideEffects: 'none' },
        });
      }
    }

    await prepareExecAuditWrite(repoDir);
    const startedAt = Date.now();
    const res = await execContainedShell(replayCwd, entry.command, 60_000);
    await appendExecAuditEntry(repoDir, {
      agentId: 'operator-replay',
      taskId: entry.taskId,
      sprintId: entry.sprintId,
      command: entry.command,
      argv,
      cwd: replayCwd,
      exitCode: res.exitCode,
      durationMs: Date.now() - startedAt,
      timedOut: res.timedOut,
    });

    results.push({ seq: entry.seq, command: entry.command, exitCode: res.exitCode, timedOut: res.timedOut });
    if (!jsonMode) {
      io.stdout(`[replay #${entry.seq}] exit=${res.exitCode} :: ${entry.command}\n`);
      if (res.stdout.trim()) io.stdout(`${scrubSecrets(res.stdout.trimEnd())}\n`);
      if (res.stderr.trim()) io.stderr(`${scrubSecrets(res.stderr.trimEnd())}\n`);
    }
  }

  if (jsonMode) {
    io.stdout(`${JSON.stringify({ dryRun: false, results }, null, 2)}\n`);
  }
  return results.every((r) => r.exitCode === 0 && !r.timedOut) ? 0 : 1;
}

async function handleUndo(
  positionals: string[],
  flags: Record<string, string | boolean>,
  io: CliIo,
  overrides: CliRuntimeOverrides,
): Promise<number> {
  const rawId = positionals[1] ?? getStringFlag(flags, 'id') ?? '';
  const targetId = SafeEntityIdSchema.parse(rawId.replace(/^bw\/sprint\//, ''));
  const repoDir = resolveRepoDir(flags, overrides.cwd ?? process.cwd());
  const jsonMode = getBoolFlag(flags, 'json');

  return withCliRuntime(repoDir, flags, overrides, async (runtime) => {
    const board = await runtime.bus.loadBoard();
    const kind = await resolveSprintOrTaskTarget(runtime, targetId);

    if (kind === 'sprint') {
      const sprintTasks = board.tasks.filter((t) => t.sprintId === targetId);
      const sprintBranch = buildSprintBranchName(targetId);
      const branchState = await runtime.worktrees.inspectBranchMergeState(sprintBranch);

      if (sprintTasks.length === 0 && !branchState.exists) {
        throw new BhaaratxaError({
          code: 'BW_UNDO_TARGET_NOT_FOUND',
          what: `No sprint tasks or branch found for "${targetId}".`,
          fix: 'Verify the sprintId with "bw status" before running "bw undo".',
          recovery: { safeToRetry: false, sideEffects: 'none' },
        });
      }

      const alreadyMerged =
        (sprintTasks.length > 0 && sprintTasks.every((t) => t.column === 'done') && !branchState.exists) ||
        branchState.mergedIntoTarget;
      if (alreadyMerged) {
        throw new BhaaratxaError({
          code: 'BW_UNDO_MERGED_COMMIT_PROTECTED',
          what: `Sprint "${targetId}" is already merged into ${branchState.targetBranch}; bw undo refuses to rewrite merged base branch history.`,
          fix: `Inspect "git log -n 5 ${branchState.targetBranch}" and run "git revert <merge-sha>" explicitly if you intend to revert a merged sprint.`,
          recovery: { safeToRetry: false, sideEffects: 'none' },
        });
      }

      const discarded = await runtime.discardSprint(targetId);
      const payload = { ok: discarded.removed || discarded.worktreeRetained === false, kind: 'sprint', targetId, ...discarded };
      if (jsonMode) {
        io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
      } else {
        io.stdout(`Undid unmerged sprint ${targetId} (${discarded.branchName}).\n`);
      }
      return 0;
    }

    const task = board.tasks.find((t) => t.id === targetId);
    if (!task) {
      throw new BhaaratxaError({
        code: 'BW_UNDO_TARGET_NOT_FOUND',
        what: `Task "${targetId}" was not found on .bhaaratxa/board.json.`,
        fix: 'Verify the taskId with "bw status" before running "bw undo".',
        recovery: { safeToRetry: false, sideEffects: 'none' },
      });
    }

    const branchState = task.worktreeBranch
      ? await runtime.worktrees.inspectBranchMergeState(task.worktreeBranch)
      : { exists: false, mergedIntoTarget: false, targetBranch: 'HEAD' };
    if (task.column === 'done' && (!branchState.exists || branchState.mergedIntoTarget)) {
      throw new BhaaratxaError({
        code: 'BW_UNDO_MERGED_COMMIT_PROTECTED',
        what: `Task "${targetId}" is already merged cleanly into ${branchState.targetBranch}; bw undo will not alter base branch history.`,
        fix: `Run "git revert <commit-sha>" explicitly on ${branchState.targetBranch} to revert merged commits.`,
        recovery: { safeToRetry: false, sideEffects: 'none' },
      });
    }

    const res = await runtime.discardWorktree(targetId);
    const payload = { ok: res.removed || res.worktreeRetained === false, kind: 'task', targetId, ...res };
    if (jsonMode) {
      io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      io.stdout(`Undid unmerged task worktree for ${targetId} (${res.branchName}).\n`);
    }
    return 0;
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

  const localOnly = getBoolFlag(flags, 'local-only');
  const providerId = ProviderIdSchema.parse(
    getStringFlag(flags, 'provider') ?? (localOnly ? 'ollama' : defaultProviderFromEnv(env)),
  );
  assertAllowedProviderEgress({ providerId, localOnly, env });
  const model = getStringFlag(flags, 'model') ?? DEFAULT_MODEL_BY_PROVIDER[providerId];
  const adapters = overrides.adapters ?? buildDefaultAdapters();
  const adapter = adapters.get(providerId);
  if (!adapter) {
    throw new Error(`No provider adapter registered for "${providerId}".`);
  }

  const apiKey = resolveProviderApiKeyFromEnv(providerId, env);
  if (providerId !== 'ollama' && !apiKey) {
    const expectedVars = PROVIDER_ENV_KEY_NAMES[providerId].join(' or ');
    throw new BhaaratxaError({
      code: 'BW_MISSING_API_KEY',
      what: `Missing API key for provider "${providerId}". Set ${expectedVars} in your environment.`,
      fix: `Export ${expectedVars} before running "bw ask --provider ${providerId}".`,
      recovery: { safeToRetry: true, sideEffects: 'none' },
    });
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

  const outbound = sanitizeOutboundTurn({
    systemPrompt,
    messages: [{ role: 'user', content: promptText }],
  });
  if (outbound.redactionsApplied > 0) {
    io.stderr(`[security] scrubbed potential secret pattern(s) before outbound transmission\n`);
  }

  const controller = new AbortController();
  for await (const chunk of adapter.streamTurn(
    {
      model,
      systemPrompt: outbound.systemPrompt,
      messages: outbound.messages,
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
  let wantsJson = argv.includes('--json') || argv.includes('-j');
  try {
    const { positionals, flags } = parseCliArgs(argv);
    wantsJson = getBoolFlag(flags, 'json');

    if (getBoolFlag(flags, 'version')) {
      io.stdout(`bhaaratxa-workforce v${overrides.version ?? '0.3.2'}\n`);
      return 0;
    }

    const command = positionals[0] ?? 'help';
    if (getBoolFlag(flags, 'help') || command === 'help') {
      io.stdout(formatCliHelp(overrides.version, command === 'help' ? positionals[1] : command));
      return 0;
    }

    switch (command) {
      case 'init':
        return await handleInit(flags, io, overrides);
      case 'status':
        return await handleStatus(flags, io, overrides);
      case 'consent':
        return await handleConsent(positionals, flags, io, overrides);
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
      case 'sprint':
        return await handleSprint(positionals, flags, io, overrides);
      case 'chat':
        return await handleChat(flags, io, overrides);
      case 'answer':
        return await handleAnswer(positionals, flags, io, overrides);
      case 'run':
        return await handleRun(positionals, flags, io, overrides);
      case 'diff':
        return await handleDiff(positionals, flags, io, overrides);
      case 'merge':
        return await handleMerge(positionals, flags, io, overrides);
      case 'discard':
        return await handleDiscard(positionals, flags, io, overrides);
      case 'undo':
        return await handleUndo(positionals, flags, io, overrides);
      case 'audit':
        return await handleAudit(flags, io, overrides);
      case 'replay':
        return await handleReplay(positionals, flags, io, overrides);
      case 'ask':
        return await handleAsk(positionals, flags, io, overrides);
      default:
        throw new Error(`Unknown command "${command}". Run "bw help" to view available commands.`);
    }
  } catch (err) {
    const envelope = toCliErrorEnvelope(err, 'BW_CLI_FAILED');
    if (wantsJson) {
      io.stderr(`${JSON.stringify(envelope, null, 2)}\n`);
    } else {
      io.stderr(`Error: ${formatCliErrorText(envelope)}\n`);
    }
    return 1;
  }
}
