// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Guard: only the integration test cleanup may lift the issued invoice
// triggers (evtivity.invoice_test_cleanup). Product code never sets it.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..');

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('__')) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(name)) out.push(path);
  }
  return out;
}

describe('invoice test cleanup setting', () => {
  it('is set by no product source file', () => {
    const offenders = readdirSync(join(ROOT, 'packages'))
      .map((pkg) => join(ROOT, 'packages', pkg, 'src'))
      .filter((dir) => {
        try {
          return statSync(dir).isDirectory();
        } catch {
          // fail-open: a package without a src folder has nothing to scan
          return false;
        }
      })
      .flatMap((dir) => files(dir))
      .filter((path) => readFileSync(path, 'utf8').includes('invoice_test_cleanup'))
      .map((path) => relative(ROOT, path));
    expect(offenders).toEqual([]);
  });
});
