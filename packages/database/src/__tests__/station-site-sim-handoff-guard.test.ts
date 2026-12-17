// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * A station that moves to another site keeps its SIM attachment open, so the
 * SIM's history at the old site would count for the new site's users (the SIM
 * Dashboard, the SIM page windows, the station tab; release review AZ-M2).
 * Every server source file that moves a station to another site hands the
 * SIM attachment over in the same transaction
 * (`handOffStationSimOnSiteMove`, `services/src/sim-inventory.service.ts`).
 * A site move is recognized by its circuit drop (`circuitIdAfterSiteChange`:
 * a circuit belongs to one site) or a raw `UPDATE charging_stations SET ...
 * site_id`. A new move path fails here until it hands the SIM over.
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES = resolve(import.meta.dirname, '../../..');

const SITE_MOVE =
  /\bcircuitIdAfterSiteChange\(|UPDATE\s+"?charging_stations"?\s+SET\b(?:(?!\bWHERE\b)[^;`])*\bsite_id\s*=/i;
// The service hand-off (with its SIM audit rows), or the database writer for
// a seed that cannot reach the services package.
const HAND_OFF = /\bhandOffStationSimOnSiteMove\(|\bhandOffStationSimAttachments\(/;
// The helper's own definition names the marker without moving a station; the
// writer itself is where the hand-off lives.
const NOT_A_MOVE = new Set(['api/src/lib/station-circuit.ts', 'database/src/lib/sim-inventory.ts']);

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    if (name === '__tests__' || name === '__integration__' || name === 'e2e') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function packageSources(): string[] {
  return readdirSync(PACKAGES).flatMap((pkg) => {
    const src = join(PACKAGES, pkg, 'src');
    return existsSync(src) && statSync(src).isDirectory() ? sourceFiles(src) : [];
  });
}

describe('station site moves hand the SIM attachment over', () => {
  it('finds a raw site move', () => {
    expect(SITE_MOVE.test('UPDATE charging_stations SET site_id = ${siteId} WHERE id = 1')).toBe(
      true,
    );
    expect(SITE_MOVE.test('SELECT * FROM charging_stations WHERE site_id = 1')).toBe(false);
    expect(
      SITE_MOVE.test('UPDATE charging_stations SET circuit_id = NULL WHERE site_id = ${siteId}'),
    ).toBe(false);
  });

  it('every file that moves a station to another site calls handOffStationSimOnSiteMove', () => {
    const moving = packageSources()
      .map((file) => relative(PACKAGES, file).split('\\').join('/'))
      .filter((file) => !NOT_A_MOVE.has(file))
      .filter((file) => SITE_MOVE.test(readFileSync(join(PACKAGES, file), 'utf8')));
    // The scan finds the known paths, so a broken pattern cannot pass silently.
    expect(moving.sort()).toEqual(
      expect.arrayContaining([
        'api/src/routes/stations.ts',
        'api/src/services/site-import.service.ts',
        'database/src/seed-demo-layout.ts',
      ]),
    );
    const missing = moving.filter(
      (file) => !HAND_OFF.test(readFileSync(join(PACKAGES, file), 'utf8')),
    );
    expect(missing).toEqual([]);
  });
});
