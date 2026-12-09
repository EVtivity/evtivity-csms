// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Tariff load priority: under the Priority strategy sessions rank by station priority,
// then tariff priority; under Equal Share tariff priority changes nothing. No limit is
// passed, every car keeps its 6 A floor, and the lowest rank pauses first.

import { describe, expect, it, vi } from 'vitest';
import type { FakeDb } from './helpers/fake-db.js';
import type {
  EvseSessionInfo,
  StationEvseInfo,
  StationPowerInfo,
} from '../load-management-model.js';

vi.mock('@evtivity/database', async () => {
  const { createFakeDb, fakeDatabaseModule } = await import('./helpers/fake-db.js');
  const fake: FakeDb = createFakeDb();
  return fakeDatabaseModule(fake, { isOperatorStation: () => 'OPERATOR_STATION' });
});

const {
  compareRank,
  computeEvseLimits,
  computePriorityAllocation,
  decidePauses,
  effectiveBalancingMode,
  evseDefaultLimits,
  nextPause,
  sessionRank,
  stationDemandLimitKw,
  stationPriorityBlocks,
  tariffRanked,
} = await import('../load-management-rules.js');

const V = 230;
/** kW of 1 A on each of three phases at 230 V. */
const PER_A = (V * 3) / 1000;
const kwAt = (amps: number): number => amps * PER_A;
const RATE = { rateUnit: 'A' as const, voltageV: V, phases: 3, profileId: 1_000_000_000 };
const PREMIUM = 8;
const EMPLOYEE = 2;

function session(
  n: number,
  tariffLoadPriority: number,
  overrides: Partial<EvseSessionInfo> = {},
): EvseSessionInfo {
  return {
    sessionId: `ses_${String(n)}`,
    transactionId: `tx-${String(n)}`,
    evseDbId: `evs_${String(n)}`,
    evseNumber: n,
    unitId: null,
    kind: 'ac',
    ratingKw: 22,
    ratingA: 32,
    tariffId: `trf_${String(tariffLoadPriority)}`,
    tariffMaxCurrentA: 16,
    tariffLoadPriority,
    phases: 'L1L2L3',
    startedAt: new Date(Date.UTC(2026, 11, 2, 9, n)),
    ...overrides,
  };
}

function station(
  id: string,
  loadPriority: number,
  sessions: EvseSessionInfo[],
  overrides: Partial<StationPowerInfo> = {},
): StationPowerInfo {
  const stationEvses: StationEvseInfo[] = sessions.map((s) => ({
    evseNumber: s.evseNumber,
    unitId: s.unitId,
    kind: 'ac',
    typedKind: 'ac' as const,
    ratingA: 32,
    ratingKw: 22,
  }));
  return {
    id,
    stationId: id.toUpperCase(),
    circuitId: 'cir_a',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 22 * sessions.length,
    loadPriority,
    isOnline: true,
    hasActiveSession: sessions.length > 0,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    supportedRateUnits: ['A'],
    profileId: 1_000_000_000,
    circuitVoltageV: V,
    circuitPhases: 3,
    stationEvses,
    sessions,
    ...overrides,
  };
}

/** One Premium and one Employee car on a station, 16 A tariff limits. */
const pair = (id: string, loadPriority: number, first: number): StationPowerInfo =>
  station(id, loadPriority, [session(first, PREMIUM), session(first + 1, EMPLOYEE)]);

const allocated = (results: ReadonlyArray<{ stationDbId: string; allocatedKw: number }>) =>
  Object.fromEntries(results.map((r) => [r.stationDbId, Math.round(r.allocatedKw * 100) / 100]));

const amps = (values: ReadonlyArray<{ evseNumber: number; limitA: number | null }>) =>
  Object.fromEntries(values.map((v) => [v.evseNumber, v.limitA]));

describe('sessionRank and compareRank', () => {
  it('ranks by station priority, then tariff priority, under the Priority strategy only', () => {
    expect(sessionRank({ loadPriority: 6 }, { tariffLoadPriority: 9 }, 'priority_based')).toEqual([
      6, 9,
    ]);
    expect(sessionRank({ loadPriority: 6 }, { tariffLoadPriority: 9 }, 'equal_share')).toEqual([6]);
    expect(sessionRank({ loadPriority: 6 }, { tariffLoadPriority: 9 }, 'departure_aware')).toEqual([
      6,
    ]);
  });

  it('puts station priority before tariff priority', () => {
    expect(compareRank([6, 1], [5, 10])).toBeGreaterThan(0);
    expect(compareRank([5, 10], [5, 1])).toBeGreaterThan(0);
    expect(compareRank([5, 3], [5, 3])).toBe(0);
    // A rank without a tariff part counts as the default 5.
    expect(compareRank([5], [5, 5])).toBe(0);
  });
});

describe('tariffRanked and the per-EVSE switch', () => {
  it('is true only under the Priority strategy and only when tariff priorities differ', () => {
    expect(tariffRanked(pair('a', 5, 1), 'priority_based')).toBe(true);
    expect(tariffRanked(pair('a', 5, 1), 'equal_share')).toBe(false);
    const tie = station('t', 5, [session(1, EMPLOYEE), session(2, EMPLOYEE)]);
    expect(tariffRanked(tie, 'priority_based')).toBe(false);
  });

  it('limits a ranked station per EVSE, never one on EVSE Default Limits', () => {
    // No tariff current limits, so only the ranking can make it per EVSE.
    const unlimited = station('a', 5, [
      session(1, PREMIUM, { tariffMaxCurrentA: null }),
      session(2, EMPLOYEE, { tariffMaxCurrentA: null }),
    ]);
    expect(effectiveBalancingMode(unlimited)).toBe('station');
    const ranked = { ...unlimited, tariffRanked: true };
    expect(effectiveBalancingMode(ranked)).toBe('evse');
    expect(effectiveBalancingMode({ ...ranked, limitMethod: 'evse_defaults_l0' })).toBe('station');
  });
});

describe('stationPriorityBlocks', () => {
  it('is one block on a tie, with the held minimum and the demand limit', () => {
    const tie = station('t', 5, [session(1, EMPLOYEE), session(2, EMPLOYEE)]);
    const blocks = stationPriorityBlocks(tie, kwAt(12));
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.tariffPriority).toBe(EMPLOYEE);
    expect(blocks[0]?.lo).toBeCloseTo(kwAt(12), 6);
    expect(blocks[0]?.hi).toBeCloseTo(stationDemandLimitKw(tie), 6);
  });

  it('gives the higher block its full limit with the lower sessions at their floor', () => {
    const s = pair('a', 5, 1);
    const blocks = stationPriorityBlocks(s, kwAt(12));
    expect(blocks.map((b) => b.tariffPriority)).toEqual([PREMIUM, EMPLOYEE]);
    // Premium 16 A plus the Employee floor of 6 A.
    expect(blocks[0]?.hi).toBeCloseTo(kwAt(22), 6);
    expect(blocks[1]?.lo).toBe(0);
    expect(blocks[1]?.hi).toBeCloseTo(kwAt(10), 6);
    // I1: the blocks add up to what the station may take, never more.
    const total = blocks.reduce((sum, b) => sum + (b.hi ?? 0), 0);
    expect(total).toBeCloseTo(stationDemandLimitKw(s), 6);
  });

  it('lets the higher session take a shared box first (failure case 10)', () => {
    const boxed = station('b', 5, [
      session(1, PREMIUM, { unitId: 'u1', tariffMaxCurrentA: null }),
      session(2, EMPLOYEE, { unitId: 'u1', tariffMaxCurrentA: null }),
    ]);
    boxed.unitBudgets = [
      { unitId: 'u1', kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    ];
    const blocks = stationPriorityBlocks(boxed, kwAt(12));
    const total = blocks.reduce((sum, b) => sum + (b.hi ?? 0), 0);
    expect(total).toBeCloseTo(stationDemandLimitKw(boxed), 6);
    // The box (32 A at 80 percent, 25.6 A) is full once Premium has it, Employee at its floor.
    expect(blocks[0]?.hi).toBeCloseTo(stationDemandLimitKw(boxed), 6);
    expect(blocks[1]?.hi).toBeCloseTo(0, 6);
  });

  it('keeps one block for a station of unknown maximum (failure case 9)', () => {
    const unknown = station('u', 5, [
      session(1, PREMIUM, { tariffMaxCurrentA: null, ratingKw: null }),
      session(2, EMPLOYEE, { tariffMaxCurrentA: null, ratingKw: null }),
    ]);
    unknown.maxPowerKw = 0;
    const blocks = stationPriorityBlocks(unknown, kwAt(12));
    expect(blocks).toEqual([{ tariffPriority: PREMIUM, lo: kwAt(12), hi: null }]);
  });

  it('counts a lower DC session at 0 kW in the higher blocks', () => {
    const mixed = station('m', 5, [
      session(1, PREMIUM),
      session(2, EMPLOYEE, { kind: 'dc', ratingKw: 50, tariffMaxCurrentA: null }),
    ]);
    mixed.maxPowerKw = 72;
    const blocks = stationPriorityBlocks(mixed, 0);
    expect(blocks[0]?.hi).toBeCloseTo(kwAt(16), 6);
    expect(blocks[1]?.hi).toBeCloseTo(50, 6);
  });
});

describe('computePriorityAllocation with tariff priority (I1, I3)', () => {
  it('station A ranks higher: A fills both cars, B gives its Premium car the rest', () => {
    const result = computePriorityAllocation([pair('a', 8, 1), pair('b', 3, 3)], kwAt(50));
    const kw = allocated(result);
    expect(kw['a']).toBeCloseTo(kwAt(32), 1);
    expect(kw['b']).toBeCloseTo(kwAt(18), 1);
    // I1: the circuit holds.
    expect((kw['a'] ?? 0) + (kw['b'] ?? 0)).toBeLessThanOrEqual(kwAt(50) + 1e-6);
  });

  it('stations tie: both Premium cars fill before either Employee car rises above 6 A', () => {
    const result = computePriorityAllocation([pair('a', 5, 1), pair('b', 5, 3)], kwAt(50));
    const kw = allocated(result);
    expect(kw['a']).toBeCloseTo(kwAt(25), 1);
    expect(kw['b']).toBeCloseTo(kwAt(25), 1);
  });

  it('a High session on one station beats a Low one on another of the same priority (I3)', () => {
    const premium = station('p', 5, [session(1, PREMIUM), session(2, PREMIUM)]);
    const employee = station('e', 5, [session(3, EMPLOYEE), session(4, EMPLOYEE)]);
    const kw = allocated(computePriorityAllocation([employee, premium], kwAt(50)));
    expect(kw['p']).toBeCloseTo(kwAt(32), 1);
    expect(kw['e']).toBeCloseTo(kwAt(18), 1);
  });

  it('gives the same result for any tie value (I2)', () => {
    const at = (p: number) =>
      allocated(
        computePriorityAllocation(
          [station('a', 5, [session(1, p), session(2, p)]), station('b', 7, [session(3, p)])],
          kwAt(40),
        ),
      );
    expect(at(1)).toEqual(at(5));
    expect(at(10)).toEqual(at(5));
  });
});

describe('evseDefaultLimits with tariff priority', () => {
  const onDefaults = (s: StationPowerInfo): StationPowerInfo => ({
    ...s,
    limitMethod: 'evse_defaults_l0',
  });

  it('fills the Premium EVSE first under the Priority strategy', () => {
    const values = evseDefaultLimits(
      onDefaults(pair('b', 3, 1)),
      kwAt(18),
      RATE,
      new Set(),
      'priority_based',
    );
    expect(amps(values)).toEqual({ 1: 12, 2: 6 });
  });

  it('splits evenly under Equal Share (I5)', () => {
    const values = evseDefaultLimits(
      onDefaults(pair('b', 3, 1)),
      kwAt(18),
      RATE,
      new Set(),
      'equal_share',
    );
    expect(amps(values)).toEqual({ 1: 9, 2: 9 });
  });

  it('the eM4 case: 4 Premium and 12 Employee cars on a 115 A circuit', () => {
    const sessions = Array.from({ length: 16 }, (_, i) =>
      session(i + 1, i < 4 ? PREMIUM : EMPLOYEE),
    );
    const em4 = onDefaults(station('em4', 5, sessions, { maxPowerKw: 22 * 16 }));
    const values = evseDefaultLimits(em4, kwAt(115), RATE, new Set(), 'priority_based');
    const byEvse = amps(values);
    for (let n = 1; n <= 4; n++) expect(byEvse[n]).toBeCloseTo(10.7, 1);
    for (let n = 5; n <= 16; n++) expect(byEvse[n]).toBe(6);
    const totalA = values.reduce((sum, v) => sum + (v.limitA ?? 0), 0);
    expect(totalA).toBeLessThanOrEqual(115);
  });

  it('keeps every box within its limit when Premium and Employee share it', () => {
    const boxed = onDefaults(
      station('b', 5, [
        session(1, PREMIUM, { unitId: 'u1', tariffMaxCurrentA: null }),
        session(2, EMPLOYEE, { unitId: 'u1', tariffMaxCurrentA: null }),
      ]),
    );
    boxed.stationEvses = (boxed.stationEvses ?? []).map((e) => ({ ...e, unitId: 'u1' }));
    boxed.unitBudgets = [
      { unitId: 'u1', kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
    ];
    const values = evseDefaultLimits(boxed, kwAt(40), RATE, new Set(), 'priority_based');
    const byEvse = amps(values);
    expect(byEvse[2]).toBe(6);
    expect((byEvse[1] ?? 0) + (byEvse[2] ?? 0)).toBeLessThanOrEqual(25.6 + 1e-6);
    expect(byEvse[1]).toBeGreaterThan(6);
  });
});

describe('computeEvseLimits with tariff priority (TxProfiles)', () => {
  it('fills the Premium session first under the Priority strategy', () => {
    const limits = computeEvseLimits(
      pair('b', 3, 1),
      kwAt(18),
      RATE,
      'priority_based',
      null,
      Date.now(),
    );
    expect(amps(limits)).toEqual({ 1: 12, 2: 6 });
  });

  it('splits evenly under Equal Share (I5)', () => {
    const limits = computeEvseLimits(
      pair('b', 3, 1),
      kwAt(18),
      RATE,
      'equal_share',
      null,
      Date.now(),
    );
    expect(amps(limits)).toEqual({ 1: 9, 2: 9 });
  });
});

describe('DC stations rank by tariff priority too (review M1)', () => {
  const dc = (n: number, p: number) =>
    session(n, p, {
      kind: 'dc',
      ratingKw: 25,
      ratingA: null,
      tariffMaxCurrentA: null,
      phases: null,
    });
  const dcStation = (id: string, sessions: EvseSessionInfo[]) =>
    station(id, 5, sessions, {
      maxPowerKw: 25 * sessions.length,
      stationEvses: sessions.map((s) => ({
        evseNumber: s.evseNumber,
        unitId: null,
        kind: 'dc',
        typedKind: 'dc' as const,
        ratingA: 0,
        ratingKw: 25,
      })),
    });

  it('splits a DC station without limits into blocks that add up to its maximum', () => {
    const blocks = stationPriorityBlocks(dcStation('a', [dc(1, PREMIUM), dc(2, EMPLOYEE)]), 0);
    expect(blocks.map((b) => [b.tariffPriority, b.hi])).toEqual([
      [PREMIUM, 25],
      [EMPLOYEE, 25],
    ]);
  });

  it('serves a higher DC session on another station before a lower one (I3)', () => {
    const a = dcStation('a', [dc(1, PREMIUM), dc(2, EMPLOYEE)]);
    const b = dcStation('b', [dc(3, 5)]);
    const kw = allocated(computePriorityAllocation([a, b], 60));
    // Premium 25 kW, then station B's priority 5 car 25 kW, then the Employee car the rest.
    expect(kw['a']).toBeCloseTo(35, 6);
    expect(kw['b']).toBeCloseTo(25, 6);
  });
});

describe('decidePauses resume order by rank (review M2)', () => {
  const s = station('a', 5, [
    session(1, EMPLOYEE, { startedAt: new Date('2026-12-02T09:00:00Z') }),
    session(2, PREMIUM, { startedAt: new Date('2026-12-02T09:30:00Z') }),
  ]);
  const pauseOf = (sessionId: string) => ({
    sessionId,
    pausedAtMs: 0,
    rootSessionIds: [],
    verdict: 'followed' as const,
  });
  // Room for one of the two paused cars only.
  const shortWith = async (paused: ReadonlySet<string>) =>
    Promise.resolve({
      capacity: paused.size >= 1 ? [] : [{ stationDbId: 'a', unitId: null, shortKw: 1 }],
      send: [],
    });
  const decide = (strategy: 'priority_based' | 'equal_share') =>
    decidePauses({
      stations: [s],
      limitCheckHeld: new Set(),
      pauses: [pauseOf('ses_1'), pauseOf('ses_2')],
      nowMs: 60 * 60_000,
      shortWith,
      strategy,
      inForce: () => true,
      rootOf: () => 'root',
    });

  it('lifts the Premium pause first under the Priority strategy', async () => {
    expect([...(await decide('priority_based')).paused]).toEqual(['ses_1']);
  });

  it('lifts the earlier session first under Equal Share, as before', async () => {
    expect([...(await decide('equal_share')).paused]).toEqual(['ses_2']);
  });
});

describe('nextPause by rank (I4)', () => {
  // Premium started last, so the station-priority order alone pauses it first.
  const s = station('a', 5, [
    session(1, EMPLOYEE, { startedAt: new Date('2026-12-02T09:00:00Z') }),
    session(2, PREMIUM, { startedAt: new Date('2026-12-02T09:30:00Z') }),
  ]);
  const short = [{ stationDbId: 'a', unitId: null, shortKw: 1 }];

  it('pauses the lowest tariff priority first under the Priority strategy', () => {
    expect(nextPause([s], short, new Set(), new Set(), 'priority_based')?.session.sessionId).toBe(
      'ses_1',
    );
  });

  it('pauses the newest session first under Equal Share, as before', () => {
    expect(nextPause([s], short, new Set(), new Set(), 'equal_share')?.session.sessionId).toBe(
      'ses_2',
    );
  });

  it('pauses on the lower-priority station first, whatever the tariff', () => {
    const high = station('h', 8, [session(3, EMPLOYEE)]);
    const low = station('l', 3, [session(4, PREMIUM)]);
    const pick = nextPause(
      [high, low],
      [{ stationDbId: 'h', unitId: null, shortKw: 1 }],
      new Set(),
      new Set(),
      'priority_based',
    );
    expect(pick?.station.id).toBe('l');
  });
});
