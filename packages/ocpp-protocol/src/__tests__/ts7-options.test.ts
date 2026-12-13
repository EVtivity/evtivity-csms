// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The package is published for the Local Controller, which builds with
// TypeScript 7: no compiler option or value 7.0 removed in its tsconfig files
// or the configs they extend, no `module` namespace declaration and no
// `assert` import attribute in its sources.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ts7Violations } from '../../../../scripts/lib/shared-package-guard.mjs';

const PKG_DIR = path.resolve(import.meta.dirname, '../..');
const fixtures: string[] = [];

afterEach(() => {
  for (const dir of fixtures.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('TypeScript 7 options of @evtivity/ocpp-protocol', () => {
  it('uses no option or construct TypeScript 7.0 removed', () => {
    expect(ts7Violations(PKG_DIR)).toEqual([]);
  });

  it('fails on a planted removed option, value and construct', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ts7-options-'));
    fixtures.push(dir);
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(
      path.join(dir, 'base.json'),
      JSON.stringify({
        compilerOptions: { moduleResolution: 'Node10', ignoreDeprecations: '6.0' },
      }),
    );
    writeFileSync(
      path.join(dir, 'tsconfig.json'),
      JSON.stringify({ extends: './base.json', compilerOptions: { baseUrl: '.', target: 'ES5' } }),
    );
    writeFileSync(
      path.join(dir, 'src', 'a.ts'),
      "import data from './data.json' assert { type: 'json' };\nmodule Old { export const x = data; }\nnamespace Fine { export const y = 1; }\n",
    );
    expect(ts7Violations(dir)).toEqual([
      'tsconfig.json: baseUrl',
      'tsconfig.json: target ES5',
      'base.json: ignoreDeprecations',
      'base.json: moduleResolution Node10',
      path.join('src', 'a.ts') + ': import assert (use with)',
      path.join('src', 'a.ts') + ': module Old (use namespace)',
    ]);
  });
});
