// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computeMaxContinuousKw } from '@evtivity/load-rules/load-allocation';
import {
  acSessionKwAt,
  computeEqualShareAllocation,
  computeHierarchicalAllocation,
  computePriorityAllocation,
  sessionCapKw,
  siteEvseLimits,
  stationDemandLimitKw,
  summarizeSiteCapacity,
} from '@evtivity/load-rules/load-management-rules';
import {
  stationMaxPowerKw,
  stationConnectedKw,
  stationConnectedParts,
} from '../load-management-site-status.js';
import { buildSiteHierarchy } from '../load-management-hierarchy.js';
import { limitInUnit } from '@evtivity/load-rules/load-management-profiles';
import {
  chargingRateUnitFor,
  supportedRateUnits,
} from '@evtivity/load-rules/load-management-rate-units';
import {
  type HierarchyNode,
  type StationPowerInfo,
  type AllocationResult,
} from '@evtivity/load-rules/load-management-model';
import {
  makeSession,
  makeStation,
  resetLoadManagementService,
  setResult,
} from './helpers/load-management-service-fixtures.js';

vi.mock('postgres', () => ({
  default: vi.fn(() => vi.fn()),
}));

vi.mock('@evtivity/database', async () =>
  (await import('./helpers/load-management-service-mocks.js')).databaseMock(),
);
vi.mock('drizzle-orm', async () =>
  (await import('./helpers/load-management-service-mocks.js')).drizzleMock(),
);
vi.mock('@evtivity/lib/pubsub-instance', async () =>
  (await import('./helpers/load-management-service-mocks.js')).pubsubInstanceMock(),
);

beforeEach(resetLoadManagementService);

describe('sessionCapKw (tariff current limits)', () => {
  const onCircuit = { circuitVoltageV: 230, circuitPhases: 3 };

  it('is undefined while no AC session has a tariff limit', () => {
    expect(sessionCapKw(makeStation({ id: 'a', stationId: 'A', sessions: [] }))).toBeUndefined();
    expect(
      sessionCapKw(
        makeStation({
          id: 'a',
          stationId: 'A',
          ...onCircuit,
          sessions: [makeSession(), makeSession({ kind: 'dc', tariffMaxCurrentA: 32 })],
        }),
      ),
    ).toBeUndefined();
  });

  it('holds a capped AC session to A x V x its phases and counts the others at their rating', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 44,
      ...onCircuit,
      sessions: [
        makeSession({ tariffMaxCurrentA: 6 }),
        makeSession({ sessionId: 'ses_2', evseNumber: 2, ratingKw: 11 }),
      ],
    });
    expect(sessionCapKw(station)).toBeCloseTo(4.14 + 11, 9);
    expect(stationDemandLimitKw(station)).toBeCloseTo(15.14, 9);
  });

  it('counts a single-phase session on one phase, unknown phases on all of the circuit', () => {
    const station = makeStation({ id: 'a', stationId: 'A', ...onCircuit });
    expect(acSessionKwAt(station, 'L1', 16)).toBeCloseTo(3.68, 9);
    expect(acSessionKwAt(station, null, 16)).toBeCloseTo(11.04, 9);
    expect(acSessionKwAt({ circuitVoltageV: 240, circuitPhases: 1 }, 'L1L2L3', 10)).toBe(2.4);
    expect(acSessionKwAt({}, 'L1', 16)).toBeNull();
  });

  it('holds the sessions of a unit with a budget to that budget together, also in station mode', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 88,
      ...onCircuit,
      unitBudgets: [
        { unitId: 'unt_1', kind: 'ac', maxCurrentA: 32, phases: 3, maxPowerKw: null },
        { unitId: 'unt_dc', kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 30 },
      ],
      sessions: [
        makeSession({ unitId: 'unt_1' }),
        makeSession({ sessionId: 'ses_2', evseNumber: 2, unitId: 'unt_1' }),
        makeSession({ sessionId: 'ses_3', evseNumber: 3, unitId: 'unt_2' }),
        makeSession({
          sessionId: 'ses_4',
          evseNumber: 4,
          unitId: 'unt_dc',
          kind: 'dc',
          ratingKw: 50,
        }),
      ],
    });
    // Each box budget is a fuse rating, held to 80 percent.
    expect(sessionCapKw(station)).toBeCloseTo(22.08 * 0.8 + 22 + 30 * 0.8, 9);
    expect(
      sessionCapKw({ ...station, unitBudgets: [], sessions: station.sessions?.slice(0, 2) ?? [] }),
    ).toBeUndefined();
  });

  it('counts a single-phase unit budget on one phase', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      ...onCircuit,
      unitBudgets: [{ unitId: 'unt_1', kind: 'ac', maxCurrentA: 16, phases: 1, maxPowerKw: null }],
      sessions: [makeSession({ unitId: 'unt_1' })],
    });
    expect(sessionCapKw(station)).toBeCloseTo(3.68 * 0.8, 9);
    // On EVSE defaults in A, the box holds its A on every phase, as its defaults count it.
    // A typed AC connector: a station reporting no unit takes A only with one (review M1).
    const onDefaults = {
      ...station,
      limitMethod: 'evse_defaults_l0' as const,
      stationEvses: [
        {
          evseNumber: 1,
          unitId: 'unt_1',
          kind: 'ac' as const,
          typedKind: 'ac' as const,
          ratingA: 16,
          ratingKw: 3.68,
        },
      ],
    };
    expect(sessionCapKw(onDefaults)).toBeCloseTo(3.68 * 0.8 * 3, 9);
    expect(sessionCapKw({ ...onDefaults, supportedRateUnits: ['W' as const] })).toBeCloseTo(
      3.68 * 0.8,
      9,
    );
  });

  it('never raises a station above its maximum', () => {
    const station = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 7,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 32 })],
    });
    expect(stationDemandLimitKw(station)).toBe(7);
  });

  it('gives the surplus of a capped station to the others under equal share', () => {
    const a = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 22,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 6 })],
    });
    const b = makeStation({ id: 'b', stationId: 'B', maxPowerKw: 22, ...onCircuit });
    const result = computeEqualShareAllocation([a, b], 22);
    expect(result.find((r) => r.stationId === 'A')?.allocatedKw).toBeCloseTo(4.14, 9);
    expect(result.find((r) => r.stationId === 'B')?.allocatedKw).toBeCloseTo(17.86, 9);
  });

  it('holds a capped station under priority based allocation too', () => {
    const a = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 22,
      loadPriority: 9,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 6 })],
    });
    const b = makeStation({ id: 'b', stationId: 'B', maxPowerKw: 22, loadPriority: 1 });
    const result = computePriorityAllocation([a, b], 22);
    expect(result.find((r) => r.stationId === 'A')?.allocatedKw).toBeCloseTo(4.14, 9);
    expect(result.find((r) => r.stationId === 'B')?.allocatedKw).toBeCloseTo(17.86, 9);
  });

  it('keeps a station minimum above its cap', () => {
    const a = makeStation({
      id: 'a',
      stationId: 'A',
      maxPowerKw: 22,
      minPowerKw: 5,
      ...onCircuit,
      sessions: [makeSession({ tariffMaxCurrentA: 6 })],
    });
    expect(computeEqualShareAllocation([a], 22)[0]?.allocatedKw).toBe(5);
  });
});

describe('siteEvseLimits', () => {
  const rate = { rateUnit: 'A' as const, voltageV: 230, phases: 3 };
  const capped = (id: string, overrides: Partial<StationPowerInfo> = {}): StationPowerInfo =>
    makeStation({
      id,
      stationId: id.toUpperCase(),
      circuitVoltageV: 230,
      circuitPhases: 3,
      sessions: [
        makeSession({ sessionId: `${id}-1`, tariffMaxCurrentA: 6 }),
        makeSession({ sessionId: `${id}-2`, evseNumber: 2 }),
      ],
      ...overrides,
    });
  const alloc = (stationDbId: string, allocatedKw: number): AllocationResult => ({
    stationId: stationDbId.toUpperCase(),
    stationDbId,
    allocatedKw,
    currentDrawKw: 0,
  });

  it('splits the allocation of each online station limited per EVSE', () => {
    const limits = siteEvseLimits(
      [capped('a'), capped('b', { isOnline: false }), makeStation({ id: 'c', stationId: 'C' })],
      [alloc('a', 22.08), alloc('b', 22.08), alloc('c', 11)],
      new Map([
        ['a', rate],
        ['b', rate],
        ['c', rate],
      ]),
      'equal_share',
      Date.now(),
    );
    expect([...limits.keys()]).toEqual(['a']);
    expect(limits.get('a')?.map((l) => [l.sessionId, l.limitA, l.reason])).toEqual([
      ['a-1', 6, 'tariff_limit'],
      ['a-2', 26, 'station_share'],
    ]);
  });

  it('skips a station without an allocation', () => {
    const limits = siteEvseLimits(
      [capped('a')],
      [alloc('b', 22.08)],
      new Map([['b', rate]]),
      'priority_based',
      Date.now(),
    );
    expect(limits.size).toBe(0);
  });
});

describe('computeEqualShareAllocation', () => {
  it('returns empty array for empty stations', () => {
    const result = computeEqualShareAllocation([], 100);

    expect(result).toEqual([]);
  });

  it('gives single station the full allocation', () => {
    const stations = [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })];

    const result = computeEqualShareAllocation(stations, 80);

    expect(result).toHaveLength(1);
    expect(result[0]?.allocatedKw).toBe(80);
    expect(result[0]?.stationId).toBe('CS-001');
  });

  it('splits equally between two stations', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 80);

    expect(result).toHaveLength(2);
    const totalAllocated = result.reduce((sum, r) => sum + r.allocatedKw, 0);
    expect(totalAllocated).toBe(80);
    expect(result[0]?.allocatedKw).toBe(40);
    expect(result[1]?.allocatedKw).toBe(40);
  });

  it('caps station at maxPowerKw and redistributes surplus', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 20 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 100);

    // Equal share = 50 each. CS-001 capped at 20, surplus 30 goes to CS-002
    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    expect(s1?.allocatedKw).toBe(20);
    expect(s2?.allocatedKw).toBe(80);
  });

  it('excludes offline station', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', isOnline: false }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 100);

    expect(result).toHaveLength(1);
    expect(result[0]?.stationId).toBe('CS-002');
    expect(result[0]?.allocatedKw).toBe(100);
  });

  it('excludes station without active session', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', hasActiveSession: false }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 60);

    expect(result).toHaveLength(1);
    expect(result[0]?.stationId).toBe('CS-002');
    expect(result[0]?.allocatedKw).toBe(60);
  });

  it('gives 0 when no power is available, so the station stops instead of keeping its old limit', () => {
    const stations = [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 50 })];

    const result = computeEqualShareAllocation(stations, 0);

    expect(result.map((r) => r.allocatedKw)).toEqual([0]);
  });

  it('falls back to share as cap when maxPowerKw is zero', () => {
    // maxPowerKw === 0 means cap = share, so every station is capped at its share
    // and allocated exactly the share without redistribution.
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 0 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 0 }),
    ];

    const result = computeEqualShareAllocation(stations, 40);

    expect(result).toHaveLength(2);
    expect(result[0]?.allocatedKw).toBe(20);
    expect(result[1]?.allocatedKw).toBe(20);
  });

  it('redistributes across three rounds until all stations are capped', () => {
    // available 100 / 3 = 33.33. s1(10) caps, surplus carried. Next round 90/2=45,
    // s2(20) caps. Final round s3 gets the rest, bounded by its own 100 cap.
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 10 }),
      makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 20 }),
      makeStation({ id: 's3', stationId: 'CS-003', maxPowerKw: 100 }),
    ];

    const result = computeEqualShareAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    const s3 = result.find((r) => r.stationId === 'CS-003');
    expect(s1?.allocatedKw).toBe(10);
    expect(s2?.allocatedKw).toBe(20);
    expect(s3?.allocatedKw).toBe(70);
  });

  it('carries currentDrawKw into the allocation result', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100, currentDrawKw: 12.5 }),
    ];

    const result = computeEqualShareAllocation(stations, 50);

    expect(result[0]?.currentDrawKw).toBe(12.5);
    expect(result[0]?.stationDbId).toBe('s1');
  });
});

describe('computePriorityAllocation', () => {
  it('returns empty array for empty stations', () => {
    const result = computePriorityAllocation([], 100);

    expect(result).toEqual([]);
  });

  it('gives higher priority stations power first', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, maxPowerKw: 50 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, maxPowerKw: 50 }),
    ];

    const result = computePriorityAllocation(stations, 60);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    // Priority 10 gets full 50 (capped at max), priority 1 gets remaining 10
    expect(s1?.allocatedKw).toBe(50);
    expect(s2?.allocatedKw).toBe(10);
  });

  it('splits equally within same priority group', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 80);

    expect(result).toHaveLength(2);
    expect(result[0]?.allocatedKw).toBe(40);
    expect(result[1]?.allocatedKw).toBe(40);
  });

  it('gives lower priority group the remaining power', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, maxPowerKw: 30 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({ id: 's3', stationId: 'CS-003', loadPriority: 1, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    const s3 = result.find((r) => r.stationId === 'CS-003');
    // Priority 10: gets 30 (capped at max). Remaining: 70
    // Priority 5: gets 70 (under 100 cap). Remaining: 0
    // Priority 1: no remaining power, limit 0 (it would keep an old, higher limit)
    expect(s1?.allocatedKw).toBe(30);
    expect(s2?.allocatedKw).toBe(70);
    expect(s3?.allocatedKw).toBe(0);
  });

  it('caps stations at maxPowerKw within priority group', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 5, maxPowerKw: 20 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    // Equal share = 50 each. CS-001 caps at 20, leaving 80 for CS-002 which is under its cap.
    expect(s1?.allocatedKw).toBe(20);
    expect(s2?.allocatedKw).toBe(80);
  });

  it('filters out offline and inactive stations', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, isOnline: false }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, hasActiveSession: false }),
      makeStation({ id: 's3', stationId: 'CS-003', loadPriority: 1, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    expect(result).toHaveLength(1);
    expect(result[0]?.stationId).toBe('CS-003');
    expect(result[0]?.allocatedKw).toBe(100);
  });

  it('breaks ties within a group by earliest departure time first', () => {
    // Same priority. Equal share is enough for both, so both allocate; the sort
    // determines insertion order (earlier departure first).
    const early = new Date('2026-06-04T08:00:00Z');
    const late = new Date('2026-06-04T18:00:00Z');
    const stations = [
      makeStation({
        id: 's1',
        stationId: 'CS-LATE',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: late,
      }),
      makeStation({
        id: 's2',
        stationId: 'CS-EARLY',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: early,
      }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result[0]?.stationId).toBe('CS-EARLY');
    expect(result[1]?.stationId).toBe('CS-LATE');
    expect(result[0]?.allocatedKw).toBe(20);
    expect(result[1]?.allocatedKw).toBe(20);
  });

  it('orders a station with a departure time ahead of one without', () => {
    const dep = new Date('2026-06-04T08:00:00Z');
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-NODEP', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({
        id: 's2',
        stationId: 'CS-DEP',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: dep,
      }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result[0]?.stationId).toBe('CS-DEP');
    expect(result[1]?.stationId).toBe('CS-NODEP');
  });

  it('keeps order stable when neither station has a departure time', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-A', loadPriority: 5, maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-B', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result.map((r) => r.stationId)).toEqual(['CS-A', 'CS-B']);
  });

  it('ranks the first station first when only the first has a departure time', () => {
    // Exercises the `if (a.departureTime != null) return -1` branch where b has none.
    const dep = new Date('2026-06-04T08:00:00Z');
    const stations = [
      makeStation({
        id: 's1',
        stationId: 'CS-A',
        loadPriority: 5,
        maxPowerKw: 100,
        departureTime: dep,
      }),
      makeStation({ id: 's2', stationId: 'CS-B', loadPriority: 5, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 40);

    expect(result[0]?.stationId).toBe('CS-A');
  });

  it('stops allocating once power is exhausted across priority groups', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, maxPowerKw: 100 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, maxPowerKw: 100 }),
    ];

    const result = computePriorityAllocation(stations, 100);

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    // Priority 10 takes all 100 (under cap). Priority 1 group sees remaining <= 0 and breaks.
    expect(s1?.allocatedKw).toBe(100);
    expect(s2?.allocatedKw).toBe(0);
  });

  it('falls back to share cap when maxPowerKw is zero within a group', () => {
    const stations = [
      makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 5, maxPowerKw: 0 }),
      makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, maxPowerKw: 0 }),
    ];

    const result = computePriorityAllocation(stations, 60);

    expect(result).toHaveLength(2);
    expect(result[0]?.allocatedKw).toBe(30);
    expect(result[1]?.allocatedKw).toBe(30);
  });
});

describe('computeHierarchicalAllocation', () => {
  function circuitNode(overrides: Partial<HierarchyNode>): HierarchyNode {
    return {
      type: 'circuit',
      id: 'c1',
      name: 'Circuit 1',
      maxContinuousKw: 100,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }

  function panelNode(overrides: Partial<HierarchyNode>): HierarchyNode {
    return {
      type: 'panel',
      id: 'p1',
      name: 'Panel 1',
      maxContinuousKw: 200,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [],
      children: [],
      phases: 1,
      breakerRatingAmps: 200,
      voltageV: 240,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }

  it('allocates within a single circuit under a panel (equal_share)', () => {
    const circuit = circuitNode({
      maxContinuousKw: 80,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
      ],
    });
    const panel = panelNode({ maxContinuousKw: 200, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result).toHaveLength(2);
    const total = result.reduce((sum, r) => sum + r.allocatedKw, 0);
    // Circuit available = 80 - 0 unmanaged = 80, split equally = 40 each.
    expect(total).toBe(80);
    expect(result.every((r) => r.allocatedKw === 40)).toBe(true);
  });

  it('holds a dual-port pedestal to its one shared circuit, not the sum of its ports', () => {
    // Two 32 A ports at 208 V (6.66 kW each) on one 2-pole 40 A circuit of a
    // 208Y/120 V panel: 32 A continuous for the station (NEC 625.42, ChargePoint
    // CT4000 Power Share), which the station shares between its ports.
    const maxPowerKw = stationMaxPowerKw([
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '6.66' },
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: '6.66' },
    ]).get('sta_1');
    expect(maxPowerKw).toBeCloseTo(13.32, 2);
    const circuitKw = computeMaxContinuousKw(40, 120, 2, 80);
    const circuit = circuitNode({
      maxContinuousKw: circuitKw,
      voltageV: 120,
      phases: 2,
      breakerRatingAmps: 40,
      phaseConnections: 'L1L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-3054', maxPowerKw: maxPowerKw ?? 0 })],
    });
    const panel = panelNode({
      maxContinuousKw: computeMaxContinuousKw(225, 120, 3, 80),
      voltageV: 120,
      phases: 3,
      breakerRatingAmps: 225,
      children: [circuit],
    });

    const [only] = computeHierarchicalAllocation([panel], 'equal_share');

    expect(only?.allocatedKw).toBeCloseTo(circuitKw, 3);
    // 32 A at 208 V.
    expect(((only?.allocatedKw ?? 0) * 1000) / (120 * Math.sqrt(3))).toBeCloseTo(32, 1);
  });

  it('subtracts circuit unmanaged load from available power', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      unmanagedLoadKw: 30,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({ maxContinuousKw: 500, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    // available = 100 - 30 = 70
    expect(result[0]?.allocatedKw).toBe(70);
  });

  it('scales down circuit allocations when panel capacity is exceeded', () => {
    const circuitA = circuitNode({
      id: 'cA',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const circuitB = circuitNode({
      id: 'cB',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 })],
    });
    // Child demand = 100 + 100 = 200, panel available = 120 -> scale 0.6
    const panel = panelNode({ maxContinuousKw: 120, children: [circuitA, circuitB] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    const s1 = result.find((r) => r.stationId === 'CS-001');
    const s2 = result.find((r) => r.stationId === 'CS-002');
    expect(s1?.allocatedKw).toBeCloseTo(60, 6);
    expect(s2?.allocatedKw).toBeCloseTo(60, 6);
  });

  it('applies panel safety margin and unmanaged load to available capacity', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    // panelAvailable = 100 - 20 safety - 10 unmanaged = 70. Child demand = 100 -> scale 0.7
    const panel = panelNode({
      maxContinuousKw: 100,
      safetyMarginKw: 20,
      unmanagedLoadKw: 10,
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(70, 6);
  });

  it('recurses into sub-panels and enforces parent capacity', () => {
    const childCircuit = circuitNode({
      id: 'cc',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({ id: 'sub', maxContinuousKw: 100, children: [childCircuit] });
    // parent available 50 < child demand 100 -> scale 0.5
    const rootPanel = panelNode({ id: 'root', maxContinuousKw: 50, children: [subPanel] });

    const result = computeHierarchicalAllocation([rootPanel], 'priority_based');

    expect(result[0]?.allocatedKw).toBeCloseTo(50, 6);
  });

  it('does not scale when demand is within panel capacity', () => {
    const circuit = circuitNode({
      maxContinuousKw: 50,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({ maxContinuousKw: 500, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBe(50);
  });

  it('enforces per-phase limits on three-phase panels', () => {
    // Three-phase panel: perPhaseCapacityKw provided. A circuit on L1 only draws
    // 100 kW allocated, perPhaseLimit forces it down.
    const circuit = circuitNode({
      id: 'cL1',
      maxContinuousKw: 100,
      phaseConnections: 'L1',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    // perPhaseCapacityKw = 30 -> perPhaseLimit = 30 - 0 - 0 = 30. Circuit allocates 100 on L1.
    // phaseScale = 30/100 = 0.3, so the station scales to 30.
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 30,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(30, 6);
  });

  it('counts a station split per phase on its own phases (owner decision 3)', () => {
    // One three-phase circuit, one station limited per EVSE with two
    // single-phase cars on L1. Split per phase its 40 kW all load L1, so the
    // 30 kW per-phase limit cuts it to 30; an even spread (13.3 kW a phase)
    // would let it keep 40 kW and overload L1.
    const sessions = [1, 2].map((n) => ({
      sessionId: `ses_${String(n)}`,
      transactionId: `tx-${String(n)}`,
      evseDbId: `evs_${String(n)}`,
      evseNumber: n,
      unitId: null,
      kind: 'ac' as const,
      ratingKw: 7.4,
      ratingA: 32,
      tariffId: null,
      tariffMaxCurrentA: null,
      tariffLoadPriority: 5,
      phases: 'L1',
      startedAt: new Date('2026-06-04T10:00:00Z'),
    }));
    const split = makeStation({
      id: 's1',
      stationId: 'CS-001',
      maxPowerKw: 40,
      balancingMode: 'evse',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions,
    });
    const build = (station: StationPowerInfo): HierarchyNode =>
      panelNode({
        maxContinuousKw: 1000,
        phases: 3,
        perPhaseCapacityKw: 30,
        phaseLoad: { L1: 0, L2: 0, L3: 0 },
        children: [
          circuitNode({
            id: 'c3',
            maxContinuousKw: 100,
            phaseConnections: 'L1L2L3',
            stations: [station],
          }),
        ],
      });
    expect(
      computeHierarchicalAllocation([build(split)], 'equal_share')[0]?.allocatedKw,
    ).toBeCloseTo(30, 6);
    // Alone on a 30 kW circuit, both cars on L1 hold the station to a third of it.
    const small = panelNode({
      maxContinuousKw: 1000,
      children: [
        circuitNode({
          id: 'c3',
          maxContinuousKw: 30,
          phaseConnections: 'L1L2L3',
          stations: [split],
        }),
      ],
    });
    const [capped] = computeHierarchicalAllocation([small], 'equal_share');
    expect(capped?.allocatedKw).toBeCloseTo(10, 6);
    expect(capped?.limitedBy).toBe('circuit_limit');
    // Next to another station on its circuit it is not split, so its W limit
    // counts by the W rule: in full on L1, where its cars charge (a session that
    // starts before the next cycle is held by the station limit only; property
    // test counterexample 5). Both stations fit the 30 kW of L1.
    const shared = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 30,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [
        circuitNode({
          id: 'c3',
          maxContinuousKw: 100,
          phaseConnections: 'L1L2L3',
          stations: [split, makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 10 })],
        }),
      ],
    });
    const sharedResults = computeHierarchicalAllocation([shared], 'equal_share');
    const s1 = sharedResults.find((a) => a.stationDbId === 's1')?.allocatedKw ?? 0;
    const s2 = sharedResults.find((a) => a.stationDbId === 's2')?.allocatedKw ?? 0;
    expect(s1).toBeGreaterThan(0);
    expect(s1 + s2 / 3).toBeLessThanOrEqual(30 + 1e-6);
    expect(s1).toBeLessThan(40);
    const even = makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 40 });
    expect(computeHierarchicalAllocation([build(even)], 'equal_share')[0]?.allocatedKw).toBeCloseTo(
      40,
      6,
    );
  });

  it('recurses through a sub-panel when enforcing three-phase per-phase limits', () => {
    // Root is three-phase with a per-phase cap. Its child is a SUB-PANEL (not a
    // circuit), whose own child circuit is on L1 only and over the per-phase
    // limit. This forces both computePhaseAllocations and scaleCircuitsOnPhase to
    // recurse into the sub-panel branch.
    const subCircuit = circuitNode({
      id: 'subC',
      maxContinuousKw: 100,
      phaseConnections: 'L1',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({
      id: 'sub',
      maxContinuousKw: 1000,
      phases: 3,
      children: [subCircuit],
    });
    // Root per-phase limit = 25. The sub-panel circuit allocates 100 on L1.
    // phaseScale = 25/100 = 0.25 -> station scales to 25.
    const root = panelNode({
      id: 'root',
      maxContinuousKw: 5000,
      phases: 3,
      perPhaseCapacityKw: 25,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [subPanel],
    });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(25, 6);
  });

  it('counts unmanaged loads on circuits against the panel', () => {
    // Circuit A: 40 kW breaker with a 30 kW unmanaged load -> its station gets 10.
    // Circuit B: 40 kW, its station gets 40. Panel 50 kW carries 30 + 10 + 40 = 80
    // without the fix. The stations may only use 50 - 30 = 20 of it.
    const circuitA = circuitNode({
      id: 'cA',
      maxContinuousKw: 40,
      unmanagedLoadKw: 30,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const circuitB = circuitNode({
      id: 'cB',
      maxContinuousKw: 40,
      stations: [makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 })],
    });
    const panel = panelNode({ maxContinuousKw: 50, children: [circuitA, circuitB] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    const total = result.reduce((sum, r) => sum + r.allocatedKw, 0);
    expect(total).toBeCloseTo(20, 6);
  });

  it('counts the unmanaged loads of a sub-panel against its parent', () => {
    const circuit = circuitNode({
      id: 'cc',
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({
      id: 'sub',
      maxContinuousKw: 100,
      unmanagedLoadKw: 30,
      children: [circuit],
    });
    // Root 80 kW: 30 kW of it is the sub-panel's unmanaged load -> 50 for the station.
    const root = panelNode({ id: 'root', maxContinuousKw: 80, children: [subPanel] });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(50, 6);
  });

  it('never allocates a negative limit when fixed loads exceed the panel', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 50,
      safetyMarginKw: 10,
      unmanagedLoadKw: 60,
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBe(0);
  });

  it('never allocates a negative limit on an overloaded phase', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      phaseConnections: 'L1',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 30,
      unmanagedLoadKw: 120,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBe(0);
  });

  it('cuts a circuit on two overloaded phases once, not once per phase', () => {
    // L1L2 circuit allocated 40: a two-phase (line to line) load puts
    // 40 / sqrt(3) = 23.1 on each phase. Per-phase limit 10: one cut to
    // 10 x sqrt(3) = 17.3 brings both phases to 10. The stale per-phase total
    // cut it again.
    const circuit = circuitNode({
      maxContinuousKw: 40,
      phaseConnections: 'L1L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 10,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(10 * Math.sqrt(3), 6);
  });

  it('counts a two-phase circuit as P / sqrt(3) per phase, not P / 2', () => {
    // 30 kW on L1L2 is 17.3 per phase. A per-phase limit of 16 must cut it
    // (P / 2 = 15 would have let it through).
    const circuit = circuitNode({
      maxContinuousKw: 30,
      phaseConnections: 'L1L2',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const panel = panelNode({
      maxContinuousKw: 1000,
      phases: 3,
      perPhaseCapacityKw: 16,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit],
    });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(16 * Math.sqrt(3), 6);
  });

  it('counts a single-phase sub-panel below a three-phase panel on every phase', () => {
    // The sub-panel's 30 kW could be on any phase: each phase limit (20) must
    // hold all of it, so the station is cut to 20, not left at 30 on L1 only.
    const subCircuit = circuitNode({
      id: 'subC',
      maxContinuousKw: 30,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({ id: 'sub', maxContinuousKw: 1000, children: [subCircuit] });
    const root = panelNode({
      id: 'root',
      maxContinuousKw: 5000,
      phases: 3,
      perPhaseCapacityKw: 20,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [subPanel],
    });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(20, 6);
  });

  it('counts the fixed load of a single-phase sub-panel on every phase', () => {
    // 15 kW unmanaged on the single-phase sub-panel leaves 20 - 15 = 5 on each
    // phase for the three-phase circuit's station: 5 x 3 = 15 kW.
    const circuit3 = circuitNode({
      id: 'c3',
      maxContinuousKw: 100,
      phaseConnections: 'L1L2L3',
      stations: [makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 })],
    });
    const subPanel = panelNode({ id: 'sub', maxContinuousKw: 100, unmanagedLoadKw: 15 });
    const root = panelNode({
      id: 'root',
      maxContinuousKw: 5000,
      phases: 3,
      perPhaseCapacityKw: 20,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [circuit3, subPanel],
    });

    const result = computeHierarchicalAllocation([root], 'equal_share');

    expect(result[0]?.allocatedKw).toBeCloseTo(15, 6);
  });

  it('gives no allocation to a station with a reservation (an unconfirmed limit)', () => {
    const circuit = circuitNode({
      maxContinuousKw: 40,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 }),
      ],
    });
    const panel = panelNode({ maxContinuousKw: 100, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share', new Map([['s2', 25]]));

    expect(result).toHaveLength(1);
    expect(result[0]?.stationDbId).toBe('s1');
    expect(result[0]?.allocatedKw).toBeCloseTo(15, 6);
  });

  it('keeps the reservation of an offline station out of its circuit and panel', () => {
    const circuit = circuitNode({
      maxContinuousKw: 40,
      stations: [
        makeStation({ id: 's1', stationId: 'CS-001', maxPowerKw: 100 }),
        makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100, isOnline: false }),
      ],
    });
    const panel = panelNode({ maxContinuousKw: 30, children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share', new Map([['s2', 15]]));

    // Circuit: 40 - 15 = 25. Panel: 30 - 15 = 15 for the online station.
    expect(result).toHaveLength(1);
    expect(result[0]?.allocatedKw).toBeCloseTo(15, 6);
  });

  it('summarizes the site capacity and what is left for the stations', () => {
    const circuit = circuitNode({ maxContinuousKw: 40, unmanagedLoadKw: 5 });
    const panel = panelNode({
      maxContinuousKw: 100,
      safetyMarginKw: 10,
      unmanagedLoadKw: 20,
      children: [circuit],
    });

    expect(summarizeSiteCapacity([panel], new Map())).toEqual({
      siteLimitKw: 90,
      availableKw: 65,
      supplyCreditKw: 0,
    });
  });

  it('returns no allocations when a circuit has no active stations', () => {
    const circuit = circuitNode({
      maxContinuousKw: 100,
      stations: [makeStation({ id: 's1', stationId: 'CS-001', hasActiveSession: false })],
    });
    const panel = panelNode({ children: [circuit] });

    const result = computeHierarchicalAllocation([panel], 'equal_share');

    expect(result).toEqual([]);
  });

  it('returns empty for an empty roots array', () => {
    const result = computeHierarchicalAllocation([], 'equal_share');

    expect(result).toEqual([]);
  });
});

describe('stationMaxPowerKw', () => {
  it('reads a station with an EVSE of unknown power as unknown (0)', () => {
    const result = stationMaxPowerKw([
      { stationId: 'sta_1', evseDbId: 'evse_1', maxPowerKw: '50' },
      { stationId: 'sta_1', evseDbId: 'evse_2', maxPowerKw: null },
    ]);

    expect(result.get('sta_1')).toBe(0);
  });
});

describe('stationConnectedKw', () => {
  const em4Rows = Array.from({ length: 16 }, (_, i) => ({
    evseDbId: `evse_${String(i + 1)}`,
    unitId: `unit_${String(Math.floor(i / 2) + 1)}`,
    maxPowerKw: '22',
  }));
  const em4Budgets = Array.from({ length: 8 }, (_, i) => ({
    unitId: `unit_${String(i + 1)}`,
    kind: 'ac' as const,
    maxCurrentA: 32,
    phases: 3,
    maxPowerKw: null,
  }));

  it('lists the parts its total is made of (the CSMS Max Power calculation)', () => {
    const rows = [
      { evseDbId: 'e1', evseNumber: 1, unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e1', evseNumber: 1, unitId: 'u1', maxPowerKw: '11' },
      { evseDbId: 'e2', evseNumber: 2, unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e3', evseNumber: 3, unitId: null, maxPowerKw: '11' },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null },
    ];
    const parts = stationConnectedParts(rows, budgets, 230, 3);
    expect(parts.evses.map((e) => [e.evseNumber, e.kw])).toEqual([
      [1, 22],
      [2, 22],
      [3, 11],
    ]);
    expect(parts.units).toHaveLength(1);
    expect(parts.units[0]).toMatchObject({
      unitId: 'u1',
      evseKw: 44,
      kind: 'ac',
      ratingA: 32,
      ratingKw: null,
      continuousFactor: 0.8,
      voltageV: 230,
      phaseFactor: 3,
    });
    expect(parts.units[0]?.capKw).toBeCloseTo(17.664, 6);
    const u = parts.units[0];
    expect(
      ((u?.ratingA ?? 0) *
        (u?.continuousFactor ?? 0) *
        (u?.voltageV ?? 0) *
        (u?.phaseFactor ?? 0)) /
        1000,
    ).toBeCloseTo(u?.capKw ?? -1, 9);
    expect(parts.totalKw).toBeCloseTo(11 + 17.664, 6);
    expect(parts.totalKw).toBe(stationConnectedKw(rows, budgets, 230, 3));
  });

  it('gives the inputs of a DC box cap and of a box rated for continuous load', () => {
    const rows = [{ evseDbId: 'e1', evseNumber: 1, unitId: 'u1', maxPowerKw: '150' }];
    const dc = stationConnectedParts(
      rows,
      [{ unitId: 'u1', kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 100 }],
      400,
      3,
    );
    expect(dc.units[0]).toMatchObject({
      kind: 'dc',
      ratingKw: 100,
      ratingA: null,
      continuousFactor: 0.8,
      voltageV: null,
      phaseFactor: null,
      capKw: 80,
    });
    const rated = stationConnectedParts(
      rows,
      [
        {
          unitId: 'u1',
          kind: 'ac',
          maxCurrentA: 32,
          phases: 1,
          maxPowerKw: null,
          continuousLoad: { percent: 100, source: 'set' },
        },
      ],
      230,
      3,
    );
    expect(rated.units[0]).toMatchObject({ continuousFactor: 1, phaseFactor: 1 });
    expect(rated.units[0]?.capKw).toBeCloseTo(7.36, 9);
  });

  it('gives a total of 0 while an EVSE is unrated, keeping the parts', () => {
    const rows = [
      { evseDbId: 'e1', evseNumber: 1, maxPowerKw: '22' },
      { evseDbId: 'e2', evseNumber: 2, maxPowerKw: null },
    ];
    const parts = stationConnectedParts(rows, [], 230, 3);
    expect(parts.totalKw).toBe(0);
    expect(parts.evses.map((e) => e.kw)).toEqual([22, null]);
  });

  it('counts every EVSE at its rating without unit budgets (issue 72)', () => {
    expect(stationConnectedKw(em4Rows, [], 230, 3)).toBe(352);
  });

  it('holds each unit to its budget (issue 72: eight 32 A three-phase boxes at 230 V)', () => {
    // Eight 32 A fuses at 80 percent continuous: 8 x 25.6 A x 3 x 230 V.
    expect(stationConnectedKw(em4Rows, em4Budgets, 230, 3)).toBeCloseTo(141.312, 6);
  });

  it('keeps a unit below its budget at its EVSE ratings', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '7.4' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: '7.4' },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBeCloseTo(14.8, 6);
  });

  it('counts EVSEs without a unit or in a unit without a budget at their rating', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e3', unitId: null, maxPowerKw: '11' },
      { evseDbId: 'e4', unitId: 'u2', maxPowerKw: '22' },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 16, phases: 1, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBeCloseTo(3.68 * 0.8 + 11 + 22, 6);
  });

  it('takes a DC budget in kW and the highest connector of each EVSE', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '150' },
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '50' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: '150' },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'dc' as const, maxCurrentA: null, phases: null, maxPowerKw: 200 },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBe(160);
  });

  it('uses the line to line voltage for a single-phase unit on a two-conductor circuit', () => {
    const rows = [{ evseDbId: 'e1', unitId: 'u1', maxPowerKw: '22' }];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 1, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 2)).toBeCloseTo(
      (32 * 0.8 * 230 * Math.sqrt(3)) / 1000,
      6,
    );
  });

  it('leaves an AC budget out without a circuit voltage', () => {
    expect(stationConnectedKw(em4Rows, em4Budgets, undefined, 3)).toBe(352);
  });

  it('keeps a station with an unrated EVSE at 0', () => {
    const rows = [
      { evseDbId: 'e1', unitId: 'u1', maxPowerKw: '22' },
      { evseDbId: 'e2', unitId: 'u1', maxPowerKw: null },
    ];
    const budgets = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null },
    ];
    expect(stationConnectedKw(rows, budgets, 230, 3)).toBe(0);
  });
});

describe('minimum charge rates', () => {
  it('stops the lowest priority sessions when the minimums do not fit (equal share)', () => {
    const result = computeEqualShareAllocation(
      [
        makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, minPowerKw: 8 }),
        makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 5, minPowerKw: 8 }),
        makeStation({ id: 's3', stationId: 'CS-003', loadPriority: 1, minPowerKw: 8 }),
      ],
      20,
    );
    const kw = Object.fromEntries(result.map((r) => [r.stationId, r.allocatedKw]));
    // 3 x 8 > 20: CS-003 (lowest priority) stops, the others share 20.
    expect(kw).toEqual({ 'CS-001': 10, 'CS-002': 10, 'CS-003': 0 });
  });

  it('gives every session its minimum before a higher priority takes the rest', () => {
    const result = computePriorityAllocation(
      [
        makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, minPowerKw: 6 }),
        makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, minPowerKw: 6 }),
      ],
      30,
    );
    const kw = Object.fromEntries(result.map((r) => [r.stationId, r.allocatedKw]));
    expect(kw).toEqual({ 'CS-001': 24, 'CS-002': 6 });
  });

  it('cuts a panel above the minimums, then stops the lowest priority', () => {
    const circuit = (id: string, station: StationPowerInfo): HierarchyNode => ({
      type: 'circuit',
      id,
      name: id,
      maxContinuousKw: 50,
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      stations: [station],
      children: [],
      phases: 1,
      breakerRatingAmps: 100,
      voltageV: 240,
      oversubscriptionRatio: 1,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
    });
    const panel = (maxContinuousKw: number): HierarchyNode => ({
      ...circuit('p', makeStation({ id: 'x', stationId: 'X' })),
      type: 'panel',
      id: 'p1',
      maxContinuousKw,
      stations: [],
      children: [
        circuit(
          'cA',
          makeStation({ id: 's1', stationId: 'CS-001', loadPriority: 10, minPowerKw: 6 }),
        ),
        circuit(
          'cB',
          makeStation({ id: 's2', stationId: 'CS-002', loadPriority: 1, minPowerKw: 6 }),
        ),
      ],
    });

    // 15 kW: both keep 6 kW and share the 3 kW above it.
    const fits = computeHierarchicalAllocation([panel(15)], 'equal_share');
    expect(fits.map((r) => r.allocatedKw)).toEqual([7.5, 7.5]);

    // 10 kW: two minimums (12) do not fit, CS-002 stops and CS-001 gets all 10.
    const tight = Object.fromEntries(
      computeHierarchicalAllocation([panel(10)], 'equal_share').map((r) => [
        r.stationId,
        r.allocatedKw,
      ]),
    );
    expect(tight['CS-001']).toBeCloseTo(10, 9);
    expect(tight['CS-002']).toBe(0);
  });
});

describe('charging rate unit', () => {
  it('uses A whenever the station supports A, else W (unit rule 2026-11-24, second round)', () => {
    // A bounds every phase current, W only the total: A is preferred on every circuit.
    expect(chargingRateUnitFor(['A,W'])).toBe('A');
    expect(chargingRateUnitFor(['Current,Power'])).toBe('A');
    expect(chargingRateUnitFor(['A'])).toBe('A');
    expect(chargingRateUnitFor(['Current'])).toBe('A');
    // W only, or nothing reported: W.
    expect(chargingRateUnitFor(['W'])).toBe('W');
    expect(chargingRateUnitFor(['Power'])).toBe('W');
    expect(chargingRateUnitFor([])).toBe('W');
  });

  it('converts a W limit to the phase current of the circuit, rounded down', () => {
    expect(limitInUnit(6900, { rateUnit: 'A', voltageV: 230, phases: 3 })).toBe(10);
    expect(limitInUnit(6900, { rateUnit: 'A', voltageV: 230, phases: 1 })).toBe(30);
    expect(limitInUnit(6900, { rateUnit: 'W', voltageV: 230, phases: 1 })).toBe(6900);
  });
});

describe('charging rate unit on multi-phase circuits', () => {
  it('lists the units a station reports', () => {
    expect(supportedRateUnits(['Current,Power'])).toEqual(['A', 'W']);
    expect(supportedRateUnits(['W'])).toEqual(['W']);
    expect(supportedRateUnits([])).toEqual([]);
  });

  it('sets A on every station that supports A, on any circuit', async () => {
    setResult('panels', [
      {
        id: 'p1',
        parentPanelId: null,
        name: 'Main3P',
        breakerRatingAmps: 100,
        voltageV: 230,
        phases: 3,
        maxContinuousKw: '100',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1.0',
      },
    ]);
    setResult('circuits', [
      {
        id: 'c1',
        panelId: 'p1',
        name: 'Three phase',
        breakerRatingAmps: 32,
        maxContinuousKw: '17.6',
        phaseConnections: null,
      },
      {
        id: 'c2',
        panelId: 'p1',
        name: 'L1 only',
        breakerRatingAmps: 32,
        maxContinuousKw: '5.8',
        phaseConnections: 'L1',
      },
    ]);
    setResult('unmanagedLoads', []);
    const both = makeStation({
      id: 'sta_1',
      stationId: 'CS-001',
      circuitId: 'c1',
      supportedRateUnits: ['A', 'W'],
    });
    const single = makeStation({
      id: 'sta_2',
      stationId: 'CS-002',
      circuitId: 'c2',
      supportedRateUnits: ['A', 'W'],
    });
    const wOnly = makeStation({
      id: 'sta_3',
      stationId: 'CS-003',
      circuitId: 'c1',
      supportedRateUnits: ['W'],
    });

    await buildSiteHierarchy('site-1', [both, single, wOnly]);

    expect(both.rateUnit).toBe('A');
    // A single-phase circuit too: A bounds the phase current (unit rule 2026-11-24, second round).
    expect(single.rateUnit).toBe('A');
    expect(wOnly.rateUnit).toBe('W');
  });
});
