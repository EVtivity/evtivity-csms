// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computeHierarchicalAllocation, stationMinKw } from '../load-management-allocation.js';
import {
  latestEvsePhaseCurrentA,
  latestEvsePhaseCurrentAtMs,
  alignSessionPhases,
  reportedEvseRotations,
} from '../load-management-site-status.js';
import { allocateSite } from '../load-management-site-allocation.js';
import { type StationRate } from '../load-management-profiles.js';
import { type AppliedAllocation } from '../load-limit-records.js';
import {
  idleAllowances,
  fitIdleAllowances,
  startAllowances,
  smallestUnitBudgetKw,
} from '../load-management-allowances.js';
import {
  type EvseSessionInfo,
  type HierarchyNode,
  type StationPowerInfo,
  type AllocationResult,
} from '../load-management-model.js';
import { computeEvseLimits, measuredDemandCapKw, stationProfileWatts } from '../evse-limits.js';
import { limitReservations } from '../load-limit-reservations.js';
import {
  acceptedLimit,
  makeSession,
  makeStation,
  resetLoadManagementService,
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

describe('load management review (v0.1.53)', () => {
  function circuit(overrides: Partial<HierarchyNode>): HierarchyNode {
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
      phases: 3,
      breakerRatingAmps: 100,
      voltageV: 230,
      oversubscriptionRatio: 1.0,
      phaseConnections: null,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      ...overrides,
    };
  }
  const acSession = (n: number, phases: string | null): EvseSessionInfo =>
    makeSession({
      sessionId: `ses_${String(n)}`,
      transactionId: `tx-${String(n)}`,
      evseDbId: `evs_${String(n)}`,
      evseNumber: n,
      kind: 'ac',
      ratingKw: 7.4,
      ratingA: 32,
      phases,
    });

  it('counts a station split per phase at its busiest share on every phase (H0)', () => {
    // A split station with cars on L1 and L2 is sent one limit for every phase
    // (three times its busiest share), so a third car that plugs in on L3
    // before the next cycle can draw that share of L3 too. The other station
    // is on an L3 circuit; together they must fit L3.
    const split = makeStation({
      id: 's1',
      stationId: 'CS-001',
      maxPowerKw: 100,
      balancingMode: 'evse',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions: [acSession(1, 'L1'), acSession(2, 'L2')],
    });
    const other = makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 30 });
    const panel = circuit({
      type: 'panel',
      id: 'p1',
      maxContinuousKw: 1000,
      perPhaseCapacityKw: 30,
      phaseLoad: { L1: 0, L2: 0, L3: 0 },
      children: [
        circuit({ id: 'c3', phaseConnections: 'L1L2L3', stations: [split] }),
        circuit({ id: 'cL3', phases: 1, phaseConnections: 'L3', stations: [other] }),
      ],
    });
    const result = computeHierarchicalAllocation([panel], 'equal_share');
    const a1 = result.find((a) => a.stationDbId === 's1')?.allocatedKw ?? 0;
    const a2 = result.find((a) => a.stationDbId === 's2')?.allocatedKw ?? 0;
    const perPhaseKw = stationProfileWatts(a1, { L1: 0.5, L2: 0.5, L3: 0 }) / 1000 / 3;
    expect(perPhaseKw + a2).toBeLessThanOrEqual(30 + 1e-6);
    expect(a1).toBeGreaterThan(0);
    expect(a2).toBeGreaterThan(0);
  });

  it('gives idle stations their start allowance and keeps an offline one at its held limit (H0)', () => {
    const idle = makeStation({
      id: 's1',
      stationId: 'CS-001',
      hasActiveSession: false,
      maxPowerKw: 22,
      circuitPhases: 3,
      circuitVoltageV: 230,
    });
    const idleMin = {
      ...idle,
      id: 's2',
      stationId: 'CS-002',
      minPowerKw: 2,
      hasDcEvse: true,
      hasAcEvse: false,
    };
    const offline = { ...idle, id: 's3', stationId: 'CS-003', isOnline: false };
    const offlineNew = { ...idle, id: 's4', stationId: 'CS-004', isOnline: false };
    const charging = { ...idle, id: 's5', stationId: 'CS-005', hasActiveSession: true };
    const reserved = { ...idle, id: 's6', stationId: 'CS-006' };
    const rates = new Map(
      ['s1', 's2', 's3', 's4', 's5', 's6'].map((id) => [
        id,
        { rateUnit: 'A' as const, voltageV: 230, phases: 3, profileId: 1 },
      ]),
    );
    const online = idleAllowances(
      [idle, idleMin, offline, offlineNew, charging, reserved],
      new Map([['s6', 9]]),
      rates,
    );
    expect(online.map((a) => [a.stationDbId, a.allocatedKw, a.limitedBy])).toEqual([
      ['s1', (6 * 230 * 3) / 1000, 'idle_allowance'],
      ['s2', 2, 'idle_allowance'],
    ]);
    // A mixed station holds the higher of its DC minimum and the 6 A allowance (review L4):
    // an AC car may start on it, and a minimum below 6 A would start that car below its floor.
    const mixed = (minPowerKw: number) => ({ ...idleMin, minPowerKw, hasAcEvse: true });
    const mixedAllowances = idleAllowances(
      [mixed(2), { ...mixed(10), id: 's7' }],
      new Map(),
      new Map([
        ['s2', { rateUnit: 'A' as const, voltageV: 230, phases: 3, profileId: 1 }],
        ['s7', { rateUnit: 'A' as const, voltageV: 230, phases: 3, profileId: 1 }],
      ]),
    );
    expect(mixedAllowances.map((a) => [a.stationDbId, a.allocatedKw])).toEqual([
      ['s2', (6 * 230 * 3) / 1000],
      ['s7', 10],
    ]);
    // Offline stations are reserved at what they may draw: the limit they
    // accepted, else (nothing known) their maximum.
    const held = limitReservations(
      [offline, offlineNew],
      [
        { stationId: 'CS-003', stationDbId: 's3', allocatedKw: 11, limit: acceptedLimit(11) },
      ] as never,
      { nowMs: Date.now() },
    );
    expect([...held]).toEqual([
      ['s3', 11],
      ['s4', 22],
    ]);
  });

  it('counts an idle station allowance as fixed load of its circuit (H0)', () => {
    const idle = makeStation({ id: 's1', stationId: 'CS-001', hasActiveSession: false });
    const busy = makeStation({ id: 's2', stationId: 'CS-002', maxPowerKw: 100 });
    const node = circuit({ maxContinuousKw: 30, phases: 1, stations: [idle, busy] });
    const panel = circuit({
      type: 'panel',
      id: 'p1',
      phases: 1,
      maxContinuousKw: 1000,
      children: [node],
    });
    const [only] = computeHierarchicalAllocation([panel], 'equal_share', new Map([['s1', 4.14]]));
    expect(only?.stationDbId).toBe('s2');
    expect(only?.allocatedKw).toBeCloseTo(30 - 4.14, 6);
  });

  it('maps session phases through the EVSE rotation, unknown ones on every phase (H3)', () => {
    const sessions = [acSession(1, 'L1'), acSession(2, 'L1')];
    // EVSE 2 has its L1 on the circuit L3.
    const rotated = alignSessionPhases(sessions, (s) => (s.evseNumber === 2 ? 'TRS' : 'RST'));
    expect(rotated.map((s) => s.phases)).toEqual(['L1', 'L3']);
    const unknown = alignSessionPhases(sessions, (s) => (s.evseNumber === 2 ? null : 'RST'));
    expect(unknown.map((s) => s.phases)).toEqual(['L1', null]);
    // One session shares no phase with another: its phases stay.
    expect(alignSessionPhases([acSession(1, 'L2')], () => null).map((s) => s.phases)).toEqual([
      'L2',
    ]);
    expect(
      reportedEvseRotations({
        component: 'OCPP',
        evseId: null,
        variable: 'ConnectorPhaseRotation',
        value: '0.RST, 1.RTS, 2.Unknown',
      }),
    ).toEqual([[1, 'RTS']]);
    expect(
      reportedEvseRotations({
        component: 'EVSE',
        evseId: 2,
        variable: 'PhaseRotation',
        value: 'srt',
      }),
    ).toEqual([[2, 'SRT']]);
    expect(
      reportedEvseRotations({
        component: 'ChargingStation',
        evseId: null,
        variable: 'PhaseRotation',
        value: 'RST',
      }),
    ).toEqual([]);
  });

  it('caps a settled session demand at its measured draw and gives the rest away (M3)', () => {
    const now = Date.parse('2026-06-04T11:00:00Z');
    const startedAt = new Date(now - 5 * 60_000);
    const slow = { ...acSession(1, 'L1L2L3'), startedAt, drawKw: 4, heldLimitKw: 11 };
    const fast = { ...acSession(2, 'L1L2L3'), startedAt, drawKw: 10.9, heldLimitKw: 11 };
    expect(measuredDemandCapKw(slow, now)).toBeCloseTo(5, 6);
    expect(measuredDemandCapKw(fast, now)).toBeNull();
    expect(measuredDemandCapKw({ ...slow, startedAt: new Date(now - 30_000) }, now)).toBeNull();
    // Held at its cap and still below it: the cap stays; at the cap it goes.
    expect(measuredDemandCapKw({ ...slow, heldLimitKw: 5 }, now)).toBeCloseTo(5, 6);
    expect(measuredDemandCapKw({ ...slow, heldLimitKw: 5, drawKw: 4.9 }, now)).toBeNull();
    const station = makeStation({
      id: 's1',
      stationId: 'CS-001',
      balancingMode: 'evse',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions: [slow, { ...fast, ratingA: 63, ratingKw: 43 }],
    });
    const limits = computeEvseLimits(
      station,
      22,
      { rateUnit: 'A', voltageV: 230, phases: 3, profileId: 1 },
      'equal_share',
      null,
      now,
    );
    const slowLimit = limits.find((l) => l.sessionId === 'ses_1');
    const fastLimit = limits.find((l) => l.sessionId === 'ses_2');
    expect(slowLimit?.reason).toBe('measured_draw');
    expect(slowLimit?.limitKw ?? 99).toBeLessThanOrEqual(5.01);
    expect((fastLimit?.limitKw ?? 0) + (slowLimit?.limitKw ?? 0)).toBeGreaterThan(20);
  });
});

describe('second load management review (v0.1.53)', () => {
  const rateOf = { rateUnit: 'A' as const, voltageV: 230, phases: 3, profileId: 1 };
  // 32 A three-phase 230 V at 80 percent: 17.664 kW. A start allowance is
  // 6 A on three phases, 4.14 kW.
  const CIRCUIT_KW = (32 * 230 * 3 * 0.8) / 1000;
  const ALLOWANCE_KW = (6 * 230 * 3) / 1000;
  function site(stations: StationPowerInfo[]): HierarchyNode[] {
    const base = {
      safetyMarginKw: 0,
      unmanagedLoadKw: 0,
      currentDrawKw: 0,
      phases: 3,
      voltageV: 230,
      oversubscriptionRatio: 1,
      phaseLoad: null,
    };
    const circuit: HierarchyNode = {
      ...base,
      type: 'circuit',
      id: 'c1',
      name: 'Feeder',
      maxContinuousKw: CIRCUIT_KW,
      breakerRatingAmps: 32,
      phaseConnections: null,
      perPhaseCapacityKw: null,
      stations,
      children: [],
    };
    return [
      {
        ...base,
        type: 'panel',
        id: 'p1',
        name: 'Main',
        maxContinuousKw: 500,
        breakerRatingAmps: 800,
        phaseConnections: null,
        perPhaseCapacityKw: null,
        stations: [],
        children: [circuit],
      },
    ];
  }
  const idleStation = (n: number): StationPowerInfo =>
    makeStation({
      id: `idle${String(n)}`,
      stationId: `CS-IDLE-${String(n)}`,
      hasActiveSession: false,
      maxPowerKw: 22,
      loadPriority: n,
      rateUnit: 'A',
      circuitPhases: 3,
      circuitVoltageV: 230,
    });

  it('fits the start allowances after the active session on its circuit (review H1)', () => {
    const idle = Array.from({ length: 8 }, (_, i) => idleStation(i + 1));
    const active = makeStation({
      id: 'busy',
      stationId: 'CS-BUSY',
      maxPowerKw: 22,
      loadPriority: 1,
      rateUnit: 'A',
      circuitPhases: 3,
      circuitVoltageV: 230,
    });
    const managed = [...idle, active];
    const hierarchy = site(managed);
    const rates = new Map(managed.map((s) => [s.id, rateOf]));
    const reserved = new Map<string, number>();
    const allowances = startAllowances(hierarchy, 'equal_share', managed, reserved, rates);
    const fixed = new Map(reserved);
    for (const a of allowances) fixed.set(a.stationDbId, a.allocatedKw);
    const sessions = computeHierarchicalAllocation(hierarchy, 'equal_share', fixed);
    const busy = sessions.find((a) => a.stationDbId === 'busy')?.allocatedKw ?? 0;
    const total = [...allowances, ...sessions].reduce((sum, a) => sum + a.allocatedKw, 0);
    expect(total).toBeLessThanOrEqual(CIRCUIT_KW + 1e-6);
    // The active session keeps at least what an allowance holds.
    expect(busy).toBeGreaterThanOrEqual(ALLOWANCE_KW - 1e-6);
    // Whole allowances only, the highest priority idle stations first.
    const given = allowances.filter((a) => a.allocatedKw > 0);
    expect(given.map((a) => a.stationDbId).sort()).toEqual(['idle6', 'idle7', 'idle8']);
    for (const a of given) expect(a.allocatedKw).toBeCloseTo(ALLOWANCE_KW, 6);
    expect(allowances.every((a) => a.limitedBy === 'idle_allowance')).toBe(true);
  });

  it('leaves room for the whole minimum of a charging station, its 6 A floor included', () => {
    // Room for the 0.3 kW station minimum alone is not room for its 6 A session floor.
    const idle = Array.from({ length: 4 }, (_, i) => idleStation(i + 1));
    const busy = makeStation({
      id: 'busy',
      stationId: 'CS-BUSY',
      maxPowerKw: 22,
      minPowerKw: 0.3,
      loadPriority: 9,
      rateUnit: 'W',
      circuitPhases: 3,
      circuitVoltageV: 230,
      sessions: [makeSession({ phases: 'L1' })],
    });
    const managed = [...idle, busy];
    const hierarchy = site(managed);
    const rates = new Map<string, StationRate>([
      ...idle.map((s) => [s.id, rateOf] as const),
      [busy.id, { ...rateOf, rateUnit: 'W' as const }],
    ]);
    const floor = stationMinKw(busy);
    expect(floor).toBeGreaterThan(1);
    const allowances = startAllowances(hierarchy, 'equal_share', managed, new Map(), rates);
    const fixed = new Map<string, number>();
    for (const a of allowances) fixed.set(a.stationDbId, a.allocatedKw);
    const sessions = computeHierarchicalAllocation(hierarchy, 'equal_share', fixed);
    const busyKw = sessions.find((a) => a.stationDbId === 'busy')?.allocatedKw ?? 0;
    expect(busyKw).toBeGreaterThanOrEqual(floor - 1e-6);
    expect(allowances.some((a) => a.allocatedKw > 0)).toBe(true);
  });

  it('gives every idle station its allowance when the circuit holds them', () => {
    const idle = [idleStation(1), idleStation(2)];
    const fitted = fitIdleAllowances(
      site(idle),
      'equal_share',
      idle,
      new Map(),
      idleAllowances(idle, new Map(), new Map(idle.map((s) => [s.id, rateOf]))),
      new Map(idle.map((s) => [s.id, rateOf])),
    );
    expect(fitted.map((a) => a.allocatedKw)).toEqual([ALLOWANCE_KW, ALLOWANCE_KW]);
  });

  it('fits each idle allowance inside the smallest unit box of its station (third review 3)', () => {
    // A 7.4 kW minimum on a station whose smallest box is a 10 A single-phase fuse.
    const boxes = [
      { unitId: 'u1', kind: 'ac' as const, maxCurrentA: 32, phases: 3, maxPowerKw: null },
      { unitId: 'u2', kind: 'ac' as const, maxCurrentA: 10, phases: 1, maxPowerKw: null },
    ];
    const withBoxes = (n: number, rateUnit: 'A' | 'W'): StationPowerInfo => ({
      ...idleStation(n),
      minPowerKw: 7.4,
      rateUnit,
      usesUnits: true,
      unitBudgets: boxes,
    });
    const amps = withBoxes(1, 'A');
    const watts = withBoxes(2, 'W');
    const idle = [amps, watts];
    const rates = new Map<string, StationRate>([
      [amps.id, rateOf],
      [watts.id, { ...rateOf, rateUnit: 'W' }],
    ]);
    const fitted = fitIdleAllowances(
      site(idle),
      'equal_share',
      idle,
      new Map(),
      idleAllowances(idle, new Map(), rates),
      rates,
    );
    // A limit: 8 A on every phase holds the single-phase box to 8 A, so in the
    // station's terms (three phases) it is 8 x 230 V x 3 = 5.52 kW (review M3).
    expect(fitted[0]?.allocatedKw).toBeCloseTo((10 * 0.8 * 230 * 3) / 1000, 6);
    // W limit: the worst case puts all of it on the box's one phase, 1.84 kW too.
    expect(fitted[1]?.allocatedKw).toBeCloseTo((10 * 0.8 * 230) / 1000, 6);
    // A three-phase box under an A limit counts its three phases.
    expect(smallestUnitBudgetKw({ ...amps, unitBudgets: [boxes[0]!] }, rateOf)).toBeCloseTo(
      (32 * 0.8 * 230 * 3) / 1000,
      6,
    );
    // Under a W limit the same box holds only one phase's worth.
    expect(
      smallestUnitBudgetKw({ ...watts, unitBudgets: [boxes[0]!] }, { ...rateOf, rateUnit: 'W' }),
    ).toBeCloseTo((32 * 0.8 * 230) / 1000, 6);
    // A DC box counts its kW at 80 percent; no box, no cap.
    expect(
      smallestUnitBudgetKw(
        {
          ...amps,
          unitBudgets: [
            { unitId: 'd', kind: 'dc', maxCurrentA: null, phases: null, maxPowerKw: 5 },
          ],
        },
        rateOf,
      ),
    ).toBeCloseTo(4, 6);
    expect(smallestUnitBudgetKw(idleStation(3), rateOf)).toBeNull();
  });

  it('reads the highest latest phase current of each EVSE for the measured-draw cap (review H3)', () => {
    const rows = [
      // Newest first.
      { evseDbId: 'evs_1', value: '15.5', phase: 'L1' },
      { evseDbId: 'evs_1', value: '7', phase: 'L2' },
      { evseDbId: 'evs_1', value: '31', phase: 'L1' },
      { evseDbId: 'evs_2', value: 'x', phase: 'L1' },
      { evseDbId: null, value: '40', phase: 'L1' },
    ];
    expect([...latestEvsePhaseCurrentA(rows)]).toEqual([['evs_1', 15.5]]);
  });

  it('reads the line phases first, else the phase-less reading, never the neutral (third review 8)', () => {
    const rows = [
      // Newest first. evs_1 reports per phase: the neutral and a phase-less total do not count.
      { evseDbId: 'evs_1', value: '40', phase: 'N' },
      { evseDbId: 'evs_1', value: '45', phase: null },
      { evseDbId: 'evs_1', value: '12', phase: 'L1-N' },
      { evseDbId: 'evs_1', value: '16', phase: 'L2' },
      // evs_2 reports no phase: its newest phase-less reading.
      { evseDbId: 'evs_2', value: '20', phase: null },
      { evseDbId: 'evs_2', value: '30', phase: null },
      // evs_3 reports only the neutral and a line to line value: nothing counts.
      { evseDbId: 'evs_3', value: '25', phase: 'N' },
      { evseDbId: 'evs_3', value: '25', phase: 'L1-L2' },
    ];
    expect(new Map(latestEvsePhaseCurrentA(rows))).toEqual(
      new Map([
        ['evs_1', 16],
        ['evs_2', 20],
      ]),
    );
  });

  it('dates each EVSE current reading by the oldest phase it reads (I13)', () => {
    const at = (s: number) => new Date(Date.UTC(2026, 10, 30, 12, 0, s));
    const rows = [
      { evseDbId: 'evs_1', value: '12', phase: 'L1', timestamp: at(30) },
      { evseDbId: 'evs_1', value: '16', phase: 'L2', timestamp: at(20) },
      { evseDbId: 'evs_1', value: '9', phase: 'L1', timestamp: at(10) },
      { evseDbId: 'evs_2', value: '20', phase: null, timestamp: at(25).toISOString() },
      { evseDbId: 'evs_3', value: '5', phase: 'N', timestamp: at(5) },
    ];
    expect(new Map(latestEvsePhaseCurrentAtMs(rows))).toEqual(
      new Map([
        ['evs_1', at(20).getTime()],
        ['evs_2', at(25).getTime()],
      ]),
    );
  });
});

describe('session floors that do not fit (D6)', () => {
  function circuit(stations: StationPowerInfo[]): HierarchyNode[] {
    return [
      {
        type: 'panel',
        id: 'p1',
        name: 'Panel 1',
        maxContinuousKw: 100,
        safetyMarginKw: 0,
        unmanagedLoadKw: 0,
        currentDrawKw: 0,
        stations: [],
        children: circuitNodes(stations),
        phases: 1,
        breakerRatingAmps: 100,
        voltageV: 230,
        oversubscriptionRatio: 1.0,
        phaseConnections: null,
        phaseLoad: null,
        perPhaseCapacityKw: null,
      },
    ];
  }
  function circuitNodes(stations: StationPowerInfo[]): HierarchyNode[] {
    return [
      {
        type: 'circuit',
        id: 'c1',
        name: 'Circuit 1',
        maxContinuousKw: 3,
        safetyMarginKw: 0,
        unmanagedLoadKw: 0,
        currentDrawKw: 0,
        stations,
        children: [],
        phases: 1,
        breakerRatingAmps: 16,
        voltageV: 230,
        oversubscriptionRatio: 1.0,
        phaseConnections: null,
        phaseLoad: null,
        perPhaseCapacityKw: null,
      },
    ];
  }
  const acSession = (id: string, evseNumber: number, startedAt: string) =>
    ({
      sessionId: id,
      transactionId: `tx-${id}`,
      evseNumber,
      evseDbId: `evs-${id}`,
      kind: 'ac',
      ratingKw: 7.36,
      ratingA: 32,
      tariffId: null,
      tariffMaxCurrentA: null,
      phases: null,
      startedAt: new Date(startedAt),
    }) as never;
  const charger = (id: string, extra: Partial<StationPowerInfo>): StationPowerInfo =>
    makeStation({
      id,
      stationId: id.toUpperCase(),
      circuitId: 'c1',
      maxPowerKw: 22,
      rateUnit: 'A',
      circuitVoltageV: 230,
      circuitPhases: 1,
      ...extra,
    });
  // u: two sessions, 6 A each on 230 V is 2.76 kW; t: one session, priority higher.
  const site = () => {
    const u = charger('u', {
      loadPriority: 1,
      sessions: [
        acSession('u-early', 1, '2026-11-27T08:00:00Z'),
        acSession('u-late', 2, '2026-11-27T09:00:00Z'),
      ],
    });
    const t = charger('t', {
      loadPriority: 5,
      sessions: [acSession('t-1', 1, '2026-11-27T08:30:00Z')],
    });
    return { u, t };
  };
  const run = (u: StationPowerInfo, t: StationPowerInfo, previousExtra: object = {}) =>
    allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: circuit([u, t]),
      stations: [u, t],
      previous: [
        {
          stationId: 'U',
          stationDbId: 'u',
          allocatedKw: 3,
          limit: acceptedLimit(3),
          ...previousExtra,
        },
        { stationId: 'T', stationDbId: 't', allocatedKw: 3, limit: acceptedLimit(3) },
      ] as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: Date.now(),
    });
  const kwOf = (result: { allocations: AllocationResult[] }, id: string): number =>
    result.allocations.find((a) => a.stationDbId === id)?.allocatedKw ?? Number.NaN;

  it('sends every station at least its session floors, never 0 A to a car', async () => {
    const { u, t } = site();
    const result = await run(u, t);
    // u is cut first but sent its two 1.38 kW floors; t its one, though they do not fit.
    expect(kwOf(result, 'u')).toBeCloseTo(2.76, 6);
    expect(kwOf(result, 't')).toBeCloseTo(1.38, 6);
  });

  it('sends the base limit under a credit at least the session floors (I11)', async () => {
    const b = charger('b', { sessions: [acSession('b-1', 1, '2026-11-27T08:00:00Z')] });
    const [c1] = circuitNodes([b]);
    if (c1 == null) throw new Error('no circuit');
    // Without the battery reading the root has no room: the base share is 0.
    const root: HierarchyNode = {
      ...c1,
      type: 'transformer',
      id: 'root',
      maxContinuousKw: 3,
      stations: [],
      supplyCreditKw: 3,
      supplyLoadKw: 0,
      fallbackSupplyLoadKw: 3,
      fallbackSupplySinglePhaseLoadKw: 3,
      energyAssets: [
        {
          id: 'ena_bat',
          name: 'Battery',
          type: 'battery',
          phases: 1,
          telemetry: 'api',
          connection: 'transformer',
          state: 'fresh',
          creditKw: 3,
          loadKw: 0,
          creditApplied: true,
          readingReceivedAt: new Date(),
          socPercent: 80,
          freshUntil: new Date(Date.now() + 10 * 60_000),
        },
      ],
      children: [c1],
    };
    const result = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: [root],
      stations: [b],
      previous: [
        { stationId: 'B', stationDbId: 'b', allocatedKw: 3, limit: acceptedLimit(3) },
      ] as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: Date.now(),
    });
    expect(kwOf(result, 'b')).toBeGreaterThan(1.38);
    // When the credit ends the base is in force: never below the 1.38 kW floor.
    expect(result.baseKw.get('b')).toBeCloseTo(1.38, 6);
  });

  describe('a DC minimum the room cannot carry (review M2)', () => {
    const dcSession = (id: string, evseNumber: number) =>
      ({
        ...(acSession(id, evseNumber, '2026-11-27T08:10:00Z') as object),
        kind: 'dc',
        ratingKw: 50,
      }) as never;
    // Reserved: its last limit was lost, so it is counted at its maximum and retried.
    const lost = { state: 'lost', commandId: 'x1', mightKw: null };
    const runAlone = (station: StationPowerInfo, circuitKw: number) => {
      const [c1] = circuitNodes([station]);
      if (c1 == null) throw new Error('no circuit');
      return allocateSite({
        siteId: 'site-1',
        strategy: 'equal_share',
        hierarchy: [{ ...circuit([])[0]!, children: [{ ...c1, maxContinuousKw: circuitKw }] }],
        stations: [station],
        previous: [
          { stationId: station.stationId, stationDbId: station.id, allocatedKw: 0, limit: lost },
        ] as unknown as AppliedAllocation[],
        storedLimits: new Map(),
        energyAssets: 'read',
        nowMs: Date.now(),
      });
    };
    const retryOf = (result: { retries: AllocationResult[] }, id: string) =>
      result.retries.find((r) => r.stationDbId === id)?.allocatedKw;

    it('pauses a DC-only station at 0 W, never a limit below its minimum', async () => {
      const dc = charger('d', { rateUnit: 'W', minPowerKw: 2.9, sessions: [dcSession('d-1', 1)] });
      // 2.8 kW of room: below the 2.9 kW minimum, so 0 W, a bounded pause.
      const short = await runAlone(dc, 2.8);
      expect(retryOf(short, 'd')).toBe(0);
      expect(short.sessionStops).toEqual([]);
      // With room for the minimum it gets the room.
      expect(retryOf(await runAlone(dc, 3), 'd')).toBeCloseTo(3, 6);
      // No minimum and no room: sent 0 W, not held unbound.
      const none = { ...dc, minPowerKw: 0 };
      expect(retryOf(await runAlone(none, 0), 'd')).toBe(0);
    });

    it('keeps the AC session of a mixed station and pauses only its DC part', async () => {
      const mixed = charger('m', {
        minPowerKw: 2.9,
        hasDcEvse: true,
        hasAcEvse: true,
        sessions: [acSession('m-ac', 1, '2026-11-27T08:00:00Z'), dcSession('m-dc', 2)],
      });
      // The two 6 A floors (2.76 kW) fit, the 2.9 kW minimum does not.
      const result = await runAlone(mixed, 2.8);
      expect(result.sessionStops).toEqual([]);
      expect(retryOf(result, 'm')).toBeCloseTo(2.76, 6);
    });
  });

  it('ends the latest session of the lowest-priority station whose floors do not fit', async () => {
    const { u, t } = site();
    const result = await run(u, t);
    expect(result.sessionStops).toEqual([
      { stationDbId: 'u', stationId: 'U', sessionId: 'u-late', transactionId: 'tx-u-late' },
    ]);
  });

  it('sends no second stop while one in flight lets the floors fit', async () => {
    const { u, t } = site();
    const stop = { sessionId: 'u-late', transactionId: 'tx-u-late', commandId: 'c1' };
    const result = await run(u, t, { sessionStops: [{ ...stop, sentAtMs: Date.now() }] });
    expect(result.sessionStops).toEqual([]);
    // The ended session keeps counting at its floor until the station reports it ended.
    expect(kwOf(result, 'u')).toBeCloseTo(2.76, 6);
    // A stop that timed out ends nothing: the next session goes.
    const late = await run(u, t, { sessionStops: [{ ...stop, sentAtMs: 1 }] });
    expect(late.sessionStops?.map((s) => s.sessionId)).toEqual(['u-early']);
  });

  it('ends as many sessions in one cycle as the floors need', async () => {
    const { u, t } = site();
    const [panel] = circuit([u, t]);
    const [c1] = panel?.children ?? [];
    if (panel == null || c1 == null) throw new Error('no circuit');
    const result = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: [{ ...panel, children: [{ ...c1, maxContinuousKw: 1.5 }] }],
      stations: [u, t],
      previous: [
        { stationId: 'U', stationDbId: 'u', allocatedKw: 1, limit: acceptedLimit(1) },
        { stationId: 'T', stationDbId: 't', allocatedKw: 1, limit: acceptedLimit(1) },
      ] as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: Date.now(),
    });
    expect(result.sessionStops?.map((s) => s.sessionId)).toEqual(['u-late', 'u-early']);
  });

  it('ends a session of a station held for its Charging Limit Check, which holds profiles only', async () => {
    const { u, t } = site();
    const held = { ...u, limitCheck: { open: true, pendingTestProfiles: 0 } };
    const result = await run(held, t);
    // u is reserved at the 3 kW it holds: after its latest session the floors still do not fit.
    expect(result.sessionStops).toEqual([
      { stationDbId: 'u', stationId: 'U', sessionId: 'u-late', transactionId: 'tx-u-late' },
      { stationDbId: 't', stationId: 'T', sessionId: 't-1', transactionId: 'tx-t-1' },
    ]);
  });

  it('ends a session of a charging station no limit bounds too, lowest priority and latest first (D6, R3)', async () => {
    const { u, t } = site();
    const result = await run(u, t, { limit: { state: 'refused', mightKw: null } });
    // u refused its limit: no hold, it is reserved and a stop is safe whatever reply is
    // pending. Its latest session ends first; reserved, its floors still do not fit, so t's too.
    expect(result.sessionStops).toEqual([
      { stationDbId: 'u', stationId: 'U', sessionId: 'u-late', transactionId: 'tx-u-late' },
      { stationDbId: 't', stationId: 'T', sessionId: 't-1', transactionId: 'tx-t-1' },
    ]);
  });

  it('ends a session of a station whose limit reply is lost (I11)', async () => {
    const { u, t } = site();
    const result = await run(u, t, {
      limit: { state: 'lost', commandId: 'c1', sentKw: 3, mightKw: 3, sentInW: false },
    });
    expect(result.sessionStops?.[0]).toEqual({
      stationDbId: 'u',
      stationId: 'U',
      sessionId: 'u-late',
      transactionId: 'tx-u-late',
    });
  });
});
