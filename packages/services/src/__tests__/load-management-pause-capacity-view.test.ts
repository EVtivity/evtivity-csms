// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// D10 (issue 76, regular stations): a station reserved only for its send state
// counts in the capacity view of a pause decision at what it will carry, not at
// its reservation (D10a, I5), and a new pause holds 15 minutes only when every
// station under its short node was in force (D10b, I4).

import { describe, it, expect } from 'vitest';
import type { EvseSessionInfo, HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import {
  capacityReservationsKw,
  computeHierarchicalAllocation,
  decidePauses,
  pauseScopeStations,
  pauseShortfalls,
  reservedForSendStateOnly,
  withoutPausedSessions,
  type PauseShortfalls,
} from '../load-management-rules.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');
// One 6 A floor on a 230 V phase.
const FLOOR_KW = 1.38;

const session = (id: string, startedAt: string): EvseSessionInfo => ({
  sessionId: id,
  transactionId: `tx-${id}`,
  evseDbId: `evs-${id}`,
  evseNumber: 1,
  unitId: null,
  kind: 'ac',
  ratingKw: 7.36,
  ratingA: 32,
  tariffId: null,
  tariffMaxCurrentA: null,
  tariffLoadPriority: 5,
  phases: null,
  startedAt: new Date(startedAt),
});

const station = (id: string, sessions: string[], extra: Partial<StationPowerInfo> = {}) =>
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

/** One circuit of `circuitKw` under a 100 kW panel. */
const roots = (circuitKw: number, stations: StationPowerInfo[]): HierarchyNode[] => [
  {
    ...nodeBase,
    type: 'panel',
    id: 'p1',
    name: 'p1',
    maxContinuousKw: 100,
    stations: [],
    children: [
      {
        ...nodeBase,
        type: 'circuit',
        id: 'c1',
        name: 'c1',
        maxContinuousKw: circuitKw,
        stations,
        children: [],
      },
    ],
  },
];

/** The two pause views as `allocateWith` builds them (site allocation). */
function views(
  circuitKw: number,
  stations: StationPowerInfo[],
  reservedKw: ReadonlyMap<string, number>,
  stopsUnanswered: ReadonlySet<string>,
  atZero: ReadonlySet<string>,
): PauseShortfalls {
  const tree = withoutPausedSessions(roots(circuitKw, stations), atZero);
  const treeStations = tree[0]?.children[0]?.stations ?? [];
  const allocations = computeHierarchicalAllocation(tree, 'equal_share', reservedKw);
  const capacityReservedKw = capacityReservationsKw(treeStations, reservedKw, stopsUnanswered);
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

describe('D10a: a station reserved only for send state in the capacity view', () => {
  it('counts at the higher of its floors and its draw, capped at its reservation', () => {
    const booted = station('b', ['b-1', 'b-2']);
    const drawing = station('d', ['d-1'], { currentDrawKw: 5 });
    const big = station('g', ['g-1'], { currentDrawKw: 50 });
    const out = capacityReservationsKw(
      [booted, drawing, big],
      new Map([
        ['b', 22],
        ['d', 22],
        ['g', 22],
      ]),
      new Set(),
    );
    expect(out.get('b')).toBeCloseTo(2 * FLOOR_KW);
    expect(out.get('d')).toBe(5);
    expect(out.get('g')).toBe(22);
  });

  it('keeps the reservation of an offline station, a foreign profile, a pending test profile and an unanswered stop', () => {
    const reserved = new Map([
      ['off', 22],
      ['foreign', 22],
      ['test', 22],
      ['stop', 22],
    ]);
    const stations = [
      station('off', ['off-1'], { isOnline: false }),
      station('foreign', ['f-1'], { foreignProfile: true }),
      station('test', ['t-1'], { limitCheck: { open: true, pendingTestProfiles: 2 } }),
      station('stop', ['s-1']),
    ];
    const out = capacityReservationsKw(stations, reserved, new Set(['stop']));
    for (const id of reserved.keys()) expect(out.get(id)).toBe(22);
    expect(reservedForSendStateOnly(station('stop', ['s-1']), true)).toBe(false);
    expect(reservedForSendStateOnly(station('ok', ['o-1']), false)).toBe(true);
  });

  it('pauses no neighbour of a booted station whose floors fit; they wait at 0 A for one reply round', async () => {
    // Circuit 9.2 kW (40 A at 230 V). The booted station is reserved at its 22 kW rating,
    // which leaves the neighbours nothing in the send view (I1); its two floors leave
    // them room in the capacity view.
    const stations = [station('a', ['a-1']), station('b', ['b-1', 'b-2']), station('c', ['c-1'])];
    const reserved = new Map([['b', 22]]);
    const decision = await decidePauses({
      strategy: 'equal_share',
      stations,
      limitCheckHeld: new Set(),
      pauses: [],
      nowMs: NOW,
      shortWith: async (atZero) =>
        Promise.resolve(views(9.2, stations, reserved, new Set(), atZero)),
      inForce: (id) => id !== 'b',
      rootOf: () => 'p1',
    });
    expect([...decision.paused]).toEqual([]);
    expect([...decision.records.values()].flat()).toEqual([]);
    // The neighbours wait at 0 A beside the full reservation in the send view (I1).
    expect([...decision.waiting]).toEqual(expect.arrayContaining(['a-1', 'c-1']));
  });

  it('still pauses beside a station whose stop was not answered: it counts at its reservation', async () => {
    const stations = [station('a', ['a-1']), station('b', ['b-1']), station('c', ['c-1'])];
    const reserved = new Map([['b', 8.5]]);
    const decision = await decidePauses({
      strategy: 'equal_share',
      stations,
      limitCheckHeld: new Set(),
      pauses: [],
      nowMs: NOW,
      shortWith: async (atZero) =>
        Promise.resolve(views(9.2, stations, reserved, new Set(['b']), atZero)),
      inForce: () => true,
      rootOf: () => 'p1',
    });
    expect(decision.paused.size).toBeGreaterThan(0);
  });
});

describe('D10b: a new pause holds only when every station under its short node was in force', () => {
  // Circuit 4.14 kW: three floors for six sessions, a real shortage.
  const stations = [
    station('a', ['a-1', 'a-2'], { loadPriority: 1 }),
    station('b', ['b-1', 'b-2']),
    station('c', ['c-1', 'c-2']),
  ];
  const decide = (inForce: (id: string) => boolean) =>
    decidePauses({
      strategy: 'equal_share',
      stations,
      limitCheckHeld: new Set(),
      pauses: [],
      nowMs: NOW,
      shortWith: async (atZero) =>
        Promise.resolve(views(4.14, stations, new Map(), new Set(), atZero)),
      inForce,
      rootOf: () => 'p1',
    });

  it('holds every new pause 15 minutes when every station on the circuit is in force', async () => {
    const decision = await decide(() => true);
    const records = [...decision.records.values()].flat();
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((r) => r.held === true)).toBe(true);
  });

  it('holds none when another station on the circuit is not in force', async () => {
    // The pauses fall on station a (lowest priority); station c is not in force.
    const decision = await decide((id) => id !== 'c');
    const records = [...decision.records.values()].flat();
    expect(records.length).toBeGreaterThan(0);
    expect(records.every((r) => r.held === false)).toBe(true);
  });

  it('scopes a pause to the node of each shortfall it was picked for, plus its own station', () => {
    const pick = { station: stations[0]!, session: stations[0]!.sessions![0]! };
    const rootOf = (): string => 'p1';
    const circuit = { id: 'c1', stationIds: ['b', 'c'] };
    expect(
      pauseScopeStations(
        stations,
        [{ stationDbId: 'b', unitId: null, shortKw: 1, node: circuit }],
        pick,
        rootOf,
      ),
    ).toEqual(['a', 'b', 'c']);
    expect(
      pauseScopeStations(
        stations,
        [
          {
            stationDbId: 'a',
            unitId: null,
            ownSessions: true,
            shortKw: 1,
            node: { id: 'a', stationIds: ['a'] },
          },
        ],
        pick,
        rootOf,
      ),
    ).toEqual(['a']);
  });
});
