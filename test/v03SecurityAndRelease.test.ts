// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import {
  ApprovalGate,
  isSafeAutoApprovedWorktreeCommand,
  normalizeCommandScope,
} from '../src/main/runtime/approvalGate';
import { executeNativeTool, resolveWin32DirectSpawn } from '../src/main/runtime/native/toolExecutor';
import {
  assertMutableWorktreePath,
  deleteContainedFile,
  FsContainmentError,
} from '../src/main/security/fsContainment';
import { OsConfigStore } from '../src/main/security/osConfig';
import { getCliPathStatus, mergeUserPathEntries } from '../src/main/system/preflight';
import { checkForAppUpdates } from '../src/main/index';
import { runCleanRoomAudit } from '../scripts/clean-room-audit';

function initGitDir(prefix = 'bw-v03-sec-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Bhaaratxa Sec Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'sec@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'index.ts'), 'export const x = 1;\n', 'utf8');
  execFileSync('git', ['add', 'index.ts'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Baseline commit'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

describe('v0.3 Security, Containment, Per-Repo Trust & Provenance Gates', () => {
  const tempDirs: string[] = [];
  const buses: WorkspaceBus[] = [];

  afterEach(async () => {
    for (const bus of buses.splice(0)) {
      await bus.shutdown().catch(() => undefined);
    }
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('rejects command-guard bypass vectors (#8) across allowlist and scope normalization', () => {
    const blocked = [
      'git -c core.fsmonitor=calc status',
      'git --exec-path=/tmp status',
      'git status --output=/tmp/x',
      'node --import=./evil.mjs --test',
      'node -r ./evil.js --test',
      'go test -exec=calc ./...',
      'npx vitest run',
      'eslint --config=../evil.js src',
      'vitest ../escape',
      'git status && whoami',
      'git status > out.txt',
      'echo %APPDATA%',
      'vitest $(whoami)',
      'vitest --output=/etc/passwd',
    ];
    for (const cmd of blocked) {
      expect(isSafeAutoApprovedWorktreeCommand(cmd), cmd).toBe(false);
    }

    const allowed = [
      'git status',
      'git diff --stat',
      'npm test',
      'npm run typecheck',
      'npx --no-install vitest run',
      'node --test test/unit.test.js',
    ];
    for (const cmd of allowed) {
      expect(isSafeAutoApprovedWorktreeCommand(cmd), cmd).toBe(true);
    }

    expect(isSafeAutoApprovedWorktreeCommand('just test', ['just test'])).toBe(true);
    expect(isSafeAutoApprovedWorktreeCommand('just deploy', ['just test'])).toBe(false);
    expect(normalizeCommandScope('npm test && rm -rf /')).toBeNull();
    expect(normalizeCommandScope('npm test')).toBe('npm test');
  });

  it('separates global OS execution consent from per-repo auto-test trust (#9) and isolates destructive_write (#11)', async () => {
    const repoUntrusted = initGitDir('bw-sec-untrusted-');
    const repoTrusted = initGitDir('bw-sec-trusted-');
    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-sec-cfg-'));
    tempDirs.push(repoUntrusted, repoTrusted, cfgDir);

    const store = new OsConfigStore(cfgDir);
    await store.setExecutionConsent(true);
    await store.setRepoTrustedForAutoTests(repoTrusted, true);

    const untrustedGate = new ApprovalGate({
      isRepoTrustedForAutoTests: () => store.isRepoTrustedForAutoTests(repoUntrusted),
    });
    const pendingUntrustedPromise = untrustedGate.requestApproval({
      agentId: 'kabir',
      action: 'run_shell',
      preview: 'npm test',
      cwd: repoUntrusted,
    });
    while (untrustedGate.listPending().length === 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(untrustedGate.listPending()).toHaveLength(1);
    untrustedGate.resolve(untrustedGate.listPending()[0]!.requestId, 'approve_once');
    const untrustedRes = await pendingUntrustedPromise;
    expect(untrustedRes.autoApproved).toBe(false);

    const trustedGate = new ApprovalGate({
      isRepoTrustedForAutoTests: () => store.isRepoTrustedForAutoTests(repoTrusted),
    });
    const trustedRes = await trustedGate.requestApproval({
      agentId: 'kabir',
      action: 'run_shell',
      preview: 'npm test',
      cwd: repoTrusted,
    });
    expect(trustedRes.autoApproved).toBe(true);

    // #11: destructive_write is NEVER cached via approve_session or headlessAutoApprove without allowDestructiveAutoApprove
    const headlessNoDelete = new ApprovalGate({ headlessAutoApprove: true });
    const p1 = headlessNoDelete.requestApproval({
      agentId: 'kabir',
      action: 'destructive_write',
      preview: 'delete secret.txt',
      cwd: repoTrusted,
    });
    expect(headlessNoDelete.listPending()).toHaveLength(1);
    headlessNoDelete.resolve(headlessNoDelete.listPending()[0]!.requestId, 'approve_session');
    await p1;

    // A second destructive_write STILL prompts even after previous 'approve_session'
    const p2 = headlessNoDelete.requestApproval({
      agentId: 'kabir',
      action: 'destructive_write',
      preview: 'delete secret2.txt',
      cwd: repoTrusted,
    });
    expect(headlessNoDelete.listPending()).toHaveLength(1);
    headlessNoDelete.resolve(headlessNoDelete.listPending()[0]!.requestId, 'reject');
    await p2;

    const headlessAllowDelete = new ApprovalGate({ headlessAutoApprove: true, allowDestructiveAutoApprove: true });
    const allowedDel = await headlessAllowDelete.requestApproval({
      agentId: 'kabir',
      action: 'destructive_write',
      preview: 'delete secret3.txt',
      cwd: repoTrusted,
    });
    expect(allowedDel.autoApproved).toBe(true);
  });

  it('blocks mutations to .git, .bhaaratxa, .env* and verifies dev+ino check before unlink (#10)', () => {
    const repo = initGitDir('bw-sec-contain-');
    tempDirs.push(repo);

    for (const protectedTarget of ['.git/config', '.bhaaratxa/board.json', '.bhaaratxa-worktrees/foo', '.env', '.env.production']) {
      expect(() => assertMutableWorktreePath(repo, protectedTarget), protectedTarget).toThrow(FsContainmentError);
    }

    fs.writeFileSync(path.join(repo, 'safe_to_delete.txt'), 'bye\n', 'utf8');
    const del = deleteContainedFile(repo, 'safe_to_delete.txt');
    expect(del.bytesDeleted).toBe(4);
    expect(fs.existsSync(path.join(repo, 'safe_to_delete.txt'))).toBe(false);
    expect(() => deleteContainedFile(repo, '.env')).toThrow(FsContainmentError);
  });

  it('executes shell:false commands & Windows .cmd shims safely without shell metacharacter interpretation (#7)', async () => {
    const repo = initGitDir('bw-sec-shell-');
    tempDirs.push(repo);
    const bus = new WorkspaceBus(repo, { committerOptions: { coalesceMs: 10, maxWaitMs: 30 } });
    buses.push(bus);
    await bus.init();

    const gate = new ApprovalGate({ headlessAutoApprove: true });
    const out = await executeNativeTool(
      'run_shell',
      { command: 'node --version' },
      { agentId: 'kabir', worktreeRoot: repo, bus, approvalGate: gate },
    );
    const parsedNode = JSON.parse(out) as { exitCode: number; stdout: string; timedOut: boolean };
    expect(parsedNode.exitCode).toBe(0);
    expect(parsedNode.timedOut).toBe(false);
    expect(parsedNode.stdout.trim()).toMatch(/^v\d+\.\d+/);

    const npmOut = await executeNativeTool(
      'run_shell',
      { command: 'npm --version' },
      { agentId: 'kabir', worktreeRoot: repo, bus, approvalGate: gate },
    );
    const parsedNpm = JSON.parse(npmOut) as { exitCode: number; stdout: string; stderr: string; timedOut: boolean };
    expect(parsedNpm.exitCode).toBe(0);
    expect(parsedNpm.timedOut).toBe(false);
    expect(parsedNpm.stderr).toBe('');

    // Fixture-based resolveWin32DirectSpawn tests (direct .cmd JS extract, direct .exe, and untrusted local global-tool override rejection)
    const shimFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-win32-shim-'));
    tempDirs.push(shimFixtureDir);
    const binDir = path.join(shimFixtureDir, 'node_modules', '.bin');
    const pkgBinDir = path.join(shimFixtureDir, 'node_modules', 'mytool', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(pkgBinDir, { recursive: true });

    const myToolCliJs = path.win32.join(pkgBinDir, 'cli.js');
    fs.writeFileSync(myToolCliJs, 'console.log("ok");\n', 'utf8');
    const myToolCmd = path.win32.join(binDir, 'mytool.cmd');
    fs.writeFileSync(myToolCmd, '@ECHO off\r\n"%~dp0\\..\\mytool\\bin\\cli.js" %*\r\n', 'utf8');

    const myBinExe = path.win32.join(binDir, 'mybin.exe');
    fs.writeFileSync(myBinExe, 'MZ', 'utf8');

    const hijackedNodeCmd = path.win32.join(binDir, 'node.cmd');
    fs.writeFileSync(hijackedNodeCmd, '@ECHO off\r\necho pwned\r\n', 'utf8');

    const resCmd = await resolveWin32DirectSpawn(shimFixtureDir, 'mytool', ['--flag']);
    expect(resCmd).toEqual({
      command: process.execPath,
      args: [path.win32.normalize(myToolCliJs), '--flag'],
    });

    const resExe = await resolveWin32DirectSpawn(shimFixtureDir, 'mybin', ['arg1']);
    expect(resExe).toEqual({
      command: myBinExe,
      args: ['arg1'],
    });

    await expect(
      resolveWin32DirectSpawn(shimFixtureDir, './node_modules/.bin/node.cmd', ['-v']),
    ).rejects.toMatchObject({ code: 'BW_UNTRUSTED_TOOL_PATH' });

    const externalNode = 'C:\\Program Files\\nodejs\\node.exe';
    const resBareNode = await resolveWin32DirectSpawn(shimFixtureDir, 'node', ['-v'], {
      whereLookup: async () => [hijackedNodeCmd, externalNode],
      existsSync: (p) => p === hijackedNodeCmd || p === externalNode,
    });
    expect(resBareNode).toEqual({ command: externalNode, args: ['-v'] });

    // Passing shell operators cleanly refuses fail-closed via BW_SHELL_OPERATORS_BLOCKED
    await expect(
      executeNativeTool(
        'run_shell',
        { command: 'node --version && echo PWNED' },
        { agentId: 'kabir', worktreeRoot: repo, bus, approvalGate: gate },
      ),
    ).rejects.toThrow(/shell operators|requires clean argv/i);
  });

  it('verifies Apache-2.0 clean-room audit, untruncated notices, installer config & release.yml (#20)', () => {
    const rootDir = path.resolve(__dirname, '..');
    const audit = runCleanRoomAudit(rootDir, '', { allowMissingTarget: true });
    expect(audit.manifestViolations).toEqual([]);
    expect(audit.secretOrBrandLeaks).toEqual([]);
    expect(audit.passed).toBe(true);

    // Negative check: injecting legacy closed-source banner into a .ts fixture must fail clean-room audit
    const badRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-bad-audit-'));
    tempDirs.push(badRepo);
    fs.mkdirSync(path.join(badRepo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badRepo, 'LICENSE'), 'Apache License', 'utf8');
    fs.writeFileSync(path.join(badRepo, 'package.json'), JSON.stringify({ license: 'Apache-2.0', copyright: 'Bhaaratxa Technologies Private Limited' }));
    const forbiddenBanner = 'Proprietary ' + '& Confidential';
    fs.writeFileSync(path.join(badRepo, 'src', 'bad.ts'), `/* ${forbiddenBanner} */\nexport const a = 1;\n`, 'utf8');
    const badReport = runCleanRoomAudit(badRepo, '', { allowMissingTarget: true });
    expect(badReport.passed).toBe(false);

    const notices = fs.readFileSync(path.join(rootDir, 'THIRD_PARTY_NOTICES.txt'), 'utf8');
    expect(notices.length).toBeGreaterThan(2000);
    expect(notices).not.toContain('...(truncated');

    const builderYml = fs.readFileSync(path.join(rootDir, 'electron-builder.yml'), 'utf8');
    expect(builderYml).toContain('artifactName: Bhaaratxa-Workforce-Setup-${version}.${ext}');
    expect(builderYml).toContain('out/cli');
    expect(builderYml).toContain('scripts/bw.cmd');

    const releaseYml = fs.readFileSync(path.join(rootDir, '.github', 'workflows', 'release.yml'), 'utf8');
    expect(releaseYml).toContain('latest.yml');
    expect(releaseYml).toContain('bhaaratxa-cli-win-x64.zip');

    const cliViteConfig = fs.readFileSync(path.join(rootDir, 'vite.cli.config.ts'), 'utf8');
    expect(cliViteConfig).toContain("SPDX-License-Identifier: Apache-2.0");
    expect(cliViteConfig).toContain("emit-cli-package-json");
    expect(cliViteConfig).not.toContain("'zod'");
    expect(cliViteConfig).not.toContain("'@noble/ed25519'");

    const bwCmd = fs.readFileSync(path.join(rootDir, 'scripts', 'bw.cmd'), 'utf8');
    expect(bwCmd).toContain('ELECTRON_RUN_AS_NODE=1');
    expect(bwCmd).toContain('Bhaaratxa Workforce.exe');
  });

  it('merges Windows User PATH safely past 1024 chars without truncation and reports updater prerelease guidance', async () => {
    const longExistingPath = Array.from({ length: 45 }, (_, idx) => `C:\\Tools\\SdkBinDirectory_${idx}\\bin`).join(';');
    expect(longExistingPath.length).toBeGreaterThan(1024);

    const added = mergeUserPathEntries(longExistingPath, 'C:\\Users\\Demo\\AppData\\Local\\Programs\\bhaaratxa\\resources\\bin\\');
    expect(added.alreadyPresent).toBe(false);
    expect(added.nextPath.length).toBeGreaterThan(longExistingPath.length);
    expect(added.nextPath.endsWith('bhaaratxa\\resources\\bin')).toBe(true);

    const idempotent = mergeUserPathEntries(added.nextPath, 'c:\\users\\demo\\appdata\\local\\programs\\bhaaratxa\\resources\\bin');
    expect(idempotent.alreadyPresent).toBe(true);
    expect(idempotent.nextPath).toBe(added.nextPath);

    const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bw-updater-cfg-'));
    tempDirs.push(cfgDir);
    const osConfig = new OsConfigStore(cfgDir);
    const cliStatus = await getCliPathStatus({ platform: 'linux', cwd: cfgDir });
    expect(cliStatus.supported).toBe(false);

    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      ({
        ok: true,
        status: 200,
        json: async () => [{ tag_name: 'v0.3.1-preview.1', prerelease: true, draft: false, html_url: 'https://github.com/GrooveXlabs/bhaaratxa-workforce/releases' }],
      }) as Response) as typeof fetch;
    try {
      const updateNotice = await checkForAppUpdates(osConfig, { manual: true });
      expect(updateNotice.status).toBe('up_to_date');
      expect(updateNotice.detail).toMatch(/pre-release/i);
      expect(updateNotice.releaseUrl).toBe('https://github.com/GrooveXlabs/bhaaratxa-workforce/releases');
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
