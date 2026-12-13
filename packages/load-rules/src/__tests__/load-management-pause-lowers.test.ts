// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// D12 (issue 76, regular stations): a pause is kept only when it lowers the
// shortfall it was picked for (I2, D12a), and a session the depot plan holds at
// 0 kW is waiting, not short (D12b).

import { describe, it, expect } from 'vitest';
import type {
  EvseSessionInfo,
  HierarchyNode,
  StationEvseInfo,
  StationPowerInfo,
} from '../load-management-model.js';
import {
  computeHierarchicalAllocation,
  decidePauses,
  pauseLowersShortfall,
  pauseShortfalls,
  planZeroSessionIds,
  shortConnectorBoxes,
  shortConnectorBoxesA,
  shortfalls,
  withoutPausedSessions,
  withoutPlanZeroSessions,
  type PauseShortfalls,
  type Shortfall,
} from '../load-management-rules.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const FLOOR_KW = 1.38;

const session = (
  id: string,
  startedAt: string,
  extra: Partial<EvseSessionInfo> = {},
): EvseSessionInfo => ({
  sessionId: id,
  transactionId: `tx-${id}`,
  evseDbId: `evs-${id}`,
  evseNumber: 1,
  unitId: null,
  kind: 'ac' as const,
  ratingKw: 7.36,
  ratingA: 32,
  tariffId: null,
  tariffMaxCurrentA: null,
  tariffLoadPriority: 5,
  phases: null,
  startedAt: new Date(startedAt),
  ...extra,
});

const station = (id: string, sessions: EvseSessionInfo[], extra: Partial<StationPowerInfo> = {}) =>
  ({
    id,
    stationId: id.toUpperCase(),
    circuitId: 'c1',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 22,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: sessions.length > 0,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    circuitVoltageV: 230,
    circuitPhases: 1,
    sessions,
    ...extra,
  }) as StationPowerInfo;

const short = (stationDbId: string, shortKw: number, unitId: string | null = null): Shortfall => ({
  stationDbId,
  unitId,
  shortKw,
});
const capacityOnly = (capacity: Shortfall[]): PauseShortfalls => ({ capacity, send: [] });

describe('D12a: a pause is kept only when it lowers the shortfall it was picked for (I2)', () => {
  // x pauses first (lowest priority), but only y's pause lowers the shortfall.
  const x = station('x', [session('x-1', '2026-12-09T10:00:00Z')], { loadPriority: 1 });
  const y = station('y', [session('y-1', '2026-12-09T09:00:00Z')]);
  const decide = (shortWith: (atZero: ReadonlySet<string>) => Promise<PauseShortfalls>) =>
    decidePauses({
      strategy: 'equal_share',
      stations: [x, y],
      limitCheckHeld: new Set(),
      pauses: [],
      nowMs: NOW,
      shortWith,
      inForce: () => true,
      rootOf: () => 'p1',
    });

  it('passes over a session whose pause lowers nothing and pauses the next that does', async () => {
    const decision = await decide(async (atZero) =>
      Promise.resolve(capacityOnly(atZero.has('y-1') ? [] : [short('y', FLOOR_KW)])),
    );
    expect([...decision.paused]).toEqual(['y-1']);
  });

  it('pauses nothing for a shortfall no pause lowers', async () => {
    const decision = await decide(async () =>
      Promise.resolve(capacityOnly([short('y', FLOOR_KW)])),
    );
    expect([...decision.paused]).toEqual([]);
    expect([...decision.records.values()].flat()).toEqual([]);
  });

  it('pauses on a real shortage, each pause lowering it, until the floors fit', async () => {
    // Equal Share on a circuit of 2.76 kW: two floors for three sessions.
    const stations = [
      station('a', [session('a-1', '2026-12-09T08:00:00Z')]),
      station('b', [session('b-1', '2026-12-09T09:00:00Z')]),
      station('c', [session('c-1', '2026-12-09T10:00:00Z')]),
    ];
    const base = {
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      phases: 1,
      breakerRatingAmps: 12,
      voltageV: 230,
      oversubscriptionRatio: 1,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      safetyMarginKw: 0,
    };
    const roots: HierarchyNode[] = [
      {
        ...base,
        type: 'panel',
        id: 'p1',
        name: 'p1',
        maxContinuousKw: 100,
        stations: [],
        children: [
          {
            ...base,
            type: 'circuit',
            id: 'c1',
            name: 'c1',
            maxContinuousKw: 2.76,
            stations,
            children: [],
          },
        ],
      },
    ];
    const decision = await decidePauses({
      strategy: 'equal_share',
      stations,
      limitCheckHeld: new Set(),
      pauses: [],
      nowMs: NOW,
      shortWith: async (atZero) => {
        const tree = withoutPausedSessions(roots, atZero);
        const treeStations = tree[0]?.children[0]?.stations ?? [];
        const allocations = computeHierarchicalAllocation(tree, 'equal_share');
        return Promise.resolve(
          pauseShortfalls({
            tree,
            stations: treeStations,
            allocations,
            allowances: [],
            reservedKw: new Map(),
            strategy: 'equal_share',
            boxedKw: (a) => a.allocatedKw,
            floorsFitBoxes: () => true,
            boxesShort: () => new Map<string, number>(),
            committedKw: new Map(),
            retryBoundKw: new Map(),
          }),
        );
      },
      inForce: () => true,
      rootOf: () => 'c1',
    });
    // The session that started last pauses.
    expect([...decision.paused]).toEqual(['c-1']);
  });

  it('compares each kind of shortfall in its own unit: a box pause lowers only an over phase', () => {
    const boxed = station('m', [
      session('m-1', '2026-12-09T08:00:00Z', { unitId: 'u1' }),
      session('m-2', '2026-12-09T09:00:00Z', { unitId: 'u1', evseNumber: 2 }),
    ]);
    const pick = { station: boxed, session: boxed.sessions![1]! };
    const before = [short('m', 4, 'u1')];
    expect(pauseLowersShortfall([boxed], before, [], pick)).toBe(true);
    expect(pauseLowersShortfall([boxed], before, [short('m', 2, 'u1')], pick)).toBe(true);
    expect(pauseLowersShortfall([boxed], before, [short('m', 4, 'u1')], pick)).toBe(false);
    // A shortfall of another box or circuit is not what this session was picked for.
    const other = station('o', [session('o-1', '2026-12-09T08:00:00Z')], { circuitId: 'c2' });
    expect(pauseLowersShortfall([boxed, other], [short('o', 3)], [], pick)).toBe(false);
  });

  it('sizes a station below its floors by the floors it lacks', () => {
    const s = station('s', [
      session('s-1', '2026-12-09T08:00:00Z'),
      session('s-2', '2026-12-09T09:00:00Z'),
    ]);
    const found = shortfalls({
      tree: [],
      stations: [s],
      allocations: [{ stationId: 'S', stationDbId: 's', allocatedKw: 2, currentDrawKw: 0 }],
      allowances: [],
      reservedKw: new Map(),
      strategy: 'equal_share',
      boxedKw: (a) => a.allocatedKw,
      floorsFitBoxes: () => true,
      shortBoxes: () => new Map<string, number>(),
      roomAtReservation: false,
    });
    expect(found).toHaveLength(1);
    expect(found[0]?.shortKw).toBeCloseTo(2 * FLOOR_KW - 2);
  });
});

describe('D12a: the size of a unit box shortfall', () => {
  // A 10 A box (8 A continuous at 80 %) with two three-phase cars at 6 A each.
  const evses: StationEvseInfo[] = [1, 2].map((n) => ({
    evseNumber: n,
    unitId: 'u1',
    kind: 'ac',
    typedKind: 'ac' as const,
    ratingA: 32,
    ratingKw: 22,
  }));
  const boxStation = (sessions: number[]): StationPowerInfo =>
    station(
      'box',
      sessions.map((n) =>
        session(`box-${String(n)}`, '2026-12-09T08:00:00Z', {
          evseNumber: n,
          unitId: 'u1',
          phases: 'L1L2L3',
          ratingKw: 22,
        }),
      ),
      {
        circuitPhases: 3,
        maxPowerKw: 44,
        rateUnit: 'W',
        supportedRateUnits: [],
        profileId: 1_000_000_000,
        limitMethod: 'evse_defaults_l0',
        stationEvses: evses,
        unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 10, phases: 3, maxPowerKw: null }],
      },
    );
  const rate = { rateUnit: 'A' as const, voltageV: 230, phases: 3, profileId: 1_000_000_000 };

  it('is the amperes above the box budget, summed over the phases that are over', () => {
    const both = shortConnectorBoxesA(boxStation([1, 2]), rate);
    // 12 A on each of three phases against 8 A: 4 A over on each.
    expect(both.get('u1')).toBeCloseTo(12);
    expect([...both.keys()]).toEqual(shortConnectorBoxes(boxStation([1, 2]), rate));
    expect(shortConnectorBoxesA(boxStation([1]), rate).size).toBe(0);
  });
});

describe('D12b: a session the plan holds at 0 kW is waiting, not short', () => {
  it('leaves the plan zero session out of the floors, so its station is not short', () => {
    const planned = station('p', [
      session('p-1', '2026-12-09T08:00:00Z'),
      session('p-2', '2026-12-09T09:00:00Z'),
    ]);
    const tree: HierarchyNode[] = [
      {
        type: 'circuit',
        id: 'c1',
        name: 'c1',
        maxContinuousKw: 10,
        unmanagedLoadKw: 0,
        currentDrawKw: 0,
        phases: 1,
        breakerRatingAmps: 40,
        voltageV: 230,
        oversubscriptionRatio: 1,
        phaseConnections: null,
        phaseLoad: null,
        perPhaseCapacityKw: null,
        safetyMarginKw: 0,
        stations: [planned],
        children: [],
      },
    ];
    // The plan gives p-1 1.5 kW and holds p-2 at 0 kW this slot.
    const planKw = new Map([
      ['p-1', 1.5],
      ['p-2', 0],
    ]);
    const view = (nodes: HierarchyNode[]) =>
      shortfalls({
        tree: nodes,
        stations: nodes[0]?.stations ?? [],
        allocations: [{ stationId: 'P', stationDbId: 'p', allocatedKw: 1.5, currentDrawKw: 0 }],
        allowances: [],
        reservedKw: new Map(),
        strategy: 'departure_aware',
        boxedKw: (a) => a.allocatedKw,
        floorsFitBoxes: () => true,
        shortBoxes: () => new Map<string, number>(),
        roomAtReservation: false,
      });
    expect(view(tree)).toHaveLength(1);
    const without = withoutPlanZeroSessions(tree, planKw);
    expect(without[0]?.stations[0]?.sessions?.map((s) => s.sessionId)).toEqual(['p-1']);
    expect(view(without)).toEqual([]);
    // The cycle sends that session 0 A with the paused and waiting ones (no pause record).
    expect([...planZeroSessionIds(planKw)]).toEqual(['p-2']);
    // Without a plan the tree is unchanged.
    expect(withoutPlanZeroSessions(tree, new Map())[0]?.stations[0]?.sessions).toHaveLength(2);
  });
});
