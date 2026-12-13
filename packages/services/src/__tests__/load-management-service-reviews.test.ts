// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  computeEvseLimits,
  computeHierarchicalAllocation,
  idleLimits,
  measuredDemandCapKw,
  stationProfileWatts,
} from '@evtivity/load-rules/load-management-rules';
import {
  latestEvsePhaseCurrentA,
  latestEvsePhaseCurrentAtMs,
  alignSessionPhases,
  reportedEvseRotations,
} from '../load-management-site-status.js';
import { allocateSite } from '../load-management-site-allocation.js';
import { type AppliedAllocation } from '@evtivity/load-rules/load-limit-records';
import {
  type EvseSessionInfo,
  type HierarchyNode,
  type StationPowerInfo,
  type AllocationResult,
} from '@evtivity/load-rules/load-management-model';
import { limitReservations } from '@evtivity/load-rules/load-limit-reservations';
import {
  storedAcceptedRecord,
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

  // Owner decision 2026-12-01: no start allowance. Every online idle station that is not
  // reserved is sent 0, a DC minimum or a mixed station's 6 A included.
  it('sends idle stations 0 and keeps an offline one at its held limit (H0)', () => {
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
    const mixed = { ...idleMin, id: 's7', stationId: 'CS-007', minPowerKw: 10, hasAcEvse: true };
    const offline = { ...idle, id: 's3', stationId: 'CS-003', isOnline: false };
    const offlineNew = { ...idle, id: 's4', stationId: 'CS-004', isOnline: false };
    const charging = { ...idle, id: 's5', stationId: 'CS-005', hasActiveSession: true };
    const reserved = { ...idle, id: 's6', stationId: 'CS-006' };
    const online = idleLimits(
      [idle, idleMin, mixed, offline, offlineNew, charging, reserved],
      new Map([['s6', 9]]),
      new Set(),
    );
    expect(online.map((a) => [a.stationDbId, a.allocatedKw, a.limitedBy])).toEqual([
      ['s1', 0, 'idle'],
      ['s2', 0, 'idle'],
      ['s7', 0, 'idle'],
    ]);
    // Offline stations are reserved at what they may draw: the limit they
    // accepted, else (nothing known) their maximum.
    const held = limitReservations(
      [offline, offlineNew],
      [
        {
          stationId: 'CS-003',
          stationDbId: 's3',
          allocatedKw: 11,
          limit: storedAcceptedRecord(11),
        },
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
  // 32 A three-phase 230 V at 80 percent: 17.664 kW.
  const CIRCUIT_KW = (32 * 230 * 3 * 0.8) / 1000;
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

  // Owner decision 2026-12-01: idle stations hold nothing, so the charging station gets the
  // whole circuit and every idle station is sent 0 (was: start allowances, review H1).
  it('sends every idle station 0 and leaves the circuit to the charging station', async () => {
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
    // Every station holds an accepted limit, so none is reserved or retried.
    const result = await allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: site(managed),
      stations: managed,
      previous: managed.map((m) => ({
        stationId: m.stationId,
        stationDbId: m.id,
        allocatedKw: 4,
        limit: storedAcceptedRecord(4),
      })) as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: Date.now(),
    });
    const kwOf = (id: string): number | undefined =>
      result.allocations.find((a) => a.stationDbId === id)?.allocatedKw;
    for (const s of idle) expect(kwOf(s.id), s.id).toBe(0);
    expect(kwOf('busy') ?? 0).toBeCloseTo(CIRCUIT_KW, 6);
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

describe('session floors that do not fit: pause (R3), end on draw (R4)', () => {
  const NOW = Date.parse('2026-12-01T12:00:00Z');
  function circuit(stations: StationPowerInfo[], circuitKw = 3): HierarchyNode[] {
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
        children: circuitNodes(stations, circuitKw),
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
  function circuitNodes(stations: StationPowerInfo[], circuitKw = 3): HierarchyNode[] {
    return [
      {
        type: 'circuit',
        id: 'c1',
        name: 'Circuit 1',
        maxContinuousKw: circuitKw,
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
  const acSession = (id: string, evseNumber: number, startedAt: string, extra: object = {}) =>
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
      ...extra,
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
  const run = (
    stations: StationPowerInfo[],
    entries: Record<string, object> = {},
    options: { circuitKw?: number; nowMs?: number } = {},
  ) =>
    allocateSite({
      siteId: 'site-1',
      strategy: 'equal_share',
      hierarchy: circuit(stations, options.circuitKw ?? 3),
      stations,
      previous: stations.map((s) => ({
        stationId: s.stationId,
        stationDbId: s.id,
        allocatedKw: 3,
        limit: storedAcceptedRecord(3),
        ...(entries[s.id] ?? {}),
      })) as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: options.nowMs ?? NOW,
    });
  const kwOf = (result: { allocations: AllocationResult[] }, id: string): number =>
    result.allocations.find((a) => a.stationDbId === id)?.allocatedKw ?? Number.NaN;
  const pausedOf = (result: { pauses?: Map<string, Array<{ sessionId: string }>> }) =>
    [...(result.pauses?.values() ?? [])].flat().map((p) => p.sessionId);
  const pause = (sessionId: string, pausedAtMs: number, extra: object = {}) => ({
    sessionId,
    pausedAtMs,
    rootSessionIds: ['u-early', 'u-late', 't-1'].filter((x) => x !== sessionId),
    ...extra,
  });

  it('pauses the newest session of the lowest-priority station, never a limit below 6 A', async () => {
    const { u, t } = site();
    const result = await run([u, t]);
    expect(pausedOf(result)).toEqual(['u-late']);
    expect(result.sessionEnds).toEqual([]);
    // Each limit carries the floors of the sessions it keeps and the sum fits the circuit.
    expect(kwOf(result, 'u')).toBeGreaterThanOrEqual(1.38 - 1e-9);
    expect(kwOf(result, 't')).toBeGreaterThanOrEqual(1.38 - 1e-9);
    expect(kwOf(result, 'u') + kwOf(result, 't')).toBeLessThanOrEqual(3 + 1e-9);
    // The pause is stamped with the cycle time.
    expect(result.pauses?.get('u')?.[0]?.pausedAtMs).toBe(NOW);
  });

  it('pauses as many sessions in one cycle as the shortfall needs, in the R3 order', async () => {
    const { u, t } = site();
    const result = await run([u, t], {}, { circuitKw: 1.5 });
    expect(pausedOf(result)).toEqual(['u-early', 'u-late']);
    // A station whose sessions are all paused is sent 0 (paused), the other its floor.
    expect(kwOf(result, 'u')).toBe(0);
    expect(result.allocations.find((a) => a.stationDbId === 'u')?.limitedBy).toBe('ac_min_pause');
    expect(kwOf(result, 't')).toBeGreaterThanOrEqual(1.38 - 1e-9);
  });

  it('pauses the session that started last among equal priority, ties by station id', async () => {
    const a = charger('a', { sessions: [acSession('a-1', 1, '2026-11-27T08:00:00Z')] });
    const b = charger('b', { sessions: [acSession('b-1', 1, '2026-11-27T09:00:00Z')] });
    const c = charger('c', { sessions: [acSession('c-1', 1, '2026-11-27T08:00:00Z')] });
    // Room for two floors of three: b-1 started last.
    expect(pausedOf(await run([a, b, c]))).toEqual(['b-1']);
    // a-1 and c-1 started together: the higher station id (c) goes first.
    expect(pausedOf(await run([a, c], {}, { circuitKw: 2 }))).toEqual(['c-1']);
  });

  it('keeps a pause at least 15 minutes, even when its floor fits again', async () => {
    const { u, t } = site();
    const held = { pauses: [pause('u-late', NOW - 60_000)] };
    const kept = await run([u, t], { u: held }, { circuitKw: 100 });
    expect(pausedOf(kept)).toEqual(['u-late']);
    // It keeps its first pause time.
    expect(kept.pauses?.get('u')?.[0]?.pausedAtMs).toBe(NOW - 60_000);
    // 15 minutes later it resumes once its floor fits.
    const later = await run([u, t], { u: held }, { circuitKw: 100, nowMs: NOW + 15 * 60_000 });
    expect(pausedOf(later)).toEqual([]);
    // Not when the floor still does not fit.
    const tight = await run([u, t], { u: held }, { nowMs: NOW + 15 * 60_000 });
    expect(pausedOf(tight)).toEqual(['u-late']);
  });

  it('lifts a pause at once when a session under its root ended', async () => {
    const { u } = site();
    // t-1 charged when u-late paused and has ended since: room freed.
    const held = { pauses: [pause('u-late', NOW - 60_000)] };
    const result = await run([u], { u: held }, { circuitKw: 100 });
    expect(pausedOf(result)).toEqual([]);
  });

  it('resumes the highest priority first, then the earliest start', async () => {
    const u = charger('u', {
      loadPriority: 1,
      sessions: [acSession('u-1', 1, '2026-11-27T08:00:00Z')],
    });
    const t = charger('t', {
      loadPriority: 5,
      sessions: [acSession('t-1', 1, '2026-11-27T09:00:00Z')],
    });
    const old = NOW - 20 * 60_000;
    const entries = {
      u: { pauses: [pause('u-1', old)] },
      t: { pauses: [pause('t-1', old)] },
    };
    // Room for one floor: t (priority 5) resumes, u stays paused.
    expect(pausedOf(await run([u, t], entries, { circuitKw: 2 }))).toEqual(['u-1']);
    const v = charger('v', {
      loadPriority: 1,
      sessions: [acSession('v-1', 1, '2026-11-27T07:00:00Z')],
    });
    // Equal priority: v-1 started first and resumes first.
    const equal = { u: entries.u, v: { pauses: [pause('v-1', old)] } };
    expect(pausedOf(await run([u, v], equal, { circuitKw: 2 }))).toEqual(['u-1']);
  });

  it('never pauses a session of a station a Charging Limit Check holds', async () => {
    const { u, t } = site();
    const held = { ...u, limitCheck: { open: true, pendingTestProfiles: 0 } };
    const result = await run([held, t]);
    // u is reserved at the 3 kW it holds and keeps its sessions; t's session is paused.
    expect(pausedOf(result)).toEqual(['t-1']);
  });

  it('pauses a session of a charging station no limit bounds too (R3, R7)', async () => {
    const { u, t } = site();
    const result = await run([u, t], { u: { limit: { state: 'refused', mightKw: null } } });
    // u is reserved at its rating: its floors get no room until both its sessions pause,
    // then t's floor does not fit beside the reservation either.
    expect(pausedOf(result)).toContain('u-late');
    for (const r of result.retries) {
      const station = r.stationDbId === 'u' ? u : t;
      // R1: every retry is 0 or at least the floors it carries.
      const kept = (station.sessions ?? []).filter((s) => !pausedOf(result).includes(s.sessionId));
      expect(r.allocatedKw === 0 || r.allocatedKw >= kept.length * 1.38 - 1e-9).toBe(true);
    }
  });

  it('gives the TxProfile of a paused session 0 A and the others the whole share', async () => {
    const u = charger('u', {
      balancingMode: 'evse',
      sessions: [
        acSession('u-early', 1, '2026-11-27T08:00:00Z'),
        acSession('u-late', 2, '2026-11-27T09:00:00Z'),
      ],
    });
    // Held: paused a minute ago, and u-early, the only other session, still charges.
    const held = { ...pause('u-late', NOW - 60_000), rootSessionIds: ['u-early'] };
    const result = await run([u], { u: { pauses: [held] } }, { circuitKw: 100 });
    expect(pausedOf(result)).toEqual(['u-late']);
    const limits = result.evseLimits.get('u') ?? [];
    const late = limits.find((l) => l.sessionId === 'u-late');
    const early = limits.find((l) => l.sessionId === 'u-early');
    expect(late?.limitA).toBe(0);
    expect(late?.limitKw).toBe(0);
    // The paused session takes no share: the other one gets the station's whole allocation.
    expect(early?.limitKw ?? 0).toBeCloseTo(Math.min(7.36, kwOf(result, 'u')), 6);
  });

  it('sends a credit base that cannot carry the floors at 0, never in between (R1)', async () => {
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
          readingReceivedAt: new Date(NOW),
          socPercent: 80,
          freshUntil: new Date(NOW + 10 * 60_000),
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
        { stationId: 'B', stationDbId: 'b', allocatedKw: 3, limit: storedAcceptedRecord(3) },
      ] as unknown as AppliedAllocation[],
      storedLimits: new Map(),
      energyAssets: 'read',
      nowMs: NOW,
    });
    expect(kwOf(result, 'b')).toBeGreaterThan(1.38);
    expect(result.baseKw.get('b')).toBe(0);
  });

  describe('a DC minimum the room cannot carry (review M2)', () => {
    const dcSession = (id: string, evseNumber: number) =>
      ({
        ...(acSession(id, evseNumber, '2026-11-27T08:10:00Z') as object),
        kind: 'dc',
        ratingKw: 50,
      }) as never;
    const lost = { limit: { state: 'lost', commandId: 'x1', mightKw: null } };
    const retryOf = (result: { retries: AllocationResult[] }, id: string) =>
      result.retries.find((r) => r.stationDbId === id)?.allocatedKw;

    it('pauses a DC-only station at 0 W, never a limit below its minimum', async () => {
      const dc = charger('d', { rateUnit: 'W', minPowerKw: 2.9, sessions: [dcSession('d-1', 1)] });
      const short = await run([dc], { d: lost }, { circuitKw: 2.8 });
      expect(retryOf(short, 'd')).toBe(0);
      expect(retryOf(await run([dc], { d: lost }), 'd')).toBeCloseTo(3, 6);
      const none = { ...dc, minPowerKw: 0 };
      expect(retryOf(await run([none], { d: lost }, { circuitKw: 0 }), 'd')).toBe(0);
    });

    it('keeps the AC session of a mixed station and pauses only its DC part', async () => {
      const mixed = charger('m', {
        minPowerKw: 2.9,
        hasDcEvse: true,
        hasAcEvse: true,
        sessions: [acSession('m-ac', 1, '2026-11-27T08:00:00Z'), dcSession('m-dc', 2)],
      });
      // The two 6 A floors (2.76 kW) fit, the 2.9 kW minimum does not.
      const result = await run([mixed], { m: lost }, { circuitKw: 2.8 });
      expect(pausedOf(result)).toEqual([]);
      expect(retryOf(result, 'm')).toBeCloseTo(2.76, 6);
    });
  });

  describe('floors that do not fit a unit box (R3 with R11)', () => {
    // A 16 A one-phase box (12.8 A, 2.944 kW) holds EVSEs 1 and 2; EVSE 3 is outside any
    // box. Three cars need 18 A from the one station limit, which also reaches the box.
    const boxed = (): StationPowerInfo =>
      charger('b', {
        loadPriority: 1,
        unitBudgets: [{ unitId: 'u1', kind: 'ac', maxCurrentA: 16, phases: 1, maxPowerKw: null }],
        unitEvses: [1, 2].map((evseNumber) => ({
          evseNumber,
          unitId: 'u1',
          kind: 'ac' as const,
          ratingA: 32,
          ratingKw: 7.36,
        })),
        sessions: [
          acSession('b-1', 1, '2026-11-27T08:00:00Z'),
          acSession('b-2', 2, '2026-11-27T08:10:00Z'),
          acSession('b-3', 3, '2026-11-27T08:20:00Z'),
        ],
      });
    const boxKw = (16 * 0.8 * 230) / 1000;

    it('pauses the newest session and sends no more than the box', async () => {
      const result = await run(
        [boxed()],
        { b: { limit: storedAcceptedRecord(boxKw) } },
        { circuitKw: 20 },
      );
      expect(pausedOf(result)).toEqual(['b-3']);
      expect(kwOf(result, 'b')).toBeLessThanOrEqual(boxKw + 1e-9);
    });

    it('pauses the newest session of a reserved station too, its retry within the box', async () => {
      const lostBox = {
        limit: { state: 'lost', commandId: 'c1', sentKw: boxKw, mightKw: boxKw, sentInW: false },
      };
      const result = await run([boxed()], { b: lostBox }, { circuitKw: 20 });
      expect(pausedOf(result)).toEqual(['b-3']);
      for (const r of result.retries) expect(r.allocatedKw).toBeLessThanOrEqual(boxKw + 1e-9);
    });
  });

  describe('a station that ignores the pause (R4)', () => {
    const pausedAt = NOW - 60_000;
    const accepted = { ...storedAcceptedRecord(1.38), acceptedAtMs: pausedAt + 1_000 };
    const withDraw = (drawA: number, atMs: number) => {
      const { u, t } = site();
      const late = (u.sessions ?? [])[1] as unknown as Record<string, unknown>;
      return {
        u: {
          ...u,
          sessions: [(u.sessions ?? [])[0]!, { ...late, drawA, drawAAtMs: atMs } as never],
        },
        t,
      };
    };
    const entry = (extra: object = {}) => ({
      u: { limit: accepted, pauses: [pause('u-late', pausedAt)], ...extra },
    });

    it('ends the session when the first reading after the acceptance draws more than 1 A', async () => {
      const { u, t } = withDraw(6, pausedAt + 2_000);
      const result = await run([u, t], entry());
      expect(result.sessionEnds).toEqual([
        { stationDbId: 'u', stationId: 'U', sessionId: 'u-late', transactionId: 'tx-u-late' },
      ]);
      expect(result.pauses?.get('u')?.[0]?.verdict).toBe('ignored');
    });

    it('ends nothing for a car that follows the pause, and keeps that verdict', async () => {
      const { u, t } = withDraw(0.5, pausedAt + 2_000);
      const result = await run([u, t], entry());
      expect(result.sessionEnds).toEqual([]);
      expect(result.pauses?.get('u')?.[0]?.verdict).toBe('followed');
      // A later reading that climbs changes nothing: the first reading decided.
      const later = withDraw(6, pausedAt + 60_000);
      const kept = await run([later.u, later.t], {
        u: { limit: accepted, pauses: [pause('u-late', pausedAt, { verdict: 'followed' })] },
      });
      expect(kept.sessionEnds).toEqual([]);
    });

    it('decides nothing without a reading taken after the acceptance', async () => {
      const { u, t } = withDraw(6, pausedAt + 500);
      const result = await run([u, t], entry());
      expect(result.sessionEnds).toEqual([]);
      expect(result.pauses?.get('u')?.[0]?.verdict).toBeUndefined();
    });

    it('judges a pause the station limit it already holds carries, with no new send', async () => {
      const { u, t } = withDraw(6, pausedAt + 2_000);
      // Accepted before the pause at 1.38 kW, at or below u's share now: the pause is in force.
      const held = { ...storedAcceptedRecord(1.38), acceptedAtMs: pausedAt - 1_000 };
      const result = await run([u, t], {
        u: { limit: held, pauses: [pause('u-late', pausedAt)] },
      });
      expect(result.sessionEnds?.map((x) => x.sessionId)).toEqual(['u-late']);
      // A held limit above the share does not carry the pause: nothing is judged yet.
      const above = { ...storedAcceptedRecord(20), acceptedAtMs: pausedAt - 1_000 };
      const later = await run([u, t], {
        u: { limit: above, pauses: [pause('u-late', pausedAt)] },
      });
      expect(later.sessionEnds).toEqual([]);
    });

    it('sends no second stop while one is in flight or accepted', async () => {
      const { u, t } = withDraw(6, pausedAt + 2_000);
      const stop = { sessionId: 'u-late', transactionId: 'tx-u-late', commandId: 'c1' };
      const inFlight = await run([u, t], entry({ sessionStops: [{ ...stop, sentAtMs: NOW }] }));
      expect(inFlight.sessionEnds).toEqual([]);
      const done = await run(
        [u, t],
        entry({ sessionStops: [{ ...stop, sentAtMs: NOW - 5_000, reply: 'accepted' }] }),
      );
      expect(done.sessionEnds).toEqual([]);
    });

    it('counts a station with a refused stop at its rating and resends after the backoff (R7)', async () => {
      const { u, t } = withDraw(6, pausedAt + 2_000);
      const refused = (repliedAtMs: number) =>
        entry({
          sessionStops: [
            {
              sessionId: 'u-late',
              transactionId: 'tx-u-late',
              commandId: 'c1',
              sentAtMs: repliedAtMs - 1_000,
              reply: 'rejected',
              repliedAtMs,
            },
          ],
        });
      const waiting = await run([u, t], refused(NOW - 10_000), { circuitKw: 100 });
      expect(waiting.sessionEnds).toEqual([]);
      expect(waiting.reservedKw.get('u')).toBe(22);
      const due = await run([u, t], refused(NOW - 31_000), { circuitKw: 100 });
      expect(due.sessionEnds?.map((s) => s.sessionId)).toEqual(['u-late']);
      // Alone over its node it is the recorded breach of R7.
      const tight = await run([u, t], refused(NOW - 10_000));
      expect(tight.unboundBreaches?.[0]?.reasons?.['u']).toBe('no_answer');
    });
  });
});
