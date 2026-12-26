// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const rootPkg = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf-8'),
) as { version: string };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(rootPkg.version),
  },
  envDir: path.resolve(import.meta.dirname, '../..'),
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    sourcemap: false,
    // The only chunks over 500 kB are ApexCharts and the rich-text editor, each a single
    // library loaded lazily by the pages that use it.
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        // Anchored paths: a loose '/react/' match pulled @tiptap/react (the whole editor)
        // into the startup chunk. Charts and the editor stay in their lazy page chunks.
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/,
              priority: 30,
            },
            { name: 'query', test: /node_modules[\\/]@tanstack[\\/]/, priority: 20 },
            { name: 'ui', test: /node_modules[\\/]lucide-react[\\/]/, priority: 20 },
            // three.js: only the lazy 3D site layout imports it. The add-ons
            // (orbit controls, room environment) load in their own chunk.
            {
              name: 'three-addons',
              test: /node_modules[\\/]three[\\/]examples[\\/]/,
              priority: 20,
            },
            { name: 'three', test: /node_modules[\\/]three[\\/](build|src)[\\/]/, priority: 25 },
          ],
        },
      },
    },
  },
  server: {
    port: parseInt(process.env['CSMS_PORT'] || '7100'),
    proxy: {
      '/v1': {
        target: `http://localhost:${process.env['API_PORT'] || '7102'}`,
        changeOrigin: true,
      },
      // The bus depot interface (VDV 463), as nginx.dev.conf passes it on.
      '/vdv463': {
        target: `ws://localhost:${process.env['API_PORT'] || '7102'}`,
        ws: true,
      },
    },
  },
});
