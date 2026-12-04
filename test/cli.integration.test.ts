/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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

function captureIo(opts: { isInteractive?: boolean; promptApproval?: (a: string, p: string) => Promise<boolean> } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: {
      stdout: (chunk: string) => out.push(chunk),
      stderr: (chunk: string) => err.push(chunk),
      isInteractive: opts.isInteractive ?? false,
      promptApproval: opts.promptApproval,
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

    const initCap = captureIo();
    expect(await runWorkforceCli(['init', '--repo', repoDir], initCap.io, { env })).toBe(0);
    expect(fs.existsSync(path.join(repoDir, '.bhaaratxa', 'board.json'))).toBe(true);

    const hireCap = captureIo();
    expect(
      await runWorkforceCli(
        ['hire', '--repo', repoDir, '--id', 'kabir', '--role', 'backend-systems-engineer', '--provider', 'airouter'],
        hireCap.io,
        { env, adapters },
      ),
    ).toBe(0);
    expect(hireCap.stdoutText).toContain('Hired kabir');

    const taskCap = captureIo();
    expect(
      await runWorkforceCli(
        ['task', 'add', '--repo', repoDir, '--id', 'BW-901', '--title', 'Create CLI output file', '--assign', 'kabir'],
        taskCap.io,
        { env, adapters },
      ),
    ).toBe(0);

    const runCap = captureIo();
    expect(
      await runWorkforceCli(['run', 'BW-901', '--repo', repoDir, '--approve-all'], runCap.io, { env, adapters }),
    ).toBe(0);
    expect(runCap.stdoutText).toContain('column=review');
    expect(runCap.stdoutText).not.toContain(mockSecret);

    const diffCap = captureIo();
    expect(await runWorkforceCli(['diff', 'BW-901', '--repo', repoDir], diffCap.io, { env, adapters })).toBe(0);
    expect(diffCap.stdoutText).toContain('cli_output.txt');

    const mergeCap = captureIo();
    expect(await runWorkforceCli(['merge', 'BW-901', '--repo', repoDir], mergeCap.io, { env, adapters })).toBe(0);
    expect(fs.readFileSync(path.join(repoDir, 'cli_output.txt'), 'utf8').trim()).toBe('cli verified');

    const askCap = captureIo();
    expect(
      await runWorkforceCli(['ask', 'Summarize', 'CLI', '--repo', repoDir, '--with-board'], askCap.io, {
        env,
        adapters,
      }),
    ).toBe(0);
    expect(askCap.stdoutText).toContain('AiRouter CLI fast answer ready.');
    expect(seenAuthKeys.every((k) => k === mockSecret)).toBe(true);
  });
});
