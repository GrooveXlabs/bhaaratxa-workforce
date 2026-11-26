/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface GitCommitterOptions {
  coalesceMs?: number;
  maxWaitMs?: number;
  stepTimeoutMs?: number;
  staleLockAgeMs?: number;
  gcEveryCommits?: number;
  onLockRecovered?: (lockPath: string, ageMs: number) => Promise<void> | void;
  onCommitCompleted?: (hash: string | null, reason: string) => Promise<void> | void;
}

interface ExecGitResult {
  code: number;
  stdout: string;
  stderr: string;
}

const DEFAULT_COALESCE_MS = 750;
const DEFAULT_MAX_WAIT_MS = 3_000;
const DEFAULT_STEP_TIMEOUT_MS = 15_000;
const DEFAULT_STALE_LOCK_AGE_MS = 30_000;
const DEFAULT_GC_INTERVAL_COMMITS = 50;
const MAX_ACTIVE_LOCK_RETRIES = 4;
const ACTIVE_LOCK_BACKOFF_BASE_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function killProcessTree(pid: number): void {
  if (pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.unref();
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Process already exited.
    }
  }
}

function buildSanitizedGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  };
}

function isIndexLockError(stderr: string): boolean {
  return /index\.lock/i.test(stderr) && /(file exists|unable to create|another git process)/i.test(stderr);
}

/**
 * Single-writer serialized Git commit queue for `.bhaaratxa/`.
 * Coalesces rapid bus mutations (750 ms window / 3,000 ms max-wait), guards against hanging
 * processes (`15 s` step timeout + tree kill), and recovers stale `.git/index.lock` files.
 */
export class GitStateCommitter {
  private readonly repoDir: string;
  private readonly coalesceMs: number;
  private readonly maxWaitMs: number;
  private readonly stepTimeoutMs: number;
  private readonly staleLockAgeMs: number;
  private readonly gcEveryCommits: number;
  private readonly onLockRecovered?: GitCommitterOptions['onLockRecovered'];
  private readonly onCommitCompleted?: GitCommitterOptions['onCommitCompleted'];

  private queueChain: Promise<void> = Promise.resolve();
  private activeChildPid: number | null = null;
  private shuttingDown = false;
  private commitsSinceGc = 0;

  private pendingReasons: string[] = [];
  private pendingPaths = new Set<string>();
  private batchTimer: ReturnType<typeof setTimeout> | null = null;
  private firstPendingAtMs: number | null = null;
  private pendingResolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

  constructor(repoDir: string, options: GitCommitterOptions = {}) {
    this.repoDir = repoDir;
    this.coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS;
    this.maxWaitMs = options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.stepTimeoutMs = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
    this.staleLockAgeMs = options.staleLockAgeMs ?? DEFAULT_STALE_LOCK_AGE_MS;
    this.gcEveryCommits = options.gcEveryCommits ?? DEFAULT_GC_INTERVAL_COMMITS;
    this.onLockRecovered = options.onLockRecovered;
    this.onCommitCompleted = options.onCommitCompleted;
  }

  /** Ensures `.bhaaratxa/` has an initialized local Git repository without touching global Git config. */
  async ensureInitialized(): Promise<void> {
    await fs.promises.mkdir(this.repoDir, { recursive: true });
    const gitDir = path.join(this.repoDir, '.git');
    if (!fs.existsSync(gitDir)) {
      const initRes = await this.execGit(['init', '-b', 'main']);
      if (initRes.code !== 0) {
        const fallback = await this.execGit(['init']);
        if (fallback.code !== 0) {
          throw new Error(`Failed to initialize state repository: ${fallback.stderr}`);
        }
      }
      await this.execGit(['config', '--local', 'user.name', 'Bhaaratxa Workforce Bus']);
      await this.execGit(['config', '--local', 'user.email', 'bus@bhaaratxa.local']);
    }
  }

  /** Enqueues a reason and optional paths into the coalesced FIFO commit pipeline. */
  requestCommit(reason: string, relPaths?: readonly string[]): Promise<void> {
    if (this.shuttingDown) {
      return Promise.resolve();
    }

    this.pendingReasons.push(reason);
    if (relPaths) {
      for (const rel of relPaths) {
        this.pendingPaths.add(rel);
      }
    }

    const now = Date.now();
    if (this.firstPendingAtMs === null) {
      this.firstPendingAtMs = now;
    }

    return new Promise<void>((resolve, reject) => {
      this.pendingResolvers.push({ resolve, reject });

      if (this.coalesceMs <= 0) {
        this.triggerBatchFlush();
        return;
      }

      if (this.batchTimer !== null) {
        clearTimeout(this.batchTimer);
      }

      const elapsed = now - (this.firstPendingAtMs ?? now);
      const remainingCeiling = Math.max(0, this.maxWaitMs - elapsed);
      const delay = Math.min(this.coalesceMs, remainingCeiling);

      this.batchTimer = setTimeout(() => {
        this.triggerBatchFlush();
      }, delay);
    });
  }

  /** Immediately triggers any coalesced commit batch and awaits full queue drain. */
  async flush(): Promise<void> {
    if (this.pendingResolvers.length > 0) {
      this.triggerBatchFlush();
    }
    await this.queueChain;
  }

  /** Cancels timers, stops accepting new commits, kills active child trees if stuck, and drains. */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }
    if (this.activeChildPid !== null) {
      killProcessTree(this.activeChildPid);
      this.activeChildPid = null;
    }
    for (const waiter of this.pendingResolvers.splice(0)) {
      waiter.resolve();
    }
    this.pendingReasons = [];
    this.pendingPaths.clear();
    this.firstPendingAtMs = null;
    await this.queueChain.catch(() => undefined);
  }

  /** Reads last committed state from `HEAD:<relPath>` when recovering from disk corruption. */
  async readHeadFile(relPath: string): Promise<string | null> {
    const normalized = relPath.replace(/\\/g, '/');
    const res = await this.execGit(['show', `HEAD:${normalized}`]);
    if (res.code !== 0) {
      return null;
    }
    return res.stdout;
  }

  private triggerBatchFlush(): void {
    if (this.batchTimer !== null) {
      clearTimeout(this.batchTimer);
      this.batchTimer = null;
    }

    const reasons = this.pendingReasons.splice(0);
    const paths = [...this.pendingPaths];
    const waiters = this.pendingResolvers.splice(0);
    this.pendingPaths.clear();
    this.firstPendingAtMs = null;

    if (waiters.length === 0) {
      return;
    }

    const combinedReason = reasons.length <= 3
      ? reasons.join(' | ')
      : `${reasons.slice(0, 3).join(' | ')} (+${reasons.length - 3} more)`;

    const task = this.queueChain.then(async () => {
      await this.commitSerializedWithLockRecovery(combinedReason, paths);
    });

    this.queueChain = task.catch(() => undefined);
    task.then(
      () => {
        for (const w of waiters) w.resolve();
      },
      (err) => {
        const wrapped = err instanceof Error ? err : new Error(String(err));
        for (const w of waiters) w.reject(wrapped);
      },
    );
  }

  private async commitSerializedWithLockRecovery(reason: string, relPaths: string[]): Promise<void> {
    const status = await this.execGit(['status', '--porcelain']);
    if (status.code !== 0) {
      throw new Error(`Git status failed: ${status.stderr}`);
    }
    if (status.stdout.trim().length === 0) {
      return;
    }

    const addArgs = relPaths.length > 0 ? ['add', '--', ...relPaths] : ['add', '-A'];
    await this.runWithIndexLockRetry(addArgs);

    const stagedDiff = await this.execGit(['diff', '--cached', '--quiet']);
    if (stagedDiff.code === 0) {
      return;
    }

    const message = `[bus] ${reason.replace(/\r?\n/g, ' ').slice(0, 180)}`;
    await this.runWithIndexLockRetry(['commit', '-m', message, '--no-gpg-sign']);

    const head = await this.execGit(['rev-parse', '--short', 'HEAD']);
    const hash = head.code === 0 ? head.stdout.trim() : null;
    await this.onCommitCompleted?.(hash, reason);

    this.commitsSinceGc += 1;
    if (this.commitsSinceGc >= this.gcEveryCommits && this.pendingResolvers.length === 0) {
      this.commitsSinceGc = 0;
      await this.execGit(['gc', '--auto']);
    }
  }

  private async runWithIndexLockRetry(args: string[]): Promise<void> {
    const lockPath = path.join(this.repoDir, '.git', 'index.lock');
    let recoveredStaleOnce = false;

    for (let attempt = 1; attempt <= MAX_ACTIVE_LOCK_RETRIES + 1; attempt += 1) {
      const res = await this.execGit(args);
      if (res.code === 0) {
        return;
      }

      if (!isIndexLockError(res.stderr)) {
        throw new Error(`git ${args[0]} failed (exit ${res.code}): ${res.stderr.trim()}`);
      }

      let lockStat: fs.Stats | null = null;
      try {
        lockStat = await fs.promises.stat(lockPath);
      } catch {
        lockStat = null;
      }

      if (lockStat) {
        const ageMs = Date.now() - lockStat.mtimeMs;
        if (ageMs >= this.staleLockAgeMs && !recoveredStaleOnce && this.activeChildPid === null) {
          recoveredStaleOnce = true;
          await fs.promises.unlink(lockPath).catch(() => undefined);
          await this.onLockRecovered?.(lockPath, ageMs);
          continue;
        }
      }

      if (attempt <= MAX_ACTIVE_LOCK_RETRIES) {
        await sleep(ACTIVE_LOCK_BACKOFF_BASE_MS * attempt);
        continue;
      }

      throw new Error(`git ${args[0]} aborted after index.lock contention: ${res.stderr.trim()}`);
    }
  }

  private execGit(args: string[]): Promise<ExecGitResult> {
    return new Promise((resolve, reject) => {
      const child = spawn('git', args, {
        cwd: this.repoDir,
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
        env: buildSanitizedGitEnv(),
      });

      this.activeChildPid = child.pid ?? null;
      let stdout = '';
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) {
          killProcessTree(child.pid);
        }
      }, this.stepTimeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        if (this.activeChildPid === child.pid) {
          this.activeChildPid = null;
        }
        reject(err);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        if (this.activeChildPid === child.pid) {
          this.activeChildPid = null;
        }
        if (timedOut) {
          resolve({ code: 124, stdout, stderr: `${stderr}\nGit step timed out after ${this.stepTimeoutMs}ms` });
          return;
        }
        resolve({ code: code ?? 1, stdout, stderr });
      });
    });
  }
}
