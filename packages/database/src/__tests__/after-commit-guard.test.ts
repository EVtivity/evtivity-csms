// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Refresh notices announced inside a transaction must wait for its commit.
// That holds because the one database client of the services begins every
// transaction through holdNoticesUntilCommit: the client is wrapped before
// drizzle takes it, and no other runtime package opens its own client.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGES = fileURLToPath(new URL('../../../', import.meta.url));
const SKIP = new Set(['node_modules', 'dist', '__tests__', '__integration__', 'migrations']);
// Clients outside the services: the station simulator, the conformance runner
// and the database command line scripts, which announce nothing.
const OWN_CLIENT_ALLOWED = new Set([
  'database/src/config.ts',
  'database/src/sync-admin-permissions.ts',
  'database/src/seed-admin.ts',
  'database/src/seed-driver.ts',
  'database/src/seed-mail-server.ts',
  'css/src/index.ts',
  'octt/src/cs-executor.ts',
]);

function runtimeFiles(): Array<{ rel: string; text: string }> {
  const out: Array<{ rel: string; text: string }> = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!path.endsWith('.ts') || path.endsWith('.test.ts')) continue;
      out.push({ rel: path.slice(PACKAGES.length), text: readFileSync(path, 'utf8') });
    }
  };
  for (const pkg of readdirSync(PACKAGES)) {
    const src = join(PACKAGES, pkg, 'src');
    try {
      if (statSync(src).isDirectory()) walk(src);
    } catch {
      // fail-open: a package without a src folder opens no client
    }
  }
  return out;
}

describe('transactions hold refresh notices until the commit', () => {
  it('wraps the database client before drizzle takes it', () => {
    const config = readFileSync(join(PACKAGES, 'database/src/config.ts'), 'utf8');
    const wrap = config.indexOf('holdNoticesUntilCommit(client);');
    expect(wrap).toBeGreaterThan(0);
    expect(wrap).toBeLessThan(config.indexOf('drizzle(client)'));
  });

  it('opens no other database client in the services', () => {
    const own = runtimeFiles()
      .filter((file) => /=\s*postgres\(/.test(file.text))
      .map((file) => file.rel)
      .filter((rel) => !OWN_CLIENT_ALLOWED.has(rel));
    expect(own).toEqual([]);
  });
});
