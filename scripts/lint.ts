// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { runCleanRoomAudit } from './clean-room-audit';

interface LintViolation {
  file: string;
  line: number;
  rule: string;
  detail: string;
}

const SCAN_DIRS = ['src', 'test', 'scripts'];
const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs']);
const SHA_PIN_RE = /^[a-z0-9_.-]+\/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*@[0-9a-f]{40}(?:\s+#.*)?$/i;

function walkSourceFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(full));
    } else if (entry.isFile() && SOURCE_EXTS.has(path.extname(entry.name).toLowerCase())) {
      results.push(full);
    }
  }
  return results;
}

function collectPatternViolations(rootDir: string, violations: LintViolation[]): void {
  const forbidden: Array<{ rule: string; re: RegExp; skipFiles?: Set<string> }> = [
    { rule: 'no-ts-ignore', re: /@(?:ts-ignore|ts-nocheck)\b/, skipFiles: new Set(['scripts/lint.ts']) },
    { rule: 'no-eslint-disable', re: /\beslint-disable\b/, skipFiles: new Set(['scripts/lint.ts']) },
    { rule: 'no-dynamic-eval', re: /\beval\s*\(|new\s+Function\s*\(/, skipFiles: new Set(['scripts/lint.ts']) },
    { rule: 'no-shell-true', re: /\bshell\s*:\s*true\b/ },
  ];

  for (const dirName of SCAN_DIRS) {
    for (const filePath of walkSourceFiles(path.join(rootDir, dirName))) {
      const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split(/\r?\n/);

      if (!lines[0]?.includes('SPDX-License-Identifier: Apache-2.0')) {
        violations.push({
          file: rel,
          line: 1,
          rule: 'spdx-header',
          detail: 'Missing required SPDX-License-Identifier: Apache-2.0 header on line 1.',
        });
      }

      if (rel !== 'scripts/lint.ts' && /appendExecAuditEntry[\s\S]{0,600}?\.catch\s*\(/.test(content)) {
        violations.push({
          file: rel,
          line: 1,
          rule: 'fail-closed-audit-append',
          detail: 'appendExecAuditEntry must fail closed without .catch(...) error suppression.',
        });
      }

      for (const check of forbidden) {
        if (check.skipFiles?.has(rel)) continue;
        lines.forEach((lineText, idx) => {
          if (check.re.test(lineText)) {
            violations.push({
              file: rel,
              line: idx + 1,
              rule: check.rule,
              detail: lineText.trim().slice(0, 120),
            });
          }
        });
      }
    }
  }
}

function collectWorkflowViolations(rootDir: string, violations: LintViolation[]): void {
  const wfDir = path.join(rootDir, '.github', 'workflows');
  if (!fs.existsSync(wfDir)) return;

  for (const name of fs.readdirSync(wfDir)) {
    if (!/\.(ya?ml)$/i.test(name)) continue;
    const rel = `.github/workflows/${name}`;
    const lines = fs.readFileSync(path.join(wfDir, name), 'utf8').split(/\r?\n/);
    lines.forEach((lineText, idx) => {
      const m = lineText.match(/^\s*-?\s*uses:\s*([^\s'"]+(?:\s+#.*)?)/);
      if (!m) return;
      const target = m[1]!.trim();
      if (target.startsWith('./') || target.startsWith('docker://')) return;
      if (!SHA_PIN_RE.test(target)) {
        violations.push({
          file: rel,
          line: idx + 1,
          rule: 'workflow-sha-pin',
          detail: `GitHub Action must be pinned to a 40-char commit SHA: ${target}`,
        });
      }
    });
  }
}

function runStrictTypecheck(rootDir: string): void {
  const tscBin = path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc');
  execFileSync(process.execPath, [tscBin, '--noEmit', '-p', 'tsconfig.node.json'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  execFileSync(process.execPath, [tscBin, '--noEmit', '-p', 'tsconfig.web.json'], {
    cwd: rootDir,
    stdio: 'inherit',
  });
}

function main(): void {
  const rootDir = path.resolve(import.meta.dirname, '..');
  const violations: LintViolation[] = [];

  collectPatternViolations(rootDir, violations);
  collectWorkflowViolations(rootDir, violations);

  const cleanRoom = runCleanRoomAudit(rootDir, '', { allowMissingTarget: true });
  for (const err of cleanRoom.manifestViolations) {
    violations.push({ file: 'manifest', line: 1, rule: 'clean-room-manifest', detail: err });
  }
  for (const leak of cleanRoom.secretOrBrandLeaks) {
    violations.push({
      file: leak.workspaceFile,
      line: leak.line,
      rule: 'secret-or-brand-leak',
      detail: leak.match,
    });
  }

  runStrictTypecheck(rootDir);

  if (violations.length > 0) {
    console.error(`Lint failed with ${violations.length} violation(s):`);
    for (const v of violations) {
      console.error(`  - [${v.rule}] ${v.file}:${v.line} -> ${v.detail}`);
    }
    process.exit(1);
  }

  console.log('Lint & security policy gate passed (0 violations).');
}

main();
