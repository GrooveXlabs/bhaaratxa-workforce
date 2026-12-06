// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProviderId } from '@shared/busTypes';
import type { ProviderAdapter, ProviderTurnRequest } from '../src/main/runtime/native/providers/types';
import { parseCliArgs, runWorkforceCli } from '../src/cli/workforceCli';

function initGitRepo(prefix = 'bw-cli-test-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# CLI Test Repo\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

function captureIo(
  opts: {
    isInteractive?: boolean;
    promptApproval?: (a: string, p: string) => Promise<boolean>;
    lines?: string[];
  } = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const queue = [...(opts.lines ?? [])];
  return {
    io: {
      stdout: (chunk: string) => out.push(chunk),
      stderr: (chunk: string) => err.push(chunk),
      isInteractive: opts.isInteractive ?? false,
      promptApproval: opts.promptApproval,
      promptLine: opts.lines ? async () => queue.shift() ?? null : undefined,
    },
    get stdoutText() {
      return out.join('');
    },
    get stderrText() {
      return err.join('');
    },
  };
}

describe('Bhaaratxa Workforce Standalone CLI', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('parses CLI flags cleanly and renders help, version, and role templates', async () => {
    const parsed = parseCliArgs(['hire', '--id=kabir', '-p', 'airouter', '-y', '--title', 'Fix Auth']);
    expect(parsed.positionals).toEqual(['hire']);
    expect(parsed.flags).toEqual({
      id: 'kabir',
      provider: 'airouter',
      'approve-all': true,
      title: 'Fix Auth',
    });

    const helpCap = captureIo();
    expect(await runWorkforceCli(['help'], helpCap.io, { version: '0.2.2' })).toBe(0);
    expect(helpCap.stdoutText).toContain('Bhaaratxa Workforce CLI v0.2.2');
    expect(helpCap.stdoutText).toContain('airouter');

    const rolesCap = captureIo();
    expect(await runWorkforceCli(['roles', '--json'], rolesCap.io)).toBe(0);
    const roles = JSON.parse(rolesCap.stdoutText) as Array<{ roleId: string }>;
    expect(roles.some((r) => r.roleId === 'backend-systems-engineer')).toBe(true);
  });

  it('rejects filesystem root paths, invalid task IDs, and unknown commands fail-closed', async () => {
    const rootCap = captureIo();
    const fsRoot = path.parse(process.cwd()).root;
    expect(await runWorkforceCli(['status', '--repo', fsRoot], rootCap.io)).toBe(1);
    expect(rootCap.stderrText).toMatch(/filesystem root/i);

    const repoDir = initGitRepo();
    tempDirs.push(repoDir);

    const badTaskCap = captureIo();
    expect(
      await runWorkforceCli(['task', 'add', '--repo', repoDir, '--id', '../escape', '--title', 'Invalid'], badTaskCap.io),
    ).toBe(1);
    expect(badTaskCap.stderrText).toContain('Error:');

    const badCmdCap = captureIo();
    expect(await runWorkforceCli(['unknown-verb'], badCmdCap.io)).toBe(1);
    expect(badCmdCap.stderrText).toContain('Unknown command');
  });

  it('keeps read-only status non-mutating and masks environment keys safely', async () => {
    const repoDir = initGitRepo();
    tempDirs.push(repoDir);
    const secretVal = 'sk-air-secret-should-never-appear-in-stdout';

    const statusCap = captureIo();
    expect(
      await runWorkforceCli(['status', '--repo', repoDir, '--json'], statusCap.io, {
        env: { AIROUTER_API_KEY: secretVal },
      }),
    ).toBe(0);

    expect(fs.existsSync(path.join(repoDir, '.bhaaratxa'))).toBe(false);
    expect(statusCap.stdoutText).not.toContain(secretVal);
    const parsed = JSON.parse(statusCap.stdoutText) as {
      envProviders: Array<{ provider: string; configured: boolean }>;
      git: { isGitRepo: boolean };
    };
    expect(parsed.git.isGitRepo).toBe(true);
    expect(parsed.envProviders.find((p) => p.provider === 'airouter')?.configured).toBe(true);
  });

  it('runs full CLI workflow (init -> hire -> task add -> run -> diff -> merge) and streams ask via airouter adapter', async () => {
    const repoDir = initGitRepo();
    tempDirs.push(repoDir);
    const mockSecret = 'sk-air-mock-secret-9999';
    const seenAuthKeys: Array<string | null> = [];
    let turn = 0;

    const fakeAirouterAdapter: ProviderAdapter = {
      id: 'airouter',
      async *streamTurn(req: ProviderTurnRequest, apiKey: string | null) {
        seenAuthKeys.push(apiKey);
        if (req.tools.length === 0) {
          yield { textDelta: 'AiRouter CLI fast answer ready.' };
          return;
        }
        turn += 1;
        if (turn === 1) {
          yield {
            textDelta: 'Creating module file...',
            toolCalls: [
              {
                id: 'cli_tc_1',
                name: 'write_file',
                argumentsJson: JSON.stringify({ path: 'cli_output.txt', content: 'cli verified\n' }),
              },
            ],
            usage: { inputTokens: 42, outputTokens: 18 },
            finishReason: 'tool_calls',
          };
          return;
        }
        yield {
          textDelta: 'Completed cli_output.txt cleanly.',
          usage: { inputTokens: 30, outputTokens: 10 },
          finishReason: 'stop',
        };
      },
    };

    const adapters = new Map([['airouter' as const, fakeAirouterAdapter]]);
    const env = { AIROUTER_API_KEY: mockSecret };
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cli-cfg-'));
    tempDirs.push(configDir);

    const initCap = captureIo();
    expect(await runWorkforceCli(['init', '--repo', repoDir], initCap.io, { env, configDir })).toBe(0);
    expect(fs.existsSync(path.join(repoDir, '.bhaaratxa', 'board.json'))).toBe(true);

    const hireCap = captureIo();
    expect(
      await runWorkforceCli(
        ['hire', '--repo', repoDir, '--id', 'kabir', '--role', 'backend-systems-engineer', '--provider', 'airouter'],
        hireCap.io,
        { env, adapters, configDir },
      ),
    ).toBe(0);
    expect(hireCap.stdoutText).toContain('Hired kabir');

    const taskCap = captureIo();
    expect(
      await runWorkforceCli(
        ['task', 'add', '--repo', repoDir, '--id', 'BW-901', '--title', 'Create CLI output file', '--assign', 'kabir'],
        taskCap.io,
        { env, adapters, configDir },
      ),
    ).toBe(0);

    // Without OS execution consent, run must fail fast before creating worktrees or invoking provider
    const deniedConsentCap = captureIo();
    expect(
      await runWorkforceCli(['run', 'BW-901', '--repo', repoDir, '--approve-all', '--json'], deniedConsentCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(1);
    expect(deniedConsentCap.stderrText).toContain('BW_EXECUTION_CONSENT_REQUIRED');

    // Accept OS consent persistently in isolated configDir
    const consentCap = captureIo();
    expect(await runWorkforceCli(['consent', 'accept'], consentCap.io, { configDir })).toBe(0);
    expect(consentCap.stdoutText).toMatch(/accepted/i);

    const runCap = captureIo();
    expect(
      await runWorkforceCli(['run', 'BW-901', '--repo', repoDir, '--approve-all'], runCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(0);
    expect(runCap.stdoutText).toContain('column=review');
    expect(runCap.stdoutText).not.toContain(mockSecret);

    const diffCap = captureIo();
    expect(await runWorkforceCli(['diff', 'BW-901', '--repo', repoDir], diffCap.io, { env, adapters, configDir })).toBe(0);
    expect(diffCap.stdoutText).toContain('cli_output.txt');

    const mergeCap = captureIo();
    expect(await runWorkforceCli(['merge', 'BW-901', '--repo', repoDir], mergeCap.io, { env, adapters, configDir })).toBe(0);
    expect(fs.readFileSync(path.join(repoDir, 'cli_output.txt'), 'utf8').trim()).toBe('cli verified');

    const askCap = captureIo();
    expect(
      await runWorkforceCli(['ask', 'Summarize', 'CLI', '--repo', repoDir, '--with-board'], askCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(0);
    expect(askCap.stdoutText).toContain('AiRouter CLI fast answer ready.');
    expect(seenAuthKeys.every((k) => k === mockSecret)).toBe(true);
  });

  it('enforces strict CLI flags (#16), CAP4 non-TTY guards, and isolates delete_file from -y (#11)', async () => {
    const repoDir = initGitRepo('bw-cli-strict-');
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cli-cfg2-'));
    tempDirs.push(repoDir, configDir);
    fs.writeFileSync(path.join(repoDir, 'disposable.txt'), 'delete candidate\n', 'utf8');
    execFileSync('git', ['add', 'disposable.txt'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'Add disposable file'], { cwd: repoDir, stdio: 'ignore' });

    // --accept-execution-consent boolean flag must NOT swallow positional sprint goal
    const parsedSprint = parseCliArgs(['sprint', '--accept-execution-consent', 'Add health route', '--repo', repoDir]);
    expect(parsedSprint.positionals).toEqual(['sprint', 'Add health route']);
    expect(parsedSprint.flags['accept-execution-consent']).toBe(true);

    // Unknown flags must fail closed
    const badFlagCap = captureIo();
    expect(await runWorkforceCli(['sprint', 'Build API', '--repo', repoDir, '--bogus-flag'], badFlagCap.io, { configDir })).toBe(1);
    expect(badFlagCap.stderrText).toMatch(/Unknown CLI flag|--bogus-flag/i);

    // Non-TTY bw chat must fail fast instead of blocking stdin
    const nonTtyChatCap = captureIo({ isInteractive: false });
    expect(await runWorkforceCli(['chat', '--repo', repoDir, '--accept-execution-consent'], nonTtyChatCap.io, {
      configDir,
      env: { AIROUTER_API_KEY: 'sk-test-1234' },
    })).toBe(1);
    expect(nonTtyChatCap.stderrText).toContain('BW_TTY_REQUIRED');

    // delete_file in non-TTY `bw run -y` without --allow-destructive must deny deletion safely
    let delTurn = 0;
    const deleteAdapter: ProviderAdapter = {
      id: 'airouter',
      async *streamTurn() {
        delTurn += 1;
        if (delTurn === 1) {
          yield {
            toolCalls: [
              {
                id: 'tc_del',
                name: 'delete_file',
                argumentsJson: JSON.stringify({ path: 'disposable.txt' }),
              },
            ],
            finishReason: 'tool_calls',
          };
          return;
        }
        yield { textDelta: 'Completed run after delete policy result.', finishReason: 'stop' };
      },
    };

    const env = { AIROUTER_API_KEY: 'sk-test-1234' };
    const adapters = new Map([['airouter' as const, deleteAdapter]]);
    await runWorkforceCli(['init', '--repo', repoDir], captureIo().io, { env, configDir });
    await runWorkforceCli(['consent', 'accept'], captureIo().io, { configDir });
    await runWorkforceCli(['hire', '--repo', repoDir, '--id', 'kabir', '--role', 'backend-systems-engineer', '--provider', 'airouter'], captureIo().io, { env, adapters, configDir });
    await runWorkforceCli(['task', 'add', '--repo', repoDir, '--id', 'BW-950', '--title', 'Try delete without opt-in', '--assign', 'kabir'], captureIo().io, { env, adapters, configDir });

    const denyDeleteCap = captureIo({ isInteractive: false });
    await runWorkforceCli(['run', 'BW-950', '--repo', repoDir, '-y'], denyDeleteCap.io, { env, adapters, configDir });
    expect(fs.existsSync(path.join(repoDir, 'disposable.txt'))).toBe(true);

    // With --allow-destructive, delete_file succeeds on the worktree
    delTurn = 0;
    await runWorkforceCli(['task', 'add', '--repo', repoDir, '--id', 'BW-951', '--title', 'Delete with opt-in', '--assign', 'kabir'], captureIo().io, { env, adapters, configDir });
    await runWorkforceCli(['run', 'BW-951', '--repo', repoDir, '-y', '--allow-destructive'], captureIo().io, { env, adapters, configDir });
    const diffCap = captureIo();
    await runWorkforceCli(['diff', 'BW-951', '--repo', repoDir], diffCap.io, { env, adapters, configDir });
    expect(diffCap.stdoutText).toContain('disposable.txt');
  }, 45_000);

  it('runs Lead bw sprint -> parallel/dependent subtasks -> bw diff/merge <sprintId> and bw chat session retention (#17/#18)', async () => {
    const repoDir = initGitRepo('bw-cli-sprint-');
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cli-cfg3-'));
    tempDirs.push(repoDir, configDir);
    const env = { AIROUTER_API_KEY: 'sk-sprint-secret-1234' };

    let sawPriorUserTurn = false;
    let leadDone = false;
    const sprintAdapter: ProviderAdapter = {
      id: 'airouter',
      async *streamTurn(req: ProviderTurnRequest) {
        if (req.messages.some((m) => m.role === 'user' && m.content.includes('first chat message')) &&
            req.messages.some((m) => m.role === 'user' && m.content.includes('second chat message'))) {
          sawPriorUserTurn = true;
        }
        const sys = req.systemPrompt ?? '';
        if (req.tools.length === 0) {
          yield { textDelta: 'ok' };
          return;
        }
        if (sys.includes('Engineering Lead / Orchestrator') && !leadDone) {
          leadDone = true;
          yield {
            toolCalls: [
              {
                id: 'lead_tc_1',
                name: 'create_task',
                argumentsJson: JSON.stringify({
                  title: 'Implement sprint endpoint',
                  description: 'Write src_health.txt in worktree',
                  assigneeId: 'kabir-api',
                  priority: 'P0',
                }),
              },
            ],
            usage: { inputTokens: 80, outputTokens: 30 },
            finishReason: 'tool_calls',
          };
          return;
        }
        const userText = req.messages.filter((m) => m.role === 'user').map((m) => m.content).join('\n');
        if (userText.includes('Implement sprint endpoint') && !req.messages.some((m) => m.role === 'tool')) {
          yield {
            toolCalls: [
              {
                id: 'worker_tc_1',
                name: 'write_file',
                argumentsJson: JSON.stringify({ path: 'src_health.txt', content: 'health: ok\n' }),
              },
            ],
            usage: { inputTokens: 60, outputTokens: 25 },
            finishReason: 'tool_calls',
          };
          return;
        }
        if (userText.includes('second chat message')) {
          yield { textDelta: 'Chat turn 2 retains history.', usage: { inputTokens: 30, outputTokens: 10 }, finishReason: 'stop' };
          return;
        }
        if (userText.includes('first chat message')) {
          yield { textDelta: 'Chat turn 1 acknowledged.', usage: { inputTokens: 20, outputTokens: 10 }, finishReason: 'stop' };
          return;
        }
        yield { textDelta: 'Completed sprint step.', usage: { inputTokens: 30, outputTokens: 12 }, finishReason: 'stop' };
      },
    };
    const adapters = new Map([['airouter' as const, sprintAdapter]]);

    // Execute full `bw sprint` end-to-end with --accept-execution-consent
    const sprintCap = captureIo({ isInteractive: false });
    expect(
      await runWorkforceCli(
        ['sprint', 'Add health artifact', '--repo', repoDir, '-y', '--accept-execution-consent', '--json'],
        sprintCap.io,
        { env, adapters, configDir },
      ),
    ).toBe(0);
    const sprintResult = JSON.parse(sprintCap.stdoutText) as { sprintId: string; rootTaskId: string };
    expect(sprintResult.sprintId).toBeTruthy();

    // Wait briefly until auto-merged stacked sprint branch carries src_health.txt
    const diffSprintCap = captureIo();
    expect(
      await runWorkforceCli(['diff', sprintResult.sprintId, '--repo', repoDir], diffSprintCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(0);
    expect(diffSprintCap.stdoutText).toContain('bw/sprint/');

    const mergeSprintCap = captureIo();
    expect(
      await runWorkforceCli(['merge', sprintResult.sprintId, '--repo', repoDir], mergeSprintCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(0);
    expect(fs.readFileSync(path.join(repoDir, 'src_health.txt'), 'utf8').trim()).toBe('health: ok');

    // `bw chat` multi-turn session retains Turn 1 message context in Turn 2
    const chatCap = captureIo({
      isInteractive: true,
      lines: ['first chat message', 'second chat message', '/exit'],
    });
    expect(
      await runWorkforceCli(['chat', '--repo', repoDir, '-y'], chatCap.io, { env, adapters, configDir }),
    ).toBe(0);
    expect(chatCap.stdoutText).toContain('Chat turn 2 retains history.');
    expect(sawPriorUserTurn).toBe(true);

    // Detached HEAD preflight failure for bw chat (#18)
    const detachedRepo = initGitRepo('bw-chat-detached-');
    tempDirs.push(detachedRepo);
    execFileSync('git', ['checkout', '--detach', 'HEAD'], { cwd: detachedRepo, stdio: 'ignore' });
    const detachedChatCap = captureIo({ isInteractive: true, lines: ['/exit'] });
    expect(
      await runWorkforceCli(['chat', '--repo', detachedRepo], detachedChatCap.io, { env, adapters, configDir }),
    ).toBe(1);
    expect(detachedChatCap.stderrText).toContain('BW_GIT_DETACHED_OR_UNBORN');

    // `bw answer` resolves open humanQuestion cleanly without nested board lock deadlock
    const boardPath = path.join(repoDir, '.bhaaratxa', 'board.json');
    const boardDoc = JSON.parse(fs.readFileSync(boardPath, 'utf8')) as { tasks: Array<Record<string, unknown>> };
    const nowIso = new Date().toISOString();
    boardDoc.tasks.push({
      id: 'BW-880',
      title: 'Blocked question task',
      description: 'Needs operator answer',
      column: 'blocked',
      priority: 'P1',
      assigneeId: 'kabir-api',
      reviewerId: null,
      dependsOn: [],
      humanQuestion: { id: 'q-port', prompt: 'Use port 8080?' },
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    fs.writeFileSync(boardPath, `${JSON.stringify(boardDoc, null, 2)}\n`, 'utf8');
    const ansCap = captureIo();
    expect(
      await runWorkforceCli(['answer', 'BW-880', '--reply', 'Yes use 8080', '--repo', repoDir, '--json'], ansCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(0);
    const ansRes = JSON.parse(ansCap.stdoutText) as { ok: boolean; task: { column: string; humanQuestion: { answer: string } } };
    expect(ansRes.ok).toBe(true);
    expect(ansRes.task.column).toBe('todo');
    expect(ansRes.task.humanQuestion.answer).toBe('Yes use 8080');
  }, 60_000);

  it('enforces v0.3.1 pre-egress scrubbing in bw ask, --local-only egress lock, --dry-run sprint, bw audit/replay tamper fail-closed, and bw undo safety', async () => {
    const repoDir = initGitRepo('bw-cli-v031-');
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-cli-v031-cfg-'));
    tempDirs.push(repoDir, configDir);

    const seenAskPrompts: string[] = [];
    const ollamaLoopbackAdapter: ProviderAdapter = {
      id: 'ollama',
      async *streamTurn(req: ProviderTurnRequest) {
        seenAskPrompts.push(req.messages.map((m) => m.content).join('\n'));
        if (req.tools.length === 0) {
          yield { textDelta: 'Loopback ollama answer ok', finishReason: 'stop' };
          return;
        }
        if (req.messages.length === 1) {
          yield {
            toolCalls: [
              {
                id: 'tc-dry-cli',
                name: 'write_file',
                argumentsJson: JSON.stringify({ path: 'dry_artifact.txt', content: 'nope' }),
              },
            ],
            finishReason: 'tool_calls',
          };
          return;
        }
        yield { textDelta: 'Dry-run sprint finished cleanly.', finishReason: 'stop' };
      },
    };

    const airouterShellAdapter: ProviderAdapter = {
      id: 'airouter',
      async *streamTurn(req: ProviderTurnRequest) {
        seenAskPrompts.push(req.messages.map((m) => m.content).join('\n'));
        if (req.tools.length === 0) {
          yield { textDelta: 'Cloud ask ok', finishReason: 'stop' };
          return;
        }
        const sys = req.systemPrompt ?? '';
        const hasToolResult = req.messages.some((m) => m.role === 'tool');
        if (sys.includes('Engineering Lead / Orchestrator')) {
          if (!hasToolResult) {
            yield {
              toolCalls: [
                {
                  id: 'lead-wr-1',
                  name: 'write_file',
                  argumentsJson: JSON.stringify({ path: 'sprint_note.txt', content: 'from sprint\n' }),
                },
              ],
              finishReason: 'tool_calls',
            };
            return;
          }
          yield { textDelta: 'Sprint lead finished cleanly.', finishReason: 'stop' };
          return;
        }
        if (!hasToolResult) {
          yield {
            toolCalls: [
              {
                id: 'sh-1',
                name: 'run_shell',
                argumentsJson: JSON.stringify({ command: 'node -e "console.log(42)"' }),
              },
            ],
            finishReason: 'tool_calls',
          };
          return;
        }
        yield { textDelta: 'Shell task done.', finishReason: 'stop' };
      },
    };

    const adapters = new Map<ProviderId, ProviderAdapter>([
      ['airouter', airouterShellAdapter],
      ['ollama', ollamaLoopbackAdapter],
    ]);
    const env = { AIROUTER_API_KEY: 'sk-v031-cloud-secret' };

    // 1. bw ask scrubs AWS key & partial PEM before outbound provider call
    const askCap = captureIo();
    const fakeAws = `AKIA${'1234567890ABCDEF'}`;
    const fakePem = ['-----BEGIN RSA PRIVATE KEY-----', 'MIIEowIBAAKCAQEAtestbase64secretline1234'].join('\n');
    expect(
      await runWorkforceCli(
        ['ask', `Check ${fakeAws} and\n${fakePem}`, '--provider', 'airouter', '--repo', repoDir],
        askCap.io,
        { env, adapters, configDir },
      ),
    ).toBe(0);
    expect(askCap.stderrText).toContain('scrubbed potential secret');
    expect(seenAskPrompts[0]).not.toContain(fakeAws);
    expect(seenAskPrompts[0]).not.toContain('MIIEowIBAAKCAQEAtestbase64secretline1234');

    // 2. --local-only blocks cloud provider and remote OLLAMA_HOST, allows loopback 127.0.0.1
    const blockCloudCap = captureIo();
    expect(
      await runWorkforceCli(['ask', 'hi', '--provider', 'airouter', '--local-only', '--json'], blockCloudCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(1);
    expect(blockCloudCap.stderrText).toContain('BW_LOCAL_ONLY_EGRESS_BLOCKED');

    const blockRemoteOllamaCap = captureIo();
    expect(
      await runWorkforceCli(['ask', 'hi', '--provider', 'ollama', '--local-only', '--json'], blockRemoteOllamaCap.io, {
        env: { OLLAMA_HOST: 'https://ollama.remote.example:11434' },
        adapters,
        configDir,
      }),
    ).toBe(1);
    expect(blockRemoteOllamaCap.stderrText).toContain('BW_LOCAL_ONLY_EGRESS_BLOCKED');

    const okLocalCap = captureIo();
    expect(
      await runWorkforceCli(['ask', 'hi', '--local-only'], okLocalCap.io, {
        env: { ...env, OLLAMA_HOST: 'http://127.0.0.1:11434' },
        adapters,
        configDir,
      }),
    ).toBe(0);
    expect(okLocalCap.stdoutText).toContain('Loopback ollama answer ok');

    // 3. Init repo, hire agent, test --dry-run sprint writes 0 files
    await runWorkforceCli(['init', '--repo', repoDir], captureIo().io, { env, adapters, configDir });
    await runWorkforceCli(['consent', 'accept'], captureIo().io, { configDir });

    const dryCap = captureIo({ isInteractive: false });
    expect(
      await runWorkforceCli(
        ['sprint', 'Propose clean change', '--repo', repoDir, '--provider', 'ollama', '--local-only', '--dry-run', '-y', '--json'],
        dryCap.io,
        { env: { OLLAMA_HOST: 'http://127.0.0.1:11434' }, adapters, configDir },
      ),
    ).toBe(0);
    const dryRes = JSON.parse(dryCap.stdoutText) as { sprintId: string; dryRun: boolean; localOnly: boolean };
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.localOnly).toBe(true);
    expect(fs.existsSync(path.join(repoDir, 'dry_artifact.txt'))).toBe(false);

    // 4. Execute run_shell -> verify bw audit -> test bw replay (--dry-run and -y) -> tamper test
    expect(
      await runWorkforceCli(
        ['hire', '--repo', repoDir, '--id', 'dev-shell', '--role', 'backend-systems-engineer', '--provider', 'airouter'],
        captureIo().io,
        { env, adapters, configDir },
      ),
    ).toBe(0);
    expect(
      await runWorkforceCli(
        ['task', 'add', '--repo', repoDir, '--id', 'BW-960', '--title', 'Run audited shell check', '--assign', 'dev-shell'],
        captureIo().io,
        { env, adapters, configDir },
      ),
    ).toBe(0);
    expect(
      await runWorkforceCli(['run', 'BW-960', '--repo', repoDir, '-y'], captureIo().io, { env, adapters, configDir }),
    ).toBe(0);

    const auditCap = captureIo();
    expect(
      await runWorkforceCli(['audit', '--repo', repoDir, '--verify', '--json'], auditCap.io, { env, configDir }),
    ).toBe(0);
    const auditRes = JSON.parse(auditCap.stdoutText) as { valid: boolean; count: number; entries: Array<{ seq: number; taskId: string }> };
    expect(auditRes.valid).toBe(true);
    expect(auditRes.count).toBeGreaterThanOrEqual(1);
    expect(auditRes.entries[0]?.taskId).toBe('BW-960');

    const replayDryCap = captureIo();
    expect(
      await runWorkforceCli(['replay', '1', '--repo', repoDir, '--dry-run', '--json'], replayDryCap.io, { env, configDir }),
    ).toBe(0);
    expect(JSON.parse(replayDryCap.stdoutText).dryRun).toBe(true);

    const replayCap = captureIo({ isInteractive: false });
    expect(
      await runWorkforceCli(['replay', '1', '--repo', repoDir, '-y', '--json'], replayCap.io, { env, configDir }),
    ).toBe(0);
    const replayRes = JSON.parse(replayCap.stdoutText) as { results: Array<{ exitCode: number }> };
    expect(replayRes.results[0]?.exitCode).toBe(0);

    // Tamper .bhaaratxa/audit/exec.jsonl and assert fail-closed on both audit and replay
    const execAuditPath = path.join(repoDir, '.bhaaratxa', 'audit', 'exec.jsonl');
    const tampered = fs.readFileSync(execAuditPath, 'utf8').replace('"exitCode":0', '"exitCode":9');
    fs.writeFileSync(execAuditPath, tampered, 'utf8');

    const auditFailCap = captureIo();
    expect(
      await runWorkforceCli(['audit', '--repo', repoDir, '--verify', '--json'], auditFailCap.io, { env, configDir }),
    ).toBe(1);
    expect(JSON.parse(auditFailCap.stdoutText).valid).toBe(false);

    const replayFailCap = captureIo();
    expect(
      await runWorkforceCli(['replay', '1', '--repo', repoDir, '-y', '--json'], replayFailCap.io, { env, configDir }),
    ).toBe(1);
    expect(replayFailCap.stderrText).toContain('BW_AUDIT_CHAIN_INVALID');

    // 5. bw undo works on unmerged sprint and blocks already-merged sprint
    const unmergedSprintCap = captureIo({ isInteractive: false });
    expect(
      await runWorkforceCli(
        ['sprint', 'Sprint to undo cleanly', '--repo', repoDir, '--provider', 'airouter', '-y', '--json'],
        unmergedSprintCap.io,
        { env, adapters, configDir },
      ),
    ).toBe(0);
    const unmergedSprint = JSON.parse(unmergedSprintCap.stdoutText) as { sprintId: string };

    const undoOkCap = captureIo();
    expect(
      await runWorkforceCli(['undo', unmergedSprint.sprintId, '--repo', repoDir, '--json'], undoOkCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(0);
    expect(JSON.parse(undoOkCap.stdoutText).ok).toBe(true);

    // Wait-less sequential sprint -> merge -> verify bw undo refuses merged commit rewrite
    // (Use task BW-960 merge onto main via bw merge + bw undo BW-960)
    expect(
      await runWorkforceCli(['merge', 'BW-960', '--repo', repoDir], captureIo().io, { env, adapters, configDir }),
    ).toBe(0);
    const undoMergedCap = captureIo();
    expect(
      await runWorkforceCli(['undo', 'BW-960', '--repo', repoDir, '--json'], undoMergedCap.io, {
        env,
        adapters,
        configDir,
      }),
    ).toBe(1);
    expect(undoMergedCap.stderrText).toContain('BW_UNDO_MERGED_COMMIT_PROTECTED');
  }, 60_000);
});
