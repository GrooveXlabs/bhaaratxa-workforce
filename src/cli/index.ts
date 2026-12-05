// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import { runWorkforceCli } from './workforceCli';

declare const __BW_CLI_VERSION__: string | undefined;

function readPackageVersion(): string {
  if (typeof __BW_CLI_VERSION__ === 'string' && __BW_CLI_VERSION__.length > 0) {
    return __BW_CLI_VERSION__;
  }
  try {
    const raw = fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : '0.3.0';
  } catch {
    return '0.3.0';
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
