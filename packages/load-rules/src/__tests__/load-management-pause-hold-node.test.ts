// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Review M1 (issue 76, before beta.21): a new pause holds 15 minutes only when
// every station under the node that binds its shortfall was in force, whatever
// that node is: a circuit, a panel, a transformer, or the station's own unit
// boxes. A station that boots on another circuit under the same panel must not
// make a pause on this circuit hold.

import { describe, it, expect } from 'vitest';
import type { EvseSessionInfo, HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import {
  capacityReservationsKw,
  computeHierarchicalAllocation,
  decidePauses,
  pauseScopeStations,
  pauseShortfalls,
  withoutPausedSessions,
  type PauseShortfalls,
} from '../load-management-rules.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');

const session = (id: string, startedAt: string, unitId: string | null = null): EvseSessionInfo => ({
  sessionId: id,
  transactionId: `tx-${id}`,
  evseDbId: `evs-${id}`,
  evseNumber: 1,
  unitId,
  kind: 'ac',
  ratingKw: 7.36,
  ratingA: 32,
  tariffId: null,
  tariffMaxCurrentA: null,
  tariffLoadPriority: 5,
  phases: null,
  startedAt: new Date(startedAt),
});

const station = (
  id: string,
  circuitId: string,
  sessions: string[],
  extra: Partial<StationPowerInfo> = {},
): StationPowerInfo =>
  ({
    id,
    stationId: id.toUpperCase(),
    circuitId,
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
    sessions: sessions.map((s, i) => session(s, `2026-12-09T0${String(i + 8)}:00:00Z`)),
    ...extra,
  }) as StationPowerInfo;

const nodeBase = {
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
};

const node = (
  type: HierarchyNode['type'],
  id: string,
  maxContinuousKw: number,
  children: HierarchyNode[],
  stations: StationPowerInfo[] = [],
): HierarchyNode => ({ ...nodeBase, type, id, name: id, maxContinuousKw, stations, children });

function stationsOf(nodes: readonly HierarchyNode[]): StationPowerInfo[] {
  return nodes.flatMap((n) => [...n.stations, ...stationsOf(n.children)]);
}

/** The two pause views as the site allocation builds them, on any tree. */
function views(
  build: () => HierarchyNode[],
  reservedKw: ReadonlyMap<string, number>,
  atZero: ReadonlySet<string>,
): PauseShortfalls {
  const tree = withoutPausedSessions(build(), atZero);
  const treeStations = stationsOf(tree);
  const allocations = computeHierarchicalAllocation(tree, 'equal_share', reservedKw);
  const capacityReservedKw = capacityReservationsKw(treeStations, reservedKw, new Set());
  const capacity = computeHierarchicalAllocation(tree, 'equal_share', capacityReservedKw);
  return pauseShortfalls({
    tree,
    stations: treeStations,
    allocations,
    capacity: { allocations: capacity, reservedKw: capacityReservedKw },
    allowances: [],
    reservedKw,
    strategy: 'equal_share',
    boxedKw: (a) => a.allocatedKw,
    floorsFitBoxes: () => true,
    boxesShort: () => new Map<string, number>(),
    committedKw: new Map(),
    retryBoundKw: new Map(),
  });
}

// Circuit A carries stations a (lowest priority, two cars) and c (two cars);
// station b on circuit B has just booted while its two cars draw 3 kW, so it
// is reserved and counts at its draw in the capacity view (D10a).
const a = station('a', 'cA', ['a-1', 'a-2'], { loadPriority: 1 });
const c = station('c', 'cA', ['c-1', 'c-2']);
const b = station('b', 'cB', ['b-1', 'b-2'], { currentDrawKw: 3 });
const booted = new Map([['b', 22]]);

async function decide(build: () => HierarchyNode[], inForce: (id: string) => boolean) {
  const tree = build();
  const all = stationsOf(tree);
  const rootOf = new Map(tree.flatMap((root) => stationsOf([root]).map((s) => [s.id, root.id])));
  return decidePauses({
    strategy: 'equal_share',
    stations: all,
    limitCheckHeld: new Set(),
    pauses: [],
    nowMs: NOW,
    shortWith: async (atZero) => Promise.resolve(views(build, booted, atZero)),
    inForce,
    rootOf: (id) => rootOf.get(id) ?? id,
  });
}

const notB = (id: string): boolean => id !== 'b';

describe('M1: the pause hold covers every station under the node that binds the shortfall', () => {
  it('holds no pause when a station on another circuit under the short panel is not in force', async () => {
    // Panel 6 kW: b's 3 kW draw leaves 3 kW for the four 1.38 kW floors of circuit A.
    const build = (): HierarchyNode[] => [
      node('panel', 'p1', 6, [
        node('circuit', 'cA', 40, [], [a, c]),
        node('circuit', 'cB', 40, [], [b]),
      ]),
    ];
    const decision = await decide(build, notB);
    const records = [...decision.records.values()].flat();
    expect(records.map((r) => r.sessionId).sort()).toEqual(['a-1', 'a-2']);
    expect(records.every((r) => r.held === false)).toBe(true);
  });

  it('holds the same pauses 15 minutes once every station under the panel is in force', async () => {
    const build = (): HierarchyNode[] => [
      node('panel', 'p1', 6, [
        node('circuit', 'cA', 40, [], [a, c]),
        node('circuit', 'cB', 40, [], [b]),
      ]),
    ];
    const decision = await decide(build, () => true);
    const records = [...decision.records.values()].flat();
    expect(records.length).toBe(2);
    expect(records.every((r) => r.held === true)).toBe(true);
  });

  it('holds no pause when a station under another panel of the short transformer is not in force', async () => {
    const build = (): HierarchyNode[] => [
      node('transformer', 't1', 6, [
        node('panel', 'pA', 100, [node('circuit', 'cA', 40, [], [a, c])]),
        node('panel', 'pB', 100, [node('circuit', 'cB', 40, [], [b])]),
      ]),
    ];
    const decision = await decide(build, notB);
    const records = [...decision.records.values()].flat();
    expect(records.map((r) => r.sessionId).sort()).toEqual(['a-1', 'a-2']);
    expect(records.every((r) => r.held === false)).toBe(true);
  });

  it('holds a pause on a short circuit while a station on another circuit is not in force', async () => {
    // Circuit A 4.14 kW: three floors for four cars, a real shortage of circuit A alone.
    const build = (): HierarchyNode[] => [
      node('panel', 'p1', 100, [
        node('circuit', 'cA', 4.14, [], [a, c]),
        node('circuit', 'cB', 40, [], [b]),
      ]),
    ];
    const decision = await decide(build, notB);
    const records = [...decision.records.values()].flat();
    expect(records.map((r) => r.sessionId)).toEqual(['a-2']);
    expect(records.every((r) => r.held === true)).toBe(true);
  });

  it('names each shortfall with its binding node', () => {
    const build = (): HierarchyNode[] => [
      node('panel', 'p1', 6, [
        node('circuit', 'cA', 40, [], [a, c]),
        node('circuit', 'cB', 40, [], [b]),
      ]),
    ];
    const short = views(build, booted, new Set()).capacity;
    expect(short.length).toBeGreaterThan(0);
    for (const s of short) {
      expect(s.node?.id).toBe('p1');
      expect([...(s.node?.stationIds ?? [])].sort()).toEqual(['a', 'b', 'c']);
    }
  });

  it('names a unit box shortfall with its own station only', () => {
    const tree = [
      node('panel', 'p1', 100, [
        node('circuit', 'cA', 40, [], [a, c]),
        node('circuit', 'cB', 40, [], [b]),
      ]),
    ];
    const none = new Map<string, number>();
    const short = pauseShortfalls({
      tree,
      stations: stationsOf(tree),
      allocations: computeHierarchicalAllocation(tree, 'equal_share', none),
      allowances: [],
      reservedKw: none,
      strategy: 'equal_share',
      boxedKw: (x) => x.allocatedKw,
      floorsFitBoxes: () => true,
      boxesShort: (s) => new Map<string, number>(s.id === 'c' ? [['u1', 4]] : []),
      committedKw: none,
      retryBoundKw: none,
    }).capacity;
    expect(short).toEqual([
      { stationDbId: 'c', unitId: 'u1', shortKw: 4, node: { id: 'c', stationIds: ['c'] } },
    ]);
  });

  it('keeps a unit box shortfall to its own station', () => {
    const boxed = station('m', 'cA', ['m-1', 'm-2']);
    const stations = [boxed, c, b];
    const pick = { station: boxed, session: boxed.sessions![0]! };
    expect(
      pauseScopeStations(
        stations,
        [{ stationDbId: 'm', unitId: 'u1', shortKw: 4, node: { id: 'm', stationIds: ['m'] } }],
        { ...pick, session: { ...pick.session, unitId: 'u1' } },
        () => 'p1',
      ),
    ).toEqual(['m']);
  });

  it('counts every station under the root for a shortfall that names no node', () => {
    const stations = [a, c, b, station('z', 'cZ', ['z-1'])];
    const pick = { station: a, session: a.sessions![0]! };
    const rootOf = (id: string): string => (id === 'z' ? 'p2' : 'p1');
    expect(
      pauseScopeStations(stations, [{ stationDbId: 'c', unitId: null, shortKw: 1 }], pick, rootOf),
    ).toEqual(['a', 'c', 'b']);
  });
});
