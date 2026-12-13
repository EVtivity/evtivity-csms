// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// @evtivity/ocpp-protocol is published to GitHub Packages for the Local
// Controller, so it may carry no unpublished EVtivity code: its runtime
// dependencies are Ajv only, its sources import nothing but relative files,
// Ajv and node:crypto, and its bundle reads no file outside its src folder.

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bundleInputsOutside,
  sharedPackageViolations,
} from '../../../../scripts/lib/shared-package-guard.mjs';

const PKG_DIR = path.resolve(import.meta.dirname, '../..');
const ALLOW = { allowedDeps: ['ajv', 'ajv-formats'], allowedNode: ['node:crypto'] };

const fixtures: string[] = [];
function fixture(files: Record<string, string>, deps: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'ocpp-protocol-guard-')));
  fixtures.push(dir);
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      exports: { '.': { import: './src/index.ts' } },
      dependencies: deps,
    }),
  );
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, 'src', name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return dir;
}

afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('@evtivity/ocpp-protocol has no runtime dependency on other EVtivity code', () => {
  it('its manifest and sources pass the allow list', () => {
    expect(sharedPackageViolations(PKG_DIR, ALLOW)).toEqual([]);
  });

  it('its bundle reads no file outside its src folder', async () => {
    expect(await bundleInputsOutside(PKG_DIR, ALLOW)).toEqual([]);
  }, 60_000);

  describe('the guard fails on each kind of leak', () => {
    it('an EVtivity import, static, type-only, dynamic or required', () => {
      const dir = fixture({
        'index.ts': [
          "import { x } from '@evtivity/lib';",
          "import type { Y } from '@evtivity/database';",
          "export * from '@evtivity/load-rules/load-management-rules';",
          "const z = await import('@evtivity/payments');",
          "const w = require('@evtivity/ocpp');",
          "// import { n } from '@evtivity/lib'; a comment never counts",
          'const s = "from \'@evtivity/lib\'"; // nor a string',
        ].join('\n'),
      });
      expect(sharedPackageViolations(dir, ALLOW)).toEqual([
        'src/index.ts: @evtivity/lib',
        'src/index.ts: @evtivity/database',
        'src/index.ts: @evtivity/load-rules/load-management-rules',
        'src/index.ts: @evtivity/payments',
        'src/index.ts: @evtivity/ocpp',
      ]);
    });

    it('a node builtin other than node:crypto, and a dependency off the list', () => {
      const dir = fixture({
        'index.ts': "import fs from 'node:fs';\nimport pino from 'pino';\nimport Ajv from 'ajv';",
      });
      expect(sharedPackageViolations(dir, ALLOW)).toEqual([
        'src/index.ts: node:fs',
        'src/index.ts: pino',
      ]);
    });

    it('a relative import that leaves the package', () => {
      const dir = fixture({ 'index.ts': "import { a } from '../../lib/src/index.js';" });
      expect(sharedPackageViolations(dir, ALLOW)).toEqual([
        'src/index.ts: ../../lib/src/index.js (outside the package)',
      ]);
    });

    it('an EVtivity package or an unlisted package in the manifest', () => {
      const dir = fixture(
        { 'index.ts': 'export const a = 1;' },
        {
          '@evtivity/lib': '*',
          ajv: '^8',
          bullmq: '^5',
        },
      );
      expect(sharedPackageViolations(dir, ALLOW)).toEqual([
        'package.json dependencies: @evtivity/lib',
        'package.json dependencies: bullmq',
      ]);
    });

    it('a bundle input outside src', async () => {
      const dir = fixture({ 'index.ts': "export { b } from '../outside.js';" });
      writeFileSync(path.join(dir, 'outside.ts'), 'export const b = 2;');
      expect(await bundleInputsOutside(dir, ALLOW)).toEqual([path.join(dir, 'outside.ts')]);
    });
  });
});
