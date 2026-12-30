// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The state of a certificate installation has one writer: a write beside it could
// switch a charger without the checks of `advanceInstall`, or change a final run.

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '../../..');
const WRITERS = [
  ['services/src/certificate-install.ts', 'certificate_installs', 'certificateInstalls'],
  ['services/src/certificate-batch.ts', 'certificate_batches', 'certificateBatches'],
  ['services/src/charger-server-roots.ts', 'charger_server_roots', 'chargerServerRoots'],
  ['services/src/charger-server-roots.ts', 'charger_root_checks', 'chargerRootChecks'],
] as const;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('__') ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const writes = (source: string, table: string, drizzle: string): boolean =>
  new RegExp(`\\b(?:insert\\s+into|update|delete\\s+from)\\s+"?${table}\\b`, 'i').test(source) ||
  new RegExp(`\\.(?:insert|update|delete)\\(\\s*(?:\\w+\\.)?${drizzle}\\b`).test(source);

describe('the writers of certificate installations and batches', () => {
  it.each(WRITERS)('is %s alone', { timeout: 30_000 }, (writer, table, drizzle) => {
    const files = readdirSync(PACKAGES, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        try {
          return sources(join(PACKAGES, entry.name, 'src'));
        } catch {
          // fail-open: a package without sources writes nothing
          return [];
        }
      });
    expect(files.length).toBeGreaterThan(500);
    const others = files
      .filter((path) => writes(readFileSync(path, 'utf8'), table, drizzle))
      .map((path) => relative(PACKAGES, path).split(sep).join('/'))
      .filter((path) => path !== writer);
    expect(others).toEqual([]);
  });

  it('finds a write in SQL and in Drizzle, not a read', () => {
    const own = (source: string) => writes(source, 'certificate_installs', 'certificateInstalls');
    expect(own("sql`UPDATE certificate_installs SET state = 'done'`")).toBe(true);
    expect(own('sql`\n  INSERT INTO certificate_installs (id)`')).toBe(true);
    expect(own('db.update(certificateInstalls).set({})')).toBe(true);
    expect(own('sql`SELECT 1 FROM certificate_installs i`')).toBe(false);
  });
});
