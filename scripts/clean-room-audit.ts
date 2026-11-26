/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface CleanRoomAuditReport {
  targetRoot: string;
  workspaceRoot: string;
  workspaceFilesScanned: number;
  targetSourceFilesScanned: number;
  targetAssetFilesScanned: number;
  targetCssPropsScanned: number;
  verbatim3LineCodeHits: Array<{ targetFile: string; workspaceFile: string; preview: string }>;
  copiedCommentHits: Array<{ targetFile: string; workspaceFile: string; comment: string }>;
  copiedCssTokenHits: Array<{ token: string; workspaceFile: string }>;
  copiedAssetBinaryHits: Array<{ workspaceFile: string; matchedTargetFile?: string; sha256: string }>;
  personaOrBrandLeaks: Array<{ workspaceFile: string; line: number; match: string }>;
  manifestViolations: string[];
  passed: boolean;
}

const DEFAULT_TARGET_ROOT = 'C:/temp/rea-target/munder-difflin';
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'out', 'release', '.vite']);
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.css', '.scss', '.html']);
const ASSET_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.ico',
  '.mp3', '.wav', '.ogg', '.ttf', '.woff', '.woff2', '.tmj', '.tiled-project',
]);

const LEAK_WORD_PATTERNS = [
  'Dund' + 'er',
  'Miff' + 'lin',
  'Schr' + 'ute',
  'Halp' + 'ert',
  'Bee' + 'sly',
  'Van' + 'ce',
  'Lime' + 'Zu',
  'office-tile' + 'set',
  'a5-off' + 'ice',
  'interiors\\.png',
  'office\\.tmj',
  'cast' + 'Roster',
  'fff' + '8e7',
  '1a1' + '320',
  'd96' + 'a62',
];
const LEAK_REGEX = new RegExp(`\\b(?:${LEAK_WORD_PATTERNS.join('|')})\\b`, 'i');

function walkFiles(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  const results: string[] = [];
  const entries = fs.readdirSync(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function extractSubstantialComments(sourceText: string): string[] {
  const comments: string[] = [];
  for (const m of sourceText.matchAll(/\/\*([\s\S]*?)\*\/|\/\/([^\r\n]*)/g)) {
    const raw = (m[1] ?? m[2] ?? '').replace(/^\s*\*+/gm, '').replace(/\s+/g, ' ').trim();
    const hasAlnumWords = /[a-zA-Z]{4,}\s+[a-zA-Z]{3,}/.test(raw);
    if (raw.length >= 42 && hasAlnumWords && !raw.startsWith('Copyright (c)')) {
      comments.push(raw);
    }
  }
  return comments;
}

function verifyProprietaryManifest(manifestPath: string, label: string, violations: string[]): void {
  if (!fs.existsSync(manifestPath)) {
    violations.push(`Missing manifest: ${label}`);
    return;
  }
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    private?: unknown;
    license?: unknown;
    copyright?: unknown;
  };
  if (parsed.private !== true) {
    violations.push(`${label}: "private" must be true.`);
  }
  if (parsed.license !== 'UNLICENSED') {
    violations.push(`${label}: "license" must be "UNLICENSED".`);
  }
  if (typeof parsed.copyright !== 'string' || !parsed.copyright.includes('Bhaaratxa Technologies Private Limited')) {
    violations.push(`${label}: missing Bhaaratxa proprietary copyright header.`);
  }
}

export function runCleanRoomAudit(
  workspaceRoot: string,
  targetRoot = DEFAULT_TARGET_ROOT,
  options?: { allowMissingTarget?: boolean },
): CleanRoomAuditReport {
  const hasTarget = fs.existsSync(targetRoot);
  if (!hasTarget && !options?.allowMissingTarget) {
    throw new Error(`External target repository not found at "${targetRoot}".`);
  }

  const scanRoots = ['src', 'apps', 'docs', 'test', 'scripts']
    .map((sub) => path.join(workspaceRoot, sub))
    .filter((d) => fs.existsSync(d));
  const workspaceFiles = scanRoots.flatMap((dir) => walkFiles(dir));
  const targetFiles = hasTarget ? walkFiles(targetRoot) : [];

  const wfCodeDocs = workspaceFiles
    .filter((f) => CODE_EXTS.has(path.extname(f).toLowerCase()) || path.extname(f).toLowerCase() === '.md')
    .map((f) => ({
      rel: path.relative(workspaceRoot, f).replace(/\\/g, '/'),
      text: fs.readFileSync(f, 'utf8'),
    }));

  const targetSrcFiles = targetFiles.filter((f) => {
    const rel = path.relative(targetRoot, f).replace(/\\/g, '/');
    return rel.startsWith('src/') && CODE_EXTS.has(path.extname(f).toLowerCase());
  });

  const targetAssets = targetFiles.filter((f) => ASSET_EXTS.has(path.extname(f).toLowerCase()));
  const targetAssetHashes = new Map<string, string>();
  for (const af of targetAssets) {
    targetAssetHashes.set(sha256File(af), path.relative(targetRoot, af).replace(/\\/g, '/'));
  }

  const verbatim3LineCodeHits: CleanRoomAuditReport['verbatim3LineCodeHits'] = [];
  const copiedCommentHits: CleanRoomAuditReport['copiedCommentHits'] = [];
  const targetCssProps = new Set<string>();

  for (const tf of targetSrcFiles) {
    const raw = fs.readFileSync(tf, 'utf8');
    const relTarget = path.relative(targetRoot, tf).replace(/\\/g, '/');

    if (tf.endsWith('.css') || tf.endsWith('.scss')) {
      for (const m of raw.matchAll(/(--[a-zA-Z0-9_-]{3,})/g)) {
        targetCssProps.add(m[1]!);
      }
    }

    for (const comment of extractSubstantialComments(raw)) {
      for (const wf of wfCodeDocs) {
        if (wf.text.includes(comment)) {
          copiedCommentHits.push({ targetFile: relTarget, workspaceFile: wf.rel, comment });
        }
      }
    }

    const sigLines = raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length >= 28 && !l.startsWith('import ') && !/^[\{\}\(\)\[\];,]+$/.test(l));

    for (let i = 0; i <= sigLines.length - 3; i += 1) {
      const l0 = sigLines[i]!;
      const l1 = sigLines[i + 1]!;
      const l2 = sigLines[i + 2]!;
      if (l0.length + l1.length + l2.length < 96) {
        continue;
      }
      for (const wf of wfCodeDocs) {
        if (wf.text.includes(l0) && wf.text.includes(l1) && wf.text.includes(l2)) {
          verbatim3LineCodeHits.push({
            targetFile: relTarget,
            workspaceFile: wf.rel,
            preview: `${l0} / ${l1} / ${l2}`.slice(0, 140),
          });
        }
      }
    }
  }

  const copiedCssTokenHits: CleanRoomAuditReport['copiedCssTokenHits'] = [];
  for (const token of targetCssProps) {
    for (const wf of wfCodeDocs) {
      if (wf.text.includes(token)) {
        copiedCssTokenHits.push({ token, workspaceFile: wf.rel });
      }
    }
  }

  const copiedAssetBinaryHits: CleanRoomAuditReport['copiedAssetBinaryHits'] = [];
  for (const wfFile of workspaceFiles) {
    if (!ASSET_EXTS.has(path.extname(wfFile).toLowerCase())) {
      continue;
    }
    const digest = sha256File(wfFile);
    copiedAssetBinaryHits.push({
      workspaceFile: path.relative(workspaceRoot, wfFile).replace(/\\/g, '/'),
      matchedTargetFile: targetAssetHashes.get(digest),
      sha256: digest,
    });
  }

  const personaOrBrandLeaks: CleanRoomAuditReport['personaOrBrandLeaks'] = [];
  for (const wf of wfCodeDocs) {
    if (wf.rel === 'scripts/clean-room-audit.ts' || wf.rel.startsWith('test/')) {
      continue;
    }
    const lines = wf.text.split(/\r?\n/);
    lines.forEach((line, idx) => {
      const m = LEAK_REGEX.exec(line);
      if (m) {
        personaOrBrandLeaks.push({ workspaceFile: wf.rel, line: idx + 1, match: m[0] });
      }
    });
  }

  const manifestViolations: string[] = [];
  verifyProprietaryManifest(path.join(workspaceRoot, 'package.json'), 'package.json', manifestViolations);
  verifyProprietaryManifest(
    path.join(workspaceRoot, 'apps', 'web-launch', 'package.json'),
    'apps/web-launch/package.json',
    manifestViolations,
  );

  const passed =
    verbatim3LineCodeHits.length === 0 &&
    copiedCommentHits.length === 0 &&
    copiedCssTokenHits.length === 0 &&
    copiedAssetBinaryHits.length === 0 &&
    personaOrBrandLeaks.length === 0 &&
    manifestViolations.length === 0;

  return {
    targetRoot,
    workspaceRoot,
    workspaceFilesScanned: workspaceFiles.length,
    targetSourceFilesScanned: targetSrcFiles.length,
    targetAssetFilesScanned: targetAssets.length,
    targetCssPropsScanned: targetCssProps.size,
    verbatim3LineCodeHits,
    copiedCommentHits,
    copiedCssTokenHits,
    copiedAssetBinaryHits,
    personaOrBrandLeaks,
    manifestViolations,
    passed,
  };
}

const isCli = path.basename(process.argv[1] ?? '').includes('clean-room-audit');
if (isCli) {
  const targetArgIdx = process.argv.indexOf('--target');
  const targetRoot =
    targetArgIdx !== -1 && process.argv[targetArgIdx + 1]
      ? process.argv[targetArgIdx + 1]!
      : DEFAULT_TARGET_ROOT;
  const allowMissingTarget = process.argv.includes('--allow-missing-target');
  const report = runCleanRoomAudit(process.cwd(), targetRoot, { allowMissingTarget });
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) {
    process.exit(2);
  }
}
