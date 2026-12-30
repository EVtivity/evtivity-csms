// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Charger statuses are listed, judged, colored and named in this folder only. This test
// reads the source of every product package and fails on a copy.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const MODULE = 'lib/src/charger-status/';

// Names no other enum uses: a file that writes one of them handles connector statuses by itself.
const OWN_WORDS =
  /['"`](?:preparing|suspended_ev|suspended_evse|suspendedev|suspendedevse|finishing|ev_connected)['"`]/i;

// A single status, not a rule over several.
const ALLOWED: Record<string, string> = {
  'api/src/lib/ocpp-zod-types-v16.ts': 'the OCPP 1.6 messages',
  'api/src/lib/ocpp-zod-types-v21.ts': 'the OCPP 2.1 messages',
  'api/src/routes/css.ts': 'the OCPP status a simulated station sends',
  'lib/src/vdv463/constants.ts': 'the VDV 463 messages',
  'lib/src/vdv463/information.ts': 'the VDV 463 messages',
  'ocpp/src/server/session-lifecycle/transaction-projector.ts':
    'writes ev_connected when a transaction starts with the cable in',
  'ocpp/src/server/event-projections.ts': 'asks whether the car itself paused (suspended_ev)',
  'api/src/lib/session-list-state.ts': 'asks whether the charger itself paused (suspended_evse)',
  'api/src/lib/sorts/session-list-sort.ts': 'sorts a session that the charger itself paused',
  'csms/src/lib/sort-texts.ts': 'the sort order of the layout states and of a paused session',
  'csms/src/lib/session-status-label.ts': 'names a session that the charger itself paused',
  'csms/src/components/layout/site-layout-grid.ts': 'the car of a layout state',
  'csms/src/components/layout/site-layout-legend.ts': 'the states of the legend',
  'csms/src/components/layout/site-layout-replay.ts': 'the state of a replayed station',
  'database/src/schema/certificate-installs.ts':
    'the step `preparing` of a certificate installation',
  'services/src/certificate-install-step.ts': 'the step `preparing` of a certificate installation',
  'services/src/root-install-step.ts': 'the step `preparing` of a certificate installation',
  'api/src/routes/station-certificate.ts': 'the step `preparing` of a certificate installation',
  'csms/src/components/charger-certificates/station-certificate.ts':
    'the step `preparing` of a certificate installation',
};

// The simulator and the conformance tests are the station side: they speak OCPP, not
// `connectors.status`. The code generator and the deployment have no product code.
const NOT_PRODUCT = new Set(['css', 'octt', 'codegen', 'infra']);
const PRODUCT = readdirSync(PACKAGES).filter(
  (name) => !NOT_PRODUCT.has(name) && existsSync(join(PACKAGES, name, 'src')),
);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return /^(?:__tests__|__integration__|dist|generated|node_modules|locales)$/.test(entry.name)
        ? []
        : sources(path);
    }
    // Seeds write demo rows; the AI tool catalog is generated from the API.
    return /\.tsx?$/.test(entry.name) && !/^(?:seed.*|catalog)\.ts$|\.test\.tsx?$/.test(entry.name)
      ? [path]
      : [];
  });
}

const found = PRODUCT.flatMap((name) => sources(join(PACKAGES, name, 'src')))
  .map((path) => ({ file: relative(PACKAGES, path), text: readFileSync(path, 'utf8') }))
  .filter(
    ({ file, text }) =>
      !file.startsWith(MODULE) && OWN_WORDS.test(text.replace(/^\s*(?:\/\/|\*|\/\*).*$/gm, '')),
  )
  .map(({ file }) => file);

describe('charger statuses live in one module', () => {
  it('reads the product packages', () => {
    expect(PRODUCT).toEqual(expect.arrayContaining(['api', 'csms', 'ocpp', 'portal', 'services']));
  });

  it('finds no other file that handles them', () => {
    expect(found.filter((file) => !(file in ALLOWED))).toEqual([]);
  });

  it('allows no file that does not need it any more', () => {
    expect(Object.keys(ALLOWED).filter((file) => !found.includes(file))).toEqual([]);
  });
});
