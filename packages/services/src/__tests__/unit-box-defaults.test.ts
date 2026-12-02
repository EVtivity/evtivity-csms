// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The station-wide unit box cap (second round decision b of the load
// management safety spec) and the TxDefaultProfile helpers.

import { describe, expect, it, vi } from 'vitest';
import type { FakeDb } from './helpers/fake-db.js';
import type { StationPowerInfo, UnitEvseInfo } from '../load-management-model.js';

vi.mock('@evtivity/database', async () => {
  const { createFakeDb, fakeDatabaseModule } = await import('./helpers/fake-db.js');
  const fake: FakeDb = createFakeDb();
  return fakeDatabaseModule(fake, { isOperatorStation: () => 'OPERATOR_STATION' });
});

const { unitBoxPlan, unitBoxKw } = await import('../load-management-rules.js');
const { clearRemovesDefaultProfiles } = await import('../load-management-profiles.js');
const { boxCappedKw, sessionFloorsKw } = await import('../load-management-rules.js');
const profiles = await import('../evse-limit-profiles.js');

const V = 230;
const RATE = { rateUnit: 'A' as const, voltageV: V, phases: 3, profileId: 1_000_000_000 };
const BOX_KW = (32 * 0.8 * V * 3) / 1000;
/** The plan as the allocation builds it: the station's unsplit session floors. */
const planOf = (st: StationPowerInfo, rate: typeof RATE = RATE) =>
  unitBoxPlan(st, rate, sessionFloorsKw({ ...st, phaseSplit: false }));

/** Parkhaus Lindenhof: one station, 8 boxes of 2 EVSEs, 32 A three-phase box budgets. */
function lindenhof(overrides: Partial<StationPowerInfo> = {}): StationPowerInfo {
  const unitEvses: UnitEvseInfo[] = [];
  for (let box = 1; box <= 8; box += 1) {
    for (const n of [box * 2 - 1, box * 2]) {
      unitEvses.push({
        evseNumber: n,
        unitId: `u${String(box)}`,
        kind: 'ac',
        ratingA: 32,
        ratingKw: 22,
      });
    }
  }
  return {
    id: 'sta',
    stationId: 'EM4-MASTER-01',
    circuitId: 'cir',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 352,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    supportedRateUnits: ['A', 'W'],
    profileId: 1_000_000_000,
    circuitVoltageV: V,
    circuitPhases: 3,
    balancingMode: 'evse',
    unitEvses,
    unitBudgets: Array.from({ length: 8 }, (_, i) => ({
      unitId: `u${String(i + 1)}`,
      kind: 'ac' as const,
      maxCurrentA: 32,
      phases: 3,
      maxPowerKw: null,
    })),
    sessions: [1, 3].map((evseNumber) => ({
      sessionId: `ses_${String(evseNumber)}`,
      transactionId: `tx-${String(evseNumber)}`,
      evseDbId: `evs_${String(evseNumber)}`,
      evseNumber,
      unitId: `u${String(Math.ceil(evseNumber / 2))}`,
      kind: 'ac' as const,
      ratingKw: 22,
      ratingA: 32,
      tariffId: null,
      tariffMaxCurrentA: null,
      tariffLoadPriority: 5,
      phases: 'L1L2L3',
      startedAt: new Date('2026-11-24T09:00:00Z'),
    })),
    ...overrides,
  };
}

describe('unit box cap', () => {
  it('caps a station on a station limit at one box while its EVSE ratings pass the budget', () => {
    for (const st of [lindenhof(), lindenhof({ balancingMode: 'station' })]) {
      expect(planOf(st).capKw).toBeCloseTo(BOX_KW, 6);
    }
  });

  it('caps a DC box in kW', () => {
    const st = lindenhof({
      unitEvses: [
        { evseNumber: 1, unitId: 'd1', kind: 'dc', ratingA: 200, ratingKw: 150 },
        { evseNumber: 2, unitId: 'd1', kind: 'dc', ratingA: 200, ratingKw: 150 },
      ],
      unitBudgets: [{ unitId: 'd1', kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 200 }],
      sessions: [],
    });
    expect(planOf(st).capKw).toBeCloseTo(160, 6);
  });

  it('clears a default the station no longer needs by its id, and skips a reserved station', () => {
    const st = lindenhof();
    const previous = new Map([
      [
        'sta',
        [
          {
            evseNumber: 4,
            unitId: 'u2',
            kind: 'ac' as const,
            limitA: 9.6,
            limitKw: 2.2,
            rateUnit: 'A' as const,
          },
        ],
      ],
    ]);
    const releases = profiles.evseDefaultReleases(previous, [], new Map([['sta', st]]));
    expect(releases).toEqual([
      {
        stationId: 'EM4-MASTER-01',
        stationDbId: 'sta',
        evseNumber: 4,
        chargingProfileId: 1_000_000_005,
        commandId: expect.any(String) as unknown,
      },
    ]);
    expect(profiles.evseDefaultReleases(previous, [], new Map())).toEqual([]);
  });
});

describe('clearRemovesDefaultProfiles', () => {
  const none = {
    chargingProfileId: null,
    chargingProfilePurpose: null,
    stackLevel: null,
    evseId: null,
  };
  it('matches a default by its id, by TxDefaultProfile criteria, and not EVSE 0 or another purpose', () => {
    const id = 1_000_000_000;
    expect(clearRemovesDefaultProfiles({ ...none, chargingProfileId: id + 5 }, id)).toEqual([4]);
    expect(clearRemovesDefaultProfiles({ ...none, chargingProfileId: id + 1 }, id)).toEqual([]);
    expect(clearRemovesDefaultProfiles(none, id)).toBe('all');
    expect(clearRemovesDefaultProfiles({ ...none, evseId: 3 }, id)).toEqual([3]);
    expect(clearRemovesDefaultProfiles({ ...none, evseId: 0 }, id)).toEqual([]);
    expect(
      clearRemovesDefaultProfiles({ ...none, chargingProfilePurpose: 'TxProfile' }, id),
    ).toEqual([]);
    // EVSE defaults at stack level 0 share the ids, so a level 0 clear can remove them.
    expect(clearRemovesDefaultProfiles({ ...none, stackLevel: 0 }, id)).toBe('all');
    expect(clearRemovesDefaultProfiles({ ...none, stackLevel: 2 }, id)).toEqual([]);
  });
});

describe('boxCappedKw (A4, I3)', () => {
  it('pauses a station whose box cannot carry its minimum, never leaving it under its floor', () => {
    // A 16 A single-phase box holds 2.944 kW at 80 percent.
    const st = lindenhof({ minPowerKw: 4, sessions: [] });
    expect(boxCappedKw(st, 2.944)).toBe(0);
    expect(boxCappedKw({ ...st, minPowerKw: 2 }, 2.944)).toBeCloseTo(2.944, 9);
    // Two AC sessions need 6 A each on their phases: the box cap below that pauses too.
    const busy = lindenhof({ minPowerKw: 0 });
    expect(boxCappedKw(busy, BOX_KW)).toBeCloseTo(BOX_KW, 9);
    expect(boxCappedKw(busy, 1)).toBe(0);
  });
});

describe('a single-phase box on a three-phase station (review M3)', () => {
  const single = {
    unitId: 'u1',
    kind: 'ac' as const,
    maxCurrentA: 16,
    phases: 1,
    maxPowerKw: null,
  };
  const oneCar = lindenhof({
    minPowerKw: 0,
    unitBudgets: [single],
    sessions: [{ ...lindenhof().sessions![0]!, phases: 'L1' }],
  });

  it('caps an A limit at the box current on every phase, a W limit at the box on one phase', () => {
    // 12.8 A on every phase holds the box's one phase to 12.8 A: 12.8 x 230 V x 3 in station terms.
    expect(unitBoxKw(single, oneCar, RATE)).toBeCloseTo((16 * 0.8 * V * 3) / 1000, 9);
    // A W limit bounds the total only: all of it may land on the box's phase.
    expect(unitBoxKw(single, oneCar, { ...RATE, rateUnit: 'W' })).toBeCloseTo(
      (16 * 0.8 * V) / 1000,
      9,
    );
  });

  it('pauses a station whose box cannot carry its own minimum or its sessions floor', () => {
    const carries = (st: StationPowerInfo): boolean => planOf(st).carriesMinimum;
    // One one-phase car needs 6 A on its phase: 1.38 kW fits the 2.944 kW box.
    expect(carries(oneCar)).toBe(true);
    // A 6 kW own minimum does not, whatever the station limit allows on the other phases.
    expect(carries({ ...oneCar, minPowerKw: 6 })).toBe(false);
    // Two one-phase cars on a 10 A box need 2 x 6 A on its phase: 1.84 kW is too little
    // for a station limited as a whole.
    const two = lindenhof({
      minPowerKw: 0,
      balancingMode: 'station',
      unitBudgets: [{ ...single, maxCurrentA: 10 }],
      sessions: [1, 2].map((n) => ({
        ...lindenhof().sessions![0]!,
        sessionId: `ses_${String(n)}`,
        transactionId: `tx-${String(n)}`,
        evseNumber: n,
        phases: 'L1',
      })),
    });
    expect(carries(two)).toBe(false);
    // No session is paused at 0 A: both floors count, also limited per EVSE (D6).
    expect(carries({ ...two, balancingMode: 'evse' })).toBe(false);
  });

  it('counts the station short when its floors pass a box cap its one station limit reaches (s1)', () => {
    // Property test seed 1: a 16 A one-phase box (12.8 A) holds EVSEs 1 and 2, EVSE 3 is
    // outside any box, three one-phase cars. The box's own two floors (12 A) fit, but the
    // one station limit must carry all three (18 A on L1): it can never be at once at the
    // floors and within the box, so D6 ends a session until the floors fit.
    const car = (n: number) => ({
      ...lindenhof().sessions![0]!,
      sessionId: `ses_${String(n)}`,
      transactionId: `tx-${String(n)}`,
      evseNumber: n,
      unitId: n < 3 ? 'u1' : null,
      phases: 'L1',
    });
    const three = lindenhof({
      minPowerKw: 0,
      unitBudgets: [single],
      sessions: [1, 2, 3].map(car),
    });
    expect(planOf(three).carriesMinimum).toBe(false);
    // With one car ended the two floors (12 A) fit the 12.8 A cap.
    expect(planOf({ ...three, sessions: [1, 3].map(car) }).carriesMinimum).toBe(true);
    // Floors given in the terms the limit goes out in decide alone.
    expect(unitBoxPlan(three, RATE, 0).carriesMinimum).toBe(true);
  });

  it('holds each box to the floors of its own sessions only', () => {
    // A three-phase car in one box and a one-phase car in another: each box
    // carries its own car's 6 A, though neither carries the station's floor.
    const own = { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 16, phases: 3, maxPowerKw: null };
    const st = lindenhof({
      minPowerKw: 0,
      unitBudgets: [own, { ...own, unitId: 'u2' }],
      sessions: [
        {
          ...lindenhof().sessions![0]!,
          sessionId: 'ses_1',
          transactionId: 'tx-1',
          evseNumber: 1,
          phases: 'L1L2L3',
        },
        {
          ...lindenhof().sessions![0]!,
          sessionId: 'ses_3',
          transactionId: 'tx-3',
          evseNumber: 3,
          phases: 'L1',
        },
      ],
    });
    expect(planOf(st).carriesMinimum).toBe(true);
  });
});

describe('what a unit box delivers to its sessions (review C3)', () => {
  const box = { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null };
  const session = lindenhof().sessions![0]!;
  const withCars = (phases: Array<{ phases: string | null; measured: string | null }>) =>
    lindenhof({
      unitBudgets: [box],
      sessions: phases.map((p, i) => ({
        ...session,
        sessionId: `ses_${String(i + 1)}`,
        transactionId: `tx-${String(i + 1)}`,
        evseNumber: i + 1,
        phases: p.phases,
        measuredPhases: p.measured,
      })),
    });
  const delivered = (st: StationPowerInfo): number | null => planOf(st).capBoxKw;
  const phaseKw = (32 * 0.8 * V) / 1000;

  it('gives two one-phase cars on one phase that phase only', () => {
    // The wiring is unknown: the two may share a phase, 25.6 A between them.
    expect(
      delivered(
        withCars([
          { phases: null, measured: 'L1' },
          { phases: null, measured: 'L1' },
        ]),
      ),
    ).toBeCloseTo(phaseKw, 6);
    // Aligned to two phases, each car has a phase's budget.
    expect(
      delivered(
        withCars([
          { phases: 'L1', measured: 'L1' },
          { phases: 'L2', measured: 'L2' },
        ]),
      ),
    ).toBeCloseTo(2 * phaseKw, 6);
  });

  it('holds a three-phase car to its share of the phase it shares', () => {
    // 12.8 A each on the shared phase: 12.8 A on three phases for one, on one for the other.
    expect(
      delivered(
        withCars([
          { phases: null, measured: 'L1L2L3' },
          { phases: null, measured: 'L1' },
        ]),
      ),
    ).toBeCloseTo((12.8 * V * 4) / 1000, 6);
  });
});

describe('holdToBoxes (review I3 H1)', () => {
  it('holds a split station to the box by the limit it is sent, three times its busiest share', async () => {
    const { holdToBoxes } = await import('../load-management-rules.js');
    const st = lindenhof();
    const split = {
      stationId: 'S',
      stationDbId: 'sta',
      allocatedKw: 11.59,
      currentDrawKw: 0,
      phaseWeights: { L1: 1, L2: 0, L3: 0 },
    };
    // Sent at 34.77 kW (3 x 11.59), above a 17.66 kW cap: held, unsplit, never above its allocation.
    const held = holdToBoxes(split, st, 17.664, true);
    expect(held.phaseWeights).toBeUndefined();
    expect(held.allocatedKw).toBeCloseTo(11.59, 6);
    expect(held.limitedBy).toBe('unit_budget');
    // An even spread under the cap passes unchanged.
    const even = { stationId: 'S', stationDbId: 'sta', allocatedKw: 11.59, currentDrawKw: 0 };
    expect(holdToBoxes(even, st, 17.664, true)).toBe(even);
  });
});

describe('a single-phase box', () => {
  it('counts the sessions of a single-phase box on its one phase', () => {
    const single = {
      unitId: 'u1',
      kind: 'ac' as const,
      maxCurrentA: 16,
      phases: 1,
      maxPowerKw: null,
    };
    // Two cars with unaligned phases: the box still carries one car's 6 A on its phase.
    const unaligned = lindenhof({
      minPowerKw: 0,
      unitBudgets: [single],
      sessions: [
        { ...lindenhof().sessions![0]!, phases: null, measuredPhases: null },
        { ...lindenhof().sessions![1]!, phases: null, measuredPhases: null },
      ],
    });
    expect(planOf(unaligned).carriesMinimum).toBe(true);
  });
});
