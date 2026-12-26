// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const rootPkg = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../package.json'), 'utf-8'),
) as { version: string };

const WORKER_MODULE = /[\\/]qr-scanner[\\/]qr-scanner-worker\.min\.js$/;
const WRAPPER =
  /^export const createWorker=\(\)=>new Worker\(URL\.createObjectURL\(new Blob\(\[(`[\s\S]*`)\]\)/;

/** The source of the reader's worker, out of the module qr-scanner starts it from as a blob. */
function qrWorkerSource(module: string): string {
  const literal = WRAPPER.exec(module)?.[1];
  if (literal == null)
    throw new Error('qr-scanner starts its worker differently: adapt this plugin');
  // The literal is code of the pinned package, read as the string it is.
  return new Function(`return ${literal}`)() as string;
}

/**
 * Serves the worker of the QR code reader as a file of our own. qr-scanner starts it from a
 * `blob:` address, which the Content-Security-Policy of the portal refuses, so no browser
 * without a QR reader of its own (Safari, Firefox) read a code.
 */
function qrWorkerAsset(): Plugin {
  return {
    name: 'evtivity-qr-worker',
    apply: 'build',
    transform(code, id) {
      if (!WORKER_MODULE.test(id.split('?')[0] ?? '')) return null;
      const ref = this.emitFile({
        type: 'asset',
        name: 'qr-scanner-worker.js',
        source: qrWorkerSource(code),
      });
      return {
        code: `export const createWorker = () => new Worker(import.meta.ROLLUP_FILE_URL_${ref});`,
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), qrWorkerAsset()],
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
          ],
        },
      },
    },
  },
  server: {
    port: parseInt(process.env['PORTAL_PORT'] || '7101'),
    proxy: {
      '/v1': {
        target: `http://localhost:${process.env['API_PORT'] || '7102'}`,
        changeOrigin: true,
      },
      // Mobile app link association files, served by the API.
      '/.well-known/apple-app-site-association': {
        target: `http://localhost:${process.env['API_PORT'] || '7102'}`,
        changeOrigin: true,
      },
      '/.well-known/assetlinks.json': {
        target: `http://localhost:${process.env['API_PORT'] || '7102'}`,
        changeOrigin: true,
      },
    },
  },
});
