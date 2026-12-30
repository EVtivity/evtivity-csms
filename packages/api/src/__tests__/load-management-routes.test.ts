// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';

const {
  siteChargingPlanViewMock,
  isFleetChargingEnabledMock,
  isFleetEnabledMock,
  requestHasPermissionMock,
} = vi.hoisted(() => ({
  siteChargingPlanViewMock: vi.fn(),
  isFleetChargingEnabledMock: vi.fn(() => Promise.resolve(true)),
  isFleetEnabledMock: vi.fn(() => Promise.resolve(true)),
  requestHasPermissionMock: vi.fn((_permission: string) => Promise.resolve(true)),
}));
import rateLimit from '@fastify/rate-limit';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// DB mock helpers
let dbResults: unknown[][] = [];
let dbCallIndex = 0;
function setupDbResults(...results: unknown[][]) {
  dbResults = results;
  dbCallIndex = 0;
}
function makeChain() {
  const chain: Record<string, unknown> = {};
  const methods = [
    'select',
    'from',
    'where',
    'orderBy',
    'limit',
    'offset',
    'innerJoin',
    'leftJoin',
    'groupBy',
    'values',
    'returning',
    'set',
    'onConflictDoUpdate',
    'delete',
    'insert',
    'update',
    'for',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  let awaited = false;
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    if (!awaited) {
      awaited = true;
      const r = dbResults[dbCallIndex] ?? [];
      dbCallIndex++;
      return Promise.resolve(r).then(resolve, reject);
    }
    return Promise.resolve([]).then(resolve, reject);
  };
  chain['catch'] = (reject?: (r: unknown) => unknown) => Promise.resolve([]).catch(reject);
  return chain;
}

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: (_request: unknown, permission: string) =>
    requestHasPermissionMock(permission) as unknown,
  authorize:
    () =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    },
  invalidatePermissionCache: vi.fn(),
}));

/** The values of every `set` of the next transaction. */
function captureSets(): Record<string, unknown>[] {
  const sets: Record<string, unknown>[] = [];
  vi.mocked(db.transaction).mockImplementationOnce((async (
    work: (tx: unknown) => Promise<unknown>,
  ) =>
    work({
      select: vi.fn(() => makeChain()),
      insert: vi.fn(() => makeChain()),
      update: vi.fn(() => {
        const chain = makeChain();
        chain['set'] = vi.fn((values: Record<string, unknown>) => {
          sets.push(values);
          return chain;
        });
        return chain;
      }),
    })) as never);
  return sets;
}

const { readUnitsWithoutRatingsMock } = vi.hoisted(() => ({
  readUnitsWithoutRatingsMock: vi.fn(async (_stationIds: string[]): Promise<unknown[]> => []),
}));

vi.mock('@evtivity/database', async () => ({
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: vi.fn(() => makeChain()),
        insert: vi.fn(() => makeChain()),
        update: vi.fn(() => makeChain()),
        delete: vi.fn(() => makeChain()),
      };
      return fn(tx);
    }),
  },
  siteLoadManagement: {},
  sites: { id: 'sites.id' },
  chargingStations: {},
  connectors: {},
  evses: {},
  circuits: {},
  panels: {},
  loadAllocationLog: {},
  loadAllocationEntries: {},
  unmanagedLoads: {},
  isFleetChargingEnabled: () => isFleetChargingEnabledMock() as unknown,
  isFleetEnabled: () => isFleetEnabledMock() as unknown,
  markSitePlanStale: (...args: unknown[]) => markSitePlanStaleMock(...args) as unknown,
  client: (...args: unknown[]) => clientQueryMock(...args) as unknown,
  setStationLoadLimitMethod: (...args: unknown[]) => setLimitMethodMock(...args) as unknown,
  setStationLoadBalancingMode: (...args: unknown[]) => setModeMock(...args) as unknown,
  setStationLoadSettings: (...args: unknown[]) => setSettingsMock(...args) as unknown,
  applyStationLimitEvent: (...args: unknown[]) => applyLimitEventMock(...args) as unknown,
  toIsoOrNull: (value: Date | string | null) =>
    value == null ? null : new Date(value).toISOString(),
  readUnitsWithoutRatings: readUnitsWithoutRatingsMock,
  parseUnboundBreach: (value: unknown) =>
    value != null && typeof (value as { since?: unknown }).since === 'string' ? value : null,
}));

vi.mock('../lib/charging-plan-view.js', async () => {
  const { z } = await import('zod');
  return {
    sitePlanItem: z
      .object({ planning: z.boolean().describe('Planning'), departures: z.array(z.unknown()) })
      .loose(),
    siteChargingPlanView: (...args: unknown[]) => siteChargingPlanViewMock(...args) as unknown,
  };
});

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  inArray: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
  between: vi.fn(),
  isNotNull: vi.fn(),
  isNull: vi.fn(),
}));

vi.mock('@evtivity/services/station-limit-check.service', () => ({
  stationLimitMethodStatuses: vi.fn(async (_sql: unknown, ids: string[]) =>
    Promise.resolve(new Map(ids.map((id) => [id, 'confirmed']))),
  ),
  stationLimitCheckPassedMethods: vi.fn(async (_sql: unknown, ids: string[]) =>
    Promise.resolve(new Map(ids.map((id) => [id, 'station_max']))),
  ),
}));
vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  isAllSiteUser: vi.fn().mockResolvedValue(true),
  invalidateSiteAccessCache: vi.fn(),
}));

vi.mock('@evtivity/services/load-management-site-allocation', () => ({
  computeSiteAllocation: vi.fn(async (siteId: string, strategy: string) => {
    const { getSitePowerStatus } = await import('@evtivity/services/load-management-site-status');
    const { buildSiteHierarchy } = await import('@evtivity/services/load-management-hierarchy');
    const { computeHierarchicalAllocation } =
      await import('@evtivity/load-rules/load-management-rules');
    const status = await getSitePowerStatus(siteId);
    const hierarchy = await buildSiteHierarchy(siteId, status.stations);
    const allocations =
      hierarchy.length > 0 ? computeHierarchicalAllocation(hierarchy, strategy as never) : [];
    return {
      status,
      hierarchy,
      managed: [],
      reservedKw: new Map(),
      allocations,
      evseLimits: new Map(),
      evseDefaults: new Map(),
      connectorStations: new Set<string>(),
      retries: [],
      heldStations: new Set<string>(),
      storedLimits: new Map(),
      holdRaises: false,
    };
  }),
}));

vi.mock('@evtivity/load-rules/load-management-rules', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/load-rules/load-management-rules')>()),
  nodeCapacityKw: (node: { maxContinuousKw: number; safetyMarginKw: number }) =>
    node.maxContinuousKw - node.safetyMarginKw,
  computeHierarchicalAllocation: vi.fn().mockReturnValue([
    {
      stationDbId: 'sit_000000000001',
      allocatedKw: 45,
      stationId: 'STATION-001',
      currentDrawKw: 25,
    },
  ]),
}));

vi.mock('@evtivity/services/load-management-send', () => ({
  clearLoadManagementProfiles: vi.fn().mockResolvedValue(true),
}));

vi.mock('@evtivity/services/load-management-plan-bridge', () => ({
  clearPlanProfilesOnDisable: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@evtivity/load-rules/load-limit-failures', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/load-rules/load-limit-failures')>()),
  entriesAfterConfigSave: vi.fn((locked: unknown) => locked),
}));

vi.mock('@evtivity/load-rules/load-limit-records', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/load-rules/load-limit-records')>()),
  parseAppliedAllocations: vi.fn(() => null),
}));

vi.mock('@evtivity/services/load-management-site-status', () => ({
  stationConnectedKw: vi.fn(() => 0),
  stationConnectedParts: vi.fn(() => ({ totalKw: 0, evses: [], units: [] })),
  getSitePowerStatus: vi.fn().mockResolvedValue({
    totalDrawKw: 50,
    stations: [
      {
        id: 'sit_000000000001',
        stationId: 'STATION-001',
        circuitId: null,
        currentDrawKw: 25,
        maxPowerKw: 50,
        loadPriority: 5,
        isOnline: true,
        hasActiveSession: true,
        minPowerKw: 0,
        rateUnit: 'W',
        ocpp2x: true,
        ocppProtocol: 'ocpp2.1',
      },
      {
        id: 'sit_000000000002',
        stationId: 'STATION-002',
        circuitId: null,
        currentDrawKw: 25,
        maxPowerKw: 50,
        loadPriority: 3,
        isOnline: true,
        hasActiveSession: false,
        minPowerKw: 0,
        rateUnit: 'W',
      },
    ],
  }),
}));

vi.mock('@evtivity/services/load-management-hierarchy', () => ({
  buildSiteHierarchy: vi.fn().mockResolvedValue([]),
}));

const siteAuditMock = vi.fn().mockResolvedValue(undefined);
const setLimitMethodMock = vi.fn();
const setModeMock = vi.fn();
const setSettingsMock = vi.fn();
const MODE_WRITE = {
  stationOcppId: 'STATION-001',
  modeBefore: 'station',
  methodBefore: null,
};
const STATION_KIND = { method: null, balancing_mode: 'station', unit_box_budgets: false };
const clientQueryMock = vi.fn().mockResolvedValue([STATION_KIND]);
const applyLimitEventMock = vi.fn().mockResolvedValue(true);
const markSitePlanStaleMock = vi.fn().mockResolvedValue(true);
const stationAuditMock = vi.fn().mockResolvedValue(undefined);
vi.mock('../lib/load-management-audit.js', () => ({
  writeSiteLoadManagementAudit: (...args: unknown[]) => siteAuditMock(...args) as Promise<void>,
  writeStationLoadAudit: (...args: unknown[]) => stationAuditMock(...args) as Promise<void>,
}));

import { db } from '@evtivity/database';
import { registerAuth } from '../plugins/auth.js';
import { frameworkClientError } from '../lib/framework-error.js';
import { loadManagementRoutes } from '../routes/load-management.js';
import { clearLoadManagementProfiles } from '@evtivity/services/load-management-send';
import { clearPlanProfilesOnDisable } from '@evtivity/services/load-management-plan-bridge';
import { computeSiteAllocation } from '@evtivity/services/load-management-site-allocation';
import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';

const VALID_SITE_ID = 'sit_000000000001';
const VALID_STATION_ID = 'sta_000000000001';
const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  loadManagementRoutes(app);
  await app.ready();
  return app;
}

describe('Load management routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    siteAuditMock.mockClear();
    stationAuditMock.mockClear();
  });

  // --- Auth requirements ---

  it('GET /v1/sites/:id/load-management returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/sites/${VALID_SITE_ID}/load-management`,
    });
    expect(response.statusCode).toBe(401);
  });

  it('PUT /v1/sites/:id/load-management returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      payload: { strategy: 'equal_share', isEnabled: true },
    });
    expect(response.statusCode).toBe(401);
  });

  it('PATCH /v1/sites/:id/stations/:stationId/load-priority returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-priority`,
      payload: { loadPriority: 5 },
    });
    expect(response.statusCode).toBe(401);
  });

  it('GET /v1/sites/:id/load-management/history returns 401 without auth', async () => {
    const response = await app.inject({
      method: 'GET',
      url: `/sites/${VALID_SITE_ID}/load-management/history`,
    });
    expect(response.statusCode).toBe(401);
  });

  // --- Schema validation ---

  it('PUT /v1/sites/:id/load-management rejects a missing body', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(400);
  });

  it('PUT /v1/sites/:id/load-management rejects invalid strategy', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
      payload: { strategy: 'invalid_strategy', isEnabled: true },
    });
    expect(response.statusCode).toBe(400);
  });

  it('PATCH load-priority rejects priority outside range', async () => {
    const response = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-priority`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadPriority: 0 },
    });
    expect(response.statusCode).toBe(400);
  });

  // --- Happy paths ---

  it('GET /v1/sites/:id/load-management returns config, hierarchy, and stations', async () => {
    setupDbResults([
      {
        siteId: VALID_SITE_ID,
        strategy: 'equal_share',
        isEnabled: true,
        departureBufferMinutes: 30,
      },
    ]);
    const unit = {
      stationDbId: 'sta_1',
      stationId: 'CS-1',
      unitId: 'unt_1',
      unitName: 'Box 1',
      evseNumbers: [2],
    };
    readUnitsWithoutRatingsMock.mockResolvedValueOnce([unit]);
    const response = await app.inject({
      method: 'GET',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.unitsWithoutRatings).toEqual([unit]);
    expect(readUnitsWithoutRatingsMock.mock.calls[0]?.[0]).toEqual(
      (body.stations as { id: string }[]).map((st) => st.id),
    );
    expect(body).toHaveProperty('config');
    expect(body).toHaveProperty('hierarchy');
    expect(body).toHaveProperty('stations');
    expect(body.config.strategy).toBe('equal_share');
    expect(body.config.isEnabled).toBe(true);
    expect(Array.isArray(body.hierarchy)).toBe(true);
    expect(Array.isArray(body.stations)).toBe(true);
    for (const st of body.stations as Array<Record<string, unknown>>) {
      expect(st['limitCheckStatus']).toBe('confirmed');
      expect(st['limitCheckPassedMethod']).toBe('station_max');
      expect(st['limitRefusalBackoff']).toBe(false);
    }
    // The protocol itself, null while not known: an unknown protocol is not taken for 1.6.
    const byId = new Map(
      (body.stations as Array<Record<string, unknown>>).map((st) => [st['stationId'], st]),
    );
    expect(byId.get('STATION-001')?.['ocppProtocol']).toBe('ocpp2.1');
    expect(byId.get('STATION-002')?.['ocppProtocol']).toBeNull();
    // NODE_ENV test allows simulated battery and solar readings.
    expect(body.simulatedEnergyAssetsAllowed).toBe(true);
  });

  describe('per-EVSE balancing', () => {
    const cappedStation = {
      id: VALID_STATION_ID,
      stationId: 'STATION-001',
      circuitId: 'cir_1',
      currentDrawKw: 4,
      phasePowerKw: null,
      maxPowerKw: 22,
      loadPriority: 5,
      isOnline: true,
      hasActiveSession: true,
      departureTime: null,
      minPowerKw: 0,
      rateUnit: 'A' as const,
      profileId: 1_000_000_000,
      balancingMode: 'station' as const,
      sessions: [
        {
          sessionId: 'ses_1',
          transactionId: 'tx-1',
          evseDbId: 'evs_1',
          evseNumber: 1,
          unitId: null,
          kind: 'ac' as const,
          ratingKw: 22,
          ratingA: 32,
          tariffId: 'trf_1',
          tariffMaxCurrentA: 6,
          tariffLoadPriority: 5,
          phases: null,
          startedAt: new Date('2026-11-24T10:00:00Z'),
        },
      ],
    };
    const limit = {
      sessionId: 'ses_1',
      transactionId: 'tx-1',
      evseNumber: 1,
      unitId: null,
      kind: 'ac' as const,
      limitA: 6,
      limitKw: 4.14,
      phases: 3,
      reason: 'tariff_limit' as const,
      paused: false,
    };
    function allocation(
      enabledStations: boolean,
      allocations: Array<{
        stationId: string;
        stationDbId: string;
        allocatedKw: number;
        currentDrawKw: number;
        limitedBy?: 'circuit_limit';
      }> = [],
      reservedKw = new Map<string, number>(),
      phaseConnections: string | null = null,
    ) {
      vi.mocked(computeSiteAllocation).mockResolvedValueOnce({
        status: { totalDrawKw: 4, stations: [cappedStation] },
        hierarchy: [
          {
            type: 'circuit',
            id: 'cir_1',
            name: 'Circuit',
            maxContinuousKw: 22,
            safetyMarginKw: 0,
            unmanagedLoadKw: 0,
            currentDrawKw: 4,
            stations: [cappedStation],
            children: [],
            phases: 3,
            breakerRatingAmps: 32,
            voltageV: 230,
            oversubscriptionRatio: 1,
            phaseConnections,
            phaseLoad: null,
            perPhaseCapacityKw: null,
          },
        ],
        managed: enabledStations ? [cappedStation] : [],
        reservedKw,
        allocations,
        baseKw: new Map(),
        creditValidToMs: null,
        evseLimits: new Map([[VALID_STATION_ID, [limit]]]),
        evseDefaults: new Map(),
        connectorStations: new Set<string>(),
        retries: [],
        heldStations: new Set<string>(),
        storedLimits: new Map(),
        holdRaises: false,
        waitingSessionIds: ['ses_1'],
      });
    }

    it('GET shows the modes, the EVSE limits and whether tariff limits are enforced', async () => {
      setupDbResults([
        {
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: true,
          departureBufferMinutes: 30,
        },
      ]);
      allocation(true);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const station = JSON.parse(res.body).stations[0];
      expect(station).toMatchObject({
        balancingMode: 'station',
        effectiveBalancingMode: 'evse',
        tariffLimitsNotEnforced: false,
      });
      expect(station.evseLimits).toEqual([
        {
          evseNumber: 1,
          unitId: null,
          kind: 'ac',
          limitA: 6,
          limitKw: 4.14,
          phases: 3,
          reason: 'tariff_limit',
          paused: false,
          phaseSwitchingSupported: false,
          phaseToUse: null,
          sessionId: 'ses_1',
          idle: false,
          awaitingReading: false,
          limitAt: null,
          profileId: null,
          profile: null,
        },
      ]);
      expect(station.limitStatus).toEqual([]);
    });

    it('GET names what held the allocation and the inputs of the limit in A', async () => {
      setupDbResults([
        {
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: true,
          departureBufferMinutes: 30,
        },
      ]);
      allocation(true, [
        {
          stationId: 'STATION-001',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 11.04,
          currentDrawKw: 4,
          limitedBy: 'circuit_limit',
        },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      const station = body.stations[0];
      expect(station.allocatedLimitKw).toBe(11.04);
      expect(station.allocationLimitedBy).toBe('circuit_limit');
      expect(station.stationLimit).toMatchObject({ limitA: 16, voltageV: 230, phases: 3 });
      expect(body.hierarchy[0]).toMatchObject({ capacityKw: 22, ownFixedKw: 0 });
    });

    it.each([
      // The amperes the station was sent, from the phases its circuit has.
      ['L1', 5, 21.7, 1],
      ['L1L2', 5, 12.5, 2],
      [null, 5, 7.2, 3],
    ])('GET shows the sent limit in A on circuit %s', async (phases, kw, limitA, count) => {
      setupDbResults([
        {
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: true,
          departureBufferMinutes: 30,
        },
      ]);
      allocation(
        true,
        [
          {
            stationId: 'STATION-001',
            stationDbId: VALID_STATION_ID,
            allocatedKw: kw,
            currentDrawKw: 4,
          },
        ],
        new Map(),
        phases,
      );
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode, res.body).toBe(200);
      const { stationLimit } = JSON.parse(res.body).stations[0];
      expect(stationLimit).toMatchObject({ limitA, phases: count });
      const [schedule] = stationLimit.profile.chargingProfile.chargingSchedule;
      expect(schedule.chargingSchedulePeriod[0].limit).toBe(limitA);
    });

    it('GET names a reserved station as reserved, and nothing without an allocation', async () => {
      setupDbResults([
        {
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: true,
          departureBufferMinutes: 30,
        },
      ]);
      allocation(true, [], new Map([[VALID_STATION_ID, 22]]));
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(JSON.parse(res.body).stations[0]).toMatchObject({
        allocatedLimitKw: 22,
        limitReserved: true,
        allocationLimitedBy: 'reserved',
      });

      setupDbResults([
        {
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: false,
          departureBufferMinutes: 30,
        },
      ]);
      allocation(false);
      const off = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(JSON.parse(off.body).stations[0]).toMatchObject({
        allocatedLimitKw: null,
        allocationLimitedBy: null,
      });
    });

    async function getWithApplied(entries: unknown[]): Promise<Array<Record<string, unknown>>> {
      const station = await getStationWithApplied(entries);
      return station['evseLimits'] as Array<Record<string, unknown>>;
    }

    async function getStationWithApplied(entries: unknown[]): Promise<Record<string, unknown>> {
      const actual = await vi.importActual<
        typeof import('@evtivity/load-rules/load-limit-records')
      >('@evtivity/load-rules/load-limit-records');
      vi.mocked(parseAppliedAllocations).mockImplementation(actual.parseAppliedAllocations);
      try {
        setupDbResults([
          {
            siteId: VALID_SITE_ID,
            strategy: 'equal_share',
            isEnabled: true,
            departureBufferMinutes: 30,
            appliedAllocations: entries,
          },
        ]);
        allocation(true);
        const res = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/load-management`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode).toBe(200);
        return JSON.parse(res.body).stations[0] as Record<string, unknown>;
      } finally {
        vi.mocked(parseAppliedAllocations).mockImplementation(() => null);
      }
    }

    function evseDefaultsEntry(method: 'evse_defaults' | undefined) {
      const defaultOf = (evseNumber: number, limitA: number) => ({
        evseNumber,
        unitId: 'unt_box2',
        kind: 'ac',
        limitA,
        limitKw: limitA * 0.69,
        rateUnit: 'A',
        stackLevel: 1,
      });
      return [
        {
          stationId: 'CS-1',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 8.28,
          ...(method != null ? { method } : {}),
          evseDefaults: [defaultOf(1, 6), defaultOf(4, 0), defaultOf(3, 6)],
        },
      ];
    }

    it('GET marks a paused session paused, but not one the depot plan holds at 0 A', async () => {
      const entry = (plan: boolean) => [
        {
          stationId: 'CS-1',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 0,
          pauses: [
            {
              sessionId: 'ses_1',
              pausedAtMs: Date.now() - 60_000,
              rootSessionIds: [],
              held: false,
              ...(plan ? { plan: true } : {}),
            },
          ],
        },
      ];
      const pausedOf = async (plan: boolean) =>
        ((await getStationWithApplied(entry(plan)))['sessions'] as Array<Record<string, unknown>>)
          .filter((s) => s['sessionId'] === 'ses_1')
          .map((s) => ({ paused: s['paused'], waiting: s['waiting'] }));
      expect(await pausedOf(false)).toEqual([{ paused: true, waiting: false }]);
      // Without a pause of its own, a session that waits for limits is marked as waiting.
      expect(await pausedOf(true)).toEqual([{ paused: false, waiting: true }]);
    });

    it('GET gives the station limit status from the stored records', async () => {
      const refused = await getStationWithApplied([
        {
          stationId: 'CS-1',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 5,
          limit: {
            state: 'refused',
            commandId: 'cmd-1',
            sentKw: 5,
            mightKw: null,
            refusals: 1,
            retryAfterMs: Date.now() + 30_000,
          },
        },
      ]);
      expect(refused['limitStatus']).toEqual([{ state: 'refused_retrying', severity: 'warning' }]);
      const awaiting = await getStationWithApplied([
        {
          stationId: 'CS-1',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 5,
          limit: { state: 'awaiting', commandId: 'cmd-2', sentKw: 5, mightKw: 8 },
        },
      ]);
      expect(awaiting['limitStatus']).toEqual([
        { state: 'waiting_for_reply', severity: 'neutral' },
      ]);
      const inForce = await getStationWithApplied([
        {
          stationId: 'CS-1',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 5,
          limit: { state: 'accepted', commandId: 'cmd-3', sentKw: 5, mightKw: 5 },
        },
      ]);
      expect(inForce['limitStatus']).toEqual([]);
    });

    it('GET marks an EVSE default lowered and not yet proven by a reading', async () => {
      const nowMs = Date.now();
      const record = (sentKw: number, extra: Record<string, unknown> = {}) => ({
        state: 'accepted',
        commandId: `cmd-${String(sentKw)}`,
        sentKw,
        mightKw: sentKw,
        sentAtMs: nowMs - 6_000,
        acceptedAtMs: nowMs - 5_000,
        ...extra,
      });
      const [entry] = evseDefaultsEntry('evse_defaults');
      const withRecords = {
        ...entry,
        evseDefaults: entry?.evseDefaults.map((d) =>
          d.evseNumber === 3
            ? // Lowered from 11 kW for a running session, no reading since the acceptance.
              { ...d, limit: record(d.limitKw, { priorLimitKw: 11, sessionStartKw: 11 }) }
            : d.evseNumber === 4
              ? // Lowered too, but a reading after the acceptance shows the car follows.
                {
                  ...d,
                  limit: record(d.limitKw, {
                    priorLimitKw: 11,
                    sessionStartKw: 11,
                    reading: { kw: 0, atMs: nowMs - 1_000 },
                  }),
                }
              : { ...d, limit: record(d.limitKw) },
        ),
      };
      const limits = await getWithApplied([withRecords]);
      expect(limits.map((l) => [l['evseNumber'], l['awaitingReading']])).toEqual([
        [1, false],
        [3, true],
        [4, false],
      ]);
    });

    it('GET names the stations a held raise waits for in the limit status', async () => {
      const actual = await vi.importActual<
        typeof import('@evtivity/load-rules/load-limit-records')
      >('@evtivity/load-rules/load-limit-records');
      vi.mocked(parseAppliedAllocations).mockImplementation(actual.parseAppliedAllocations);
      const stationOf = (id: string, stationId: string) => ({
        ...cappedStation,
        id,
        stationId,
        sessions: [],
      });
      const a = stationOf('sta_a', 'STATION-A');
      const b = stationOf('sta_b', 'STATION-B');
      const c = stationOf('sta_c', 'STATION-C');
      const d = stationOf('sta_d', 'STATION-D');
      const circuit = (id: string, stations: unknown[]) => ({
        type: 'circuit',
        id,
        name: id,
        maxContinuousKw: 22,
        safetyMarginKw: 0,
        unmanagedLoadKw: 0,
        currentDrawKw: 0,
        stations,
        children: [],
        phases: 3,
        breakerRatingAmps: 32,
        voltageV: 230,
        oversubscriptionRatio: 1,
        phaseConnections: null,
        phaseLoad: null,
        perPhaseCapacityKw: null,
      });
      const accepted = (stationDbId: string, stationId: string, kw: number) => ({
        stationId,
        stationDbId,
        allocatedKw: kw,
        limit: { state: 'accepted', commandId: `cmd-${stationDbId}`, sentKw: kw, mightKw: kw },
      });
      try {
        setupDbResults([
          {
            siteId: VALID_SITE_ID,
            strategy: 'equal_share',
            isEnabled: true,
            departureBufferMinutes: 30,
            appliedAllocations: [
              accepted('sta_a', 'STATION-A', 11),
              accepted('sta_b', 'STATION-B', 5),
              accepted('sta_c', 'STATION-C', 5),
              accepted('sta_d', 'STATION-D', 5),
            ],
          },
        ]);
        vi.mocked(computeSiteAllocation).mockResolvedValueOnce({
          status: { totalDrawKw: 0, stations: [a, b, c, d] },
          hierarchy: [circuit('cir_1', [a, b, d]), circuit('cir_2', [c])],
          managed: [a, b, c, d],
          reservedKw: new Map(),
          allocations: [
            { stationId: 'STATION-A', stationDbId: 'sta_a', allocatedKw: 4, currentDrawKw: 0 },
            // b and c are raised from 5 kW, d keeps its 5 kW; c is not held.
            { stationId: 'STATION-B', stationDbId: 'sta_b', allocatedKw: 9, currentDrawKw: 0 },
            { stationId: 'STATION-C', stationDbId: 'sta_c', allocatedKw: 9, currentDrawKw: 0 },
            { stationId: 'STATION-D', stationDbId: 'sta_d', allocatedKw: 5, currentDrawKw: 0 },
          ],
          baseKw: new Map(),
          creditValidToMs: null,
          evseLimits: new Map(),
          evseDefaults: new Map(),
          connectorStations: new Set<string>(),
          retries: [],
          heldStations: new Set<string>(),
          storedLimits: new Map(),
          holdRaises: false,
          raiseHeld: new Set(['sta_b', 'sta_d']),
          raiseHeldBeside: new Map([
            ['sta_b', ['sta_a']],
            ['sta_d', ['sta_a']],
          ]),
        } as never);
        const res = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/load-management`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode).toBe(200);
        const waits = new Map(
          (JSON.parse(res.body).stations as Array<Record<string, unknown>>).map((st) => [
            st['stationId'],
            (st['limitStatus'] as Array<{ state: string; stations?: string[] }>)
              .filter((issue) => issue.state === 'raise_waiting')
              .flatMap((issue) => issue.stations ?? []),
          ]),
        );
        expect(Object.fromEntries(waits)).toEqual({
          'STATION-A': [],
          'STATION-B': ['STATION-A'],
          // Raised but not held, and held but not raised: nothing waits.
          'STATION-C': [],
          'STATION-D': [],
        });
      } finally {
        vi.mocked(parseAppliedAllocations).mockImplementation(() => null);
      }
    });

    it('GET adds the idle EVSEs of a station on EVSE Default Limits with their default', async () => {
      const limits = await getWithApplied(evseDefaultsEntry('evse_defaults'));
      expect(limits.map((l) => [l['evseNumber'], l['idle']])).toEqual([
        [1, false],
        [3, true],
        [4, true],
      ]);
      expect(limits[1]).toMatchObject({
        evseNumber: 3,
        unitId: 'unt_box2',
        kind: 'ac',
        limitA: 6,
        limitKw: 6 * 0.69,
        phases: null,
        reason: 'evse_default',
        paused: false,
        phaseSwitchingSupported: false,
        phaseToUse: null,
        idle: true,
        rateUnit: 'A',
        limitAt: null,
        profileId: 1_000_000_004,
        profile: {
          evseId: 3,
          chargingProfile: {
            id: 1_000_000_004,
            stackLevel: 1,
            chargingProfilePurpose: 'TxDefaultProfile',
            chargingProfileKind: 'Absolute',
            chargingSchedule: [
              {
                startSchedule: expect.any(String) as string,
                chargingRateUnit: 'A',
                chargingSchedulePeriod: [{ startPeriod: 0, limit: 6 }],
              },
            ],
          },
        },
      });
      expect(limits[2]).toMatchObject({
        evseNumber: 4,
        limitA: 0,
        idle: true,
        profileId: 1_000_000_005,
      });
    });

    it('GET shows a charging EVSE on EVSE Default Limits as charging, with its reason and session', async () => {
      const actual = await vi.importActual<
        typeof import('@evtivity/load-rules/load-limit-records')
      >('@evtivity/load-rules/load-limit-records');
      vi.mocked(parseAppliedAllocations).mockImplementation(actual.parseAppliedAllocations);
      const onDefaults = {
        ...cappedStation,
        limitMethod: 'evse_defaults_l1' as const,
        sessions: cappedStation.sessions.map((x) => ({ ...x, evseNumber: 3 })),
      };
      try {
        setupDbResults([
          {
            siteId: VALID_SITE_ID,
            strategy: 'equal_share',
            isEnabled: true,
            departureBufferMinutes: 30,
            appliedAllocations: evseDefaultsEntry('evse_defaults'),
          },
        ]);
        vi.mocked(computeSiteAllocation).mockResolvedValueOnce({
          status: { totalDrawKw: 4, stations: [onDefaults] },
          hierarchy: [
            {
              type: 'circuit',
              id: 'cir_1',
              name: 'Circuit',
              maxContinuousKw: 22,
              safetyMarginKw: 0,
              unmanagedLoadKw: 0,
              currentDrawKw: 4,
              stations: [onDefaults],
              children: [],
              phases: 3,
              breakerRatingAmps: 32,
              voltageV: 230,
              oversubscriptionRatio: 1,
              phaseConnections: null,
              phaseLoad: null,
              perPhaseCapacityKw: null,
            },
          ],
          managed: [onDefaults],
          reservedKw: new Map(),
          allocations: [],
          baseKw: new Map(),
          creditValidToMs: null,
          evseLimits: new Map(),
          // The cycle held EVSE 3 to its tariff; the record of EVSE 1 names none.
          evseDefaults: new Map([
            [
              VALID_STATION_ID,
              [
                {
                  evseNumber: 3,
                  unitId: 'unt_box2',
                  kind: 'ac' as const,
                  limitA: 6,
                  limitKw: 4.14,
                  rateUnit: 'A' as const,
                  stackLevel: 1 as const,
                  ratingKw: 22,
                  reason: 'tariff_limit' as const,
                },
              ],
            ],
          ]),
          connectorStations: new Set<string>([VALID_STATION_ID]),
          retries: [],
          heldStations: new Set<string>(),
          storedLimits: new Map(),
          holdRaises: false,
        });
        const res = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/load-management`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode).toBe(200);
        const station = JSON.parse(res.body).stations[0] as Record<string, unknown>;
        // No connector ratings read: the station max falls back to the rated sum.
        expect(station['stationMaxKw']).toBe(22);
        expect(station['maxPowerKw']).toBe(22);
        const limits = station['evseLimits'] as Array<Record<string, unknown>>;
        expect(limits.map((l) => [l['evseNumber'], l['idle'], l['reason']])).toEqual([
          [1, true, 'evse_default'],
          [3, false, 'tariff_limit'],
          [4, true, 'evse_default'],
        ]);
        expect(limits[1]).toMatchObject({ sessionId: 'ses_1', limitA: 6 });
        expect(limits[0]).not.toHaveProperty('sessionId');
      } finally {
        vi.mocked(parseAppliedAllocations).mockImplementation(() => null);
      }
    });

    it('GET derives the TxProfile id of a session EVSE limit from its transaction', async () => {
      const limits = await getWithApplied([
        {
          stationId: 'STATION-001',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 4.14,
          evses: [
            {
              sessionId: 'ses_1',
              transactionId: 'tx-1',
              evseNumber: 1,
              kind: 'ac',
              limitKw: 4.14,
              limitA: 6,
              phases: 3,
              rateUnit: 'A',
            },
          ],
        },
      ]);
      expect(limits[0]).toMatchObject({
        evseNumber: 1,
        sessionId: 'ses_1',
        profileId: 1257997884,
        profile: {
          evseId: 1,
          chargingProfile: {
            id: 1257997884,
            stackLevel: 1,
            chargingProfilePurpose: 'TxProfile',
            chargingProfileKind: 'Absolute',
            transactionId: 'tx-1',
            chargingSchedule: [
              {
                startSchedule: expect.any(String) as string,
                chargingRateUnit: 'A',
                chargingSchedulePeriod: [{ startPeriod: 0, limit: 6, numberPhases: 3 }],
              },
            ],
          },
        },
      });
    });

    it('GET reports the state of each limit record, so the CSMS waits for the replies', async () => {
      const awaiting = await getStationWithApplied([
        {
          stationId: 'STATION-001',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 11.04,
          limit: { state: 'awaiting', commandId: 'cmd-1', sentKw: 11.04, mightKw: 11.04 },
        },
      ]);
      expect(awaiting['limitRecords']).toEqual({
        kind: 'station_limit',
        records: [{ evseNumber: 0, status: 'awaiting' }],
      });
      const defaults = await getStationWithApplied(evseDefaultsEntry('evse_defaults'));
      expect(defaults['limitRecords']).toEqual({
        kind: 'evse_defaults',
        records: [
          { evseNumber: 1, status: 'unknown' },
          { evseNumber: 4, status: 'unknown' },
          { evseNumber: 3, status: 'unknown' },
        ],
      });
      // No entry: load management sends the station nothing yet.
      expect((await getStationWithApplied([]))['limitRecords']).toBeNull();
    });

    it('GET adds no idle EVSE to a station on the whole-station limit', async () => {
      const limits = await getWithApplied(evseDefaultsEntry(undefined));
      expect(limits).toHaveLength(1);
      expect(limits[0]).toMatchObject({ evseNumber: 1, idle: false });
    });

    it('GET shows the unbound breach by OCPP id only while load management is on', async () => {
      const breach = {
        since: '2026-11-27T10:00:00.000Z',
        nodes: [
          {
            nodeId: 'cir_1',
            nodeName: 'Circuit',
            nodeType: 'circuit',
            stationDbIds: [VALID_STATION_ID, 'sta_unknown00001'],
          },
        ],
      };
      const get = async (
        isEnabled: boolean,
        unboundBreach: unknown,
        appliedAllocations: unknown = null,
      ) => {
        setupDbResults([
          {
            siteId: VALID_SITE_ID,
            strategy: 'equal_share',
            isEnabled,
            departureBufferMinutes: 30,
            unboundBreach,
            appliedAllocations,
          },
        ]);
        allocation(isEnabled);
        const res = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/load-management`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(res.statusCode).toBe(200);
        return JSON.parse(res.body).unboundBreach as unknown;
      };
      const nodes = [
        {
          nodeId: 'cir_1',
          nodeName: 'Circuit',
          nodeType: 'circuit',
          stationIds: ['STATION-001', 'sta_unknown00001'],
        },
      ];
      // Without a record the limits were never sent. A station the site status no longer
      // knows is left out of the stations list, never shown by its internal id.
      expect(await get(true, breach)).toEqual({
        since: breach.since,
        nodes,
        stations: [
          { stationId: 'STATION-001', limits: [{ evseNumber: null, reason: 'never_sent' }] },
        ],
      });
      // A station on EVSE defaults names each EVSE with no bound and why (issue 76).
      const evseDefault = (evseNumber: number, limit: unknown) => ({
        evseNumber,
        unitId: null,
        kind: 'ac',
        limitA: 6,
        limitKw: 4.14,
        rateUnit: 'A',
        stackLevel: 0,
        ratingKw: 22,
        limit,
      });
      const actual = await vi.importActual<
        typeof import('@evtivity/load-rules/load-limit-records')
      >('@evtivity/load-rules/load-limit-records');
      vi.mocked(parseAppliedAllocations).mockImplementation(actual.parseAppliedAllocations);
      const withRecords = (await get(true, breach, [
        {
          stationId: 'STATION-001',
          stationDbId: VALID_STATION_ID,
          allocatedKw: 8.28,
          method: 'evse_defaults',
          limit: { state: 'unknown', mightKw: null },
          evseDefaults: [
            evseDefault(1, { state: 'accepted', commandId: 'a', sentKw: 4.14, mightKw: 4.14 }),
            evseDefault(2, { state: 'refused', commandId: 'b', sentKw: 4.14, mightKw: null }),
          ],
        },
      ])) as { stations: unknown[] };
      vi.mocked(parseAppliedAllocations).mockImplementation(() => null);
      expect(withRecords.stations[0]).toEqual({
        stationId: 'STATION-001',
        limits: [{ evseNumber: 2, reason: 'refused' }],
      });
      expect(await get(false, breach)).toBeNull();
      expect(await get(true, { since: breach.since, nodes: [] })).toBeNull();
      expect(await get(true, null)).toBeNull();
    });

    it('GET shows phase switching of the EVSE and the phase its car is sent to', async () => {
      setupDbResults([
        {
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: true,
          departureBufferMinutes: 30,
        },
      ]);
      const switching = {
        ...cappedStation,
        sessions: cappedStation.sessions.map((x) => ({ ...x, phaseSwitching: true })),
      };
      vi.mocked(computeSiteAllocation).mockResolvedValueOnce({
        status: { totalDrawKw: 4, stations: [switching] },
        hierarchy: [
          {
            type: 'circuit',
            id: 'cir_1',
            name: 'Circuit',
            maxContinuousKw: 22,
            safetyMarginKw: 0,
            unmanagedLoadKw: 0,
            currentDrawKw: 4,
            stations: [switching],
            children: [],
            phases: 3,
            breakerRatingAmps: 32,
            voltageV: 230,
            oversubscriptionRatio: 1,
            phaseConnections: null,
            phaseLoad: null,
            perPhaseCapacityKw: null,
          },
        ],
        managed: [switching],
        reservedKw: new Map(),
        allocations: [],
        baseKw: new Map(),
        creditValidToMs: null,
        evseLimits: new Map([[VALID_STATION_ID, [{ ...limit, phases: 1, phaseToUse: 2 }]]]),
        evseDefaults: new Map(),
        connectorStations: new Set<string>(),
        retries: [],
        heldStations: new Set<string>(),
        storedLimits: new Map(),
        holdRaises: false,
      });
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).stations[0].evseLimits[0]).toMatchObject({
        phases: 1,
        phaseSwitchingSupported: true,
        phaseToUse: 2,
      });
    });

    it('GET leaves out session ids without sessions:read and the warning without pricing:read', async () => {
      requestHasPermissionMock.mockImplementation((permission: string) =>
        Promise.resolve(permission !== 'sessions:read' && permission !== 'pricing:read'),
      );
      try {
        setupDbResults([
          {
            siteId: VALID_SITE_ID,
            strategy: 'equal_share',
            isEnabled: true,
            departureBufferMinutes: 30,
          },
        ]);
        allocation(true);
        const res = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/load-management`,
          headers: { authorization: `Bearer ${token}` },
        });
        const station = JSON.parse(res.body).stations[0];
        expect(station.evseLimits[0]).not.toHaveProperty('sessionId');
        expect(station).not.toHaveProperty('tariffLimitsNotEnforced');
        expect(station).not.toHaveProperty('sessions');
      } finally {
        requestHasPermissionMock.mockImplementation(() => Promise.resolve(true));
      }
    });

    it('GET lists the live sessions with sessions:read, without tariff or driver past their permissions', async () => {
      requestHasPermissionMock.mockImplementation((permission: string) =>
        Promise.resolve(permission !== 'pricing:read' && permission !== 'drivers:read'),
      );
      try {
        setupDbResults([
          {
            siteId: VALID_SITE_ID,
            strategy: 'equal_share',
            isEnabled: true,
            departureBufferMinutes: 30,
          },
        ]);
        allocation(true);
        const res = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/load-management`,
          headers: { authorization: `Bearer ${token}` },
        });
        const station = JSON.parse(res.body).stations[0];
        expect(station.sessions.length).toBeGreaterThan(0);
        for (const session of station.sessions) {
          expect(session).toMatchObject({ paused: false });
          expect(typeof session.evseNumber).toBe('number');
          expect(session).not.toHaveProperty('tariff');
          expect(session).not.toHaveProperty('driver');
        }
      } finally {
        requestHasPermissionMock.mockImplementation(() => Promise.resolve(true));
      }
    });

    it('GET flags a capped session load management does not enforce and sends no EVSE limit', async () => {
      setupDbResults([
        {
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: false,
          departureBufferMinutes: 30,
        },
      ]);
      allocation(false);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
      });
      const station = JSON.parse(res.body).stations[0];
      expect(station.tariffLimitsNotEnforced).toBe(true);
      expect(station.evseLimits).toEqual([]);
    });

    it('PATCH load-balancing-mode stores the mode through its writer and audits', async () => {
      setModeMock.mockResolvedValueOnce({ ...MODE_WRITE, modeBefore: 'station' });
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-balancing-mode`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'evse' },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        loadBalancingMode: 'evse',
      });
      expect(setModeMock).toHaveBeenCalledWith(expect.anything(), {
        siteId: VALID_SITE_ID,
        stationId: VALID_STATION_ID,
        mode: 'evse',
      });
      expect(stationAuditMock).toHaveBeenCalledTimes(1);
      expect(stationAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_STATION_ID, {
        before: { loadBalancingMode: 'station' },
        after: { loadBalancingMode: 'evse' },
        notes: 'load balancing mode changed',
      });
    });

    it('PATCH load-limit-method stores the method, retires the old profiles and audits', async () => {
      vi.mocked(clearLoadManagementProfiles).mockClear();
      setLimitMethodMock.mockResolvedValueOnce({ before: null, stationOcppId: 'STATION-001' });
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-method`,
        headers: { authorization: `Bearer ${token}` },
        payload: { method: 'evse_defaults_l0' },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        loadLimitMethod: 'evse_defaults_l0',
      });
      expect(setLimitMethodMock).toHaveBeenCalledWith(expect.anything(), {
        siteId: VALID_SITE_ID,
        stationId: VALID_STATION_ID,
        method: 'evse_defaults_l0',
        // Who picked it, for the record on the newest Charging Limit Check.
        userId: VALID_USER_ID,
      });
      // The entry moves inside the method write's transaction, never as a second write.
      expect(applyLimitEventMock).not.toHaveBeenCalled();
      // Nothing is cleared at once: the old method's profiles keep bounding the
      // station until the cycle no longer needs them (M1).
      expect(clearLoadManagementProfiles).not.toHaveBeenCalled();
      expect(stationAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_STATION_ID, {
        before: { loadLimitMethod: null },
        after: { loadLimitMethod: 'evse_defaults_l0' },
        notes: 'load limit method changed',
      });
    });

    it('PATCH load-limit-method clears and audits nothing when the method is unchanged', async () => {
      vi.mocked(clearLoadManagementProfiles).mockClear();
      applyLimitEventMock.mockClear();
      setLimitMethodMock.mockResolvedValueOnce({
        before: 'station_max',
        stationOcppId: 'STATION-001',
      });
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-method`,
        headers: { authorization: `Bearer ${token}` },
        payload: { method: 'station_max' },
      });
      expect(res.statusCode).toBe(200);
      expect(applyLimitEventMock).not.toHaveBeenCalled();
      expect(clearLoadManagementProfiles).not.toHaveBeenCalled();
      expect(stationAuditMock).not.toHaveBeenCalled();
    });

    it('PATCH load-limit-method answers 409 and changes nothing while the station charges', async () => {
      vi.mocked(clearLoadManagementProfiles).mockClear();
      applyLimitEventMock.mockClear();
      stationAuditMock.mockClear();
      setLimitMethodMock.mockResolvedValueOnce({
        before: null,
        stationOcppId: 'STATION-001',
        activeSession: true,
      });
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-method`,
        headers: { authorization: `Bearer ${token}` },
        payload: { method: 'evse_defaults_l0' },
      });
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body)).toMatchObject({ code: 'STATION_HAS_ACTIVE_SESSION' });
      expect(applyLimitEventMock).not.toHaveBeenCalled();
      expect(clearLoadManagementProfiles).not.toHaveBeenCalled();
      expect(stationAuditMock).not.toHaveBeenCalled();
    });

    it('PATCH load-limit-method answers 409 when the writer refuses the Whole-Station Limit', async () => {
      for (const method of ['station_max', null]) {
        setLimitMethodMock.mockResolvedValueOnce({
          before: 'evse_defaults_l1',
          stationOcppId: 'STATION-001',
          needsStationMode: true,
        });
        const res = await app.inject({
          method: 'PATCH',
          url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-method`,
          headers: { authorization: `Bearer ${token}` },
          payload: { method },
        });
        expect(res.statusCode).toBe(409);
        expect(JSON.parse(res.body)).toMatchObject({
          code: 'LOAD_LIMIT_METHOD_NEEDS_STATION_MODE',
        });
      }
      expect(stationAuditMock).not.toHaveBeenCalled();
    });

    it('PATCH load-balancing-mode audits the method the writer set for a box station', async () => {
      setModeMock.mockResolvedValueOnce({
        ...MODE_WRITE,
        methodBefore: 'station_max',
        methodAfter: 'evse_defaults_l1',
      });
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-balancing-mode`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'evse' },
      });
      expect(res.statusCode).toBe(200);
      expect(stationAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_STATION_ID, {
        before: { loadLimitMethod: 'station_max' },
        after: { loadLimitMethod: 'evse_defaults_l1' },
        notes: 'load limit method set for per-EVSE balancing with unit box budgets',
      });
      expect(stationAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_STATION_ID, {
        before: { loadBalancingMode: 'station' },
        after: { loadBalancingMode: 'evse' },
        notes: 'load balancing mode changed',
      });
    });

    it('PATCH load-balancing-mode resets an EVSE default method to the Whole-Station Limit', async () => {
      setModeMock.mockResolvedValueOnce({
        ...MODE_WRITE,
        methodBefore: 'evse_defaults_l1',
        methodAfter: null,
      });
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-balancing-mode`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'station' },
      });
      expect(res.statusCode).toBe(200);
      expect(stationAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_STATION_ID, {
        before: { loadLimitMethod: 'evse_defaults_l1' },
        after: { loadLimitMethod: null },
        notes: 'load limit method reset to the Whole-Station Limit for station balancing',
      });
    });

    it('PUT load-limit-settings saves both picks in one write and audits each change', async () => {
      setSettingsMock.mockResolvedValueOnce({
        kind: 'ok',
        stationOcppId: 'STATION-001',
        mode: { ...MODE_WRITE, methodBefore: null, methodAfter: 'evse_defaults_l1' },
        methodBefore: 'evse_defaults_l1',
        stored: { mode: 'evse', method: 'evse_defaults_l0' },
      });
      const res = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-settings`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'evse', method: 'evse_defaults_l0' },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({
        id: VALID_STATION_ID,
        stationId: 'STATION-001',
        loadBalancingMode: 'evse',
        loadLimitMethod: 'evse_defaults_l0',
      });
      expect(setSettingsMock).toHaveBeenCalledWith(expect.anything(), {
        siteId: VALID_SITE_ID,
        stationId: VALID_STATION_ID,
        mode: 'evse',
        method: 'evse_defaults_l0',
        userId: VALID_USER_ID,
      });
      expect(setModeMock).not.toHaveBeenCalled();
      expect(setLimitMethodMock).not.toHaveBeenCalled();
      expect(stationAuditMock.mock.calls.map((c) => (c[2] as { notes: string }).notes)).toEqual([
        'load limit method set for per-EVSE balancing with unit box budgets',
        'load balancing mode changed',
        'load limit method changed',
      ]);
    });

    it('PUT load-limit-settings passes one pick alone and answers what is stored', async () => {
      setSettingsMock.mockResolvedValueOnce({
        kind: 'ok',
        stationOcppId: 'STATION-001',
        methodBefore: 'evse_defaults_l1',
        stored: { mode: 'evse', method: 'evse_defaults_l0' },
      });
      const res = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-settings`,
        headers: { authorization: `Bearer ${token}` },
        payload: { method: 'evse_defaults_l0' },
      });
      expect(res.statusCode).toBe(200);
      expect(setSettingsMock.mock.lastCall?.[1]).toMatchObject({
        mode: undefined,
        method: 'evse_defaults_l0',
      });
      expect(res.json()).toMatchObject({
        loadBalancingMode: 'evse',
        loadLimitMethod: 'evse_defaults_l0',
      });
      expect(stationAuditMock.mock.calls.map((c) => (c[2] as { notes: string }).notes)).toEqual([
        'load limit method changed',
      ]);
    });

    it('PUT load-limit-settings answers 409 and audits nothing when the writer refuses', async () => {
      setSettingsMock.mockResolvedValueOnce({ kind: 'needs_station_mode' });
      const refused = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-settings`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'evse', method: 'station_max' },
      });
      expect(refused.statusCode).toBe(409);
      expect(JSON.parse(refused.body).code).toBe('LOAD_LIMIT_METHOD_NEEDS_STATION_MODE');
      setSettingsMock.mockResolvedValueOnce({ kind: 'active_session' });
      const charging = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-settings`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'station', method: null },
      });
      expect(charging.statusCode).toBe(409);
      expect(JSON.parse(charging.body).code).toBe('STATION_HAS_ACTIVE_SESSION');
      expect(stationAuditMock).not.toHaveBeenCalled();
    });

    it('PATCH load-balancing-mode answers 409 and audits nothing while a box station charges', async () => {
      setModeMock.mockResolvedValueOnce({ ...MODE_WRITE, activeSession: true });
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-balancing-mode`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'evse' },
      });
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body)).toMatchObject({ code: 'STATION_HAS_ACTIVE_SESSION' });
      expect(stationAuditMock).not.toHaveBeenCalled();
    });

    it('PATCH load-limit-method refuses an unknown method and a station of another site', async () => {
      const bad = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-method`,
        headers: { authorization: `Bearer ${token}` },
        payload: { method: 'evse_defaults' },
      });
      expect(bad.statusCode).toBe(400);
      setLimitMethodMock.mockResolvedValueOnce(undefined);
      const missing = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-limit-method`,
        headers: { authorization: `Bearer ${token}` },
        payload: { method: null },
      });
      expect(missing.statusCode).toBe(404);
      expect(JSON.parse(missing.body).code).toBe('STATION_NOT_FOUND');
    });

    it('PATCH load-balancing-mode writes no audit row when nothing changed', async () => {
      setModeMock.mockResolvedValueOnce(MODE_WRITE);
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-balancing-mode`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'station' },
      });
      expect(res.statusCode).toBe(200);
      expect(stationAuditMock).not.toHaveBeenCalled();
    });

    it('PATCH load-balancing-mode refuses an unknown mode and a station of another site', async () => {
      const bad = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-balancing-mode`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'unit' },
      });
      expect(bad.statusCode).toBe(400);
      expect(setModeMock).not.toHaveBeenCalled();
      setModeMock.mockResolvedValueOnce(undefined);
      const missing = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-balancing-mode`,
        headers: { authorization: `Bearer ${token}` },
        payload: { mode: 'evse' },
      });
      expect(missing.statusCode).toBe(404);
      expect(JSON.parse(missing.body).code).toBe('STATION_NOT_FOUND');
    });
  });

  it('GET /v1/sites/:id/load-management returns null config when no config exists', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'GET',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.config).toBeNull();
  });

  it('PUT /v1/sites/:id/load-management updates existing config', async () => {
    setupDbResults(
      // The site row lock, then the row as locked.
      [{ id: VALID_SITE_ID }],
      [
        {
          id: 1,
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: false,
          departureBufferMinutes: 30,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
      [
        {
          id: 1,
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: true,
          departureBufferMinutes: 30,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-02T00:00:00Z'),
        },
      ],
    );
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
      payload: { strategy: 'equal_share', isEnabled: true },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.strategy).toBe('equal_share');
    expect(siteAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_SITE_ID, {
      before: { isEnabled: false },
      after: { isEnabled: true },
      notes: 'load management configuration updated',
    });
    // A site switched to or from departure-aware replans on the next cycle.
    await vi.waitFor(() => {
      expect(markSitePlanStaleMock).toHaveBeenCalledWith(
        VALID_SITE_ID,
        'load_management_changed',
        expect.anything(),
        { departureAwareOnly: true },
      );
    });
  });

  it('PUT with an unchanged config writes no audit row', async () => {
    const row = {
      id: 1,
      siteId: VALID_SITE_ID,
      strategy: 'equal_share',
      isEnabled: true,
      departureBufferMinutes: 30,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    setupDbResults([{ id: VALID_SITE_ID }], [row], [row]);
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
      payload: { strategy: 'equal_share', isEnabled: true },
    });
    expect(response.statusCode).toBe(200);
    expect(siteAuditMock).not.toHaveBeenCalled();
  });

  it('PUT turning load management off clears the limit of every managed station', async () => {
    vi.mocked(clearLoadManagementProfiles).mockClear();
    setupDbResults(
      // The site row lock, then the row as locked.
      [{ id: VALID_SITE_ID }],
      [
        {
          id: 1,
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: true,
          departureBufferMinutes: 30,
          appliedAllocations: [
            { stationId: 'STATION-OLD', stationDbId: 'sta_old', allocatedKw: 10 },
          ],
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
      [
        {
          id: 1,
          siteId: VALID_SITE_ID,
          strategy: 'equal_share',
          isEnabled: false,
          departureBufferMinutes: 30,
          appliedAllocations: null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-02T00:00:00Z'),
        },
      ],
      [{ stationId: 'STATION-001' }],
    );
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
      payload: { strategy: 'equal_share', isEnabled: false },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.isEnabled).toBe(false);
    // The stored allocations stay internal.
    expect(body).not.toHaveProperty('appliedAllocations');
    expect(clearLoadManagementProfiles).toHaveBeenCalledWith(
      expect.arrayContaining(['STATION-001']),
      expect.anything(),
    );
    // The depot plan TxProfiles of the site are cleared too.
    expect(clearPlanProfilesOnDisable).toHaveBeenCalledWith(VALID_SITE_ID, expect.anything());
    // The records are rewritten from the locked row, every one unknown (the clears remove the limits).
    const { entriesAfterConfigSave } = await import('@evtivity/load-rules/load-limit-failures');
    expect(vi.mocked(entriesAfterConfigSave)).toHaveBeenCalledWith(
      [{ stationId: 'STATION-OLD', stationDbId: 'sta_old', allocatedKw: 10 }],
      { turnsOff: true },
    );
    // Load management never manages a conformance test station.
    const { isOperatorStation } = await import('@evtivity/database');
    expect(vi.mocked(isOperatorStation)).toHaveBeenCalled();
  });

  it('PUT /v1/sites/:id/load-management creates new config when none exists', async () => {
    setupDbResults(
      // The site row lock, no row yet, the lock of the strategy check.
      [{ id: VALID_SITE_ID }],
      [],
      [{ id: VALID_SITE_ID }],
      [
        {
          id: 1,
          siteId: VALID_SITE_ID,
          strategy: 'priority_based',
          isEnabled: true,
          departureBufferMinutes: 30,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
      ],
    );
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
      payload: { strategy: 'priority_based', isEnabled: true },
    });
    expect(response.statusCode).toBe(201);
    const body = JSON.parse(response.body);
    expect(body.strategy).toBe('priority_based');
    expect(siteAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_SITE_ID, {
      before: null,
      after: { strategy: 'priority_based', isEnabled: true, departureBufferMinutes: 30 },
      notes: 'load management configuration created',
    });
  });

  it('PUT writes only what it names, on top of the row as locked', async () => {
    const stored = {
      id: 1,
      siteId: VALID_SITE_ID,
      strategy: 'priority_based',
      isEnabled: true,
      departureBufferMinutes: 45,
      appliedAllocations: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    vi.mocked(clearLoadManagementProfiles).mockClear();
    for (const [payload, expected] of [
      [{ departureBufferMinutes: 60 }, { departureBufferMinutes: 60 }],
      [{ strategy: 'equal_share' }, { strategy: 'equal_share' }],
      [{}, {}],
    ] as const) {
      siteAuditMock.mockClear();
      const sets = captureSets();
      setupDbResults(
        [{ id: VALID_SITE_ID }],
        [stored],
        ...('strategy' in payload ? [[{ id: VALID_SITE_ID }]] : []),
        [{ ...stored, ...expected }],
      );
      const response = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
      expect(response.statusCode).toBe(200);
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({
        strategy: 'priority_based',
        isEnabled: true,
        appliedAt: null,
        ...expected,
      });
      expect(response.json()).toMatchObject({ departureBufferMinutes: 45, ...expected });
      const audited = siteAuditMock.mock.calls.map((call) => (call[2] as { after: unknown }).after);
      expect(audited).toEqual(Object.keys(expected).length === 0 ? [] : [expected]);
    }
    // No limit is cleared: the site stays on.
    expect(clearLoadManagementProfiles).not.toHaveBeenCalled();
  });

  it('PUT answers 404 for a site deleted meanwhile and writes nothing', async () => {
    const sets = captureSets();
    setupDbResults([]);
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/load-management`,
      headers: { authorization: `Bearer ${token}` },
      payload: { isEnabled: true },
    });
    expect(response.statusCode).toBe(404);
    expect(response.json().code).toBe('SITE_NOT_FOUND');
    expect(sets).toHaveLength(0);
  });

  it('PATCH load-priority updates station priority', async () => {
    setupDbResults(
      [{ loadPriority: 3 }],
      [{ id: VALID_STATION_ID, stationId: 'STATION-001', loadPriority: 7 }],
    );
    const response = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-priority`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadPriority: 7 },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.stationId).toBe('STATION-001');
    expect(body.loadPriority).toBe(7);
    expect(stationAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_STATION_ID, {
      before: { loadPriority: 3 },
      after: { loadPriority: 7 },
      notes: 'load priority changed',
    });
  });

  it('PATCH load-priority with the same value writes no audit row', async () => {
    setupDbResults(
      [{ loadPriority: 7 }],
      [{ id: VALID_STATION_ID, stationId: 'STATION-001', loadPriority: 7 }],
    );
    const response = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-priority`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadPriority: 7 },
    });
    expect(response.statusCode).toBe(200);
    expect(stationAuditMock).not.toHaveBeenCalled();
  });

  async function mockMinPowerSite(
    hasDcEvse: boolean,
    circuitKw = 50,
    maxPowerKw = 0,
  ): Promise<void> {
    const { getSitePowerStatus } = await import('@evtivity/services/load-management-site-status');
    const { buildSiteHierarchy } = await import('@evtivity/services/load-management-hierarchy');
    const station = {
      id: VALID_STATION_ID,
      stationId: 'STATION-001',
      hasDcEvse,
      unitBudgets: [],
      maxPowerKw,
    };
    vi.mocked(getSitePowerStatus).mockResolvedValueOnce({
      totalDrawKw: 0,
      stations: [station as never],
    });
    vi.mocked(buildSiteHierarchy).mockResolvedValueOnce([
      {
        type: 'circuit',
        id: 'cir_dc',
        name: 'DC Circuit',
        maxContinuousKw: circuitKw,
        phases: 3,
        phaseConnections: null,
        perPhaseCapacityKw: null,
        stations: [station],
        children: [],
      } as never,
    ]);
  }

  it('PATCH load-min-power refuses a station without a DC EVSE and a value its circuit cannot carry', async () => {
    await mockMinPowerSite(false);
    const acOnly = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-min-power`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadMinPowerKw: 4 },
    });
    expect(acOnly.statusCode).toBe(400);
    expect(JSON.parse(acOnly.body).code).toBe('LOAD_MIN_POWER_DC_ONLY');

    setupDbResults([]);
    await mockMinPowerSite(true, 40);
    const tooHigh = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-min-power`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadMinPowerKw: 45 },
    });
    expect(tooHigh.statusCode).toBe(400);
    expect(JSON.parse(tooHigh.body)).toMatchObject({
      code: 'LOAD_MIN_POWER_EXCEEDS_CAPACITY',
      details: { minPowerKw: 45, nodeName: 'DC Circuit', nodeType: 'circuit', capacityKw: 40 },
    });
    expect(stationAuditMock).not.toHaveBeenCalled();
  });

  it('PATCH load-min-power refuses a value above the maximum power of the station', async () => {
    setupDbResults([]);
    await mockMinPowerSite(true, 400, 50);
    const res = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-min-power`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadMinPowerKw: 50.1 },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({
      code: 'LOAD_MIN_POWER_EXCEEDS_STATION',
      details: { minPowerKw: 50.1, maxPowerKw: 50 },
    });
    expect(stationAuditMock).not.toHaveBeenCalled();
  });

  it('PATCH load-min-power sets and clears the station minimum', async () => {
    await mockMinPowerSite(true);
    setupDbResults(
      // The connectors of the station, read for its Max Power.
      [],
      [{ loadMinPowerKw: null }],
      [{ id: VALID_STATION_ID, stationId: 'STATION-001', loadMinPowerKw: '4.1' }],
    );
    const set = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-min-power`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadMinPowerKw: 4.1 },
    });
    expect(set.statusCode).toBe(200);
    expect(JSON.parse(set.body).loadMinPowerKw).toBe(4.1);
    expect(stationAuditMock).toHaveBeenLastCalledWith(expect.anything(), VALID_STATION_ID, {
      before: { loadMinPowerKw: null },
      after: { loadMinPowerKw: 4.1 },
      notes: 'load minimum power changed',
    });

    setupDbResults(
      [{ loadMinPowerKw: '4.1' }],
      [{ id: VALID_STATION_ID, stationId: 'STATION-001', loadMinPowerKw: null }],
    );
    const cleared = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-min-power`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadMinPowerKw: null },
    });
    expect(cleared.statusCode).toBe(200);
    expect(JSON.parse(cleared.body).loadMinPowerKw).toBeNull();
    expect(stationAuditMock).toHaveBeenLastCalledWith(expect.anything(), VALID_STATION_ID, {
      before: { loadMinPowerKw: 4.1 },
      after: { loadMinPowerKw: null },
      notes: 'load minimum power changed',
    });

    const negative = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-min-power`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadMinPowerKw: -1 },
    });
    expect(negative.statusCode).toBe(400);
  });

  it('PATCH load-min-power answers an out of range value with a 400 VALIDATION_ERROR, not a 500', async () => {
    // The API error handler adds the failed fields as details; the route's 400
    // schema must serialize that shape beside the minimum power refusal details.
    const strict = Fastify();
    strict.setErrorHandler((error, _request, reply) => {
      const client = frameworkClientError(error);
      if (client != null) {
        void reply.status(client.status).send(client.body);
        return;
      }
      void reply.status(500).send({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
    });
    await registerAuth(strict);
    loadManagementRoutes(strict);
    await strict.ready();
    try {
      const strictToken = strict.jwt.sign({ userId: VALID_USER_ID, roleId: VALID_ROLE_ID });
      for (const loadMinPowerKw of [1000.5, -1]) {
        const response = await strict.inject({
          method: 'PATCH',
          url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-min-power`,
          headers: { authorization: `Bearer ${strictToken}` },
          payload: { loadMinPowerKw },
        });
        expect(response.statusCode, String(loadMinPowerKw)).toBe(400);
        const body = JSON.parse(response.body) as { code: string; details?: unknown };
        expect(body.code).toBe('VALIDATION_ERROR');
        expect(body.details).toEqual({ loadMinPowerKw: expect.any(String) });
      }
    } finally {
      await strict.close();
    }
  });

  it('PATCH load-min-power and load-priority refuse an OCPP station identifier', async () => {
    // The AI assistant sent the OCPP identifier (CS-0084) for the station: the
    // params schema refuses it before any write instead of a 404 after confirm.
    for (const [path, payload] of [
      ['load-min-power', { loadMinPowerKw: 7 }],
      ['load-priority', { loadPriority: 5 }],
    ] as const) {
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}/stations/CS-0084/${path}`,
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
      expect(response.statusCode).toBe(400);
    }
    const badSite = await app.inject({
      method: 'PATCH',
      url: `/sites/Community%20Center/stations/${VALID_STATION_ID}/load-min-power`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadMinPowerKw: 7 },
    });
    expect(badSite.statusCode).toBe(400);
  });

  it('PATCH load-priority returns 404 when station not found', async () => {
    setupDbResults([], []);
    const response = await app.inject({
      method: 'PATCH',
      url: `/sites/${VALID_SITE_ID}/stations/${VALID_STATION_ID}/load-priority`,
      headers: { authorization: `Bearer ${token}` },
      payload: { loadPriority: 5 },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('STATION_NOT_FOUND');
    expect(stationAuditMock).not.toHaveBeenCalled();
  });

  it('GET /v1/sites/:id/load-management/history returns allocation log', async () => {
    setupDbResults(
      [
        {
          id: 1,
          siteLimitKw: '100',
          totalDrawKw: '50',
          availableKw: '90',
          strategy: 'equal_share',
          allocations: null,
          createdAt: new Date('2025-01-01T00:00:00Z'),
        },
      ],
      [{ count: 1 }],
      [
        { logId: 1, stationOcppId: 'STATION-001', stationDbId: 'sta_1', limitKw: '45.000' },
        {
          logId: 1,
          stationOcppId: 'STATION-001',
          stationDbId: 'sta_1',
          unitName: 'Box 1',
          evseNumber: 1,
          scope: 'evse',
          limitKw: '22.000',
          limitA: '32.0',
          rateUnit: 'A',
          profileId: 1000000002,
          stackLevel: 1,
          purpose: 'TxDefaultProfile',
          reason: 'evse_default',
          reply: 'not_sent',
          notSentCause: 'awaiting_reading',
          awaitingReadingFrom: ['STATION-002'],
        },
      ],
    );
    const response = await app.inject({
      method: 'GET',
      url: `/sites/${VALID_SITE_ID}/load-management/history`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body).toHaveProperty('total', 1);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data[0]).toHaveProperty('siteLimitKw', 100);
    expect(body.data[0]).toHaveProperty('totalDrawKw', 50);
    expect(body.data[0]).toHaveProperty('strategy', 'equal_share');
    expect(body.data[0].allocations).toEqual([
      { stationId: 'STATION-001', stationDbId: 'sta_1', allocatedKw: 45 },
    ]);
    expect(body.data[0].rows).toEqual([
      {
        stationId: 'STATION-001',
        stationDbId: 'sta_1',
        unitName: null,
        evseNumber: null,
        scope: 'station',
        allocatedKw: 45,
        limitA: null,
        rateUnit: null,
        profileId: null,
        stackLevel: null,
        purpose: null,
        reason: null,
        reply: null,
        notSentCause: null,
        awaitingReadingFrom: null,
      },
      {
        stationId: 'STATION-001',
        stationDbId: 'sta_1',
        unitName: 'Box 1',
        evseNumber: 1,
        scope: 'evse',
        allocatedKw: 22,
        limitA: 32,
        rateUnit: 'A',
        profileId: 1000000002,
        stackLevel: 1,
        purpose: 'TxDefaultProfile',
        reason: 'evse_default',
        reply: 'not_sent',
        notSentCause: 'awaiting_reading',
        awaitingReadingFrom: ['STATION-002'],
      },
    ]);
    expect(body.data[0]).toHaveProperty('createdAt');
  });

  // --- Depot charging plan (route-aware charging) ---

  const existingConfig = (strategy: string) => ({
    id: 1,
    siteId: VALID_SITE_ID,
    strategy,
    isEnabled: true,
    departureBufferMinutes: 30,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  });

  it('GET /v1/sites/:id/charging-plan returns the plan view of the site', async () => {
    siteChargingPlanViewMock.mockResolvedValueOnce({ planning: false, departures: [] });
    const response = await app.inject({
      method: 'GET',
      url: `/sites/${VALID_SITE_ID}/charging-plan`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ planning: false, departures: [] });
    expect(siteChargingPlanViewMock).toHaveBeenCalledWith(
      VALID_SITE_ID,
      {
        departures: true,
        driverIds: true,
        sessionIds: true,
        sessionDriverIds: true,
        depotSystemNames: true,
      },
      expect.any(Date),
      'scheduled',
    );
  });

  it('GET charging-plan leaves out departures without fleets:read or with Fleet off, driver ids without drivers:read', async () => {
    const get = () =>
      app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/charging-plan`,
        headers: { authorization: `Bearer ${token}` },
      });
    siteChargingPlanViewMock.mockResolvedValue({ planning: false });
    try {
      requestHasPermissionMock.mockImplementation((permission: string) =>
        Promise.resolve(permission !== 'fleets:read' && permission !== 'drivers:read'),
      );
      await get();
      expect(siteChargingPlanViewMock).toHaveBeenLastCalledWith(
        VALID_SITE_ID,
        {
          departures: false,
          driverIds: false,
          sessionIds: true,
          sessionDriverIds: false,
          depotSystemNames: true,
        },
        expect.any(Date),
        'scheduled',
      );

      requestHasPermissionMock.mockImplementation((permission: string) =>
        Promise.resolve(permission !== 'drivers:read'),
      );
      await get();
      expect(siteChargingPlanViewMock).toHaveBeenLastCalledWith(
        VALID_SITE_ID,
        {
          departures: true,
          driverIds: false,
          sessionIds: true,
          sessionDriverIds: false,
          depotSystemNames: true,
        },
        expect.any(Date),
        'scheduled',
      );

      // Session ids, and session driver ids, need sessions:read.
      requestHasPermissionMock.mockImplementation((permission: string) =>
        Promise.resolve(permission !== 'sessions:read'),
      );
      await get();
      expect(siteChargingPlanViewMock).toHaveBeenLastCalledWith(
        VALID_SITE_ID,
        {
          departures: true,
          driverIds: true,
          sessionIds: false,
          sessionDriverIds: false,
          depotSystemNames: true,
        },
        expect.any(Date),
        'scheduled',
      );

      requestHasPermissionMock.mockImplementation(() => Promise.resolve(true));
      isFleetEnabledMock.mockResolvedValueOnce(false);
      await get();
      expect(siteChargingPlanViewMock).toHaveBeenLastCalledWith(
        VALID_SITE_ID,
        {
          departures: false,
          driverIds: true,
          sessionIds: true,
          sessionDriverIds: true,
          depotSystemNames: true,
        },
        expect.any(Date),
        'scheduled',
      );
    } finally {
      requestHasPermissionMock.mockImplementation(() => Promise.resolve(true));
      siteChargingPlanViewMock.mockReset();
    }
  });

  it('GET charging-plan strips the departure, vehicle and session ids of the stored plan by permission', async () => {
    const entry = {
      departureId: 'vdp_1',
      vehicleId: 'veh_1',
      sessionId: 'ses_1',
      stationDbId: 'sta_1',
      powerKw: [7],
    };
    siteChargingPlanViewMock.mockResolvedValue({ planning: true, departures: [], plan: [entry] });
    const planOf = async () =>
      (
        await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/charging-plan`,
          headers: { authorization: `Bearer ${token}` },
        })
      ).json().plan as Record<string, unknown>[];
    try {
      expect(await planOf()).toEqual([entry]);

      requestHasPermissionMock.mockImplementation((permission: string) =>
        Promise.resolve(permission !== 'sessions:read'),
      );
      expect(await planOf()).toEqual([
        { departureId: 'vdp_1', vehicleId: 'veh_1', stationDbId: 'sta_1', powerKw: [7] },
      ]);

      requestHasPermissionMock.mockImplementation((permission: string) =>
        Promise.resolve(permission !== 'fleets:read'),
      );
      expect(await planOf()).toEqual([{ stationDbId: 'sta_1', powerKw: [7] }]);
    } finally {
      requestHasPermissionMock.mockImplementation(() => Promise.resolve(true));
      siteChargingPlanViewMock.mockReset();
    }
  });

  it('POST .../charging-plan/recalculate marks the plan stale, audits and answers 202', async () => {
    markSitePlanStaleMock.mockClear();
    const response = await app.inject({
      method: 'POST',
      url: `/sites/${VALID_SITE_ID}/charging-plan/recalculate`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(202);
    expect(markSitePlanStaleMock).toHaveBeenCalledWith(
      VALID_SITE_ID,
      'manual_recalculate',
      expect.anything(),
      { departureAwareOnly: true },
    );
    expect(siteAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_SITE_ID, {
      before: null,
      after: { chargingPlan: 'recalculate_requested' },
      notes: 'depot charging plan recalculation requested',
    });
  });

  it('limits recalculations to 6 a minute per user', async () => {
    const limited = Fastify();
    await limited.register(rateLimit, { global: false });
    await registerAuth(limited);
    loadManagementRoutes(limited);
    await limited.ready();
    try {
      const post = (userId: string) =>
        limited.inject({
          method: 'POST',
          url: `/sites/${VALID_SITE_ID}/charging-plan/recalculate`,
          headers: {
            authorization: `Bearer ${limited.jwt.sign({ userId, roleId: VALID_ROLE_ID })}`,
          },
        });
      for (let i = 0; i < 6; i++) {
        expect((await post(VALID_USER_ID)).statusCode).toBe(202);
      }
      expect((await post(VALID_USER_ID)).statusCode).toBe(429);
      // Another user keeps a budget of its own.
      expect((await post('usr_000000000002')).statusCode).toBe(202);
    } finally {
      await limited.close();
    }
  });

  it('refuses a recalculation and a switch to departure_aware while fleet charging is off', async () => {
    isFleetChargingEnabledMock.mockResolvedValue(false);
    try {
      markSitePlanStaleMock.mockClear();
      const recalc = await app.inject({
        method: 'POST',
        url: `/sites/${VALID_SITE_ID}/charging-plan/recalculate`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(recalc.statusCode).toBe(400);
      expect(recalc.json().code).toBe('FLEET_CHARGING_DISABLED');
      expect(markSitePlanStaleMock).not.toHaveBeenCalled();

      setupDbResults([{ id: VALID_SITE_ID }], [existingConfig('equal_share')]);
      const put = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
        payload: { strategy: 'departure_aware', isEnabled: true },
      });
      expect(put.statusCode).toBe(400);
      expect(put.json().code).toBe('FLEET_CHARGING_DISABLED');
      expect(siteAuditMock).not.toHaveBeenCalled();

      // A site already on Departure Aware keeps saving its other fields.
      setupDbResults(
        [{ id: VALID_SITE_ID }],
        [existingConfig('departure_aware')],
        [{ ...existingConfig('departure_aware'), departureBufferMinutes: 60 }],
      );
      const kept = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
        payload: { strategy: 'departure_aware', isEnabled: true, departureBufferMinutes: 60 },
      });
      expect(kept.statusCode).toBe(200);
      expect(kept.json().departureBufferMinutes).toBe(60);
      expect(siteAuditMock).toHaveBeenCalledWith(expect.anything(), VALID_SITE_ID, {
        before: { departureBufferMinutes: 30 },
        after: { departureBufferMinutes: 60 },
        notes: 'load management configuration updated',
      });
    } finally {
      isFleetChargingEnabledMock.mockResolvedValue(true);
    }
  });

  it('refuses a departure buffer outside 0 to 180 minutes', async () => {
    for (const departureBufferMinutes of [-1, 181, 1.5]) {
      const response = await app.inject({
        method: 'PUT',
        url: `/sites/${VALID_SITE_ID}/load-management`,
        headers: { authorization: `Bearer ${token}` },
        payload: { strategy: 'equal_share', isEnabled: true, departureBufferMinutes },
      });
      expect(response.statusCode).toBe(400);
    }
  });
});
