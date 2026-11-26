/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const launchRoot = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(launchRoot, '../..');

export default defineConfig({
  root: launchRoot,
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': path.resolve(repoRoot, 'src/shared'),
      '@studio': path.resolve(repoRoot, 'src/renderer/src/studio'),
    },
  },
  build: {
    outDir: path.resolve(launchRoot, 'dist'),
    emptyOutDir: true,
  },
});
