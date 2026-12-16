// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ServiceLogger } from '@evtivity/lib';

vi.mock('postgres', () => ({ default: vi.fn(() => vi.fn()) }));

const dbState = vi.hoisted(() => {
  const names = [
    'siteLoadManagement',
    'panels',
    'circuits',
    'unmanagedLoads',
    'chargingStations',
    'chargingSessions',
    'meterValues',
    'connectors',
    'evses',
    'loadAllocationLog',
    'evChargingNeeds',
    'stationConfigurations',
    'chargingProfiles',
    'transformers',
    'siteEnergyAssets',
    'energyAssetReadings',
    'sessionTariffSegments',
    'stationUnitLoadBudgets',
    'stationUnits',
    'stationLimitChecks',
    'sites',
  ];
  const tables: Record<string, { __table: string }> = {};
  for (const name of names) tables[name] = { __table: name };
  const results = new Map<string, unknown[]>();
  function chain(): unknown {
    let from = '';
    const c: Record<string, unknown> = {};
    c['from'] = (t: { __table: string }) => {
      from = t.__table;
      return c;
    };
    for (const k of ['innerJoin', 'leftJoin', 'where', 'orderBy', 'groupBy', 'limit'])
      c[k] = () => c;
    c['then'] = (ok: (v: unknown[]) => unknown, fail?: (e: unknown) => unknown) =>
      Promise.resolve(results.get(from) ?? []).then(ok, fail);
    return c;
  }
  const update = vi.fn(() => ({
    set: () => ({
      where: () => ({
        returning: () => Promise.resolve([{ id: 1 }]),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(undefined).then(ok),
      }),
    }),
  }));
  const insert = vi.fn(() => ({ values: () => Promise.resolve() }));
  return {
    tables,
    results,
    db: { select: vi.fn(() => chain()), selectDistinctOn: vi.fn(() => chain()), update, insert },
  };
});

vi.mock('@evtivity/database', () => ({
  db: dbState.db,
  ...dbState.tables,
  isOperatorStation: vi.fn(() => 'OPERATOR_STATION'),
  claimAndLogAllocations: vi.fn(() => Promise.resolve(true)),
  // Raw queries (the delegated panels of a site): none.
  client: () => Promise.resolve([]),
  loadManagementFenceHolds: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  gte: vi.fn(),
  inArray: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn(), join: vi.fn() }),
  asc: vi.fn(),
  desc: vi.fn(),
  isNotNull: vi.fn(),
  isNull: vi.fn(),
}));

const planMock = vi.hoisted(() => ({
  departureAwareAllocation: vi.fn(),
  clearDepotPlanProfiles: vi.fn(),
}));
vi.mock('../charging-plan.service.js', () => ({
  departureAwareAllocation: planMock.departureAwareAllocation,
}));
vi.mock('../charging-plan-dispatch.js', () => ({
  clearDepotPlanProfiles: planMock.clearDepotPlanProfiles,
}));

import { computeHierarchicalAllocation } from '@evtivity/load-rules/load-management-rules';
import { allocateSite, computeSiteAllocation } from '../load-management-site-allocation.js';
import { runLoadManagementCycle } from '../load-management.service.js';
import {
  type HierarchyNode,
  type StationPowerInfo,
} from '@evtivity/load-rules/load-management-model';

function station(overrides: Partial<StationPowerInfo> & { id: string }): StationPowerInfo {
  return {
    stationId: overrides.id.toUpperCase(),
    circuitId: 'cir_a',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 50,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'W',
    profileId: 1_000_000_000,
    ...overrides,
  };
}

function tree(
  stations: StationPowerInfo[],
  circuitKw: number,
  panelKw: number,
  panelMarginKw = 0,
): HierarchyNode[] {
  const base = {
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    phases: 1,
    breakerRatingAmps: 100,
    voltageV: 240,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
  };
  const circuit: HierarchyNode = {
    ...base,
    type: 'circuit',
    id: 'cir_a',
    name: 'A',
    maxContinuousKw: circuitKw,
    safetyMarginKw: 0,
    stations,
    children: [],
  };
  return [
    {
      ...base,
      type: 'panel',
      id: 'pnl_root',
      name: 'Main',
      maxContinuousKw: panelKw,
      safetyMarginKw: panelMarginKw,
      stations: [],
      children: [circuit],
    },
  ];
}

function byId(allocations: Array<{ stationDbId: string; allocatedKw: number }>) {
  return new Map(allocations.map((a) => [a.stationDbId, a.allocatedKw]));
}

/** LM-L1: the R4 follow record of a session the plan holds at 0 kW. */
function planRecord(sessionId: string) {
  return {
    sessionId,
    pausedAtMs: expect.any(Number) as number,
    rootSessionIds: [],
    held: false,
    plan: true,
  };
}

function makeLogger(): ServiceLogger {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
}

describe('computeHierarchicalAllocation with planned stations', () => {
  it('gives a planned station its slot power and shares the rest equally', () => {
    const stations = [station({ id: 'a' }), station({ id: 'b' }), station({ id: 'c' })];
    const result = byId(
      computeHierarchicalAllocation(tree(stations, 60, 200), 'departure_aware', new Map(), {
        kw: new Map([['a', 20]]),
      }),
    );
    expect(result.get('a')).toBe(20);
    expect(result.get('b')).toBe(20);
    expect(result.get('c')).toBe(20);
  });

  it('adds the equal share of an unplanned session to a planned station that shares', () => {
    const stations = [station({ id: 'a', maxPowerKw: 44 }), station({ id: 'b' })];
    const result = byId(
      computeHierarchicalAllocation(tree(stations, 60, 200), 'departure_aware', new Map(), {
        kw: new Map([['a', 10]]),
        sharing: new Set(['a']),
      }),
    );
    expect(result.get('a')).toBe(10 + 25);
    expect(result.get('b')).toBe(25);
  });

  it('cuts a plan that asks for more than its circuit holds', () => {
    const stations = [station({ id: 'a' }), station({ id: 'b' })];
    const result = byId(
      computeHierarchicalAllocation(tree(stations, 30, 200), 'departure_aware', new Map(), {
        kw: new Map([
          ['a', 25],
          ['b', 15],
        ]),
      }),
    );
    expect((result.get('a') ?? 0) + (result.get('b') ?? 0)).toBeCloseTo(30, 9);
  });

  it('lets the panel limit cut planned and unplanned stations alike', () => {
    const stations = [station({ id: 'a' }), station({ id: 'b' })];
    const result = byId(
      computeHierarchicalAllocation(tree(stations, 100, 50, 10), 'departure_aware', new Map(), {
        kw: new Map([['a', 30]]),
      }),
    );
    // Circuit: a 30 planned, b gets 50 (its max). Panel: 40 after the margin.
    expect(result.get('a')).toBeCloseTo(30 * (40 / 80), 9);
    expect(result.get('b')).toBeCloseTo(50 * (40 / 80), 9);
  });

  it('ignores the plan of an offline station, which stays a reservation', () => {
    const stations = [station({ id: 'a', isOnline: false }), station({ id: 'b' })];
    const result = byId(
      computeHierarchicalAllocation(
        tree(stations, 60, 200),
        'departure_aware',
        new Map([['a', 22]]),
        { kw: new Map([['a', 30]]) },
      ),
    );
    expect(result.has('a')).toBe(false);
    expect(result.get('b')).toBe(38);
  });

  it('caps a planned station at its maximum', () => {
    const stations = [station({ id: 'a', maxPowerKw: 11 }), station({ id: 'b' })];
    const result = byId(
      computeHierarchicalAllocation(tree(stations, 60, 200), 'departure_aware', new Map(), {
        kw: new Map([['a', 30]]),
      }),
    );
    expect(result.get('a')).toBe(11);
    expect(result.get('b')).toBe(49);
  });

  it('never cuts a planned AC session below 6 A: the panel stops the station instead', () => {
    const stations = [station({ id: 'a' }), station({ id: 'b' })];
    const result = byId(
      computeHierarchicalAllocation(tree(stations, 100, 10), 'departure_aware', new Map(), {
        kw: new Map([['a', 9]]),
        minKw: new Map([['a', 4.14]]),
      }),
    );
    const a = result.get('a') ?? 0;
    expect(a === 0 || a >= 4.14 - 1e-9).toBe(true);
    expect((result.get('a') ?? 0) + (result.get('b') ?? 0)).toBeLessThanOrEqual(10 + 1e-9);
  });

  it('shares equally without a plan', () => {
    const stations = [station({ id: 'a' }), station({ id: 'b' })];
    const roots = tree(stations, 60, 200);
    expect(computeHierarchicalAllocation(roots, 'departure_aware')).toEqual(
      computeHierarchicalAllocation(roots, 'equal_share'),
    );
  });
});

describe('computeSiteAllocation for a departure-aware site', () => {
  beforeEach(() => {
    dbState.results.clear();
    dbState.results.set('chargingStations', [
      {
        id: 'a',
        stationId: 'A',
        isOnline: true,
        loadPriority: 5,
        loadMinPowerKw: null,
        circuitId: 'cir_a',
      },
      {
        id: 'b',
        stationId: 'B',
        isOnline: true,
        loadPriority: 5,
        loadMinPowerKw: null,
        circuitId: 'cir_a',
      },
    ]);
    dbState.results.set('connectors', [
      { stationId: 'a', evseDbId: 'ea', maxPowerKw: '50' },
      { stationId: 'b', evseDbId: 'eb', maxPowerKw: '50' },
    ]);
    dbState.results.set('chargingSessions', [{ stationId: 'a' }, { stationId: 'b' }]);
    dbState.results.set('panels', [
      {
        id: 'pnl_root',
        parentPanelId: null,
        name: 'Main',
        breakerRatingAmps: 200,
        voltageV: 240,
        phases: 1,
        maxContinuousKw: '200',
        safetyMarginKw: '0',
        oversubscriptionRatio: '1',
        phaseConnections: null,
      },
    ]);
    dbState.results.set('circuits', [
      {
        id: 'cir_a',
        panelId: 'pnl_root',
        name: 'A',
        breakerRatingAmps: 100,
        maxContinuousKw: '60',
        phaseConnections: null,
        voltageV: null,
      },
    ]);
  });

  // Both stations hold an accepted limit: allocated, not reserved as unknown stations.
  const held = ['a', 'b'].map((id) => ({
    stationId: id.toUpperCase(),
    stationDbId: id,
    allocatedKw: 30,
    limit: { state: 'accepted' as const, commandId: `cmd-${id}`, sentKw: 30, mightKw: null },
  }));

  it('shares power equally while fleet charging is off', async () => {
    planMock.departureAwareAllocation.mockResolvedValue(null);
    const { allocations } = await computeSiteAllocation('sit_1', 'departure_aware', held);
    expect(byId(allocations)).toEqual(
      new Map([
        ['a', 30],
        ['b', 30],
      ]),
    );
  });

  it('folds the plan power of a session into the connector default of its EVSE (defaults only)', async () => {
    dbState.results.set('chargingStations', [
      {
        id: 'a',
        stationId: 'A',
        isOnline: true,
        loadPriority: 5,
        loadMinPowerKw: null,
        circuitId: 'cir_a',
        loadLimitMethod: 'evse_defaults_l1',
      },
    ]);
    dbState.results.set('connectors', [
      {
        stationId: 'a',
        evseDbId: 'ea1',
        evseNumber: 1,
        connectorType: 'Type2',
        maxPowerKw: '7.68',
        maxCurrentAmps: 32,
      },
      {
        stationId: 'a',
        evseDbId: 'ea2',
        evseNumber: 2,
        connectorType: 'Type2',
        maxPowerKw: '7.68',
        maxCurrentAmps: 32,
      },
    ]);
    dbState.results.set('chargingSessions', [
      {
        stationId: 'a',
        sessionId: 'ses_1',
        transactionId: 'tx-1',
        evseDbId: 'ea1',
        chargingKind: 'ac',
      },
      {
        stationId: 'a',
        sessionId: 'ses_2',
        transactionId: 'tx-2',
        evseDbId: 'ea2',
        chargingKind: 'ac',
      },
    ]);
    planMock.departureAwareAllocation.mockImplementation(
      async (ctx: { sessionPlanKw?: Map<string, number> }) => {
        ctx.sessionPlanKw?.set('ses_1', 0);
        ctx.sessionPlanKw?.set('ses_2', 3.6);
        return [{ stationId: 'A', stationDbId: 'a', allocatedKw: 15, currentDrawKw: 0 }];
      },
    );
    // Both defaults in force: the station is bounded, so the cycle allocates it.
    const inForce = (evseNumber: number) => ({
      evseNumber,
      unitId: null,
      kind: 'ac' as const,
      rateUnit: 'A' as const,
      limitA: 6,
      limitKw: 1.44,
      ratingKw: 7.68,
      limit: {
        state: 'accepted' as const,
        commandId: `d${String(evseNumber)}`,
        sentKw: 1.44,
        mightKw: 1.44,
      },
    });
    const previous = [
      {
        stationId: 'A',
        stationDbId: 'a',
        allocatedKw: 15,
        limit: { state: 'unknown' as const, mightKw: null },
        method: 'evse_defaults' as const,
        evseDefaults: [inForce(1), inForce(2)],
      },
    ];
    const result = await computeSiteAllocation('sit_1', 'departure_aware', previous, {
      replan: true,
    });
    const defaults = new Map((result.evseDefaults.get('a') ?? []).map((d) => [d.evseNumber, d]));
    // The plan holds ses_1 at 0 kW this slot: it waits at 0 A with no R3 pause (D12b,
    // 2026-12-09; the 6 A floor of the 2026-11-27 rule went out beside a 0 kW allocation and
    // passed the circuit), only the R4 follow record (LM-L1); ses_2 gets 15 A at 240 V.
    expect(defaults.get(1)?.limitA).toBe(0);
    expect(result.pauses?.get('a')).toEqual([planRecord('ses_1')]);
    expect(defaults.get(2)?.limitA).toBe(15);
    expect(defaults.get(2)?.reason).toBe('depot_plan');
  });

  it('sends a session the plan holds at 0 kW a TxProfile at 0 on a station limited per EVSE (D12b)', async () => {
    dbState.results.set('chargingStations', [
      {
        id: 'a',
        stationId: 'A',
        isOnline: true,
        loadPriority: 5,
        loadMinPowerKw: null,
        circuitId: 'cir_a',
        loadBalancingMode: 'evse',
      },
    ]);
    dbState.results.set('connectors', [
      {
        stationId: 'a',
        evseDbId: 'ea1',
        evseNumber: 1,
        connectorType: 'Type2',
        maxPowerKw: '7.68',
        maxCurrentAmps: 32,
      },
    ]);
    dbState.results.set('chargingSessions', [
      {
        stationId: 'a',
        sessionId: 'ses_1',
        transactionId: 'tx-1',
        evseDbId: 'ea1',
        chargingKind: 'ac',
      },
    ]);
    // As the planner allocates: a station with no session left on the tree gets none.
    const charging = (nodes: HierarchyNode[]): boolean =>
      nodes.some(
        (n) => n.stations.some((st) => (st.sessions ?? []).length > 0) || charging(n.children),
      );
    planMock.departureAwareAllocation.mockImplementation(
      async (ctx: { sessionPlanKw?: Map<string, number>; hierarchy: HierarchyNode[] }) => {
        ctx.sessionPlanKw?.set('ses_1', 0);
        return charging(ctx.hierarchy)
          ? [{ stationId: 'A', stationDbId: 'a', allocatedKw: 0, currentDrawKw: 0 }]
          : [];
      },
    );
    // Its station limit in force: the station is not reserved, so no retry carries it.
    const previous = [
      {
        stationId: 'A',
        stationDbId: 'a',
        allocatedKw: 7.68,
        limit: { state: 'accepted' as const, commandId: 'c1', sentKw: 7.68, mightKw: 7.68 },
      },
    ];
    const result = await computeSiteAllocation('sit_1', 'departure_aware', previous, {
      replan: true,
    });
    // Its only session waits at 0 A: one TxProfile at 0, the session's own limit.
    const limits = result.evseLimits.get('a') ?? [];
    expect(limits.map((l) => [l.sessionId, l.limitKw])).toEqual([['ses_1', 0]]);
    expect(result.pauses?.get('a')).toEqual([planRecord('ses_1')]);
  });

  it('LM-L1: ends a session the plan holds at 0 kW whose car ignores its 0', async () => {
    const nowMs = Date.parse('2026-12-09T12:00:00Z');
    const zeroAt = nowMs - 60_000;
    const acSession = (id: string, evseNumber: number, extra: object = {}) =>
      ({
        sessionId: id,
        transactionId: `tx-${id}`,
        evseNumber,
        evseDbId: `evs-${id}`,
        kind: 'ac',
        ratingKw: 7.68,
        ratingA: 32,
        tariffId: null,
        tariffMaxCurrentA: null,
        tariffLoadPriority: 5,
        phases: null,
        startedAt: new Date('2026-12-09T08:00:00Z'),
        ...extra,
      }) as never;
    const a = station({
      id: 'a',
      rateUnit: 'A',
      circuitVoltageV: 240,
      circuitPhases: 1,
      sessions: [
        acSession('ses_1', 1, { drawA: 6, drawAAtMs: zeroAt + 2_000 }),
        acSession('ses_2', 2),
      ],
    });
    planMock.departureAwareAllocation.mockImplementation(
      async (ctx: { sessionPlanKw?: Map<string, number> }) => {
        ctx.sessionPlanKw?.set('ses_1', 0);
        ctx.sessionPlanKw?.set('ses_2', 3.6);
        return [{ stationId: 'A', stationDbId: 'a', allocatedKw: 3.6, currentDrawKw: 0 }];
      },
    );
    const run = (pauses: object[]) =>
      allocateSite({
        siteId: 'sit_1',
        strategy: 'departure_aware',
        hierarchy: tree([a], 60, 200),
        stations: [a],
        previous: [
          {
            stationId: 'A',
            stationDbId: 'a',
            allocatedKw: 3.6,
            limit: {
              state: 'accepted',
              commandId: 'c1',
              sentKw: 3.6,
              mightKw: 3.6,
              acceptedAtMs: zeroAt + 1_000,
            },
            pauses,
          },
        ] as never,
        storedLimits: new Map(),
        energyAssets: 'read',
        nowMs,
        replan: true,
      });
    // The station limit accepted after the plan zero carries it; the first reading draws 6 A.
    const ended = await run([
      { sessionId: 'ses_1', pausedAtMs: zeroAt, rootSessionIds: [], held: false, plan: true },
    ]);
    expect(ended.sessionEnds?.map((e) => e.sessionId)).toEqual(['ses_1']);
    expect(ended.pauses?.get('a')?.[0]?.verdict).toBe('ignored');
    // A car that follows its 0 is not ended.
    const followed = await run([
      {
        sessionId: 'ses_1',
        pausedAtMs: zeroAt,
        rootSessionIds: [],
        held: false,
        plan: true,
        verdict: 'followed',
      },
    ]);
    expect(followed.sessionEnds).toEqual([]);
  });

  it('holds a unit box station balanced per EVSE by its EVSE defaults only (unit box merge)', async () => {
    planMock.departureAwareAllocation.mockResolvedValue(null);
    dbState.results.set('chargingStations', [
      {
        id: 'a',
        stationId: 'A',
        isOnline: true,
        loadPriority: 5,
        loadMinPowerKw: null,
        circuitId: 'cir_a',
        loadBalancingMode: 'evse',
        loadLimitMethod: 'evse_defaults_l1',
      },
    ]);
    dbState.results.set(
      'connectors',
      [1, 2].map((evseNumber) => ({
        stationId: 'a',
        evseDbId: `ea${String(evseNumber)}`,
        evseNumber,
        unitId: 'u1',
        connectorType: 'Type2',
        maxPowerKw: '22',
        maxCurrentAmps: 32,
      })),
    );
    dbState.results.set(
      'chargingSessions',
      [1, 2].map((evseNumber) => ({
        stationId: 'a',
        sessionId: `ses_${String(evseNumber)}`,
        transactionId: `tx-${String(evseNumber)}`,
        evseDbId: `ea${String(evseNumber)}`,
        chargingKind: 'ac',
      })),
    );
    dbState.results.set('stationUnitLoadBudgets', [
      {
        stationId: 'a',
        unitId: 'u1',
        kind: 'ac',
        maxCurrentA: '32.0',
        phases: 3,
        maxPowerKw: null,
      },
    ]);
    const inForce = (evseNumber: number) => ({
      evseNumber,
      unitId: 'u1',
      kind: 'ac' as const,
      rateUnit: 'A' as const,
      limitA: 6,
      limitKw: 1.44,
      ratingKw: 22,
      limit: {
        state: 'accepted' as const,
        commandId: `d${String(evseNumber)}`,
        sentKw: 1.44,
        mightKw: 1.44,
      },
    });
    const result = await computeSiteAllocation('sit_1', 'departure_aware', [
      {
        stationId: 'A',
        stationDbId: 'a',
        allocatedKw: 15,
        limit: { state: 'unknown' as const, mightKw: null },
        method: 'evse_defaults' as const,
        evseDefaults: [inForce(1), inForce(2)],
      },
    ]);
    expect(result.connectorStations.has('a')).toBe(true);
    expect(result.evseLimits.get('a') ?? []).toEqual([]);
    const defaults = result.evseDefaults.get('a') ?? [];
    expect(defaults.map((d) => [d.evseNumber, d.stackLevel])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    expect(defaults.reduce((sum, d) => sum + (d.limitA ?? 0), 0)).toBeLessThanOrEqual(25.6 + 1e-6);
  });

  it('uses the planned allocations and lets only the cycle replan', async () => {
    planMock.departureAwareAllocation.mockResolvedValue([
      { stationId: 'A', stationDbId: 'a', allocatedKw: 45, currentDrawKw: 0 },
      { stationId: 'B', stationDbId: 'b', allocatedKw: 15, currentDrawKw: 0 },
    ]);
    const log = makeLogger();
    const { allocations } = await computeSiteAllocation('sit_1', 'departure_aware', null, {
      replan: true,
      log,
    });
    expect(byId(allocations).get('a')).toBe(45);
    expect(planMock.departureAwareAllocation).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'sit_1', replan: true, log }),
    );
    await computeSiteAllocation('sit_1', 'departure_aware', null);
    expect(planMock.departureAwareAllocation).toHaveBeenLastCalledWith(
      expect.objectContaining({ replan: false }),
    );
  });

  it('falls back to equal share for the cycle when planning fails', async () => {
    planMock.departureAwareAllocation.mockRejectedValue(new Error('planner down'));
    const log = makeLogger();
    const { allocations } = await computeSiteAllocation('sit_1', 'departure_aware', held, {
      replan: true,
      log,
    });
    expect(byId(allocations).get('a')).toBe(30);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'sit_1' }),
      'Depot charging plan failed, sharing power equally',
    );
  });

  it('never asks the planner for other strategies', async () => {
    await computeSiteAllocation('sit_1', 'equal_share', null, { replan: true });
    expect(planMock.departureAwareAllocation).not.toHaveBeenCalled();
  });
});

describe('the cycle clears held depot plan profiles after the station limits', () => {
  function siteRows(strategy: string, applied: unknown, appliedAt: Date | null): void {
    dbState.results.set('siteLoadManagement', [
      { siteId: 'sit_1', strategy, appliedAllocations: applied, appliedAt, isEnabled: true },
    ]);
  }

  beforeEach(() => {
    planMock.departureAwareAllocation.mockResolvedValue([
      { stationId: 'A', stationDbId: 'a', allocatedKw: 30, currentDrawKw: 0 },
      { stationId: 'B', stationDbId: 'b', allocatedKw: 30, currentDrawKw: 0 },
    ]);
    planMock.clearDepotPlanProfiles.mockResolvedValue(0);
  });

  it('clears the held plan profiles of a departure-aware site, sending none', async () => {
    siteRows('departure_aware', null, null);
    await runLoadManagementCycle(makeLogger(), 'sit_1');
    expect(planMock.clearDepotPlanProfiles).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'sit_1' }),
    );
  });

  it('clears them also when the station limits did not change', async () => {
    siteRows(
      'departure_aware',
      [
        { stationId: 'A', stationDbId: 'a', allocatedKw: 30 },
        { stationId: 'B', stationDbId: 'b', allocatedKw: 30 },
      ],
      new Date(),
    );
    await runLoadManagementCycle(makeLogger(), 'sit_1');
    expect(planMock.clearDepotPlanProfiles).toHaveBeenCalledTimes(1);
  });

  it('clears what is left for other strategies too', async () => {
    siteRows('equal_share', null, null);
    await runLoadManagementCycle(makeLogger(), 'sit_1');
    expect(planMock.clearDepotPlanProfiles).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'sit_1' }),
    );
  });

  it('keeps the cycle going when the clear fails', async () => {
    planMock.clearDepotPlanProfiles.mockRejectedValue(new Error('db down'));
    siteRows('departure_aware', null, null);
    const log = makeLogger();
    await runLoadManagementCycle(log, 'sit_1');
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ siteId: 'sit_1' }),
      'Depot plan profiles not cleared, the next cycle tries again',
    );
    expect(log.error).not.toHaveBeenCalled();
  });
});
