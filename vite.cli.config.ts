// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Bhaaratxa Technologies Private Limited.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sharedAlias = path.resolve(rootDir, 'src/shared');
const pkgVersion = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf8')) as { version?: string };
    return typeof pkg.version === 'string' ? pkg.version : '0.3.0';
  } catch {
    return '0.3.0';
  }
})();

export default defineConfig({
  define: {
    __BW_CLI_VERSION__: JSON.stringify(pkgVersion),
  },
  plugins: [
    {
      name: 'emit-cli-package-json',
      writeBundle() {
        fs.mkdirSync(path.resolve(rootDir, 'out/cli'), { recursive: true });
        fs.writeFileSync(
          path.resolve(rootDir, 'out/cli/package.json'),
          `${JSON.stringify({ name: 'bhaaratxa-workforce-cli', private: true, version: pkgVersion, type: 'module' }, null, 2)}\n`,
          'utf8',
        );
      },
    },
  ],
  resolve: {
    alias: {
      '@shared': sharedAlias,
    },
  },
  build: {
    outDir: 'out/cli',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    lib: {
      entry: path.resolve(rootDir, 'src/cli/index.ts'),
      formats: ['es'],
      fileName: () => 'index.js',
    },
    rollupOptions: {
      external: [/^node:/, 'electron', 'node-pty'],
      output: {
        banner: '#!/usr/bin/env node',
      },
    },
  },
});
