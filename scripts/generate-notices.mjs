// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const rootPkgPath = path.join(rootDir, 'package.json');
const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));

function resolvePkgDir(name, fromDir) {
  let cursor = fromDir;
  while (true) {
    const candidate = path.join(cursor, 'node_modules', name, 'package.json');
    if (fs.existsSync(candidate)) {
      return path.dirname(candidate);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return null;
    }
    cursor = parent;
  }
}

function collectRuntimeDeps(entryPkg, entryDir, visited = new Map()) {
  const deps = Object.keys(entryPkg.dependencies ?? {});
  for (const name of deps) {
    const depDir = resolvePkgDir(name, entryDir);
    if (!depDir) continue;
    const depPkg = JSON.parse(fs.readFileSync(path.join(depDir, 'package.json'), 'utf8'));
    const key = `${depPkg.name ?? name}@${depPkg.version ?? 'unknown'}`;
    if (visited.has(key)) continue;
    visited.set(key, { name: depPkg.name ?? name, version: depPkg.version ?? 'unknown', pkg: depPkg, dir: depDir });
    collectRuntimeDeps(depPkg, depDir, visited);
  }
  return visited;
}

const collected = collectRuntimeDeps(rootPkg, rootDir);
const sorted = [...collected.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

const sections = [
  'Bhaaratxa Workforce — Third-Party Open-Source Notices',
  'Copyright (c) 2026 Bhaaratxa Technologies Private Limited',
  'Licensed under Apache-2.0. Transitive runtime dependencies included in distribution:',
  '',
];

for (const item of sorted) {
  const license = typeof item.pkg.license === 'string'
    ? item.pkg.license
    : JSON.stringify(item.pkg.license ?? 'SEE_PACKAGE');
  sections.push(`- ${item.name}@${item.version} (${license})`);

  for (const candidate of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'COPYING']) {
    const licPath = path.join(item.dir, candidate);
    if (fs.existsSync(licPath)) {
      const fullText = fs.readFileSync(licPath, 'utf8').trim();
      sections.push(fullText, '', '--------------------------------------------------------------------------------', '');
      break;
    }
  }
}

fs.writeFileSync(path.join(rootDir, 'THIRD_PARTY_NOTICES.txt'), `${sections.join('\n')}\n`, 'utf8');
console.log(`Generated THIRD_PARTY_NOTICES.txt (${sorted.length} transitive runtime dependencies).`);
