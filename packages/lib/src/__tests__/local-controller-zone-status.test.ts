// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  ZONE_STATUS_MAX_AGE_MS,
  parseZoneStatus,
  zoneConfigHash,
  zoneStatusBounded,
} from '../local-controller.js';

const status = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: 1,
  configHash: 'abc',
  budgetKw: 40,
  bounded: true,
  countedKw: 35,
  members: [{ stationId: 'CS1', state: 'accepted', countedKw: 35 }],
  ...over,
});

describe('zone status (safety spec 10.6)', () => {
  it('parses a valid status', () => {
    expect(parseZoneStatus(status())?.bounded).toBe(true);
  });

  it('refuses malformed reports', () => {
    for (const bad of [
      null,
      [],
      status({ schemaVersion: 2 }),
      status({ bounded: 'yes' }),
      status({ budgetKw: -1 }),
      status({ budgetKw: Number.NaN }),
      status({ countedKw: -2 }),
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

  it('is never bounded without a counted sum', () => {
    expect(parseZoneStatus(status({ countedKw: null }))?.bounded).toBe(false);
  });

  it('counts the budget only for a fresh bounded status while online', () => {
    const at = new Date(1_000_000);
    expect(zoneStatusBounded(status(), at, true, at.getTime() + ZONE_STATUS_MAX_AGE_MS)).toBe(true);
    expect(zoneStatusBounded(status(), at, true, at.getTime() + ZONE_STATUS_MAX_AGE_MS + 1)).toBe(
      false,
    );
    // Offline: the last bounded status stands (the controller keeps enforcing it, I1).
    expect(zoneStatusBounded(status(), at, false, at.getTime() + 10 * ZONE_STATUS_MAX_AGE_MS)).toBe(
      true,
    );
    expect(zoneStatusBounded(status({ bounded: false }), at, false, at.getTime())).toBe(false);
    expect(zoneStatusBounded(status(), null, false, at.getTime())).toBe(false);
    expect(zoneStatusBounded({ bad: true }, at, true, at.getTime())).toBe(false);
  });

  it('hashes the configuration content', () => {
    const root = { type: 'panel' as const, id: 'p', name: 'P', stations: [], children: [] };
    const a = zoneConfigHash({ strategy: 'equal_share', root });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(zoneConfigHash({ strategy: 'priority_based', root })).not.toBe(a);
    expect(zoneConfigHash({ strategy: 'equal_share', root: { ...root, name: 'Q' } })).not.toBe(a);
  });
});
