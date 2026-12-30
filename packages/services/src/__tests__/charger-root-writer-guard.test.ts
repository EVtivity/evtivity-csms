// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The rows of the CSMS roots of a station have one writer, `charger-server-roots.ts`. A second one
// would know a root by other fields, or delete the row that says when the station lost it.

import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '../../..');

/** What else writes `station_certificates`, and why it writes no CSMS root. */
const OTHERS: Record<string, string> = {
  'database/src/seed.ts': 'demo rows of an empty database',
  'database/src/seed-demo-certificates.ts': 'demo rows: certificates chargers sign in with',
  'ocpp/src/server/middleware/authenticate.ts': 'the certificate a station signs in with',
  'ocpp/src/services/pki/station-certificate-signing.ts': 'certificates the CSMS signed',
  'ocpp/src/services/pki/certificate-projections.ts': 'hands a CSMS root to storeStationRoot',
  'ocpp/src/services/pki/installed-certificates.ts': 'every listed type but the CSMS root',
  'services/src/certificate-install.ts': 'the certificate a station signs in with',
  'services/src/certificate-alerts.ts': 'the step of the last email',
  'services/src/station-certificate-row.ts': 'the insert all others call, with the type they name',
  'worker/src/handlers/certificate-expiration-check.ts': 'the end of the validity',
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('__') ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const WRITES =
  /\b(?:insert\s+into|update|delete\s+from)\s+"?station_certificates\b|\.(?:insert|update|delete)\(\s*(?:\w+\.)?stationCertificates\b/i;

describe('the writers of station certificates', () => {
  it('are known, and only one of them writes CSMS roots', { timeout: 30_000 }, () => {
    const writers = ['api', 'database', 'ocpp', 'services', 'worker']
      .flatMap((name) => sources(join(PACKAGES, name, 'src')))
      .filter((path) => WRITES.test(readFileSync(path, 'utf8')))
      .map((path) => relative(PACKAGES, path).split(sep).join('/'));
    expect(writers.sort()).toEqual(
      ['services/src/charger-server-roots.ts', ...Object.keys(OTHERS)].sort(),
    );
  });

  it('add a row in one place, which stores its fingerprint', { timeout: 30_000 }, () => {
    const INSERTS =
      /\binsert\s+into\s+"?station_certificates\b|\.insert\(\s*stationCertificates\b/i;
    const inserting = ['api', 'database', 'ocpp', 'services', 'worker']
      .flatMap((name) => sources(join(PACKAGES, name, 'src')))
      .filter((path) => INSERTS.test(readFileSync(path, 'utf8')));
    expect(inserting.map((path) => relative(PACKAGES, path).split(sep).join('/')).sort()).toEqual([
      'database/src/seed-demo-certificates.ts',
      'database/src/seed.ts',
      'services/src/station-certificate-row.ts',
    ]);
    for (const path of inserting) {
      const source = readFileSync(path, 'utf8');
      expect(source.slice(Math.max(0, source.search(INSERTS) - 900)), path).toMatch(
        /\bfingerprint\b/,
      );
    }
  });

  it(
    'store the fingerprint with every certificate they put into a row',
    { timeout: 30_000 },
    () => {
      for (const path of [...Object.keys(OTHERS), 'services/src/charger-server-roots.ts']) {
        const updates = readFileSync(join(PACKAGES, path), 'utf8').match(
          /UPDATE station_certificates[\s\S]*?`/g,
        );
        for (const update of updates ?? []) {
          if (/[\s,]certificate = \$\{/.test(update))
            expect(update, path).toMatch(/fingerprint = /);
        }
      }
    },
  );

  it('hand an installed CSMS root over before they write', () => {
    const source = readFileSync(
      join(PACKAGES, 'ocpp/src/services/pki/certificate-projections.ts'),
      'utf8',
    );
    const install = source.slice(source.indexOf('function handleInstallCertificateResult'));
    const handsOver = install.search(/certificateType === 'CSMSRootCertificate'/);
    expect(handsOver).toBeGreaterThan(0);
    expect(install.slice(handsOver, install.search(WRITES))).toMatch(
      /storeStationRoot\([\s\S]*?return;/,
    );
  });

  it('leave the CSMS root out of the lists a station gives', () => {
    const source = readFileSync(
      join(PACKAGES, 'ocpp/src/services/pki/installed-certificates.ts'),
      'utf8',
    );
    const types = /const LISTED_TYPES = \[([^\]]+)\]/.exec(source)?.[1] ?? '';
    expect(types).toContain('V2GRootCertificate');
    expect(types).not.toMatch(/CSMSRoot|CentralSystemRoot/);
  });
});
