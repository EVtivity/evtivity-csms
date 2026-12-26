// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A bundle has its own load order and carries its own copies: the same work as
// certificate-libraries.test.ts under the production build settings, in both orders.

import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';
import { describe, expect, it } from 'vitest';
import { EXPECTED_WORK } from './helpers/certificate-work.js';

const repoRoot = path.resolve(import.meta.dirname, '../../../..');
const outDir = path.join(repoRoot, 'node_modules/.cache/evtivity-bundle-test');

const PASSKEYS = "import * as passkeys from '@simplewebauthn/server';";
const CERTIFICATES = "import { doCertificateWork } from './helpers/certificate-work.ts';";
const RUN = `
if (typeof passkeys.verifyRegistrationResponse !== 'function') throw new Error('no passkeys');
process.stdout.write('RESULT' + JSON.stringify(await doCertificateWork()));
process.exit(0);
`;

interface BuildScript {
  EXTERNAL: string[];
  BANNER: string;
  workspacePlugin: esbuild.Plugin;
  embedWasmPlugin: esbuild.Plugin;
  embedInvoiceFontsPlugin: esbuild.Plugin;
}

async function bundleAndRun(imports: string[]): Promise<unknown> {
  const build = (await import(path.join(repoRoot, 'scripts/build.mjs'))) as BuildScript;
  mkdirSync(outDir, { recursive: true });
  const outfile = path.join(
    outDir,
    `certificates-${String(process.pid)}-${String(Date.now())}.mjs`,
  );
  try {
    await esbuild.build({
      stdin: {
        contents: [...imports, RUN].join('\n'),
        resolveDir: import.meta.dirname,
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      target: 'node26',
      format: 'esm',
      outfile,
      minify: true,
      treeShaking: true,
      external: build.EXTERNAL,
      plugins: [build.workspacePlugin, build.embedWasmPlugin, build.embedInvoiceFontsPlugin],
      loader: { '.wasm': 'binary' },
      banner: { js: build.BANNER },
      logLevel: 'silent',
    });
    const out = execFileSync(process.execPath, [outfile], { encoding: 'utf8', stdio: 'pipe' });
    return JSON.parse(out.slice(out.lastIndexOf('RESULT') + 'RESULT'.length));
  } finally {
    rmSync(outfile, { force: true });
  }
}

describe('production bundle', () => {
  it.each([
    ['the passkeys first', [PASSKEYS, CERTIFICATES]],
    ['the certificates first', [CERTIFICATES, PASSKEYS]],
  ])(
    'makes authorities and signs a certificate, %s',
    async (_order, imports) => {
      expect(await bundleAndRun(imports)).toMatchObject(EXPECTED_WORK);
    },
    30_000,
  );
});
