// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The password and the security profile of an existing station have one writer,
// station-security-state.ts, which ends or respects the change that runs. A second one would leave
// passwords accepted that were replaced, or be undone by the late end of a change.

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '../../..');
const COLUMN =
  /\b(?:basic_auth_password_hash|(?:pending_)?security_profile|offered_password_hashes|offered_since|last_offered_at|old_password_(?:used|restart)_at|password_after_restart|claim_token|may_use_certificate)\s*=(?!=)/;
const FIELD =
  /\b(?:basicAuthPasswordHash|(?:pendingS|s)ecurityProfile|offeredPasswordHashes|offeredSince|lastOfferedAt|oldPassword(?:Used|Restart)At|passwordAfterRestart|claimToken|mayUseCertificate)\b/;

const ALLOWED: Record<string, string> = {
  'services/src/station-security-state.ts': 'the writer',
  'ocpp/src/server/middleware/authenticate.ts': 'the sign-in: promotes and rehashes',
  'ocpp/src/server/middleware/station-passwords.ts': 'the sign-in: confirms and settles',
  'database/src/seed-demo-local-controllers.ts': 'demo rows without a password',
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('__') ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The SET lists of every UPDATE of the two tables in a source. */
function setLists(source: string): string[] {
  const raw = [
    ...source.matchAll(
      /\bupdate\s+"?(?:charging_stations|station_security_changes)"?(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\b([\s\S]*?)(?:\bwhere\b|`)/gi,
    ),
  ]
    .map((m) => m[1] ?? '')
    .filter((set) => COLUMN.test(set) || /\$\{\s*(?:tx|sql|client)\(/.test(set));
  const drizzle = [
    ...source.matchAll(
      /\.update\(\s*(?:chargingStations|stationSecurityChanges)\s*\)\s*\.set\(([\s\S]*?)\)\s*\.where\(/g,
    ),
  ]
    .map((m) => m[1] ?? '')
    .filter((set) => FIELD.test(set));
  return [...raw, ...drizzle];
}

describe('the writers of a station password and security profile', () => {
  it('are known', { timeout: 30_000 }, () => {
    const writers = ['api', 'database', 'ocpi', 'ocpp', 'services', 'worker']
      .flatMap((name) => sources(join(PACKAGES, name, 'src')))
      .filter((path) => setLists(readFileSync(path, 'utf8')).length > 0)
      .map((path) => relative(PACKAGES, path).split(sep).join('/'));
    expect(writers.sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it.each([
    ['UPDATE charging_stations SET security_profile = 2 WHERE id = 1', 1],
    [
      'UPDATE charging_stations cs\n SET updated_at = now(), basic_auth_password_hash = ${h} WHERE',
      1,
    ],
    ['UPDATE charging_stations SET ${tx(columns)} WHERE id = 1', 1],
    ['db.update(chargingStations).set({ pendingSecurityProfile: null }).where(', 1],
    ['UPDATE charging_stations SET is_online = true WHERE security_profile = 3', 0],
  ])('finds a write: %s', (source, found) => {
    expect(setLists(source)).toHaveLength(found);
  });
});
