// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  ZONE_STATUS_MAX_AGE_MS,
  parseZoneStatus,
  readZoneCount,
  stationsWithoutStackLevel,
  zoneConfigHash,
} from '../local-controller.js';

const COUNTED = {
  most: { kw: 35, L1: 15, L2: 10, L3: 10 },
  least: { kw: 7, L1: 7, L2: 0, L3: 0 },
};

const status = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: 2,
  configHash: 'abc',
  budgetKw: 40,
  counted: COUNTED,
  members: [{ stationId: 'CS1', state: 'accepted', countedKw: 35 }],
  ...over,
});

describe('zone status (safety spec 10.6)', () => {
  it('parses a valid status', () => {
    expect(parseZoneStatus(status())).toEqual(status());
    expect(parseZoneStatus(status({ counted: null }))?.counted).toBeNull();
  });

  it('refuses malformed reports', () => {
    for (const bad of [
      null,
      [],
      status({ schemaVersion: 1 }),
      status({ schemaVersion: 3 }),
      status({ counted: undefined }),
      status({ counted: { most: COUNTED.most } }),
      status({ counted: { ...COUNTED, least: { ...COUNTED.least, L2: -1 } } }),
      status({ counted: { ...COUNTED, most: { kw: 35, L1: 15, L2: 10 } } }),
      status({ budgetKw: -1 }),
      status({ budgetKw: Number.NaN }),
      status({ configHash: 7 }),
      status({ members: 'x' }),
      status({ members: [{ stationId: '', state: 'accepted', countedKw: 1 }] }),
      status({ members: [{ stationId: 'A', state: 'accepted', countedKw: -1 }] }),
      status({
        members: Array.from({ length: 201 }, () => ({
          stationId: 'A',
          state: 'x',
          countedKw: null,
        })),
      }),
    ]) {
      expect(parseZoneStatus(bad)).toBeNull();
    }
  });

  it('names the stations that report no highest stack level, and drops what is no reason', () => {
    const member = (stationId: string, reasons?: unknown) => ({
      stationId,
      state: 'accepted',
      countedKw: 22,
      ...(reasons === undefined ? {} : { reasons }),
    });
    const members = [
      member('B', ['level-unknown']),
      member('A', ['foreign-top', 'level-unknown']),
      member('C', ['foreign-top']),
      member('D'),
      member('E', 'level-unknown'),
      member('F', [7, 'x'.repeat(33)]),
    ];
    expect(stationsWithoutStackLevel(status({ members }))).toEqual(['A', 'B']);
    expect(parseZoneStatus(status({ members }))?.members.map((m) => m.reasons)).toEqual([
      ['level-unknown'],
      ['foreign-top', 'level-unknown'],
      ['foreign-top'],
      undefined,
      undefined,
      undefined,
    ]);
    const many = Array.from({ length: 50 }, (_, i) => `r${String(i)}`);
    expect(
      parseZoneStatus(status({ members: [member('A', many)] }))?.members[0]?.reasons,
    ).toHaveLength(10);
    expect(stationsWithoutStackLevel(null)).toEqual([]);
  });

  it('counts by a fresh status with a count, and by the last one while offline', () => {
    const at = new Date(1_000_000);
    const max = at.getTime() + ZONE_STATUS_MAX_AGE_MS;
    expect(readZoneCount(parseZoneStatus(status()), at, true, max)).toEqual(COUNTED);
    expect(readZoneCount(parseZoneStatus(status()), at, true, max + 1)).toBeNull();
    // Offline: the last status stands (the controller keeps enforcing it, I1).
    expect(readZoneCount(parseZoneStatus(status()), at, false, 10 * max)).toEqual(COUNTED);
    expect(readZoneCount(parseZoneStatus(status({ counted: null })), at, false, max)).toBeNull();
    expect(readZoneCount(parseZoneStatus(status()), null, false, max)).toBeNull();
    expect(readZoneCount(null, at, true, max)).toBeNull();
  });

  it('hashes the configuration content', () => {
    const root = { type: 'panel' as const, id: 'p', name: 'P', stations: [], children: [] };
    const a = zoneConfigHash({ strategy: 'equal_share', root });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(zoneConfigHash({ strategy: 'priority_based', root })).not.toBe(a);
    expect(zoneConfigHash({ strategy: 'equal_share', root: { ...root, name: 'Q' } })).not.toBe(a);
  });
});
