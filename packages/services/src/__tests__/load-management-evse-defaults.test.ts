// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// EVSE defaults (plan 2026-11-26, Task B4, safety spec I8) and the rate
// unit a station proved (Task B4a).

import { describe, expect, it, vi } from 'vitest';
import type { FakeDb } from './helpers/fake-db.js';
import { EVSE_LIMIT_REPLY_BOUND_MS, type LimitRecord } from '@evtivity/lib/load-limit-state';
import type { AppliedAllocation } from '../load-limit-records.js';
import type { StationEvseInfo, StationPowerInfo } from '../load-management-model.js';

vi.mock('@evtivity/database', async () => {
  const { createFakeDb, fakeDatabaseModule } = await import('./helpers/fake-db.js');
  const fake: FakeDb = createFakeDb();
  return fakeDatabaseModule(fake, { isOperatorStation: () => 'OPERATOR_STATION' });
});

const { evseDefaultLimits, connectorFloorsFitBoxes, effectiveLimitMethod, evseDefaultsRateUnit } =
  await import('../load-management-rules.js');
const { buildEvseDefaultProfile } = await import('../evse-limit-profiles.js');
const entries = {
  ...(await import('../load-limit-backoff.js')),
  ...(await import('../load-limit-evse-records.js')),
  ...(await import('../load-limit-failures.js')),
  ...(await import('../load-limit-might.js')),
  ...(await import('../load-limit-reservations.js')),
  ...(await import('../load-limit-sends.js')),
};
const {
  chargingRateUnitFor,
  hasKnownAcEvse,
  provenRateUnit,
  sendRateUnit,
  parseStationRateUnits,
  swappableRejectedUnits,
} = await import('../load-management-rate-units.js');
const { effectiveBalancingMode } = await import('../load-management-rules.js');
const { LOAD_MANAGEMENT_REFRESH_MS } = await import('../load-management-profiles.js');

const V = 230;
const RATE = { rateUnit: 'A' as const, voltageV: V, phases: 3, profileId: 1_000_000_000 };
const PER_A = (V * 3) / 1000;

/** The reported master: two boxes of two 22 kW EVSEs, 32 A three-phase box budgets. */
function master(overrides: Partial<StationPowerInfo> = {}): StationPowerInfo {
  const stationEvses: StationEvseInfo[] = [1, 2, 3, 4].map((n) => ({
    evseNumber: n,
    unitId: `u${String(Math.ceil(n / 2))}`,
    kind: 'ac',
    typedKind: 'ac' as const,
    ratingA: 32,
    ratingKw: 22,
  }));
  return {
    id: 'sta',
    stationId: 'MASTER',
    circuitId: 'cir',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 88,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'W',
    supportedRateUnits: [],
    profileId: 1_000_000_000,
    circuitVoltageV: V,
    circuitPhases: 3,
    limitMethod: 'evse_defaults_l0',
    stationEvses,
    unitBudgets: ['u1', 'u2'].map((unitId) => ({
      unitId,
      kind: 'ac' as const,
      maxCurrentA: 32,
      phases: 3,
      maxPowerKw: null,
    })),
    sessions: [1, 2, 3, 4].map((evseNumber) => ({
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
      startedAt: new Date('2026-11-26T09:00:00Z'),
    })),
    ...overrides,
  };
}

const sum = (values: ReadonlyArray<{ limitKw: number }>): number =>
  values.reduce((total, v) => total + v.limitKw, 0);

function accepted(kw: number): LimitRecord {
  return { state: 'accepted', commandId: `c-${String(kw)}`, sentKw: kw, mightKw: kw };
}

describe('evseDefaultLimits (I8)', () => {
  it('splits the allocation over every EVSE in A, each box within 80 percent of its budget', () => {
    const values = evseDefaultLimits(master(), 55.2, RATE);
    expect(values.map((v) => v.evseNumber)).toEqual([1, 2, 3, 4]);
    expect(values.every((v) => v.rateUnit === 'A' && v.stackLevel === 0)).toBe(true);
    for (const box of [
      [1, 2],
      [3, 4],
    ]) {
      const amps = values
        .filter((v) => box.includes(v.evseNumber))
        .reduce((t, v) => t + (v.limitA ?? 0), 0);
      expect(amps).toBeLessThanOrEqual(32 * 0.8 + 1e-9);
    }
    expect(values.map((v) => v.limitA)).toEqual([12.8, 12.8, 12.8, 12.8]);
    expect(sum(values)).toBeLessThanOrEqual(55.2);
  });

  // Owner decision 2026-12-01 (property seed 5): a session load management is ending gets
  // 0 A whatever its EVSE held, so no floor default outlives the session.
  it('gives an EVSE whose session D6 is ending 0 A, room or not, and the others their floors', () => {
    const two = master({ sessions: master().sessions?.slice(0, 2) ?? [] });
    const ending = new Set([1]);
    // No room: EVSE 1 gets 0 A, EVSE 2 keeps its own 6 A floor.
    expect(evseDefaultLimits(two, 0, RATE, ending).map((v) => v.limitA)).toEqual([0, 6, 0, 0]);
    // Room for more: EVSE 1 still gets 0 A, never its floor or a share.
    const roomy = evseDefaultLimits(two, 40, RATE, ending);
    expect(roomy[0]?.limitA).toBe(0);
    expect(roomy[1]?.limitA ?? 0).toBeGreaterThanOrEqual(6);
    // Without the stop the same EVSE holds its floor at least.
    expect(evseDefaultLimits(two, 0, RATE)[0]?.limitA).toBe(6);
  });

  // Beta.5 fix round (property pause case): the station is allocated at its floors, the
  // ending one included; an ending EVSE at 0 A never hands that floor to the other EVSEs,
  // or the station passes its circuit by it while the ending car may still draw 6 A.
  it('gives a paused EVSE 0 A and its share to the charging EVSEs (R2, R3)', () => {
    const two = master({ sessions: master().sessions?.slice(0, 2) ?? [] });
    const values = evseDefaultLimits(two, 12 * PER_A, RATE, new Set([1]));
    expect(values.map((v) => v.limitA)).toEqual([0, 12, 0, 0]);
  });

  it('counts a paused car at its reading inside its box (R6)', () => {
    // EVSEs 1 and 2 share box u1 (25.6 A); the paused car on EVSE 1 still draws 10 A.
    const sessions = master().sessions?.slice(0, 2) ?? [];
    const drawing = sessions.map((x, i) => (i === 0 ? { ...x, drawA: 10, drawAAtMs: 1 } : x));
    const values = evseDefaultLimits(master({ sessions: drawing }), 40 * PER_A, RATE, new Set([1]));
    expect(values[0]?.limitA).toBe(0);
    expect(values[1]?.limitA ?? 0).toBeLessThanOrEqual(25.6 - 10 + 1e-6);
    const idle = evseDefaultLimits(master({ sessions }), 40 * PER_A, RATE, new Set([1]));
    expect(idle[1]?.limitA ?? 0).toBeGreaterThan(25.6 - 10 + 1e-6);
  });

  // Property seed 3 (I2): a default the station refused counts at its rating in its box,
  // so the other EVSEs of the box share only what that leaves.
  it('holds the rating of an unbound EVSE default in its unit box', () => {
    const two = master({
      sessions: master().sessions?.slice(1, 2) ?? [],
      unboundEvseNumbers: [1],
    });
    const values = evseDefaultLimits(two, 40, RATE);
    // Box u1 carries 25.6 A; EVSE 1 holds its 32 A rating, so the car on EVSE 2 gets only
    // its floor, and the floors do not fit the box: that session is paused (R3).
    expect(values[1]?.limitA).toBe(6);
    expect(connectorFloorsFitBoxes(two, RATE)).toBe(false);
    expect(connectorFloorsFitBoxes(master({ sessions: two.sessions ?? [] }), RATE)).toBe(true);
  });

  it('never sends more than the allocation or the session floors, counting every phase', () => {
    // Four charging EVSEs at 6 A on every phase: 16.56 kW of floors, never sent less (R1).
    for (const kw of [0, 3, 8.28, 16.56, 20, 33.12, 40]) {
      const values = evseDefaultLimits(master(), kw, RATE);
      expect(sum(values)).toBeLessThanOrEqual(Math.max(kw, 4 * 6 * PER_A) + 1e-6);
      for (const v of values) {
        expect(v.limitKw).toBeGreaterThanOrEqual((v.limitA ?? 0) * PER_A - 1e-12);
      }
    }
  });

  it('fills the charging EVSEs to their caps, every idle EVSE at 0 A (I14)', () => {
    const one = master({ sessions: master().sessions?.slice(0, 1) ?? [] });
    // 12 A of allocation: the car takes all of it, the idle EVSEs nothing.
    const values = evseDefaultLimits(one, 6 * PER_A * 2, RATE);
    expect(values.map((v) => v.limitA)).toEqual([12, 0, 0, 0]);
    // Past the car's cap (its box: 25.6 A) the rest stays unsent: idle EVSEs hold 0 A.
    const more = evseDefaultLimits(one, (25.6 + 13) * PER_A, RATE);
    expect(more.map((v) => v.limitA)).toEqual([25.6, 0, 0, 0]);
  });

  it('gives a car its tariff limit and the idle EVSEs of its station 0 A (I14)', () => {
    // A car in each box (EVSEs 1 and 3), the idle EVSE beside each.
    const one = master({
      sessions: (master().sessions ?? [])
        .filter((s) => s.evseNumber === 1 || s.evseNumber === 3)
        .map((s) => ({ ...s, tariffMaxCurrentA: 16 })),
    });
    for (const kw of [12 * PER_A, 20 * PER_A, 32 * PER_A, 38 * PER_A, 44 * PER_A]) {
      const values = evseDefaultLimits(one, kw, RATE);
      const cars = values.filter((v) => v.evseNumber === 1 || v.evseNumber === 3);
      const carA = Math.min(16, kw / PER_A / 2);
      for (const car of cars) expect(car.limitA, `${String(kw)} kW`).toBeCloseTo(carA, 1);
      const idle = values
        .filter((v) => v.evseNumber === 2 || v.evseNumber === 4)
        .map((v) => v.limitA);
      expect(idle, `${String(kw)} kW`).toEqual([0, 0]);
    }
  });

  it('holds every idle EVSE at 0 A, whatever the allocation', () => {
    const idleStation = master({ sessions: [], hasActiveSession: false });
    for (let kw = 0; kw <= 90; kw += 0.37) {
      const values = evseDefaultLimits(idleStation, kw, RATE);
      for (const v of values) expect(v.limitA, `${String(kw)} kW`).toBe(0);
    }
  });

  it('holds a car to 80 percent of its box and the idle EVSE beside it at 0 A', () => {
    const station = master({
      sessions: master().sessions?.slice(0, 1) ?? [],
      unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 10, phases: 3, maxPowerKw: null }],
    });
    const values = evseDefaultLimits(station, 40, RATE);
    expect(values.find((v) => v.evseNumber === 1)?.limitA).toBe(8);
    expect(values.find((v) => v.evseNumber === 2)?.limitA).toBe(0);
  });

  it('gives a charging AC EVSE at least 6 A, never 0 A, for any allocation (D6)', () => {
    for (let kw = 0; kw <= 4 * 32 * 0.8 * PER_A + 2; kw += 0.37) {
      const values = evseDefaultLimits(master(), kw, RATE);
      for (const v of values) {
        expect(v.limitA ?? 0, `${String(kw)} kW`).toBeGreaterThanOrEqual(6);
      }
      expect(sum(values)).toBeLessThanOrEqual(Math.max(kw, 4 * 6 * PER_A) + 1e-6);
    }
  });

  it('tells D6 when a box cannot carry its charging EVSEs floors (I11)', () => {
    const box = (maxCurrentA: number): NonNullable<StationPowerInfo['unitBudgets']> => [
      { unitId: 'u1', kind: 'ac', maxCurrentA, phases: 3, maxPowerKw: null },
    ];
    const one = master().sessions?.slice(0, 1) ?? [];
    expect(connectorFloorsFitBoxes(master({ sessions: one, unitBudgets: box(16) }), RATE)).toBe(
      true,
    );
    expect(connectorFloorsFitBoxes(master({ unitBudgets: box(10) }), RATE)).toBe(false);
    // A W default of a three-phase session may reach one phase in full: 18 A over 12.8 A.
    const watts = { ...RATE, rateUnit: 'W' as const };
    const wOnly = master({ sessions: one, unitBudgets: box(16), supportedRateUnits: ['W'] });
    expect(connectorFloorsFitBoxes(wOnly, watts)).toBe(false);
    // Of unknown phases its floor is one phase's (lead decision 2026-11-27): 2 x 6 A of 12.8 A.
    const unknown = (master().sessions ?? []).slice(0, 2).map((s) => ({ ...s, phases: null }));
    const wUnknown = master({ sessions: unknown, unitBudgets: box(16), supportedRateUnits: ['W'] });
    expect(connectorFloorsFitBoxes(wUnknown, watts)).toBe(true);
    // An A default counts on its session's phases: 6 A on L1 and on L2 fit 8 A, two on L1 do not.
    const onPhases = (a: string, b: string): StationPowerInfo =>
      master({
        unitBudgets: box(10),
        sessions: (master().sessions ?? []).slice(0, 2).map((s, i) => ({
          ...s,
          phases: i === 0 ? a : b,
        })),
      });
    expect(connectorFloorsFitBoxes(onPhases('L1', 'L2'), RATE)).toBe(true);
    expect(connectorFloorsFitBoxes(onPhases('L1', 'L1'), RATE)).toBe(false);
    expect(
      connectorFloorsFitBoxes(master({ limitMethod: 'station_max', unitBudgets: box(1) }), RATE),
    ).toBe(true);
  });

  it('holds a charging EVSE at 6 A when its box has no room for it (D6)', () => {
    const station = master({
      unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 10, phases: 3, maxPowerKw: null }],
    });
    const values = evseDefaultLimits(station, 88, RATE);
    expect(values.find((v) => v.evseNumber === 1)?.limitA).toBe(6);
    expect(values.find((v) => v.evseNumber === 2)?.limitA).toBe(6);
  });

  it('raises a cap below 6 A to the floor, also when the share or the box cannot hold it', () => {
    const one = (patch: Record<string, number>): StationPowerInfo =>
      master({
        sessions: (master().sessions ?? []).slice(0, 1).map((s) => ({ ...s, ...patch })),
      });
    for (const patch of [{ evNeedsKw: 2 * PER_A }, { planKw: 3 * PER_A }]) {
      // The share is below the floor: the session keeps its 6 A, never 0 A (D6).
      const short = evseDefaultLimits(one(patch), 4 * PER_A, RATE);
      expect(short.find((v) => v.evseNumber === 1)?.limitA).toBe(6);
      expect(sum(short)).toBeLessThanOrEqual(6 * PER_A + 1e-6);
      // The share holds the floor: raised to 6 A, never above the cap's floor.
      const fits = evseDefaultLimits(one(patch), 40, RATE);
      expect(fits.find((v) => v.evseNumber === 1)?.limitA).toBe(6);
    }
    const boxed = master({
      sessions: (master().sessions ?? [])
        .slice(0, 2)
        .map((s) => (s.evseNumber === 2 ? { ...s, evNeedsKw: 2 * PER_A } : s)),
      unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 10, phases: 3, maxPowerKw: null }],
    });
    const values = evseDefaultLimits(boxed, 88, RATE);
    expect(values.filter((v) => v.evseNumber <= 2).map((v) => v.limitA)).toEqual([6, 6]);
  });

  it('holds a charging EVSE to its tariff current limit', () => {
    const station = master();
    station.sessions = (station.sessions ?? []).map((s) =>
      s.evseNumber === 1 ? { ...s, tariffMaxCurrentA: 6 } : s,
    );
    const values = evseDefaultLimits(station, 55.2, RATE);
    expect(values[0]?.limitA).toBe(6);
    expect(values[0]?.reason).toBe('tariff_limit');
  });

  it('folds the depot plan power and the ISO 15118 limit into the default (defaults only)', () => {
    const station = master();
    station.sessions = (station.sessions ?? []).map((s) =>
      s.evseNumber === 1
        ? { ...s, planKw: 10 * PER_A }
        : s.evseNumber === 2
          ? { ...s, evNeedsKw: 8 * PER_A }
          : s.evseNumber === 3
            ? { ...s, planKw: 0 }
            : { ...s, evNeedsKw: 2 * PER_A },
    );
    const values = evseDefaultLimits(station, 88, RATE);
    const byEvse = new Map(values.map((v) => [v.evseNumber, v]));
    expect(byEvse.get(1)?.limitA).toBe(10);
    expect(byEvse.get(1)?.reason).toBe('depot_plan');
    expect(byEvse.get(2)?.limitA).toBe(8);
    expect(byEvse.get(2)?.reason).toBe('connector_max');
    // Neither a plan power of 0 nor an EV limit below 6 A goes below the 6 A floor (D6).
    expect(byEvse.get(3)?.limitA).toBe(6);
    expect(byEvse.get(4)?.limitA).toBe(6);
  });

  it('counts an AC rating at least at its current on every circuit phase', () => {
    const low = master({
      stationEvses: (master().stationEvses ?? []).map((e) => ({ ...e, ratingKw: 11 })),
    });
    const values = evseDefaultLimits(low, 20, RATE);
    expect(values.every((v) => v.ratingKw === 32 * PER_A)).toBe(true);
  });

  it('counts an unrated EVSE at its circuit capacity', () => {
    const unrated = master({
      circuitCapacityKw: 40,
      stationEvses: (master().stationEvses ?? []).map((e) => ({ ...e, ratingKw: null })),
    });
    expect(evseDefaultLimits(unrated, 20, RATE).every((v) => v.ratingKw === 40)).toBe(true);
  });

  it('sends nothing for a station not on the method', () => {
    expect(evseDefaultLimits(master({ limitMethod: 'station_max' }), 55.2, RATE)).toEqual([]);
    expect(evseDefaultLimits(master({ limitMethod: null }), 55.2, RATE)).toEqual([]);
    expect(effectiveLimitMethod({ limitMethod: null })).toBe('station_max');
  });

  it('goes in W only for a station that reports W only and never proved A', () => {
    const w = evseDefaultLimits(master({ supportedRateUnits: ['W'] }), 20, RATE);
    expect(w.every((v) => v.rateUnit === 'W')).toBe(true);
    const proven = evseDefaultLimits(
      master({ supportedRateUnits: ['W'], provenRateUnits: ['A'] }),
      20,
      RATE,
    );
    expect(proven.every((v) => v.rateUnit === 'A')).toBe(true);
  });

  it('holds a box of W defaults to its budget on one phase, above the session floors', () => {
    const values = evseDefaultLimits(master({ supportedRateUnits: ['W'] }), 55.2, RATE);
    // Two charging EVSEs a box: each keeps its 6 A three-phase floor, 18 A on one phase (D6).
    for (const box of ['u1', 'u2']) {
      const amps = values
        .filter((v) => v.unitId === box)
        .reduce((t, v) => t + (v.limitKw * 1000) / V, 0);
      expect(amps).toBeLessThanOrEqual(Math.max(32 * 0.8, 2 * 18) + 1e-9);
    }
    const idle = master({ supportedRateUnits: ['W'], sessions: [] });
    for (const box of ['u1', 'u2']) {
      const amps = evseDefaultLimits(idle, 55.2, RATE)
        .filter((v) => v.unitId === box)
        .reduce((t, v) => t + (v.limitKw * 1000) / V, 0);
      expect(amps).toBeLessThanOrEqual(32 * 0.8 + 1e-9);
    }
  });

  it('gives a single-phase car of a single-phase box its 6 A on one phase in W', () => {
    const oneBox = master({
      supportedRateUnits: ['W'],
      unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 16, phases: 1, maxPowerKw: null }],
      stationEvses: [1, 2].map((n) => ({
        evseNumber: n,
        unitId: 'u1',
        kind: 'ac' as const,
        typedKind: 'ac' as const,
        ratingA: 16,
        ratingKw: 11,
      })),
      sessions: (master().sessions ?? [])
        .slice(0, 1)
        .map((s) => ({ ...s, unitId: 'u1', phases: 'L1', measuredPhases: 'L1' })),
    });
    // The box holds 12.8 A on its one phase: 2.944 kW in W, room for one car's 1.38 kW.
    const [first, second] = evseDefaultLimits(oneBox, 2.944, RATE);
    expect(first?.rateUnit).toBe('W');
    expect(first?.limitKw).toBeGreaterThanOrEqual(1.38 - 1e-9);
    expect((first?.limitKw ?? 0) + (second?.limitKw ?? 0)).toBeLessThanOrEqual(2.944 + 1e-9);
  });

  it('gives a three-phase car of a single-phase box 6 A on each of its phases in W', () => {
    const oneBox = master({
      supportedRateUnits: ['W'],
      unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 16, phases: 1, maxPowerKw: null }],
      stationEvses: [1, 2].map((n) => ({
        evseNumber: n,
        unitId: 'u1',
        kind: 'ac' as const,
        typedKind: 'ac' as const,
        ratingA: 16,
        ratingKw: 11,
      })),
      sessions: (master().sessions ?? [])
        .slice(0, 1)
        .map((s) => ({ ...s, unitId: 'u1', phases: 'L1L2L3', measuredPhases: 'L1L2L3' })),
    });
    // A W default spreads over the car's three phases: 6 A each needs 4.14 kW, which the
    // box's 2.944 kW on its one phase cannot carry, so the floors do not fit (D6 stops one).
    const [first] = evseDefaultLimits(oneBox, 2.944, RATE);
    expect(first?.limitKw ?? 0).not.toSatisfy((kw: number) => kw > 1e-9 && kw < 4.14 - 1e-9);
    expect(connectorFloorsFitBoxes(oneBox, RATE)).toBe(false);
  });

  it('limits the station by TxDefaultProfiles only, never per-EVSE TxProfiles', () => {
    expect(effectiveBalancingMode(master({ balancingMode: 'evse' }))).toBe('station');
  });
});

describe('buildEvseDefaultProfile at the method stack level', () => {
  const value = {
    evseNumber: 2,
    unitId: 'u1',
    kind: 'ac' as const,
    limitA: 12.8,
    limitKw: 8.832,
    rateUnit: 'A' as const,
  };
  it('sends level 0 as a Relative schedule without startSchedule', () => {
    const payload = buildEvseDefaultProfile(1_000_000_003, { ...value, stackLevel: 0 }, new Date());
    const profile = payload['chargingProfile'] as Record<string, unknown>;
    expect(profile['stackLevel']).toBe(0);
    expect(profile['chargingProfileKind']).toBe('Relative');
    const [schedule] = profile['chargingSchedule'] as Array<Record<string, unknown>>;
    expect(schedule?.['startSchedule']).toBeUndefined();
    expect(schedule?.['chargingRateUnit']).toBe('A');
  });
  it('sends level 1 as an Absolute schedule', () => {
    const payload = buildEvseDefaultProfile(1_000_000_003, { ...value, stackLevel: 1 }, new Date());
    const profile = payload['chargingProfile'] as Record<string, unknown>;
    expect(profile['stackLevel']).toBe(1);
    expect(profile['chargingProfileKind']).toBe('Absolute');
  });
});

describe('what a station on EVSE defaults might enforce (I8)', () => {
  function entry(defaults: NonNullable<AppliedAllocation['evseDefaults']>): AppliedAllocation {
    return {
      stationId: 'MASTER',
      stationDbId: 'sta',
      allocatedKw: 20,
      // The station limit of the earlier method is cleared: the defaults alone bound it.
      limit: { state: 'unknown', mightKw: null },
      method: 'evse_defaults',
      evseDefaults: defaults,
    };
  }
  const base = { unitId: 'u1', kind: 'ac' as const, rateUnit: 'A' as const, ratingKw: 22 };

  it('sums the accepted defaults, a default never sent at its EVSE rating', () => {
    const e = entry([
      { ...base, evseNumber: 1, limitA: 6, limitKw: 4.14, limit: accepted(4.14) },
      { ...base, evseNumber: 2, limitA: 6, limitKw: 4.14 },
    ]);
    expect(entries.mightEnforceKw(e, { nowMs: 0 })).toBeCloseTo(4.14 + 22, 6);
    expect(entries.isLimitReserved({ isOnline: true }, e, 0)).toBe(true);
    // A station limit of the earlier method still in force bounds the station until its
    // clear is recorded: the lower of it and the defaults.
    expect(entries.mightEnforceKw({ ...e, limit: accepted(5) }, { nowMs: 0 })).toBe(5);
  });

  it('is in force once every default is accepted', () => {
    const e = entry([
      { ...base, evseNumber: 1, limitA: 6, limitKw: 4.14, limit: accepted(4.14) },
      { ...base, evseNumber: 2, limitA: 6, limitKw: 4.14, limit: accepted(4.14) },
    ]);
    expect(entries.mightEnforceKw(e, { nowMs: 0 })).toBeCloseTo(8.28, 6);
    expect(entries.isLimitReserved({ isOnline: true }, e, 0)).toBe(false);
  });

  it('is unlimited with an unrated EVSE whose default is not in force, or no default', () => {
    const e = entry([{ ...base, evseNumber: 1, limitA: 6, limitKw: 4.14, ratingKw: null }]);
    expect(entries.mightEnforceKw(e, { nowMs: 0 })).toBeNull();
    expect(entries.mightEnforceKw(entry([]), { nowMs: 0 })).toBeNull();
  });

  it('never waits a whole station on EVSE defaults for a refusal backoff', () => {
    const refused: LimitRecord = {
      state: 'refused',
      mightKw: null,
      refusals: 1,
      retryAfterMs: 60_000,
    };
    const e = entry([{ ...base, evseNumber: 1, limitA: 6, limitKw: 4.14, limit: refused }]);
    // The station limit record waits for its backoff too: on the method it is not sent.
    const waiting = { ...e, limit: { ...refused } };
    expect(entries.stationRetryInBackoff(waiting, 0)).toBe(false);
    const plain: AppliedAllocation = { ...waiting };
    delete plain.method;
    expect(entries.stationRetryInBackoff(plain, 0)).toBe(true);
  });

  it('counts a refused default at its rating and keeps the method through a config save', () => {
    const refused: LimitRecord = { state: 'refused', mightKw: null, refusals: 1 };
    const e = entry([{ ...base, evseNumber: 1, limitA: 6, limitKw: 4.14, limit: refused }]);
    expect(entries.mightEnforceKw(e, { nowMs: 0 })).toBe(22);
    const [saved] = entries.entriesAfterConfigSave([e], { turnsOff: false }) ?? [];
    expect(saved?.method).toBe('evse_defaults');
    expect(entries.mightEnforceKw(saved, { nowMs: 0 })).toBe(22);
  });
});

describe('retired defaults (method change, M1)', () => {
  const base = { unitId: 'u1', kind: 'ac' as const, rateUnit: 'A' as const, ratingKw: 22 };
  const old = { ...base, evseNumber: 1, limitA: 6, limitKw: 4.14, limit: accepted(4.14) };
  const left: AppliedAllocation = {
    stationId: 'MASTER',
    stationDbId: 'sta',
    allocatedKw: 20,
    limit: { state: 'unknown', mightKw: null },
    evseDefaults: [old],
  };
  const clear = { commandId: 'clr-1', chargingProfileId: 1_000_000_002 };
  const retired = (): AppliedAllocation => {
    const [next] = entries.entriesForRaises(
      [left],
      [],
      new Set([entries.defaultReleaseKey('sta', 1)]),
      0,
      new Map(),
      new Map([[entries.defaultReleaseKey('sta', 1), clear]]),
    );
    if (next == null) throw new Error('no entry');
    return next;
  };

  it('keeps a released default, its clear awaiting, until the clear is confirmed', () => {
    const next = retired();
    expect(next.evseDefaults).toBeUndefined();
    expect(next.retiredDefaults?.[0]?.limit).toMatchObject({
      state: 'awaiting',
      commandId: 'clr-1',
    });
    expect(next.retiredDefaults?.[0]?.limit?.sentKw).toBeUndefined();
    expect(entries.retiredDefaultPending(next, 1)).toBe(true);
    // Waiting for its answer: no clear is due.
    expect(entries.retiredDefaultClearsDue(next, 0)).toEqual([]);
  });

  it('loses a clear not answered within the wait, then clears again', () => {
    const [expired] = entries.expireWaits([retired()], 1_000);
    const record = expired?.retiredDefaults?.[0]?.limit;
    expect(record?.state).toBe('lost');
    expect(entries.retiredDefaultClearsDue(expired, 1_000)).toHaveLength(1);
    expect(entries.hasUnconfirmedLimit(expired, 1_000)).toBe(true);
  });

  it('keeps a retired default through a config save and an unpublished clear', () => {
    const [failed] = entries.entriesAfterFailures(
      [retired()],
      [
        {
          stationDbId: 'sta',
          commandId: 'clr-1',
          target: 'retiredDefault',
          evseNumber: 1,
        },
      ],
    );
    expect(failed?.retiredDefaults?.[0]?.limit?.state).toBe('lost');
    expect(entries.retiredDefaultClearsDue(failed, 0)).toHaveLength(1);
    const [saved] = entries.entriesAfterConfigSave([retired()], { turnsOff: true }) ?? [];
    expect(saved?.retiredDefaults).toHaveLength(1);
  });

  it('counts its EVSE at its rating and reserves a station back on the method until confirmed', () => {
    const back: AppliedAllocation = {
      ...retired(),
      method: 'evse_defaults',
      evseDefaults: [{ ...old, limit: accepted(4.14) }],
    };
    expect(entries.mightEnforceKw(back, { nowMs: 0 })).toBe(22);
    expect(entries.isLimitReserved({ isOnline: true }, back, 0)).toBe(true);
  });
});

describe('the rate unit a station proved (B4a)', () => {
  it('swaps no unit an entry proved on a refusal, for the retry and the send', () => {
    const stations = new Map([
      ['a', { provenRateUnits: [], supportedRateUnits: ['A', 'W'] as ('A' | 'W')[] }],
      ['b', { provenRateUnits: [], supportedRateUnits: ['A', 'W'] as ('A' | 'W')[] }],
    ]);
    const rejected = swappableRejectedUnits(
      [
        { stationDbId: 'a', rejectedUnits: ['A'], acceptedUnits: ['A'] },
        { stationDbId: 'b', rejectedUnits: ['A'] },
      ],
      stations,
    );
    expect([...rejected]).toEqual([['b', ['A']]]);
  });

  it('keeps A once proven, never swapped on a refusal', () => {
    const station = {
      rateUnit: 'W' as const,
      supportedRateUnits: [],
      provenRateUnits: ['A' as const],
    };
    expect(sendRateUnit(station, ['A'])).toBe('A');
    expect(provenRateUnit({ provenRateUnits: [] }, ['A'])).toBe('A');
  });

  it('keeps W once proven by a station that does not report A', () => {
    const station = {
      rateUnit: 'W' as const,
      supportedRateUnits: [],
      provenRateUnits: ['W' as const],
    };
    expect(sendRateUnit(station, ['W'])).toBe('W');
    expect(provenRateUnit({ provenRateUnits: ['W'], supportedRateUnits: ['A', 'W'] })).toBeNull();
  });

  it('keeps W once proven by a station with no known AC EVSE that reports nothing', () => {
    const unknown = {
      rateUnit: 'W' as const,
      supportedRateUnits: [],
      provenRateUnits: ['W' as const],
    };
    expect(provenRateUnit(unknown)).toBe('W');
    expect(chargingRateUnitFor([], false)).toBe('W');
    const dc = {
      ...unknown,
      stationEvses: [
        {
          evseNumber: 1,
          unitId: null,
          kind: 'dc' as const,
          typedKind: 'dc' as const,
          ratingA: 125,
          ratingKw: 50,
        },
      ],
    };
    expect(provenRateUnit(dc)).toBe('W');
    expect(chargingRateUnitFor([], hasKnownAcEvse(dc))).toBe('W');
  });

  it('sends an AC station that reports no unit A until it refused A (the ABL eM4)', () => {
    const ac = {
      rateUnit: chargingRateUnitFor([], true),
      supportedRateUnits: [],
      provenRateUnits: ['W' as const],
      stationEvses: [
        {
          evseNumber: 1,
          unitId: null,
          kind: 'ac' as const,
          typedKind: 'ac' as const,
          ratingA: 32,
          ratingKw: 22,
        },
      ],
    };
    expect(hasKnownAcEvse(ac)).toBe(true);
    expect(ac.rateUnit).toBe('A');
    // A W it accepted proves nothing while it may take A.
    expect(provenRateUnit(ac)).toBeNull();
    expect(sendRateUnit(ac, [])).toBe('A');
    // W only after it refused an A limit.
    expect(sendRateUnit(ac, ['A'])).toBe('W');
    const swapped = swappableRejectedUnits(
      [{ stationDbId: 'ac', rejectedUnits: ['A'], acceptedUnits: ['W'] }],
      new Map([['ac', ac]]),
    );
    expect([...swapped]).toEqual([['ac', ['A']]]);
  });

  it('sends W to a station whose connectors are untyped and that reports no unit (review M1)', () => {
    // A 1.6 DC charger whose connector types the operator left empty: it counts as AC,
    // but may apply an A limit to its DC output current, so it is bounded in W.
    const evse = { evseNumber: 1, unitId: null, ratingA: 125, ratingKw: 50 };
    const untyped = {
      supportedRateUnits: [],
      provenRateUnits: [],
      stationEvses: [{ ...evse, kind: 'ac' as const, typedKind: null }],
    };
    expect(hasKnownAcEvse(untyped)).toBe(false);
    expect(chargingRateUnitFor([], hasKnownAcEvse(untyped))).toBe('W');
    expect(sendRateUnit({ ...untyped, rateUnit: 'W' }, [])).toBe('W');
    // Not even after it refused W: A might be read as its DC output current.
    expect(sendRateUnit({ ...untyped, rateUnit: 'W' }, ['W'])).toBe('W');
    expect(evseDefaultsRateUnit(untyped)).toBe('W');
    expect(provenRateUnit({ ...untyped, provenRateUnits: ['W'] })).toBe('W');
    // A typed AC or mixed EVSE keeps A; one that proved A keeps it.
    for (const typedKind of ['ac', 'mixed'] as const) {
      const typed = { ...untyped, stationEvses: [{ ...evse, kind: 'ac' as const, typedKind }] };
      expect(hasKnownAcEvse(typed)).toBe(true);
      expect(evseDefaultsRateUnit(typed)).toBe('A');
    }
    expect(evseDefaultsRateUnit({ ...untyped, provenRateUnits: ['A'] })).toBe('A');
  });

  it('sends W to an AC station that reports units without A, as if it refused A', () => {
    expect(chargingRateUnitFor(['Power'], true)).toBe('W');
    expect(chargingRateUnitFor(['W'], true)).toBe('W');
    expect(chargingRateUnitFor(['A,W'], true)).toBe('A');
    const acW = {
      supportedRateUnits: ['W' as const],
      provenRateUnits: ['W' as const],
      stationEvses: [
        {
          evseNumber: 1,
          unitId: null,
          kind: 'ac' as const,
          typedKind: 'ac' as const,
          ratingA: 32,
          ratingKw: 22,
        },
      ],
    };
    expect(provenRateUnit(acW)).toBe('W');
  });

  it('reads the stored units', () => {
    expect(parseStationRateUnits('A,W')).toEqual(['A', 'W']);
    expect(parseStationRateUnits('W')).toEqual(['W']);
    expect(parseStationRateUnits(null)).toEqual([]);
  });
});

describe('an EVSE default the station accepted as it would go out now (issue 76)', () => {
  const NOW = 1_000_000;
  const value = {
    evseNumber: 3,
    unitId: 'unit-2',
    kind: 'ac' as const,
    limitA: 10,
    limitKw: 6.9,
    rateUnit: 'A' as const,
    stackLevel: 0 as const,
    ratingKw: 22,
  };
  const accepted: LimitRecord = {
    state: 'accepted',
    commandId: 'd1',
    sentKw: 6.9,
    mightKw: 6.9,
    sentAtMs: NOW - 60_000,
    sentProfileIds: [1000000103],
  };

  it('is sent again once its own send is a refresh period old, however often the site sends (M1)', () => {
    const held = { ...value, reason: 'station_share' as const, limit: accepted };
    const refreshAt = NOW - 60_000 + LOAD_MANAGEMENT_REFRESH_MS;
    expect(entries.evseDefaultUnchanged(held, value, 1000000103, refreshAt - 1)).toBe(true);
    expect(entries.evseDefaultUnchanged(held, value, 1000000103, refreshAt)).toBe(false);
    // A record of before the send time was kept is sent again.
    const untimed = { ...accepted };
    delete untimed.sentAtMs;
    expect(entries.evseDefaultUnchanged({ ...held, limit: untimed }, value, 1000000103, NOW)).toBe(
      false,
    );
  });

  it('is unchanged only when accepted with the same value, unit, stack level and id', () => {
    const held = { ...value, reason: 'station_share' as const, limit: accepted };
    expect(entries.evseDefaultUnchanged(held, value, 1000000103, NOW)).toBe(true);
    expect(
      entries.evseDefaultUnchanged(held, { ...value, limitA: 8, limitKw: 5.52 }, 1000000103, NOW),
    ).toBe(false);
    // A stack level change comes with a method change, which retires the record.
    expect(entries.evseDefaultUnchanged(held, { ...value, rateUnit: 'W' }, 1000000103, NOW)).toBe(
      false,
    );
    expect(entries.evseDefaultUnchanged(held, value, 1000000104, NOW)).toBe(false);
  });

  it('is unchanged while that send may still be answered, until the reply bound', () => {
    const inFlight: LimitRecord = {
      state: 'awaiting',
      commandId: 'd2',
      sentKw: 6.9,
      mightKw: 0,
      priorLimitKw: 0,
      sentAtMs: NOW - 20_000,
      sentProfileIds: [1000000103],
    };
    expect(
      entries.evseDefaultUnchanged({ ...value, limit: inFlight }, value, 1000000103, NOW),
    ).toBe(true);
    // Until the reply bound (10 minutes, review L1): a limit queued 70 s still waits.
    expect(
      entries.evseDefaultUnchanged({ ...value, limit: inFlight }, value, 1000000103, NOW + 50_000),
    ).toBe(true);
    expect(
      entries.evseDefaultUnchanged(
        { ...value, limit: inFlight },
        value,
        1000000103,
        NOW - 20_000 + EVSE_LIMIT_REPLY_BOUND_MS,
      ),
    ).toBe(false);
    // A station limit record (no EVSE fields) or one without its send time is sent again.
    const noTime = { ...inFlight };
    delete noTime.sentAtMs;
    expect(entries.evseDefaultUnchanged({ ...value, limit: noTime }, value, 1000000103, NOW)).toBe(
      false,
    );
  });

  it('counts a station after its send only when it raises beside a car that may not follow (review M2)', () => {
    // EVSE 3 was cut from 22 kW to 6.9 kW, no reading since: it counts at 22 kW.
    const cut: LimitRecord = { ...accepted, priorLimitKw: 22, acceptedAtMs: NOW - 5_000 };
    const idle: LimitRecord = { ...accepted, sentKw: 0, mightKw: 0, priorLimitKw: 0 };
    const entry = {
      stationId: 'EM4',
      stationDbId: 'em4',
      allocatedKw: 13.8,
      method: 'evse_defaults',
      limit: { state: 'unknown', mightKw: null },
      evseDefaults: [
        { ...value, limit: cut },
        { ...value, evseNumber: 4, limitKw: 0, limitA: 0, limit: idle },
      ],
    } as unknown as AppliedAllocation;
    const same = [value, { ...value, evseNumber: 4, limitKw: 0, limitA: 0 }];
    // No raise: it still counts above its share for the other stations.
    expect(entries.evseDefaultsCountAfterSendKw(entry, same)).toEqual({ kw: 22, raises: false });
    const raised = [value, { ...value, evseNumber: 4 }];
    const after = entries.evseDefaultsCountAfterSendKw(entry, raised);
    expect(after?.raises).toBe(true);
    expect(after?.kw).toBeCloseTo(22 + 6.9);
    const noBound = {
      ...entry,
      evseDefaults: [
        { ...value, limit: cut },
        { ...value, evseNumber: 4, limit: { state: 'refused', mightKw: null, sentKw: 0 } },
      ],
    } as unknown as AppliedAllocation;
    expect(entries.evseDefaultsCountAfterSendKw(noBound, raised)).toEqual({
      kw: null,
      raises: true,
    });
  });

  it('keeps a TxProfile in flight awaiting and unsent until its reply bound (review L4)', () => {
    const inFlight: LimitRecord = {
      state: 'awaiting',
      commandId: 't2',
      sentKw: 6.9,
      mightKw: 0,
      priorLimitKw: 0,
      sentAtMs: NOW - 20_000,
    };
    const held = {
      sessionId: 'ses-3',
      transactionId: 'tx-3',
      evseNumber: 3,
      kind: 'ac' as const,
      limitKw: 6.9,
      limitA: 10,
      phases: 3,
      rateUnit: 'A' as const,
      limit: inFlight,
    };
    const next = { ...held, reason: 'station_share' } as unknown as Parameters<
      typeof entries.evseLimitInFlight
    >[1];
    expect(entries.evseLimitInFlight(held, next, 'A', NOW)).toBe(true);
    expect(entries.evseLimitInFlight(held, { ...next, limitKw: 5.52 }, 'A', NOW)).toBe(false);
    expect(entries.evseLimitInFlight(held, next, 'W', NOW)).toBe(false);
    expect(entries.evseLimitInFlight(held, next, 'A', NOW + 50_000)).toBe(true);
    expect(
      entries.evseLimitInFlight(held, next, 'A', NOW - 20_000 + EVSE_LIMIT_REPLY_BOUND_MS),
    ).toBe(false);
    const entry = {
      stationId: 'EM4',
      stationDbId: 'em4',
      allocatedKw: 6.9,
      limit: { state: 'accepted', commandId: 's', sentKw: 6.9, mightKw: 6.9 },
      evses: [held],
    } as unknown as AppliedAllocation;
    // The 5 s confirmation wait passed: still awaiting while the answer may come, then lost.
    expect(entries.expireWaits([entry], NOW)[0]?.evses?.[0]?.limit?.state).toBe('awaiting');
    // Queued 70 s (no queue age limit for a keyed limit, review L1): still awaiting.
    expect(entries.expireWaits([entry], NOW + 50_000)[0]?.evses?.[0]?.limit?.state).toBe(
      'awaiting',
    );
    expect(
      entries.expireWaits([entry], NOW - 20_000 + EVSE_LIMIT_REPLY_BOUND_MS)[0]?.evses?.[0]?.limit
        ?.state,
    ).toBe('lost');
  });

  it('is never unchanged while the record was lost, refused, rebooted or never sent', () => {
    for (const limit of [
      { ...accepted, state: 'awaiting' as const },
      { ...accepted, state: 'lost' as const },
      { state: 'refused' as const, mightKw: null, sentKw: 6.9, sentProfileIds: [1000000103] },
      { state: 'unknown' as const, mightKw: null, sentProfileIds: [1000000103] },
    ]) {
      expect(entries.evseDefaultUnchanged({ ...value, limit }, value, 1000000103, NOW)).toBe(false);
    }
    expect(entries.evseDefaultUnchanged({ ...value }, value, 1000000103, NOW)).toBe(false);
    expect(entries.evseDefaultUnchanged(undefined, value, 1000000103, NOW)).toBe(false);
  });
});

// Issue 76 follow-up: a charging car that reads 0 A (SuspendedEV) keeps its default and
// charges at it when it resumes; only a paused EVSE counts its reading.
describe('a charging car that reads 0 A on EVSE defaults (issue 76)', () => {
  const withTariffCar = (
    evseNumbers: number[],
    reading: { drawA: number; drawKw: number } | null,
  ): StationPowerInfo =>
    master({
      limitMethod: 'evse_defaults_l0',
      sessions: (master().sessions ?? [])
        .filter((s) => evseNumbers.includes(s.evseNumber))
        .map((s) =>
          s.evseNumber === 1
            ? {
                ...s,
                tariffMaxCurrentA: 16,
                ...(reading == null ? {} : { ...reading, drawAtMs: 1, drawAAtMs: 1 }),
              }
            : s,
        ),
    });
  const limitOf = (station: StationPowerInfo, kw: number): number | null | undefined =>
    evseDefaultLimits(station, kw, RATE).find((v) => v.evseNumber === 1)?.limitA;
  const sharedKw = 40 * PER_A;
  const idle = { drawA: 0, drawKw: 0 };

  it('keeps the even share and the 16 A cap of a 16 A tariff car that reads 0 A', () => {
    // Four cars on 40 A: each gets 10 A, the car reading 0 A too.
    expect(limitOf(withTariffCar([1, 2, 3, 4], null), sharedKw)).toBe(10);
    expect(limitOf(withTariffCar([1, 2, 3, 4], idle), sharedKw)).toBe(10);
    expect(evseDefaultLimits(withTariffCar([1, 2, 3, 4], idle), sharedKw, RATE)).toEqual(
      evseDefaultLimits(withTariffCar([1, 2, 3, 4], null), sharedKw, RATE),
    );
    // Two cars with room: the tariff car holds its 16 A cap, reading 0 A or not.
    expect(limitOf(withTariffCar([1, 3], null), 88)).toBe(16);
    expect(limitOf(withTariffCar([1, 3], idle), 88)).toBe(16);
    expect(evseDefaultLimits(withTariffCar([1, 3], idle), 88, RATE)).toEqual(
      evseDefaultLimits(withTariffCar([1, 3], null), 88, RATE),
    );
  });

  it('leaves the default unchanged when the car draws again, at 16 A once fewer cars share', () => {
    const resumed = { drawA: 10, drawKw: 10 * PER_A };
    expect(limitOf(withTariffCar([1, 2, 3, 4], resumed), sharedKw)).toBe(10);
    // Two cars leave: the same 40 A gives the tariff car its 16 A cap, drawing or not.
    expect(limitOf(withTariffCar([1, 3], { drawA: 16, drawKw: 16 * PER_A }), sharedKw)).toBe(16);
    expect(limitOf(withTariffCar([1, 3], idle), sharedKw)).toBe(16);
  });
});
