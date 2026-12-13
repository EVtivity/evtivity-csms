// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Rows each table read resolves to.
const rows = vi.hoisted(() => ({
  profiles: [] as unknown[],
  checks: [] as unknown[],
}));

vi.mock('@evtivity/database', () => {
  const chargingProfiles = { __table: 'profiles' };
  const stationLimitChecks = { __table: 'checks' };
  const select = () => {
    let table = '';
    const chain: Record<string, unknown> = {};
    chain['from'] = (t: { __table: string }) => {
      table = t.__table;
      return chain;
    };
    chain['where'] = () => chain;
    chain['orderBy'] = () => chain;
    chain['then'] = (resolve: (v: unknown[]) => unknown) =>
      Promise.resolve(table === 'profiles' ? rows.profiles : rows.checks).then(resolve);
    return chain;
  };
  return { db: { select }, chargingProfiles, stationLimitChecks };
});

import {
  checkFoundForeignLimit,
  foreignProfileStationIds,
  foreignProfileUnbinds,
  ownDefaultProfileIds,
} from '../load-management-foreign-profiles.js';
import { LOAD_MANAGEMENT_PROFILE_ID } from '@evtivity/load-rules/load-management-profiles';

// The defaults load management sends EVSEs 1 and 2 of a station with the default profile id.
const OWN = ownDefaultProfileIds(LOAD_MANAGEMENT_PROFILE_ID, [1, 2]);

const txDefault = (id: number | null, stackLevel: number) => ({
  id,
  purpose: 'TxDefaultProfile',
  stackLevel,
});

describe('foreignProfileUnbinds', () => {
  it('counts a TxDefaultProfile of another sender at or above the level of the EVSE defaults', () => {
    expect(foreignProfileUnbinds([txDefault(7, 2)], 'evse_defaults_l1', OWN)).toBe(true);
    expect(foreignProfileUnbinds([txDefault(7, 1)], 'evse_defaults_l1', OWN)).toBe(true);
    expect(foreignProfileUnbinds([txDefault(7, 0)], 'evse_defaults_l1', OWN)).toBe(false);
    expect(foreignProfileUnbinds([txDefault(7, 0)], 'evse_defaults_l0', OWN)).toBe(true);
    expect(foreignProfileUnbinds([txDefault(null, 3)], 'evse_defaults_l1', OWN)).toBe(true);
  });

  it('leaves out load management profiles, other purposes and the Whole-Station Limit', () => {
    expect([...OWN]).toEqual([1_000_000_002, 1_000_000_003]);
    expect(foreignProfileUnbinds([txDefault(1_000_000_002, 1)], 'evse_defaults_l1', OWN)).toBe(
      false,
    );
    expect(
      foreignProfileUnbinds(
        [{ id: 7, purpose: 'TxProfile', stackLevel: 5 }],
        'evse_defaults_l1',
        OWN,
      ),
    ).toBe(false);
    // The station limit caps every TxDefaultProfile.
    expect(foreignProfileUnbinds([txDefault(7, 5)], 'station_max', OWN)).toBe(false);
    expect(foreignProfileUnbinds([txDefault(7, 5)], null, OWN)).toBe(false);
  });
});

describe('foreignProfileUnbinds by exact id (review L3)', () => {
  it('counts a TxDefaultProfile of another sender with an id at or above 1,000,000,000', () => {
    expect(foreignProfileUnbinds([txDefault(1_000_000_000, 1)], 'evse_defaults_l1', OWN)).toBe(
      true,
    );
    expect(foreignProfileUnbinds([txDefault(1_000_000_004, 1)], 'evse_defaults_l1', OWN)).toBe(
      true,
    );
    expect(foreignProfileUnbinds([txDefault(2_000_000_000, 3)], 'evse_defaults_l0', OWN)).toBe(
      true,
    );
  });

  it('takes the ids of a station with a reported MaxExternalConstraintsId', () => {
    const own = ownDefaultProfileIds(1_500_000_001, [1]);
    expect([...own]).toEqual([1_500_000_003]);
    expect(foreignProfileUnbinds([txDefault(1_500_000_003, 1)], 'evse_defaults_l1', own)).toBe(
      false,
    );
    expect(foreignProfileUnbinds([txDefault(1_000_000_002, 1)], 'evse_defaults_l1', own)).toBe(
      true,
    );
  });
});

describe('checkFoundForeignLimit', () => {
  it('reads a composite that differs from the known profiles in the profiles step', () => {
    const step = (source: string) => [
      { id: 'settings', conflicts: [] },
      { id: 'profiles', conflicts: [{ evseId: 1, source }] },
    ];
    expect(checkFoundForeignLimit(step('composite'))).toBe(true);
    expect(checkFoundForeignLimit(step('known_profile'))).toBe(false);
    expect(checkFoundForeignLimit([{ id: 'profiles', conflicts: [] }])).toBe(false);
    expect(checkFoundForeignLimit(null)).toBe(false);
  });
});

describe('foreignProfileStationIds', () => {
  beforeEach(() => {
    rows.profiles = [];
    rows.checks = [];
  });

  it('finds a station report, a copy of a send and the latest check run, never an earlier run', async () => {
    rows.profiles = [
      // A station report holds a list.
      {
        stationId: 'a',
        evseId: 1,
        source: 'station_reported',
        profileData: [{ id: 7, chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 2 }],
      },
      // A copy of an earlier send holds one profile.
      {
        stationId: 'b',
        evseId: 1,
        source: 'csms_set',
        profileData: { id: 8, chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 1 },
      },
      // Below the level of station c's defaults.
      {
        stationId: 'c',
        evseId: 1,
        source: 'station_reported',
        profileData: [{ id: 9, chargingProfilePurpose: 'TxDefaultProfile', stackLevel: 0 }],
      },
    ];
    const found = (source: string) => [{ id: 'profiles', conflicts: [{ evseId: 1, source }] }];
    rows.checks = [
      // Newest first: station d's latest run found a foreign limit, station e's latest did not.
      { stationId: 'd', steps: found('composite') },
      { stationId: 'e', steps: [{ id: 'profiles', conflicts: [] }] },
      { stationId: 'e', steps: found('composite') },
    ];
    const ids = await foreignProfileStationIds(
      ['a', 'b', 'c', 'd', 'e'].map((id) => ({
        id,
        limitMethod: 'evse_defaults_l1' as const,
        ownProfileIds: OWN,
      })),
    );
    expect([...ids].sort()).toEqual(['a', 'b', 'd']);
  });

  it('reads nothing without stations', async () => {
    expect((await foreignProfileStationIds([])).size).toBe(0);
  });
});
