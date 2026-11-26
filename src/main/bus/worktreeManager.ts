/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { safeResolve } from '../security/fsContainment';

export interface WorktreeProvisionResult {
  worktreePath: string;
  branchName: string;
  linkedNodeModules: boolean;
}

export interface WorktreeFinalizeResult {
  removed: boolean;
  worktreeRetained: boolean;
  worktreePath: string;
  branchName: string;
  reason?: string;
}

export interface WorktreeMergeResult {
  merged: boolean;
  targetBranch: string;
  branchName: string;
  autoCommitted: boolean;
  conflict: boolean;
  removed: boolean;
  reason?: string;
}

const SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const GIT_TIMEOUT_MS = 15_000;
const WORKTREE_ROOT_DIR = '.bhaaratxa-worktrees';
const EXCLUDE_ENTRIES = ['.bhaaratxa/', '.bhaaratxa-worktrees/'];

interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

function runGit(cwd: string, args: string[]): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({ ok: false, stdout: stdout ?? '', stderr: stderr || err.message });
          return;
        }
        resolve({ ok: true, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

function assertSafeSlug(value: string, label: string): void {
  if (!SLUG_RE.test(value) || value.includes('..')) {
    throw new Error(`Invalid ${label} "${value}": must match safe identifier rules.`);
  }
}

/**
 * Idempotently registers `.bhaaratxa/` and `.bhaaratxa-worktrees/` in `.git/info/exclude`
 * of `projectRoot` so developer `.gitignore` files remain untouched.
 */
export async function registerGitInfoExclude(projectRoot: string): Promise<boolean> {
  const gitDir = path.join(projectRoot, '.git');
  if (!fs.existsSync(gitDir)) {
    return false;
  }

  const infoDir = path.join(gitDir, 'info');
  await fs.promises.mkdir(infoDir, { recursive: true });
  const excludeFile = path.join(infoDir, 'exclude');

  let existing = '';
  try {
    existing = await fs.promises.readFile(excludeFile, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  const existingLines = new Set(
    existing
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );

  const missing = EXCLUDE_ENTRIES.filter((entry) => !existingLines.has(entry));
  if (missing.length === 0) {
    return false;
  }

  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  const addition = `${prefix}# Bhaaratxa Workforce local bus & worktrees\n${missing.join('\n')}\n`;
  await fs.promises.appendFile(excludeFile, addition, 'utf8');
  return true;
}

export interface GitWorkspaceProbe {
  isGitRepo: boolean;
  hasHeadCommit: boolean;
  defaultBranch: string | null;
}

const MAX_WORKTREE_DIFF_BYTES = 32 * 1024;

/** Inspects whether `projectRoot` is a Git repository with at least one commit and returns its active branch. */
export async function probeGitWorkspace(projectRoot: string): Promise<GitWorkspaceProbe> {
  if (!fs.existsSync(projectRoot)) {
    return { isGitRepo: false, hasHeadCommit: false, defaultBranch: null };
  }
  const inside = await runGit(projectRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok || inside.stdout.trim() !== 'true') {
    return { isGitRepo: false, hasHeadCommit: false, defaultBranch: null };
  }
  const headCheck = await runGit(projectRoot, ['rev-parse', '--verify', 'HEAD']);
  if (!headCheck.ok) {
    return { isGitRepo: true, hasHeadCommit: false, defaultBranch: null };
  }
  const branchRes = await runGit(projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchRes.ok ? branchRes.stdout.trim() : null;
  return {
    isGitRepo: true,
    hasHeadCommit: true,
    defaultBranch: branch && branch.length > 0 ? branch : null,
  };
}

/**
 * Manages isolated per-task Git worktrees under `.bhaaratxa-worktrees/<agentId>-<taskId>`
 * with shared dependency junction safety and fail-safe dirty/unmerged retention checks.
 */
export class WorktreeManager {
  private readonly projectRoot: string;

  constructor(projectRoot: string) {
    this.projectRoot = path.resolve(projectRoot);
  }

  buildWorktreeRelativePath(agentId: string, taskId: string): string {
    assertSafeSlug(agentId, 'agentId');
    assertSafeSlug(taskId, 'taskId');
    return path.posix.join(WORKTREE_ROOT_DIR, `${agentId}-${taskId}`);
  }

  buildBranchName(agentId: string, taskId: string): string {
    assertSafeSlug(agentId, 'agentId');
    assertSafeSlug(taskId, 'taskId');
    return `bw/${agentId}/${taskId}`;
  }

  async ensureWorktree(
    agentId: string,
    taskId: string,
    baseBranch = 'HEAD',
    options: { linkSharedDependencies?: boolean } = {},
  ): Promise<WorktreeProvisionResult> {
    assertSafeSlug(agentId, 'agentId');
    assertSafeSlug(taskId, 'taskId');
    if (baseBranch !== 'HEAD' && !/^[a-zA-Z0-9._/-]+$/.test(baseBranch)) {
      throw new Error(`Invalid base branch ref "${baseBranch}".`);
    }

    await fs.promises.mkdir(path.join(this.projectRoot, WORKTREE_ROOT_DIR), { recursive: true });
    const relPath = this.buildWorktreeRelativePath(agentId, taskId);
    const worktreePath = safeResolve(this.projectRoot, relPath);
    const branchName = this.buildBranchName(agentId, taskId);

    if (!fs.existsSync(worktreePath)) {
      const branchExists = await runGit(this.projectRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`]);
      const addArgs = branchExists.ok
        ? ['worktree', 'add', worktreePath, branchName]
        : ['worktree', 'add', '-b', branchName, worktreePath, baseBranch];

      const res = await runGit(this.projectRoot, addArgs);
      if (!res.ok) {
        throw new Error(`Failed creating git worktree "${worktreePath}": ${res.stderr}`);
      }
    }

    const linkedNodeModules = options.linkSharedDependencies !== false
      ? await this.linkSharedNodeModules(worktreePath)
      : false;

    return { worktreePath, branchName, linkedNodeModules };
  }

  /**
   * Unlinks managed `node_modules` junction first, then inspects `git status --porcelain`
   * and unmerged commit count relative to `baseBranch`. Refuses teardown and re-links
   * dependencies whenever dirty edits, unmerged commits, or Git inspection failures occur.
   */
  async finalizeWorktree(
    agentId: string,
    taskId: string,
    baseBranch = 'main',
  ): Promise<WorktreeFinalizeResult> {
    assertSafeSlug(agentId, 'agentId');
    assertSafeSlug(taskId, 'taskId');

    const relPath = this.buildWorktreeRelativePath(agentId, taskId);
    const worktreePath = safeResolve(this.projectRoot, relPath);
    const branchName = this.buildBranchName(agentId, taskId);

    if (!fs.existsSync(worktreePath)) {
      return { removed: false, worktreeRetained: false, worktreePath, branchName, reason: 'missing' };
    }

    const hadManagedLink = await this.unlinkManagedNodeModules(worktreePath);

    const statusRes = await runGit(worktreePath, ['status', '--porcelain']);
    if (!statusRes.ok) {
      if (hadManagedLink) await this.linkSharedNodeModules(worktreePath);
      return {
        removed: false,
        worktreeRetained: true,
        worktreePath,
        branchName,
        reason: `git status check failed: ${statusRes.stderr.trim()}`,
      };
    }

    if (statusRes.stdout.trim().length > 0) {
      if (hadManagedLink) await this.linkSharedNodeModules(worktreePath);
      return {
        removed: false,
        worktreeRetained: true,
        worktreePath,
        branchName,
        reason: 'uncommitted working tree modifications detected',
      };
    }

    const unmergedRes = await runGit(worktreePath, ['rev-list', '--count', `${baseBranch}..HEAD`]);
    if (!unmergedRes.ok) {
      if (hadManagedLink) await this.linkSharedNodeModules(worktreePath);
      return {
        removed: false,
        worktreeRetained: true,
        worktreePath,
        branchName,
        reason: `git rev-list verification failed: ${unmergedRes.stderr.trim()}`,
      };
    }

    const unmergedCount = Number.parseInt(unmergedRes.stdout.trim(), 10);
    if (!Number.isFinite(unmergedCount) || unmergedCount > 0) {
      if (hadManagedLink) await this.linkSharedNodeModules(worktreePath);
      return {
        removed: false,
        worktreeRetained: true,
        worktreePath,
        branchName,
        reason: `unmerged commits present (${unmergedRes.stdout.trim()})`,
      };
    }

    const removeRes = await runGit(this.projectRoot, ['worktree', 'remove', worktreePath]);
    if (!removeRes.ok) {
      if (hadManagedLink) await this.linkSharedNodeModules(worktreePath);
      return {
        removed: false,
        worktreeRetained: true,
        worktreePath,
        branchName,
        reason: `git worktree remove failed: ${removeRes.stderr.trim()}`,
      };
    }

    return { removed: true, worktreeRetained: false, worktreePath, branchName };
  }

  /** Reads bounded `git status --short` and `git diff` for inspection inside the UI drawer. */
  async readWorktreeDiff(
    agentId: string,
    taskId: string,
  ): Promise<{ exists: boolean; branchName: string; worktreePath: string; statusShort: string; diffText: string; truncated: boolean }> {
    assertSafeSlug(agentId, 'agentId');
    assertSafeSlug(taskId, 'taskId');
    const relPath = this.buildWorktreeRelativePath(agentId, taskId);
    const worktreePath = safeResolve(this.projectRoot, relPath);
    const branchName = this.buildBranchName(agentId, taskId);

    if (!fs.existsSync(worktreePath)) {
      return { exists: false, branchName, worktreePath, statusShort: '', diffText: '', truncated: false };
    }

    const statusRes = await runGit(worktreePath, ['status', '--short']);
    const diffRes = await runGit(worktreePath, ['diff', 'HEAD']);
    const rawDiff = diffRes.ok ? diffRes.stdout : diffRes.stderr;
    const truncated = Buffer.byteLength(rawDiff, 'utf8') > MAX_WORKTREE_DIFF_BYTES;
    const diffText = truncated ? Buffer.from(rawDiff, 'utf8').subarray(0, MAX_WORKTREE_DIFF_BYTES).toString('utf8') : rawDiff;

    return {
      exists: true,
      branchName,
      worktreePath,
      statusShort: statusRes.ok ? statusRes.stdout.trim() : statusRes.stderr.trim(),
      diffText,
      truncated,
    };
  }

  /**
   * Auto-commits any pending edits in the isolated task worktree onto `bw/<agentId>/<taskId>`,
   * merges `--no-ff` into `targetBranch`, aborts cleanly on conflict, and prunes worktree + branch on success.
   */
  async mergeWorktreeToBase(
    agentId: string,
    taskId: string,
    targetBranch?: string,
  ): Promise<WorktreeMergeResult> {
    assertSafeSlug(agentId, 'agentId');
    assertSafeSlug(taskId, 'taskId');

    const probe = await probeGitWorkspace(this.projectRoot);
    const resolvedTarget =
      targetBranch && targetBranch !== 'HEAD'
        ? targetBranch
        : probe.defaultBranch && probe.defaultBranch !== 'HEAD'
          ? probe.defaultBranch
          : 'HEAD';

    const relPath = this.buildWorktreeRelativePath(agentId, taskId);
    const worktreePath = safeResolve(this.projectRoot, relPath);
    const branchName = this.buildBranchName(agentId, taskId);

    if (!probe.isGitRepo || !probe.hasHeadCommit) {
      return {
        merged: false,
        targetBranch: resolvedTarget,
        branchName,
        autoCommitted: false,
        conflict: false,
        removed: false,
        reason: 'Workspace is not an initialized Git repository with commits.',
      };
    }

    const worktreeExists = fs.existsSync(worktreePath);
    const branchRefRes = await runGit(this.projectRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`]);
    if (!worktreeExists && !branchRefRes.ok) {
      return {
        merged: false,
        targetBranch: resolvedTarget,
        branchName,
        autoCommitted: false,
        conflict: false,
        removed: false,
        reason: `Worktree and branch "${branchName}" no longer exist.`,
      };
    }

    const hadManagedLink = worktreeExists ? await this.unlinkManagedNodeModules(worktreePath) : false;
    let autoCommitted = false;

    try {
      if (worktreeExists) {
        const wtStatus = await runGit(worktreePath, ['status', '--porcelain']);
        if (wtStatus.ok && wtStatus.stdout.trim().length > 0) {
          const addRes = await runGit(worktreePath, ['add', '-A']);
          if (!addRes.ok) {
            throw new Error(`git add failed in worktree: ${addRes.stderr.trim()}`);
          }

          const [nameCfg, emailCfg] = await Promise.all([
            runGit(worktreePath, ['config', 'user.name']),
            runGit(worktreePath, ['config', 'user.email']),
          ]);
          const commitArgs: string[] = [];
          if (!nameCfg.ok || !nameCfg.stdout.trim()) {
            commitArgs.push('-c', 'user.name=Bhaaratxa Workforce');
          }
          if (!emailCfg.ok || !emailCfg.stdout.trim()) {
            commitArgs.push('-c', 'user.email=agent@bhaaratxa.local');
          }
          commitArgs.push('commit', '-m', `chore(${taskId}): snapshot agent worktree edits`);

          const commitRes = await runGit(worktreePath, commitArgs);
          if (!commitRes.ok) {
            throw new Error(`git commit failed in worktree: ${(commitRes.stderr || commitRes.stdout).trim()}`);
          }
          autoCommitted = true;
        }
      }

      const mergeHeadCheck = await runGit(this.projectRoot, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
      if (mergeHeadCheck.ok) {
        if (worktreeExists && hadManagedLink) await this.linkSharedNodeModules(worktreePath);
        return {
          merged: false,
          targetBranch: resolvedTarget,
          branchName,
          autoCommitted,
          conflict: true,
          removed: false,
          reason: 'Base repository has an unfinished merge (MERGE_HEAD). Resolve or abort it before merging.',
        };
      }

      const mainTrackedDirty = await runGit(this.projectRoot, ['status', '--porcelain', '--untracked-files=no']);
      if (mainTrackedDirty.ok && mainTrackedDirty.stdout.trim().length > 0) {
        if (worktreeExists && hadManagedLink) await this.linkSharedNodeModules(worktreePath);
        return {
          merged: false,
          targetBranch: resolvedTarget,
          branchName,
          autoCommitted,
          conflict: false,
          removed: false,
          reason: 'Base repository has uncommitted tracked edits. Commit or stash them before merging.',
        };
      }

      if (resolvedTarget !== 'HEAD') {
        const currentBranchRes = await runGit(this.projectRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
        const currentBranch = currentBranchRes.ok ? currentBranchRes.stdout.trim() : '';
        if (currentBranch !== resolvedTarget) {
          const checkoutRes = await runGit(this.projectRoot, ['checkout', resolvedTarget]);
          if (!checkoutRes.ok) {
            if (worktreeExists && hadManagedLink) await this.linkSharedNodeModules(worktreePath);
            return {
              merged: false,
              targetBranch: resolvedTarget,
              branchName,
              autoCommitted,
              conflict: false,
              removed: false,
              reason: `Could not switch base repo to branch "${resolvedTarget}": ${checkoutRes.stderr.trim()}`,
            };
          }
        }
      }

      const aheadRes = await runGit(this.projectRoot, ['rev-list', '--count', `${resolvedTarget}..${branchName}`]);
      const aheadCount = aheadRes.ok ? Number.parseInt(aheadRes.stdout.trim(), 10) : 1;
      if (aheadRes.ok && Number.isFinite(aheadCount) && aheadCount === 0) {
        if (worktreeExists) {
          const rmRes = await runGit(this.projectRoot, ['worktree', 'remove', '--force', worktreePath]);
          if (!rmRes.ok && fs.existsSync(worktreePath)) {
            await fs.promises.rm(worktreePath, { recursive: true, force: true });
            await runGit(this.projectRoot, ['worktree', 'prune']);
          }
        }
        await runGit(this.projectRoot, ['branch', '-d', branchName]);
        return {
          merged: true,
          targetBranch: resolvedTarget,
          branchName,
          autoCommitted: false,
          conflict: false,
          removed: true,
          reason: 'No new commits on branch; worktree cleaned up.',
        };
      }

      const mergeRes = await runGit(this.projectRoot, [
        'merge',
        '--no-ff',
        '-m',
        `Merge ${branchName} (task ${taskId})`,
        branchName,
      ]);

      if (!mergeRes.ok) {
        await runGit(this.projectRoot, ['merge', '--abort']);
        if (worktreeExists && hadManagedLink) {
          await this.linkSharedNodeModules(worktreePath);
        }
        const combinedMsg = `${mergeRes.stdout}\n${mergeRes.stderr}`.trim();
        return {
          merged: false,
          targetBranch: resolvedTarget,
          branchName,
          autoCommitted,
          conflict: /conflict|automatic merge failed|unmerged/i.test(combinedMsg),
          removed: false,
          reason: combinedMsg || 'Git merge failed cleanly and was aborted.',
        };
      }

      if (worktreeExists) {
        const rmRes = await runGit(this.projectRoot, ['worktree', 'remove', '--force', worktreePath]);
        if (!rmRes.ok && fs.existsSync(worktreePath)) {
          await fs.promises.rm(worktreePath, { recursive: true, force: true });
          await runGit(this.projectRoot, ['worktree', 'prune']);
        }
      }
      await runGit(this.projectRoot, ['branch', '-d', branchName]);

      return {
        merged: true,
        targetBranch: resolvedTarget,
        branchName,
        autoCommitted,
        conflict: false,
        removed: true,
      };
    } catch (err) {
      if (worktreeExists && hadManagedLink) {
        await this.linkSharedNodeModules(worktreePath).catch(() => undefined);
      }
      return {
        merged: false,
        targetBranch: resolvedTarget,
        branchName,
        autoCommitted,
        conflict: false,
        removed: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** Forcefully discards an isolated task worktree and deletes its branch without touching base HEAD. */
  async discardWorktree(agentId: string, taskId: string): Promise<WorktreeFinalizeResult> {
    assertSafeSlug(agentId, 'agentId');
    assertSafeSlug(taskId, 'taskId');

    const relPath = this.buildWorktreeRelativePath(agentId, taskId);
    const worktreePath = safeResolve(this.projectRoot, relPath);
    const branchName = this.buildBranchName(agentId, taskId);

    if (fs.existsSync(worktreePath)) {
      await this.unlinkManagedNodeModules(worktreePath);
      const rmRes = await runGit(this.projectRoot, ['worktree', 'remove', '--force', worktreePath]);
      if (!rmRes.ok && fs.existsSync(worktreePath)) {
        await fs.promises.rm(worktreePath, { recursive: true, force: true });
        await runGit(this.projectRoot, ['worktree', 'prune']);
      }
    }
    await runGit(this.projectRoot, ['branch', '-D', branchName]);

    return {
      removed: true,
      worktreeRetained: false,
      worktreePath,
      branchName,
    };
  }

  private async linkSharedNodeModules(worktreePath: string): Promise<boolean> {
    const rootNodeModules = path.join(this.projectRoot, 'node_modules');
    if (!fs.existsSync(rootNodeModules)) {
      return false;
    }

    const wtNodeModules = path.join(worktreePath, 'node_modules');
    if (fs.existsSync(wtNodeModules)) {
      return this.isManagedNodeModulesLink(wtNodeModules, rootNodeModules);
    }

    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.promises.symlink(rootNodeModules, wtNodeModules, linkType);
    return true;
  }

  private async unlinkManagedNodeModules(worktreePath: string): Promise<boolean> {
    const rootNodeModules = path.join(this.projectRoot, 'node_modules');
    const wtNodeModules = path.join(worktreePath, 'node_modules');

    if (!(await this.isManagedNodeModulesLink(wtNodeModules, rootNodeModules))) {
      return false;
    }

    await fs.promises.unlink(wtNodeModules);
    return true;
  }

  private async isManagedNodeModulesLink(wtNodeModules: string, rootNodeModules: string): Promise<boolean> {
    try {
      const st = await fs.promises.lstat(wtNodeModules);
      if (!st.isSymbolicLink()) {
        return false;
      }
      if (!fs.existsSync(rootNodeModules)) {
        return true;
      }
      const [wtReal, rootReal] = await Promise.all([
        fs.promises.realpath(wtNodeModules),
        fs.promises.realpath(rootNodeModules),
      ]);
      return wtReal.toLowerCase() === rootReal.toLowerCase();
    } catch {
      return false;
    }
  }
}
