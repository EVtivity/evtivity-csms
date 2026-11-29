// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// EVSE defaults (plan 2026-11-26, Task B4, safety spec I8) and the rate
// unit a station proved (Task B4a).

import { describe, expect, it, vi } from 'vitest';
import type { FakeDb } from './helpers/fake-db.js';
import type { LimitRecord } from '@evtivity/lib/load-limit-state';
import type { AppliedAllocation } from '../load-limit-entries.js';
import type { StationEvseInfo, StationPowerInfo } from '../load-management-model.js';

vi.mock('@evtivity/database', async () => {
  const { createFakeDb, fakeDatabaseModule } = await import('./helpers/fake-db.js');
  const fake: FakeDb = createFakeDb();
  return fakeDatabaseModule(fake, { isOperatorStation: () => 'OPERATOR_STATION' });
});

const { evseDefaultLimits, connectorFloorsFitBoxes, effectiveLimitMethod } =
  await import('../load-management-evse-defaults.js');
const { buildEvseDefaultProfile } = await import('../evse-limit-profiles.js');
const entries = await import('../load-limit-entries.js');
const { provenRateUnit, sendRateUnit, parseStationRateUnits, swappableRejectedUnits } =
  await import('../load-management-rate-units.js');
const { effectiveBalancingMode } = await import('../evse-limits.js');

const V = 230;
const RATE = { rateUnit: 'A' as const, voltageV: V, phases: 3, profileId: 1_000_000_000 };
const PER_A = (V * 3) / 1000;

/** The reported master: two boxes of two 22 kW EVSEs, 32 A three-phase box budgets. */
function master(overrides: Partial<StationPowerInfo> = {}): StationPowerInfo {
  const stationEvses: StationEvseInfo[] = [1, 2, 3, 4].map((n) => ({
    evseNumber: n,
    unitId: `u${String(Math.ceil(n / 2))}`,
    kind: 'ac',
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

  it('never sends more than the allocation or the session floors, counting every phase', () => {
    // Four charging EVSEs at 6 A on every phase: 16.56 kW of floors, never sent less (D6).
    for (const kw of [0, 3, 8.28, 16.56, 20, 33.12, 40]) {
      const values = evseDefaultLimits(master(), kw, RATE);
      expect(sum(values)).toBeLessThanOrEqual(Math.max(kw, 4 * 6 * PER_A) + 1e-6);
      for (const v of values) {
        expect(v.limitKw).toBeGreaterThanOrEqual((v.limitA ?? 0) * PER_A - 1e-12);
      }
    }
  });

  it('gives charging EVSEs 6 A first and each idle EVSE its whole 6 A while it fits, else 0 (L1)', () => {
    const one = master({ sessions: master().sessions?.slice(0, 1) ?? [] });
    const values = evseDefaultLimits(one, 6 * PER_A * 2, RATE);
    expect(values.find((v) => v.evseNumber === 1)?.limitA).toBe(6);
    const idle = values.filter((v) => v.evseNumber !== 1).map((v) => v.limitA);
    expect(idle).toEqual([6, 0, 0]);
  });

  it('never leaves an idle EVSE between 0 and 6 A, for any allocation (L1)', () => {
    const idleStation = master({ sessions: [], hasActiveSession: false });
    for (let kw = 0; kw <= 4 * 6 * PER_A + 2; kw += 0.37) {
      const values = evseDefaultLimits(idleStation, kw, RATE);
      for (const v of values) expect([0, 6]).toContain(v.limitA);
      expect(sum(values)).toBeLessThanOrEqual(kw + 1e-6);
    }
  });

  it('gives an idle EVSE that cannot take 6 A nothing (L1)', () => {
    const station = master({ sessions: [], hasActiveSession: false });
    station.stationEvses = (station.stationEvses ?? []).map((e) =>
      e.evseNumber === 1 ? { ...e, ratingA: 5, ratingKw: 3.45 } : e,
    );
    const values = evseDefaultLimits(station, 40, RATE);
    expect(values.find((v) => v.evseNumber === 1)?.limitA).toBe(0);
    expect(values.find((v) => v.evseNumber === 2)?.limitA).toBe(6);
  });

  it('gives an idle EVSE nothing when its box has no room for its whole 6 A (L1)', () => {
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

  it('takes what a kept default may hold off the allocation and its box first', () => {
    const values = evseDefaultLimits(master(), 30, RATE, new Map([[1, 32 * PER_A]]));
    expect(values.find((v) => v.evseNumber === 1)?.limitKw).toBe(0);
    // Box u1 has no room left beside a kept 32 A default: EVSE 2 keeps only its 6 A floor.
    expect(values.find((v) => v.evseNumber === 2)?.limitA).toBe(6);
    expect(sum(values)).toBeLessThanOrEqual(3 * 6 * PER_A + 1e-6);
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

  it('gives a charging EVSE of a single-phase box its 6 A on one phase in W', () => {
    const oneBox = master({
      supportedRateUnits: ['W'],
      unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 16, phases: 1, maxPowerKw: null }],
      stationEvses: [1, 2].map((n) => ({
        evseNumber: n,
        unitId: 'u1',
        kind: 'ac' as const,
        ratingA: 16,
        ratingKw: 11,
      })),
      sessions: (master().sessions ?? []).slice(0, 1).map((s) => ({ ...s, unitId: 'u1' })),
    });
    // The box holds 12.8 A on its one phase: 2.944 kW in W, room for one car's 1.38 kW.
    const [first, second] = evseDefaultLimits(oneBox, 2.944, RATE);
    expect(first?.rateUnit).toBe('W');
    expect(first?.limitKw).toBeGreaterThanOrEqual(1.38 - 1e-9);
    expect((first?.limitKw ?? 0) + (second?.limitKw ?? 0)).toBeLessThanOrEqual(2.944 + 1e-9);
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
      // An accepted station limit from before the method counts for nothing.
      limit: accepted(5),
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
    expect(entries.keptEvseDefaultsKw(e, 0).get(1)).toBe(22);
    expect(entries.keptEvseDefaultsKw(e, 60_000).size).toBe(0);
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

describe('the lost default window (I8)', () => {
  const lost = (kw: number): LimitRecord => ({
    state: 'lost',
    commandId: `l-${String(kw)}`,
    sentKw: kw,
    mightKw: kw,
  });
  const base = { unitId: 'u1', kind: 'ac' as const, rateUnit: 'A' as const, ratingKw: 22 };
  function station(defaults: NonNullable<AppliedAllocation['evseDefaults']>): AppliedAllocation {
    return {
      stationId: 'MASTER',
      stationDbId: 'sta',
      allocatedKw: 40,
      limit: { state: 'unknown', mightKw: null },
      method: 'evse_defaults',
      evseDefaults: defaults,
    };
  }

  it('counts a lost or unknown default at its EVSE rating', () => {
    const e = station([
      { ...base, evseNumber: 1, limitA: 6, limitKw: 4.14, limit: lost(4.14) },
      { ...base, evseNumber: 2, limitA: 6, limitKw: 4.14, limit: accepted(4.14) },
      {
        ...base,
        evseNumber: 3,
        unitId: 'u2',
        limitA: 6,
        limitKw: 4.14,
        limit: { state: 'unknown', mightKw: null },
      },
    ]);
    expect(entries.mightEnforceKw(e, { nowMs: 0 })).toBeCloseTo(22 + 4.14 + 22, 6);
  });

  it('sends a lost default again at its last value only and raises no default of its box', () => {
    const e = station([
      { ...base, evseNumber: 1, limitA: 6, limitKw: 6 * PER_A, limit: lost(6 * PER_A) },
      { ...base, evseNumber: 2, limitA: 6, limitKw: 6 * PER_A, limit: accepted(6 * PER_A) },
      {
        ...base,
        evseNumber: 3,
        unitId: 'u2',
        limitA: 6,
        limitKw: 6 * PER_A,
        limit: accepted(6 * PER_A),
      },
      {
        ...base,
        evseNumber: 4,
        unitId: 'u2',
        limitA: 6,
        limitKw: 6 * PER_A,
        limit: accepted(6 * PER_A),
      },
    ]);
    const window = entries.lostDefaultWindow(e, 0);
    const values = evseDefaultLimits(master(), 200, RATE, new Map(), window);
    const a = (n: number): number | null | undefined =>
      values.find((v) => v.evseNumber === n)?.limitA;
    // Resent at 6 A, never raised, though the allocation leaves room for 32 A.
    expect(a(1)).toBe(6);
    // Its box sibling stays at what it holds; the other box is raised.
    expect(a(2)).toBe(6);
    expect(a(3)).toBeGreaterThan(6);
    // The resend is counted at its rating against the allocation.
    const small = evseDefaultLimits(master(), 22, RATE, new Map(), window);
    // The others keep only their 6 A floors (D6).
    expect(sum(small.filter((v) => v.evseNumber !== 1))).toBeLessThanOrEqual(3 * 6 * PER_A + 1e-6);
  });

  it('resends the value last sent, never an intended value that did not go out', () => {
    // The entry holds 9 A from a held raise; the station was last sent 6 A.
    const e = station([
      { ...base, evseNumber: 1, limitA: 9, limitKw: 9 * PER_A, limit: lost(6 * PER_A) },
      { ...base, evseNumber: 2, limitA: 6, limitKw: 6 * PER_A, limit: accepted(6 * PER_A) },
    ]);
    const values = evseDefaultLimits(
      master(),
      200,
      RATE,
      new Map(),
      entries.lostDefaultWindow(e, 0),
    );
    expect(values.find((v) => v.evseNumber === 1)?.limitA).toBe(6);
    // Nothing was ever sent: no value to resend, so none is assumed.
    const never = station([
      { ...base, evseNumber: 1, limitA: 9, limitKw: 9, limit: { state: 'unknown', mightKw: null } },
    ]);
    expect(entries.lostDefaultWindow(never, 0).resend.size).toBe(0);
  });

  it('holds a box while a send from no known value is in flight', () => {
    const inFlight: LimitRecord = { state: 'awaiting', commandId: 'f', sentKw: 0, mightKw: null };
    const e = station([
      { ...base, evseNumber: 1, limitA: 0, limitKw: 0, limit: inFlight },
      { ...base, evseNumber: 2, limitA: 6, limitKw: 6 * PER_A, limit: accepted(6 * PER_A) },
    ]);
    const window = entries.lostDefaultWindow(e, 0);
    expect(window.capKw.get(1)).toBe(0);
    expect(window.capKw.get(2)).toBeCloseTo(6 * PER_A, 9);
    expect(window.resend.size).toBe(0);
  });

  it('opens no window for a station off the method or a default in its backoff', () => {
    const refusedBackoff: LimitRecord = {
      state: 'lost',
      commandId: 'x',
      sentKw: 4,
      mightKw: 4,
      refusals: 1,
      retryAfterMs: 60_000,
    };
    const e = station([{ ...base, evseNumber: 1, limitA: 6, limitKw: 4, limit: refusedBackoff }]);
    expect(entries.lostDefaultWindow(e, 0).resend.size).toBe(0);
    expect(entries.lostDefaultWindow(e, 60_000).resend.size).toBe(1);
    const off: AppliedAllocation = { ...e };
    delete off.method;
    expect(entries.lostDefaultWindow(off, 60_000).resend.size).toBe(0);
  });

  it('raises no box sibling of a refused default, or of a retired one not in force (decision 3)', () => {
    const refused: LimitRecord = {
      state: 'refused',
      commandId: 'r',
      sentKw: 4,
      mightKw: null,
      refusals: 1,
      retryAfterMs: 60_000,
    };
    const e = station([
      { ...base, evseNumber: 1, limitA: 6, limitKw: 4, limit: refused },
      { ...base, evseNumber: 2, limitA: 6, limitKw: 6 * PER_A, limit: accepted(6 * PER_A) },
    ]);
    const window = entries.lostDefaultWindow(e, 0);
    expect(window.resend.size).toBe(0);
    expect(window.capKw.get(2)).toBeCloseTo(6 * PER_A, 9);
    expect(window.capKw.has(1)).toBe(false);
    // After its backoff a refused default of a box retries its last value, never a new one.
    expect(entries.lostDefaultWindow(e, 60_000).resend.get(1)?.value.limitA).toBe(6);
    // After a method change: EVSE 1's retired default in force at 0 A, EVSE 2's refused and
    // EVSE 3's unknown, both last sent at 4 kW.
    const changed: AppliedAllocation = {
      ...station([]),
      retiredDefaults: [
        { ...base, evseNumber: 1, limitA: 0, limitKw: 0, limit: accepted(0) },
        { ...base, evseNumber: 2, limitA: 6, limitKw: 4, limit: refused },
        {
          ...base,
          evseNumber: 3,
          limitA: 6,
          limitKw: 4,
          limit: { state: 'unknown', mightKw: null, sentKw: 4 },
        },
      ],
    };
    const after = entries.lostDefaultWindow(changed, 0);
    expect(after.capKw.get(1)).toBe(0);
    // A new default replacing a retired one not in force goes out at most at its last value.
    expect(after.capKw.get(2)).toBe(4);
    expect(after.capKw.get(3)).toBe(4);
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

  it('keeps a released default, clearing, until its clear is confirmed', () => {
    const next = retired();
    expect(next.evseDefaults).toBeUndefined();
    expect(next.retiredDefaults?.[0]?.limit?.state).toBe('clearing');
    expect(next.retiredDefaults?.[0]?.limit?.pendingClears).toEqual(['clr-1']);
    expect(entries.retiredDefaultPending(next, 1)).toBe(true);
    // Waiting for its answer: no clear is due.
    expect(entries.retiredDefaultClearsDue(next, 0)).toEqual([]);
  });

  it('starts a refusal backoff when the clear is not answered within the wait, then clears again', () => {
    const [expired] = entries.withExpiredConfirmationWaits([retired()], true, 1_000);
    const record = expired?.retiredDefaults?.[0]?.limit;
    expect(record?.state).toBe('unknown');
    expect(record?.retryAfterMs).toBe(1_000 + 30_000);
    expect(entries.retiredDefaultClearsDue(expired, 1_000)).toEqual([]);
    expect(entries.retiredDefaultClearsDue(expired, 31_000)).toHaveLength(1);
    expect(entries.hasUnconfirmedLimit(expired, 31_000)).toBe(true);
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
          kind: 'unpublished',
        },
      ],
    );
    expect(failed?.retiredDefaults?.[0]?.limit?.state).toBe('unknown');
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
    expect(entries.limitUnbounded(back)).toBe(true);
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

  it('swaps units on a refusal before anything is proven', () => {
    expect(sendRateUnit({ rateUnit: 'W', supportedRateUnits: [] }, ['W'])).toBe('A');
  });

  it('reads the stored units', () => {
    expect(parseStationRateUnits('A,W')).toEqual(['A', 'W']);
    expect(parseStationRateUnits('W')).toEqual(['W']);
    expect(parseStationRateUnits(null)).toEqual([]);
  });
});
