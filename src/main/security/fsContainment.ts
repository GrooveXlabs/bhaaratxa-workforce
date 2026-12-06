// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import path from 'node:path';

export type FsContainmentErrorCode =
  | 'INVALID_ROOT'
  | 'INVALID_PATH'
  | 'NULL_BYTE'
  | 'UNC_PATH'
  | 'WIN32_RESERVED_NAME'
  | 'PATH_TRAVERSAL'
  | 'PATH_PROTECTED'
  | 'RACE_DETECTED'
  | 'SYMLINK_ESCAPE'
  | 'DANGLING_SYMLINK'
  | 'NOT_REGULAR_FILE';

/** Typed containment error thrown whenever a path violates sandbox boundaries. */
export class FsContainmentError extends Error {
  readonly code: FsContainmentErrorCode;
  readonly candidatePath: string;

  constructor(code: FsContainmentErrorCode, candidatePath: string, message: string) {
    super(message);
    this.name = 'FsContainmentError';
    this.code = code;
    this.candidatePath = candidatePath;
  }
}

const WIN32_RESERVED_SEGMENT_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function isWithinBase(baseDir: string, candidate: string): boolean {
  const rel = path.relative(baseDir, candidate);
  if (rel === '') {
    return true;
  }
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function assertLexicalPathSafe(candidatePath: string): void {
  if (typeof candidatePath !== 'string' || candidatePath.length === 0) {
    throw new FsContainmentError('INVALID_PATH', String(candidatePath), 'Target path must be a non-empty string.');
  }
  if (candidatePath.includes('\0')) {
    throw new FsContainmentError('NULL_BYTE', candidatePath, 'Target path contains an illegal null byte.');
  }
  if (candidatePath.startsWith('\\\\') || candidatePath.startsWith('//')) {
    throw new FsContainmentError('UNC_PATH', candidatePath, 'UNC and extended Windows device paths are forbidden.');
  }
  if (/^[a-zA-Z]:/.test(candidatePath)) {
    throw new FsContainmentError(
      'PATH_TRAVERSAL',
      candidatePath,
      'Drive-letter and drive-relative paths are forbidden at the containment boundary.',
    );
  }

  const segments = candidatePath.split(/[\\/]+/).filter((seg) => seg.length > 0);
  for (const segment of segments) {
    if (segment.includes(':')) {
      throw new FsContainmentError(
        'INVALID_PATH',
        candidatePath,
        `NTFS alternate data stream or colon syntax rejected in segment "${segment}".`,
      );
    }
    if (segment !== '.' && segment !== '..' && /[.\s]+$/.test(segment)) {
      throw new FsContainmentError(
        'INVALID_PATH',
        candidatePath,
        `Path segment "${segment}" ends with trailing dot or whitespace.`,
      );
    }
    const cleaned = segment.replace(/[.\s]+$/g, '');
    if (WIN32_RESERVED_SEGMENT_RE.test(segment) || WIN32_RESERVED_SEGMENT_RE.test(cleaned)) {
      throw new FsContainmentError(
        'WIN32_RESERVED_NAME',
        candidatePath,
        `Path references forbidden Windows reserved device name "${segment}".`,
      );
    }
  }
}

function canonicalizeRoot(rootDir: string): string {
  if (typeof rootDir !== 'string' || rootDir.length === 0 || rootDir.includes('\0')) {
    throw new FsContainmentError('INVALID_ROOT', String(rootDir), 'Containment root must be a valid directory path.');
  }
  let realRoot: string;
  try {
    realRoot = fs.realpathSync.native(rootDir);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new FsContainmentError('INVALID_ROOT', rootDir, `Containment root cannot be resolved: ${reason}`);
  }
  if (!fs.statSync(realRoot).isDirectory()) {
    throw new FsContainmentError('INVALID_ROOT', rootDir, 'Containment root is not a directory.');
  }
  return realRoot;
}

function resolveWithExistingAncestor(realRoot: string, rawTarget: string): string {
  let cursor = rawTarget;
  const tailSegments: string[] = [];

  while (true) {
    try {
      const canonicalAncestor = fs.realpathSync.native(cursor);
      if (!isWithinBase(realRoot, canonicalAncestor)) {
        throw new FsContainmentError(
          'SYMLINK_ESCAPE',
          rawTarget,
          'Resolved ancestor escapes the allowed containment root.',
        );
      }
      if (tailSegments.length === 0) {
        return canonicalAncestor;
      }
      const rebuilt = path.join(canonicalAncestor, ...tailSegments.reverse());
      if (!isWithinBase(realRoot, rebuilt)) {
        throw new FsContainmentError('PATH_TRAVERSAL', rawTarget, 'Target path escapes containment root.');
      }
      return rebuilt;
    } catch (err) {
      if (err instanceof FsContainmentError) {
        throw err;
      }
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code !== 'ENOENT' && nodeErr.code !== 'ENOTDIR') {
        throw new FsContainmentError(
          'INVALID_PATH',
          rawTarget,
          `Unable to inspect path ancestor "${cursor}": ${nodeErr.message}`,
        );
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        throw new FsContainmentError('PATH_TRAVERSAL', rawTarget, 'Target path has no ancestor inside root.');
      }
      tailSegments.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

function assertNoSymlinkSegments(baseDir: string, targetPath: string): void {
  const rel = path.relative(baseDir, targetPath);
  if (rel === '') {
    return;
  }
  const segments = rel.split(path.sep).filter((seg) => seg.length > 0 && seg !== '.');
  let current = baseDir;

  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    current = path.join(current, segment);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(current);
    } catch (err) {
      const nodeErr = err as NodeJS.ErrnoException;
      if (nodeErr.code === 'ENOENT') {
        return;
      }
      throw new FsContainmentError(
        'INVALID_PATH',
        targetPath,
        `Cannot lstat path segment "${current}": ${nodeErr.message}`,
      );
    }

    if (stat.isSymbolicLink()) {
      const code: FsContainmentErrorCode =
        i === segments.length - 1 || !fs.existsSync(current) ? 'DANGLING_SYMLINK' : 'SYMLINK_ESCAPE';
      throw new FsContainmentError(
        code,
        targetPath,
        `Symbolic link or NTFS junction rejected inside contained path: "${current}".`,
      );
    }
  }
}

/**
 * Four-stage containment resolver:
 * 1. Lexical & Win32 reserved-name/UNC/null-byte guard.
 * 2. Deepest existing ancestor realpath resolution inside canonical root.
 * 3. Per-segment lstat walk rejecting symlinks, NTFS junctions, and dangling links.
 * Returns the canonical resolved path guaranteed inside `rootDir`.
 */
export function safeResolve(rootDir: string, candidatePath: string): string {
  assertLexicalPathSafe(candidatePath);
  const realRoot = canonicalizeRoot(rootDir);

  if (path.isAbsolute(candidatePath)) {
    throw new FsContainmentError(
      'PATH_TRAVERSAL',
      candidatePath,
      'Relative path expected; absolute paths are rejected at the containment boundary.',
    );
  }

  const rawResolved = path.resolve(realRoot, candidatePath);
  if (!isWithinBase(realRoot, rawResolved)) {
    throw new FsContainmentError('PATH_TRAVERSAL', candidatePath, 'Lexical path traversal outside root rejected.');
  }

  // Stage 3 on raw segments catches symlinks and dangling links before ancestor fallback.
  assertNoSymlinkSegments(realRoot, rawResolved);

  // Stage 2 re-verifies canonicalized existing ancestor plus creation tail.
  const canonicalTarget = resolveWithExistingAncestor(realRoot, rawResolved);
  assertNoSymlinkSegments(realRoot, canonicalTarget);
  return canonicalTarget;
}

/**
 * Resolves `candidatePath` inside `rootDir` and opens it with `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`
 * (where supported by the host kernel), verifying `fstatSync(fd).isFile()` before reading UTF-8 text.
 */
export function readContainedText(rootDir: string, candidatePath: string, maxBytes = 8 * 1024 * 1024): string {
  const safePath = safeResolve(rootDir, candidatePath);
  const flags =
    fs.constants.O_RDONLY |
    (fs.constants.O_NOFOLLOW ?? 0) |
    (fs.constants.O_NONBLOCK ?? 0);

  let fd: number;
  try {
    fd = fs.openSync(safePath, flags);
  } catch (err) {
    const nodeErr = err as NodeJS.ErrnoException;
    if (nodeErr.code === 'ELOOP' || nodeErr.code === 'EMLINK') {
      throw new FsContainmentError('SYMLINK_ESCAPE', candidatePath, `Kernel rejected symlink open on "${safePath}".`);
    }
    throw err;
  }

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new FsContainmentError(
        'NOT_REGULAR_FILE',
        candidatePath,
        `Refusing non-regular file target "${safePath}".`,
      );
    }
    if (stat.size > maxBytes) {
      throw new FsContainmentError(
        'INVALID_PATH',
        candidatePath,
        `File exceeds maximum allowed read size (${stat.size} > ${maxBytes} bytes).`,
      );
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

const PROTECTED_ROOT_DIRS = new Set(['.git', '.bhaaratxa', '.bhaaratxa-worktrees']);
const PROTECTED_ENV_RE = /^\.env(?:\.|$)/i;

/**
 * Resolves a writable/deletable path inside a task worktree while blocking sensitive
 * internals (`.git` file or folder, `.bhaaratxa/`, `.bhaaratxa-worktrees/`, `.env*`).
 */
export function assertMutableWorktreePath(worktreeRoot: string, candidatePath: string): string {
  const safePath = safeResolve(worktreeRoot, candidatePath);
  const realRoot = canonicalizeRoot(worktreeRoot);
  const rel = path.relative(realRoot, safePath);
  const segments = rel.split(path.sep).filter((seg) => seg.length > 0 && seg !== '.');

  if (segments.length === 0) {
    throw new FsContainmentError('PATH_PROTECTED', candidatePath, 'Refusing mutation on worktree root directory.');
  }

  for (let i = 0; i < segments.length; i += 1) {
    const segLower = segments[i]!.toLowerCase();
    if (PROTECTED_ROOT_DIRS.has(segLower)) {
      throw new FsContainmentError(
        'PATH_PROTECTED',
        candidatePath,
        `Refusing mutation inside protected internal path segment "${segments[i]}".`,
      );
    }
    if (i === segments.length - 1 && PROTECTED_ENV_RE.test(segments[i]!)) {
      throw new FsContainmentError(
        'PATH_PROTECTED',
        candidatePath,
        `Refusing mutation on protected environment secret file "${segments[i]}".`,
      );
    }
  }

  return safePath;
}

/**
 * Deletes a single regular file inside `worktreeRoot` after asserting containment and verifying
 * parent + target `(dev, ino)` identity across lstat checks to defeat directory-swap races.
 */
export function deleteContainedFile(worktreeRoot: string, candidatePath: string): { safePath: string; bytesDeleted: number } {
  const safePath = assertMutableWorktreePath(worktreeRoot, candidatePath);
  const parentDir = path.dirname(safePath);

  const parentBefore = fs.lstatSync(parentDir);
  const targetBefore = fs.lstatSync(safePath);
  if (targetBefore.isSymbolicLink()) {
    throw new FsContainmentError('SYMLINK_ESCAPE', candidatePath, 'Refusing to unlink a symbolic link target.');
  }
  if (!targetBefore.isFile()) {
    throw new FsContainmentError('NOT_REGULAR_FILE', candidatePath, 'delete_file only supports regular files, not directories.');
  }

  const recheckPath = assertMutableWorktreePath(worktreeRoot, candidatePath);
  const parentAfter = fs.lstatSync(path.dirname(recheckPath));
  const targetAfter = fs.lstatSync(recheckPath);

  if (
    parentBefore.dev !== parentAfter.dev ||
    parentBefore.ino !== parentAfter.ino ||
    targetBefore.dev !== targetAfter.dev ||
    targetBefore.ino !== targetAfter.ino
  ) {
    throw new FsContainmentError(
      'RACE_DETECTED',
      candidatePath,
      'Parent directory or file inode changed between verification and unlink; aborted.',
    );
  }

  fs.unlinkSync(recheckPath);
  return { safePath: recheckPath, bytesDeleted: targetAfter.size };
}
