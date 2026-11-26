/*
 * Copyright (c) 2026 Bhaaratxa Technologies Private Limited. All Rights Reserved.
 * Proprietary & Confidential. Unauthorised copying, distribution, or reverse engineering is strictly prohibited.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sharedAlias = path.resolve(rootDir, 'src/shared');
const studioAlias = path.resolve(rootDir, 'src/renderer/src/studio');

export default defineConfig({
  main: {
    resolve: {
      alias: {
        '@shared': sharedAlias,
      },
    },
    build: {
      externalizeDeps: {
        exclude: [],
      },
      rollupOptions: {
        external: ['node-pty'],
      },
    },
  },
  preload: {
    resolve: {
      alias: {
        '@shared': sharedAlias,
      },
    },
    build: {
      externalizeDeps: false,
      isolatedEntries: true,
      rollupOptions: {
        output: {
          format: 'cjs',
          entryFileNames: '[name].js',
        },
      },
    },
  },
  renderer: {
    resolve: {
      alias: {
        '@shared': sharedAlias,
        '@studio': studioAlias,
      },
    },
    plugins: [react()],
  },
});
