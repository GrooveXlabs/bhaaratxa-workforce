/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BHAARATXA_ROLE_TEMPLATES } from '@shared/roles';
import { readJsonWithQuarantine, writeAtomic } from '../src/main/bus/atomicFs';
import { GitStateCommitter } from '../src/main/bus/gitCommitter';
import { WorktreeManager } from '../src/main/bus/worktreeManager';
import { WorkspaceBus } from '../src/main/bus/workspaceBus';
import { FsContainmentError, readContainedText, safeResolve } from '../src/main/security/fsContainment';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function initGitProjectRepo(dir: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test Engineer'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@bhaaratxa.local'], { cwd: dir, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Sample Target Repo\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial commit'], { cwd: dir, stdio: 'ignore' });
}

describe('Phase 2 Security & Workspace Bus', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    tempDirs.length = 0;
  });

  afterEach(async () => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('fsContainment', () => {
    it('allows contained relative paths and rejects traversal, UNC, null bytes, and Win32 reserved names', () => {
      const root = makeTempDir('bw-contain-');
      const outside = makeTempDir('bw-outside-');
      tempDirs.push(root, outside);

      fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
      fs.writeFileSync(path.join(root, 'nested', 'ok.txt'), 'safe-payload', 'utf8');
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret', 'utf8');

      const okResolved = safeResolve(root, 'nested/ok.txt');
      expect(okResolved).toBe(path.join(fs.realpathSync.native(root), 'nested', 'ok.txt'));
      expect(readContainedText(root, 'nested/ok.txt')).toBe('safe-payload');

      const traversalInputs = [
        '../outside.txt',
        'nested/../../secret.txt',
        'foo\0bar.txt',
        '\\\\server\\share\\file.txt',
        '//host/share/file.txt',
        'CON',
        'PRN.txt',
        'nested/AUX.json',
        'NUL',
        'COM1.log',
        'LPT9',
        path.resolve(root, 'nested/ok.txt'),
      ];

      for (const badPath of traversalInputs) {
        expect(() => safeResolve(root, badPath)).toThrowError(FsContainmentError);
      }

      // Directory/NTFS junction escape check
      const junctionPath = path.join(root, 'escape-junction');
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      fs.symlinkSync(outside, junctionPath, linkType);

      expect(() => safeResolve(root, 'escape-junction/secret.txt')).toThrowError(FsContainmentError);
      expect(() => readContainedText(root, 'nested')).toThrowError(FsContainmentError);
    });
  });

  describe('atomicFs', () => {
    it('retries transient Win32 EPERM/EBUSY/EACCES rename failures and leaves zero temp artifacts', async () => {
      const root = makeTempDir('bw-atomic-');
      tempDirs.push(root);
      const target = path.join(root, 'board.json');

      let renameAttempts = 0;
      await writeAtomic(target, '{"ok":true}\n', {
        retryDelaysMs: [1, 1, 1, 1],
        fsOps: {
          rename: async (src, dst) => {
            renameAttempts += 1;
            if (renameAttempts === 1) {
              throw Object.assign(new Error('Defender lock'), { code: 'EPERM' });
            }
            if (renameAttempts === 2) {
              throw Object.assign(new Error('Indexer lock'), { code: 'EBUSY' });
            }
            await fs.promises.rename(src, dst);
          },
        },
      });

      expect(renameAttempts).toBe(3);
      expect(fs.readFileSync(target, 'utf8')).toBe('{"ok":true}\n');
      const leftoverTmp = fs.readdirSync(root).filter((f) => f.endsWith('.tmp'));
      expect(leftoverTmp).toHaveLength(0);
    });

    it('cleans up temporary file if all rename attempts fail', async () => {
      const root = makeTempDir('bw-atomic-fail-');
      tempDirs.push(root);
      const target = path.join(root, 'board.json');

      await expect(
        writeAtomic(target, '{"ok":true}\n', {
          retryDelaysMs: [1, 1],
          fsOps: {
            rename: async () => {
              throw Object.assign(new Error('Permanent access error'), { code: 'EACCES' });
            },
          },
        }),
      ).rejects.toThrow(/Permanent access error/);

      expect(fs.existsSync(target)).toBe(false);
      expect(fs.readdirSync(root).filter((f) => f.endsWith('.tmp'))).toHaveLength(0);
    });

    it('quarantines corrupt JSON and restores from history when available', async () => {
      const root = makeTempDir('bw-quarantine-');
      tempDirs.push(root);
      const target = path.join(root, 'state.json');
      fs.writeFileSync(target, '{broken json!!!', 'utf8');

      const result = await readJsonWithQuarantine<{ version: number }>(target, {
        nowMs: () => 1_700_000_000_000,
        validate: (raw) => {
          if (!raw || typeof raw !== 'object' || (raw as { version?: unknown }).version !== 1) {
            throw new Error('Invalid version');
          }
          return raw as { version: number };
        },
        recoverFromHistory: async () => JSON.stringify({ version: 1 }),
      });

      expect(result.status).toBe('recovered_history');
      if (result.status === 'recovered_history') {
        expect(result.data.version).toBe(1);
        expect(fs.existsSync(result.quarantinePath)).toBe(true);
        expect(fs.readFileSync(result.quarantinePath, 'utf8')).toBe('{broken json!!!');
        expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual({ version: 1 });
      }
    });
  });

  describe('WorkspaceBus & GitStateCommitter', () => {
    it('initializes .bhaaratxa, handles parallel tasks, delivers/archives mail, enforces memory caps, and recovers from HEAD + stale index.lock', async () => {
      const projectDir = makeTempDir('bw-project-');
      tempDirs.push(projectDir);
      initGitProjectRepo(projectDir);

      let recoveredLockCount = 0;
      const corruptEvents: Array<{ file: string; restoredFromHistory: boolean }> = [];

      const bus = new WorkspaceBus(projectDir, {
        projectName: 'Bhaaratxa Demo',
        sprintGoal: 'Ship secure bus',
        committerOptions: {
          coalesceMs: 120,
          maxWaitMs: 400,
          staleLockAgeMs: 25,
          onLockRecovered: () => {
            recoveredLockCount += 1;
          },
        },
        onCorruptRecovered: (notice) => {
          corruptEvents.push({ file: notice.file, restoredFromHistory: notice.restoredFromHistory });
        },
      });

      await bus.init();

      const excludeContent = fs.readFileSync(path.join(projectDir, '.git', 'info', 'exclude'), 'utf8');
      expect(excludeContent).toContain('.bhaaratxa/');
      expect(excludeContent).toContain('.bhaaratxa-worktrees/');

      const roleArjun = BHAARATXA_ROLE_TEMPLATES[0]!;
      const roleKabir = BHAARATXA_ROLE_TEMPLATES[2]!;
      const now = new Date().toISOString();

      await bus.registerAgent({
        agentId: 'arjun',
        displayName: roleArjun.defaultPersona,
        roleId: roleArjun.roleId,
        executionMode: 'native_byok',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        avatar: roleArjun.defaultAvatar,
        hiredAt: now,
      });

      await bus.registerAgent({
        agentId: 'kabir',
        displayName: roleKabir.defaultPersona,
        roleId: roleKabir.roleId,
        executionMode: 'opencode_pty',
        avatar: roleKabir.defaultAvatar,
        hiredAt: now,
      });

      await Promise.all([
        bus.upsertTask({
          id: 'BW-101',
          title: 'Build Bus Schemas',
          description: 'Define canonical Zod contracts',
          column: 'todo',
          priority: 'P0',
          assigneeId: 'arjun',
          reviewerId: 'kabir',
          dependsOn: [],
          createdAt: now,
          updatedAt: now,
        }),
        bus.upsertTask({
          id: 'BW-102',
          title: 'Build Worktree Isolation',
          description: 'Isolate coding tasks',
          column: 'todo',
          priority: 'P1',
          assigneeId: 'kabir',
          reviewerId: 'arjun',
          dependsOn: ['BW-101'],
          createdAt: now,
          updatedAt: now,
        }),
      ]);

      await bus.committer.flush();

      // Verify dependency gate prevents starting BW-102 before BW-101 is done
      await expect(bus.transitionTaskColumn('BW-102', 'in_progress')).rejects.toThrow(/dependencies/i);
      await bus.transitionTaskColumn('BW-101', 'done');
      const unblocked = await bus.transitionTaskColumn('BW-102', 'in_progress');
      expect(unblocked.column).toBe('in_progress');

      // Verify board.md derived table updated cleanly
      const boardMd = fs.readFileSync(path.join(bus.busRoot, 'board.md'), 'utf8');
      expect(boardMd).toContain('| BW-101 | done |');
      expect(boardMd).toContain('| BW-102 | in_progress |');

      // Send TaskMail and verify delivery-proof inbox/.done/ archival
      const filename = await bus.sendTaskMail({
        taskId: 'BW-102',
        fromAgentId: 'arjun',
        toAgentId: 'kabir',
        speechAct: 'assign',
        subject: 'Start BW-102 worktree implementation',
        body: 'BW-101 is done; proceed with worktree manager.',
      });

      const pendingBefore = await bus.listPendingInbox('kabir');
      expect(pendingBefore.map((p) => p.filename)).toEqual([filename]);

      await bus.markInboxMailConsumed('kabir', filename);
      const pendingAfter = await bus.listPendingInbox('kabir');
      expect(pendingAfter).toHaveLength(0);
      expect(fs.existsSync(path.join(bus.busRoot, 'agents', 'kabir', 'inbox', '.done', filename))).toBe(true);
      const cursor = await bus.getCursor('kabir');
      expect(cursor.lastMailId).toBe(pendingBefore[0]!.mail.id);

      // Verify soft memory cap compaction on agent memory (16 KB)
      const largeEntry = 'X'.repeat(3_000);
      for (let i = 0; i < 8; i += 1) {
        await bus.appendMemory('agent', '## Recent Context', `Note-${i}: ${largeEntry}`, 'kabir');
      }
      const memAfter = await bus.readMemory('agent', 'kabir');
      expect(Buffer.byteLength(memAfter, 'utf8')).toBeLessThanOrEqual(16 * 1024);

      await bus.committer.flush();

      // Corrupt board.json on disk and confirm Git HEAD auto-recovery + quarantine
      const boardJsonPath = path.join(bus.busRoot, 'board.json');
      fs.writeFileSync(boardJsonPath, '{corrupted_by_crash', 'utf8');
      const recoveredBoard = await bus.loadBoard();
      expect(recoveredBoard.tasks.map((t) => t.id)).toEqual(['BW-101', 'BW-102']);
      expect(corruptEvents[0]).toEqual({ file: 'board.json', restoredFromHistory: true });

      // Simulate stale .git/index.lock (>25ms configured stale age) and verify commit recovery
      const staleLockPath = path.join(bus.busRoot, '.git', 'index.lock');
      fs.writeFileSync(staleLockPath, 'locked', 'utf8');
      const pastDate = new Date(Date.now() - 5_000);
      fs.utimesSync(staleLockPath, pastDate, pastDate);

      await bus.appendMemory('company', '## Architecture Decisions', 'Recovered cleanly after stale lock.');
      await bus.committer.flush();
      expect(recoveredLockCount).toBe(1);
      expect(fs.existsSync(staleLockPath)).toBe(false);

      await bus.shutdown();
    }, 20_000);

    it('creates isolated GitStateCommitter repo directly and coalesces commits cleanly', async () => {
      const dir = makeTempDir('bw-committer-');
      tempDirs.push(dir);
      const committer = new GitStateCommitter(dir, { coalesceMs: 30, maxWaitMs: 80 });
      await committer.ensureInitialized();

      fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n', 'utf8');
      const p1 = committer.requestCommit('write a', ['a.txt']);
      fs.writeFileSync(path.join(dir, 'b.txt'), 'two\n', 'utf8');
      const p2 = committer.requestCommit('write b', ['b.txt']);
      await Promise.all([p1, p2]);

      const logOut = execFileSync('git', ['rev-list', '--count', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
      expect(Number.parseInt(logOut, 10)).toBe(1);
      await committer.shutdown();
    });
  });

  describe('WorktreeManager', () => {
    it('unlinks managed node_modules junction before teardown check, retains dirty/unmerged worktrees, and removes clean merged ones', async () => {
      const projectDir = makeTempDir('bw-wt-proj-');
      tempDirs.push(projectDir);
      initGitProjectRepo(projectDir);

      // Simulate shared root node_modules
      const rootModules = path.join(projectDir, 'node_modules');
      fs.mkdirSync(path.join(rootModules, 'fake-pkg'), { recursive: true });
      fs.writeFileSync(path.join(rootModules, 'fake-pkg', 'index.js'), 'module.exports = 1;\n', 'utf8');

      // Note: .gitignore intentionally excludes node_modules ONLY after verify;
      // unlinking managed junction ensures git status never sees node_modules even without .gitignore!
      const mgr = new WorktreeManager(projectDir);

      // 1. Dirty worktree must be retained AND shared node_modules must stay intact
      const dirtyRes = await mgr.ensureWorktree('kabir', 'BW-201', 'main');
      expect(dirtyRes.linkedNodeModules).toBe(true);
      fs.writeFileSync(path.join(dirtyRes.worktreePath, 'uncommitted.ts'), 'export const x = 1;\n', 'utf8');

      const dirtyFinalize = await mgr.finalizeWorktree('kabir', 'BW-201', 'main');
      expect(dirtyFinalize.removed).toBe(false);
      expect(dirtyFinalize.worktreeRetained).toBe(true);
      expect(dirtyFinalize.reason).toMatch(/uncommitted/i);
      expect(fs.existsSync(dirtyRes.worktreePath)).toBe(true);
      expect(fs.existsSync(path.join(dirtyRes.worktreePath, 'node_modules'))).toBe(true);

      // 2. Clean branch with an unmerged commit must also be retained
      const unmergedRes = await mgr.ensureWorktree('priya', 'BW-202', 'main');
      fs.writeFileSync(path.join(unmergedRes.worktreePath, 'feature.ts'), 'export const y = 2;\n', 'utf8');
      execFileSync('git', ['add', 'feature.ts'], { cwd: unmergedRes.worktreePath, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'Unmerged feature commit'], {
        cwd: unmergedRes.worktreePath,
        stdio: 'ignore',
      });

      const unmergedFinalize = await mgr.finalizeWorktree('priya', 'BW-202', 'main');
      expect(unmergedFinalize.removed).toBe(false);
      expect(unmergedFinalize.worktreeRetained).toBe(true);
      expect(unmergedFinalize.reason).toMatch(/unmerged commits/i);

      // 3. Clean worktree at parity with main removes safely without harming shared root node_modules
      const cleanRes = await mgr.ensureWorktree('ananya', 'BW-203', 'main');
      expect(cleanRes.linkedNodeModules).toBe(true);
      const cleanFinalize = await mgr.finalizeWorktree('ananya', 'BW-203', 'main');
      expect(cleanFinalize.removed).toBe(true);
      expect(cleanFinalize.worktreeRetained).toBe(false);
      expect(fs.existsSync(cleanRes.worktreePath)).toBe(false);
      expect(fs.existsSync(path.join(rootModules, 'fake-pkg', 'index.js'))).toBe(true);
    });
  });
});
