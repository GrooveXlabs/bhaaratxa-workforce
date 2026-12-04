/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import fs from 'node:fs';
import { runWorkforceCli } from './workforceCli';

function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : '0.2.2';
  } catch {
    return '0.2.2';
  }
}

void runWorkforceCli(
  process.argv.slice(2),
  {
    stdout: (chunk) => process.stdout.write(chunk),
    stderr: (chunk) => process.stderr.write(chunk),
    isInteractive: Boolean(process.stdin.isTTY),
  },
  { version: readPackageVersion() },
).then((code) => {
  process.exitCode = code;
});
