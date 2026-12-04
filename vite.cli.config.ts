/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sharedAlias = path.resolve(rootDir, 'src/shared');

export default defineConfig({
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
      external: [/^node:/, 'electron', 'node-pty', '@noble/ed25519', 'zod'],
      output: {
        banner: '#!/usr/bin/env node',
      },
    },
  },
});
