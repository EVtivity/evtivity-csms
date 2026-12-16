// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The package root re-exports every value of every module, so a consumer can
// import from the root or from a module subpath and get the same function.

import { readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as root from '../index.js';

const SRC = path.resolve(import.meta.dirname, '..');
// The records module's epsilon differs from the model's and goes out under its own name.
const RENAMED: Record<string, Record<string, string>> = {
  'load-limit-records.ts': { EPSILON_KW: 'LIMIT_RECORD_EPSILON_KW' },
};

describe('@evtivity/load-rules root export', () => {
  it('re-exports every value of every module, the same object', async () => {
    const modules = readdirSync(SRC).filter((f) => f.endsWith('.ts') && f !== 'index.ts');
    expect(modules.length).toBe(25);
    const rootExports = root as Record<string, unknown>;
    const missing: string[] = [];
    for (const file of modules) {
      const mod = (await import(`../${file.replace(/\.ts$/, '.js')}`)) as Record<string, unknown>;
      for (const [name, value] of Object.entries(mod)) {
        const rootName = RENAMED[file]?.[name] ?? name;
        if (rootExports[rootName] !== value) missing.push(`${file}#${name}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
