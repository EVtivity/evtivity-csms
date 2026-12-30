// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { calendarDateIn } from '../lib/date-range.js';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const VALID_SITE_ID = 'sit_000000000001';
const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';
const VALID_STATION_ID = 'sta_000000000001';

// -- DB mock helpers --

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
    '$dynamic',
    'groupBy',
    'values',
    'returning',
    'set',
    'onConflictDoUpdate',
    'delete',
    'insert',
    'update',
    'having',
    'selectDistinct',
    'as',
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

// The AI insights scope reads the database; these tests cover the routes only.
vi.mock('../services/ai-insight-scope.service.js', () => ({
  initialSiteAiInsightsSelected: vi.fn().mockResolvedValue(true),
  isOutsideAiInsightScope: () => false,
  siteAiInsightsScopeStatus: vi.fn().mockResolvedValue({ enabled: true, reason: 'all_sites' }),
  stationAiInsightsScopeStatus: vi.fn().mockResolvedValue({ enabled: true, reason: 'all_sites' }),
}));
const {
  mockReadLayoutStationSessions,
  mockReadLayoutEvseSessions,
  mockReadUnitsOfStations,
  mockIsFleetEnabled,
  mockReadSiteLayoutFloorPlanObjects,
  mockDeleteSiteFloorPlanObjects,
  mockReadSiteLayoutDesignType,
} = vi.hoisted(() => ({
  mockReadSiteLayoutDesignType: vi.fn(
    async (): Promise<{ siteType: string | null } | null> => null,
  ),
  mockIsFleetEnabled: vi.fn(async () => true),
  mockReadSiteLayoutFloorPlanObjects: vi.fn(
    async (): Promise<Array<{ s3Key: string; s3Bucket: string }>> => [],
  ),
  mockDeleteSiteFloorPlanObjects: vi.fn(async () => undefined),
  mockReadLayoutStationSessions: vi.fn(async () => new Map()),
  mockReadLayoutEvseSessions: vi.fn(async () => new Map()),
  mockReadUnitsOfStations: vi.fn(async () => new Map()),
}));
vi.mock('../services/site-floor-plan-upload.js', () => ({
  deleteSiteFloorPlanObjects: mockDeleteSiteFloorPlanObjects,
}));
vi.mock('../lib/site-layout-sessions.js', () => ({
  readLayoutStationSessions: mockReadLayoutStationSessions,
  readLayoutEvseSessions: mockReadLayoutEvseSessions,
}));
// The price display reads the tariffs apart (site-layout-price-display.test.ts).
const mockResolvePriceDisplays = vi.hoisted(() =>
  vi.fn((_ids: readonly string[]): Promise<Map<string, unknown>> => Promise.resolve(new Map())),
);
vi.mock('../lib/site-layout-price-display.js', () => ({
  resolveLayoutPriceDisplays: mockResolvePriceDisplays,
}));
// The charger screen text reads its settings and templates apart (site-layout-screen-message.test.ts).
vi.mock('../lib/site-layout-screen-message.js', () => ({
  SCREEN_MESSAGE_SOURCES: ['display_message', 'station_message_template', 'default_welcome'],
  viewerScreenLanguage: () => Promise.resolve('en'),
  resolveLayoutScreenMessages: (stations: Array<{ id: string; displayMessage: string | null }>) =>
    Promise.resolve(
      new Map(
        stations.map((s) => [
          s.id,
          s.displayMessage != null
            ? { text: s.displayMessage, source: 'display_message' }
            : { text: 'Welcome to EVtivity', source: 'default_welcome' },
        ]),
      ),
    ),
}));
// The virtual sign windows read the database apart (integration 156-site-layout-live).
vi.mock('../lib/site-layout-status-windows.js', () => ({
  readLayoutReservations: () => Promise.resolve(new Map()),
  readLayoutMaintenanceWindows: () => Promise.resolve(new Map()),
}));
vi.mock('../middleware/rbac.js', () => ({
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
  requestHasPermission: vi.fn().mockResolvedValue(true),
}));

vi.mock('@evtivity/services/station-derived-status', () => ({
  buildDerivedStatusSubquery: vi.fn(() => 'status'),
  buildStatusReasonSubquery: vi.fn(() => null),
}));

const {
  MockLoadTreeValidationError,
  mockReadLayoutPowerEquipment,
  mockReadSiteLayout,
  mockReadStationLayoutKinds,
  mockSetSiteType,
} = vi.hoisted(() => {
  class MockLoadTreeValidationError extends Error {
    constructor(
      message: string,
      readonly field: string,
    ) {
      super(message);
    }
  }
  return {
    MockLoadTreeValidationError,
    mockReadLayoutPowerEquipment: vi.fn(
      (..._args: unknown[]): Promise<unknown> =>
        Promise.resolve({ transformers: [], energyAssets: [] }),
    ),
    // Where the stations stand is read apart (database station-layout, integration 229 and 232).
    mockReadSiteLayout: vi.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve(null)),
    mockReadStationLayoutKinds: vi.fn(
      (
        ..._args: unknown[]
      ): Promise<Map<string, { charging: 'ac' | 'dc'; depot: 'bus' | 'truck' | null }>> =>
        Promise.resolve(new Map()),
    ),
    mockSetSiteType: vi.fn(
      (..._args: unknown[]): Promise<unknown> =>
        Promise.resolve({ changed: false, typeChanged: false, placementChanged: false }),
    ),
  };
});

const { mockSiteHasTree, mockRecomputeCapacity } = vi.hoisted(() => ({
  mockSiteHasTree: vi.fn(async () => false),
  mockRecomputeCapacity: vi.fn(async () => ({ panelIds: [], circuitIds: [], unitIds: [] })),
}));
const mockReadStationDataPlans = vi.hoisted(() =>
  vi.fn((): Promise<Map<string, unknown>> => Promise.resolve(new Map())),
);

// The time of a moved station at the site: 99-site-isolation-matrix.
vi.mock('@evtivity/services/station-site-windows', () => ({
  siteStationWindows: () => Promise.resolve({ since: () => 'since', contains: () => 'contains' }),
}));

vi.mock('@evtivity/database', async () => ({
  stationUnits: {},
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  siteLiveDrawKwSql: vi.fn((siteId: string) => `SITE_LIVE_DRAW(${siteId})`),
  ...(await import('@evtivity/database/src/lib/ai-insight-suppression.js')),
  ...(await import('./helpers/departure-schema-mocks.js')).departureSchemaMocks(),
  isFleetEnabled: mockIsFleetEnabled,
  readSiteLayoutFloorPlanObjects: mockReadSiteLayoutFloorPlanObjects,
  siteHasLoadManagementTree: mockSiteHasTree,
  recomputeSiteContinuousCapacity: mockRecomputeCapacity,
  readStationDataPlans: mockReadStationDataPlans,
  setSiteType: mockSetSiteType,
  readSiteLayoutDesignType: mockReadSiteLayoutDesignType,
  readSiteLayout: mockReadSiteLayout,
  readStationLayoutKinds: mockReadStationLayoutKinds,
  readUnitsOfStations: mockReadUnitsOfStations,
  LoadTreeValidationError: MockLoadTreeValidationError,
  readLayoutPowerEquipment: mockReadLayoutPowerEquipment,
  ChargerPlacementSiteTypeError: class extends Error {},
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getPlatformFeePercent: vi.fn(() => Promise.resolve(5)),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    // The transaction runs on the same chain mock, in call order.
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        select: () => makeChain(),
        insert: () => makeChain(),
        update: () => makeChain(),
        delete: () => makeChain(),
      }),
    ),
    execute: vi.fn(() =>
      Promise.resolve([
        {
          uptime_percent: '99.5',
          port_count: '4',
          disconnect_count: '2',
          avg_downtime_minutes: '3',
          max_downtime_minutes: '8',
        },
      ]),
    ),
  },
  sites: {},
  vendors: {},
  vehicles: {},
  isLocalControllerEnabled: () => Promise.resolve(false),
  siteCapacityKwSql: (siteId: string) => `SITE_CAPACITY(${siteId})`,
  SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'],
  sitePaymentConfigs: {},
  paymentRecords: {},
  pgErrorCode: (err: unknown) => (err as { code?: string } | null)?.code,
  PG_FOREIGN_KEY_VIOLATION: '23503',
  PG_UNIQUE_VIOLATION: '23505',
  chargingStations: {
    id: { name: 'id', table: {} },
    siteId: { name: 'site_id', table: {} },
  },
  maintenanceEvents: {},
  guestSessions: {},
  chargingSessions: {},
  drivers: {},
  meterValues: {},
  evses: {},
  connectors: {},
  siteLoadManagement: {},
  displayMessages: {},
  writeAudit: vi.fn().mockResolvedValue(undefined),
  siteAuditLog: {},
  stationAuditLog: {},
  driverAuditLog: {},
  fleetAuditLog: {},
  userAuditLog: {},
  vehicleAuditLog: {},
  supportCaseAuditLog: {},
  ocpiPartnerAuditLog: {},
  certificateAuditLog: {},
  roleAuditLog: {},
  apiKeyAuditLog: {},
  settingAuditLog: {},
  smartChargingTemplateAuditLog: {},
  configTemplateAuditLog: {},
  firmwareCampaignAuditLog: {},
  stationImageAuditLog: {},
  localAuthListAuditLog: {},
}));

vi.mock('drizzle-orm', () => {
  const sqlFn = () => ({ as: vi.fn(), mapWith: vi.fn() });
  return {
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    ilike: vi.fn(),
    sql: Object.assign(vi.fn(sqlFn), {
      raw: vi.fn(sqlFn),
      identifier: vi.fn(sqlFn),
    }),
    getTableName: vi.fn(() => 'charging_stations'),
    gt: vi.fn(),
    gte: vi.fn(),
    lt: vi.fn(),
    isNull: vi.fn(),
    lte: vi.fn(),
    desc: vi.fn(),
    count: vi.fn(),
    inArray: vi.fn(),
    isNotNull: vi.fn(),
  };
});

vi.mock('@evtivity/lib', async (importOriginal) => {
  const { z } = await import('zod');
  const actual = await importOriginal<typeof import('@evtivity/lib')>();
  return {
    AppError: actual.AppError,
    ValidationError: actual.ValidationError,
    PUSH_STATION_MOVED: actual.PUSH_STATION_MOVED,
    isValidTimezone: actual.isValidTimezone,
    zonedDay: actual.zonedDay,
    zonedDayRange: actual.zonedDayRange,
    electricityRateRestrictionsSchema: z.object({}).loose(),
    deriveElectricityRatePriority: vi.fn(() => 0),
    revenueFromGrossGroups: actual.revenueFromGrossGroups,
    createLogger: actual.createLogger,
    STATION_MESSAGE_LANGUAGES: actual.STATION_MESSAGE_LANGUAGES,
    isKnownCountry: actual.isKnownCountry,
    DATA_PLANS: actual.DATA_PLANS,
    ENERGY_ASSET_TYPES: actual.ENERGY_ASSET_TYPES,
    TRANSFORMER_KINDS: actual.TRANSFORMER_KINDS,
  };
});

vi.mock('@evtivity/services/station-message.service', () => ({
  requestStationMessageRepush: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/ocpi-location-push.js', () => ({
  publishOcpiLocationPush: vi.fn().mockResolvedValue(undefined),
  captureDeletedSiteLocation: vi.fn().mockResolvedValue(null),
  keepDeletedSiteLocation: vi.fn().mockResolvedValue(undefined),
  publishOcpiDeletedSiteLocation: vi.fn().mockResolvedValue(undefined),
}));

const announceSiteChanged = vi.hoisted(() => vi.fn());
vi.mock('../lib/site-events.js', () => ({ announceSiteChanged }));

vi.mock('../services/site-import.service.js', () => ({
  exportSitesCsv: vi.fn().mockResolvedValue('name,address\nSite1,123 Main St\n'),
  exportSitesTemplateCsv: vi.fn().mockReturnValue('siteName,stationId\n'),
  importSitesCsv: vi.fn().mockResolvedValue({
    sitesCreated: 1,
    sitesUpdated: 0,
    stationsCreated: 0,
    stationsUpdated: 0,
    evsesCreated: 0,
    evsesUpdated: 0,
    connectorsCreated: 0,
    connectorsUpdated: 0,
    errors: [],
    problems: [],
  }),
}));

const { mockQueryRevenue } = vi.hoisted(() => ({ mockQueryRevenue: vi.fn() }));

// Revenue comes from the shared definition (session-revenue.ts); its SQL is
// covered by the integration tests.
vi.mock('@evtivity/services/session-revenue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/services/session-revenue')>();
  return {
    ...actual,
    queryRevenue: (input: unknown) => mockQueryRevenue(input),
    queryRevenueTotal: async (input: unknown) =>
      ((await mockQueryRevenue(input)) as Map<string | null, unknown>).get(null) ??
      actual.EMPTY_REVENUE,
  };
});

vi.mock('../lib/site-access.js', () => {
  const getUserSiteIds = vi.fn().mockResolvedValue(null);
  return {
    getUserSiteIds,
    invalidateSiteAccessCache: vi.fn(),
    // Mirrors the real guard on top of the mocked getUserSiteIds.
    requireAllSiteAccess: vi.fn(
      async (
        _request: unknown,
        reply: { status: (c: number) => { send: (b: unknown) => Promise<unknown> } },
        notFound: unknown,
      ) => {
        if ((await getUserSiteIds()) == null) return true;
        await reply.status(404).send(notFound);
        return false;
      },
    ),
  };
});

import { registerAuth } from '../plugins/auth.js';
import { siteRoutes } from '../routes/sites.js';
import * as databaseModule from '@evtivity/database';
import { getUserSiteIds } from '../lib/site-access.js';
import { requestStationMessageRepush } from '@evtivity/services/station-message.service';
import {
  captureDeletedSiteLocation,
  publishOcpiDeletedSiteLocation,
  publishOcpiLocationPush,
} from '../lib/ocpi-location-push.js';
import { requestHasPermission } from '../middleware/rbac.js';
import { importSitesCsv } from '../services/site-import.service.js';
import * as sessionRevenueModule from '@evtivity/services/session-revenue';

const FULL_SITE_ROW = {
  id: VALID_SITE_ID,
  name: 'Site',
  address: null,
  city: null,
  state: null,
  postalCode: null,
  country: null,
  latitude: null,
  longitude: null,
  timezone: 'UTC',
  hoursOfOperation: null,
  metadata: null,
  stationMessageLanguage: null,
  aiInsightsEnabled: true,
  dataPlan: null,
  siteType: 'parking_lot',
  chargerPlacement: 'islands',
  carbonRegionCode: null,
  aiMonthlyTokenBudget: null,
  aiInsightsSuppressed: false,
  aiInsightsSuppressedSources: [],
  aiInsightsSuppressedAt: null,
  aiInsightsSuppressedUntil: null,
  aiInsightsSuppressedBy: null,
  aiInsightsSuppressedByName: null,
  aiInsightsSuppressedReason: null,
  autochargeEnabled: null,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
};

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(siteRoutes);
  await app.ready();
  return app;
}

describe('Site routes - handler logic', () => {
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
    dbResults = [];
    dbCallIndex = 0;
    vi.clearAllMocks();
  });

  // --- GET /v1/sites ---

  describe('GET /v1/sites', () => {
    it('returns paginated site list', async () => {
      const siteRow = {
        id: VALID_SITE_ID,
        name: 'Test Site',
        address: null,
        city: 'Portland',
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        contactName: null,
        contactEmail: null,
        contactPhone: null,
        contactIsPublic: false,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: null,
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        stationCount: 3,
        loadManagementEnabled: false,
        underMaintenance: false,
        maxPowerKw: null,
        totalDrawKw: 0,
      };
      setupDbResults([siteRow], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data).toHaveLength(1);
      expect(body.data[0].name).toBe('Test Site');
      // The count at a site is the one of the Dashboard: accepted stations only.
      expect(databaseModule.isCountedStation).toHaveBeenCalled();
    });

    it('returns empty when no sites', async () => {
      setupDbResults([], [{ count: 0 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().data).toHaveLength(0);
      expect(response.json().total).toBe(0);
    });

    it('returns 401 without auth', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sites',
      });
      expect(response.statusCode).toBe(401);
    });

    it('accepts every sort key in both directions', async () => {
      for (const sort of ['name', 'location', 'stationCount', 'loadManagement', 'createdAt']) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/sites?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('lists only the sites named by ids, once each, within the caller scope', async () => {
      const drizzle = await import('drizzle-orm');
      vi.mocked(drizzle.inArray).mockClear();
      vi.mocked(getUserSiteIds).mockResolvedValueOnce(['sit_a', 'sit_b']);
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/sites?ids=sit_a,sit_c,sit_a',
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
      const lists = vi.mocked(drizzle.inArray).mock.calls.map((call) => call[1]);
      // The caller's sites, then the named ones: both conditions apply.
      expect(lists).toEqual([
        ['sit_a', 'sit_b'],
        ['sit_a', 'sit_c'],
        // The rows of the page chosen from them.
        expect.anything(),
      ]);
    });

    it('refuses more than 100 ids or an empty id', async () => {
      const many = Array.from({ length: 101 }, (_, i) => `sit_${String(i)}`).join(',');
      for (const ids of [many, 'sit_a,,sit_b', 'sit_a;drop']) {
        const response = await app.inject({
          method: 'GET',
          url: `/sites?ids=${encodeURIComponent(ids)}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, ids).toBe(400);
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=sites.name', 'sort=powerDraw', 'sort=name&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/sites?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });
  });

  // --- GET /v1/sites/:id ---

  describe('GET /v1/sites/:id', () => {
    const layoutWithEquipment = {
      spotsPerRow: 10,
      rows: 2,
      facingDeg: 0,
      transformers: [{ id: 'tfm_a', x: 30, z: 2 }],
      energyAssets: [{ id: 'ena_b', x: 5, z: -2.5 }],
    };

    it('returns site when found, with its power equipment rows', async () => {
      const site = {
        id: VALID_SITE_ID,
        name: 'My Site',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        contactName: null,
        contactEmail: null,
        contactPhone: null,
        contactIsPublic: false,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: null,
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        hasStations: true,
        stationCount: 5,
        loadManagementEnabled: false,
        underMaintenance: false,
        maxPowerKw: null,
        totalDrawKw: 0,
      };
      setupDbResults([{ ...site }]);
      const equipment = {
        transformers: [
          {
            id: 'tfm_a',
            kind: 'service',
            name: 'Utility Transformer',
            ratedKva: 1500,
            maxContinuousKw: 1425,
          },
        ],
        energyAssets: [
          { id: 'ena_b', type: 'battery', name: 'Storage', capacityKwh: 500, peakKwp: null },
        ],
      };
      mockReadLayoutPowerEquipment.mockResolvedValueOnce(equipment);
      mockReadSiteLayout.mockResolvedValue({ settings: layoutWithEquipment });

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().name).toBe('My Site');
      // Positions by id in the layout settings, the names and ratings joined from the tables.
      expect(response.json().layoutSettings.transformers).toEqual([{ id: 'tfm_a', x: 30, z: 2 }]);
      expect(response.json().powerEquipment).toEqual(equipment);
      expect(mockReadLayoutPowerEquipment).toHaveBeenCalledWith(VALID_SITE_ID);

      // Without loadManagement:read the equipment is left out and not read (AZ50-I1).
      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'loadManagement:read',
      );
      mockReadLayoutPowerEquipment.mockClear();
      setupDbResults([{ ...site }]);
      const hidden = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(hidden.statusCode).toBe(200);
      mockReadSiteLayout.mockResolvedValue(null);
      expect(hidden.json()).not.toHaveProperty('powerEquipment');
      expect(mockReadLayoutPowerEquipment).not.toHaveBeenCalled();
      vi.mocked(requestHasPermission).mockResolvedValue(true);
    });

    it('carries the platform fee only with payments:read', async () => {
      const site = {
        id: VALID_SITE_ID,
        name: 'My Site',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        contactName: null,
        contactEmail: null,
        contactPhone: null,
        contactIsPublic: false,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: null,
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        hasStations: true,
        stationCount: 5,
        loadManagementEnabled: false,
        underMaintenance: false,
        maxPowerKw: null,
        totalDrawKw: 0,
      };
      setupDbResults([site]);
      const shown = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(shown.statusCode).toBe(200);
      expect(shown.json().platformFeePercent).toBe(5);

      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'payments:read',
      );
      setupDbResults([site]);
      const hidden = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(hidden.statusCode).toBe(200);
      expect(hidden.json()).not.toHaveProperty('platformFeePercent');
      vi.mocked(requestHasPermission).mockResolvedValue(true);
    });

    it('returns 404 when site not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SITE_NOT_FOUND');
    });
  });

  // --- POST /v1/sites ---

  describe('POST /v1/sites', () => {
    it('creates a site and returns 201', async () => {
      const site = {
        id: VALID_SITE_ID,
        name: 'New Site',
        address: '123 Main St',
        city: null,
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: null,
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // First query: ilike duplicate-name pre-check (no match -> [])
      // Second query: insert returning the new site
      setupDbResults([], [site]);

      const response = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'New Site', address: '123 Main St' },
      });

      expect(response.statusCode).toBe(201);
      expect(response.json().name).toBe('New Site');
      expect(mockSetSiteType).not.toHaveBeenCalled();
    });

    it('stores the site type of a new site through its writer', async () => {
      mockSetSiteType.mockClear();
      const created = { ...FULL_SITE_ROW, name: 'Curb Site' };
      const withType = {
        ...created,
        siteType: 'curbside',
      };
      mockSetSiteType.mockResolvedValueOnce({
        changed: true,
        typeChanged: true,
        placementChanged: false,
      });
      announceSiteChanged.mockClear();
      // Name pre-check, then the insert and the re-read in the transaction.
      setupDbResults([], [created], [withType]);
      const response = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'Curb Site', siteType: 'curbside' },
      });
      expect(response.statusCode).toBe(201);
      expect(announceSiteChanged.mock.calls).toEqual([[VALID_SITE_ID]]);
      expect(mockSetSiteType.mock.calls[0]?.[1]).toBe(VALID_SITE_ID);
      expect(mockSetSiteType.mock.calls[0]?.[2]).toBe('curbside');
      expect(response.json().siteType).toBe('curbside');
    });

    it('refuses an unknown site type', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'X', siteType: 'garage' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 404 to a site-restricted user and inserts nothing', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce([VALID_SITE_ID]);

      const response = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'New Site' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SITE_NOT_FOUND');
      expect(vi.mocked(databaseModule.db.insert)).not.toHaveBeenCalled();
    });

    it('returns 400 for missing name', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 for an invalid IANA timezone', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'New Site', timezone: 'Mars/Olympus_Mons' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('returns 400 for a country that is not an ISO 3166-1 code or country name', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'New Site', country: 'Atlantis' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Unknown country: use an ISO 3166-1 code or the English country name',
      });
    });
  });

  // --- PATCH /v1/sites/:id ---

  describe('PATCH /v1/sites/:id', () => {
    it('updates site and returns it', async () => {
      const updated = {
        id: VALID_SITE_ID,
        name: 'Updated Site',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: null,
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // 1: before SELECT, 2: UPDATE returning
      setupDbResults([updated], [updated]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'Updated Site' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().name).toBe('Updated Site');
    });

    describe('Continuous Load (%) country change (security case 590)', () => {
      const usSite = {
        id: VALID_SITE_ID,
        name: 'Depot',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        country: 'US',
        latitude: null,
        longitude: null,
        timezone: null,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: null,
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      const patchCountry = (country: string) =>
        app.inject({
          method: 'PATCH',
          url: `/sites/${VALID_SITE_ID}`,
          headers: { authorization: 'Bearer ' + token },
          payload: { country },
        });
      const lacksLoadManagementWrite = (): void => {
        vi.mocked(requestHasPermission).mockImplementation(
          async (_request, permission) => permission !== 'loadManagement:write',
        );
      };

      afterEach(() => {
        vi.mocked(requestHasPermission).mockResolvedValue(true);
        mockSiteHasTree.mockResolvedValue(false);
        mockRecomputeCapacity.mockClear();
      });

      it('refuses a default-moving country change without loadManagement:write and writes nothing', async () => {
        lacksLoadManagementWrite();
        mockSiteHasTree.mockResolvedValue(true);
        setupDbResults([usSite]);
        const response = await patchCountry('DE');
        expect(response.statusCode).toBe(403);
        expect(response.json().code).toBe('INSUFFICIENT_PERMISSIONS');
        expect(vi.mocked(databaseModule.db.update)).not.toHaveBeenCalled();
        expect(mockRecomputeCapacity).not.toHaveBeenCalled();
      });

      it('recomputes the tree in the update transaction with loadManagement:write', async () => {
        mockSiteHasTree.mockResolvedValue(true);
        setupDbResults([usSite], [{ country: 'US' }], [{ ...usSite, country: 'DE' }]);
        const response = await patchCountry('DE');
        expect(response.statusCode, response.body).toBe(200);
        expect(mockRecomputeCapacity).toHaveBeenCalledWith(
          expect.anything(),
          VALID_SITE_ID,
          expect.anything(),
          { countryBefore: 'US' },
        );
      });

      it('lets a site without load management equipment change its country with sites:write', async () => {
        lacksLoadManagementWrite();
        setupDbResults([usSite], [{ country: 'US' }], [{ ...usSite, country: 'DE' }]);
        const response = await patchCountry('DE');
        expect(response.statusCode).toBe(200);
      });

      it('lets a country change that keeps the default pass with sites:write', async () => {
        lacksLoadManagementWrite();
        mockSiteHasTree.mockResolvedValue(true);
        setupDbResults([usSite], [{ country: 'US' }], [{ ...usSite, country: 'CA' }]);
        const response = await patchCountry('CA');
        expect(response.statusCode).toBe(200);
        expect(mockSiteHasTree).not.toHaveBeenCalledWith(VALID_SITE_ID, expect.anything());
      });

      it('decides on the country another change stored meanwhile, read under the site lock', async () => {
        mockSiteHasTree.mockResolvedValue(true);
        // Read as the US, Germany by the time of the lock: back to the US moves the default.
        setupDbResults([usSite], [{ country: 'DE' }], [usSite]);
        expect((await patchCountry('US')).statusCode).toBe(200);
        expect(mockRecomputeCapacity).toHaveBeenCalledWith(
          expect.anything(),
          VALID_SITE_ID,
          expect.anything(),
          { countryBefore: 'DE' },
        );
        mockRecomputeCapacity.mockClear();
        vi.mocked(databaseModule.db.update).mockClear();
        lacksLoadManagementWrite();
        setupDbResults([usSite], [{ country: 'DE' }], [usSite]);
        expect((await patchCountry('US')).statusCode).toBe(403);
        expect(mockRecomputeCapacity).not.toHaveBeenCalled();
        expect(vi.mocked(databaseModule.db.update)).not.toHaveBeenCalled();
      });
    });

    it('returns 404 when site not found', async () => {
      // 1: before SELECT (empty), 2: UPDATE returning (empty)
      setupDbResults([], []);

      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'X' },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SITE_NOT_FOUND');
    });

    it('clears optional fields sent as null or an empty string', async () => {
      const before = {
        ...FULL_SITE_ROW,
        address: '1 Main St',
        contactEmail: 'ops@example.com',
        contactPhone: '555',
        latitude: '40.1',
        longitude: '-70.2',
      };
      const after = {
        ...before,
        address: null,
        contactEmail: null,
        contactPhone: null,
        latitude: null,
        longitude: null,
      };
      setupDbResults([before], [after]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: {
          address: '',
          contactEmail: '',
          contactPhone: null,
          latitude: '',
          longitude: null,
        },
      });

      expect(response.statusCode).toBe(200);
      const chain = vi.mocked(databaseModule.db.update).mock.results[0]?.value as {
        set: ReturnType<typeof vi.fn>;
      };
      expect(chain.set.mock.calls[0]?.[0]).toMatchObject({
        address: null,
        contactEmail: null,
        contactPhone: null,
        latitude: null,
        longitude: null,
      });
      // The OCPI location carries the address and coordinates.
      expect(publishOcpiLocationPush).toHaveBeenCalledWith(VALID_SITE_ID, null, expect.anything());
    });

    it('tells the open pages of the site, and nobody when nothing was saved', async () => {
      announceSiteChanged.mockClear();
      const patch = () =>
        app.inject({
          method: 'PATCH',
          url: `/sites/${VALID_SITE_ID}`,
          headers: { authorization: 'Bearer ' + token },
          payload: { city: 'Boston' },
        });
      setupDbResults([], []);
      expect((await patch()).statusCode).toBe(404);
      expect(announceSiteChanged).not.toHaveBeenCalled();
      setupDbResults([FULL_SITE_ROW], [{ ...FULL_SITE_ROW, city: 'Boston' }]);
      expect((await patch()).statusCode).toBe(200);
      expect(announceSiteChanged.mock.calls).toEqual([[FULL_SITE_ROW.id]]);
    });

    it('changes the site type through its writer and audits it', async () => {
      vi.mocked(databaseModule.writeAudit).mockClear();
      mockSetSiteType.mockClear();
      mockSetSiteType.mockResolvedValueOnce({
        changed: true,
        typeChanged: true,
        placementChanged: false,
      });
      const withType = {
        ...FULL_SITE_ROW,
        siteType: 'office_retail',
      };
      setupDbResults([FULL_SITE_ROW], [FULL_SITE_ROW], [withType]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { siteType: 'office_retail' },
      });
      expect(response.statusCode).toBe(200);
      expect(mockSetSiteType.mock.calls[0]?.[2]).toBe('office_retail');
      expect(response.json().siteType).toBe('office_retail');
      expect(vi.mocked(databaseModule.writeAudit).mock.calls[0]?.[1]).toMatchObject({
        action: 'updated',
        before: { siteType: 'parking_lot' },
        after: { siteType: 'office_retail' },
        notes: 'site type changed',
      });
    });

    it('sets the Depot site type through the writer', async () => {
      mockSetSiteType.mockClear();
      mockSetSiteType.mockResolvedValueOnce({
        changed: true,
        typeChanged: true,
        placementChanged: false,
      });
      const withType = {
        ...FULL_SITE_ROW,
        siteType: 'depot',
      };
      setupDbResults([FULL_SITE_ROW], [FULL_SITE_ROW], [withType]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { siteType: 'depot' },
      });
      expect(response.statusCode).toBe(200);
      expect(mockSetSiteType.mock.calls[0]?.[2]).toBe('depot');
      expect(response.json().siteType).toBe('depot');
    });

    it.each([
      ['the site type', { siteType: 'depot' }],
      ['the charger placement', { chargerPlacement: 'lot_edge' }],
    ])('refuses to change %s once the site has a saved layout design', async (_name, payload) => {
      mockSetSiteType.mockClear();
      vi.mocked(databaseModule.db.update).mockClear();
      mockReadSiteLayoutDesignType.mockResolvedValueOnce({ siteType: 'parking_lot' });
      setupDbResults([FULL_SITE_ROW]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { name: FULL_SITE_ROW.name, ...payload },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
      expect(mockSetSiteType).not.toHaveBeenCalled();
      expect(databaseModule.db.update).not.toHaveBeenCalled();
    });

    it('takes the site type the site has already, saved layout or not', async () => {
      mockReadSiteLayoutDesignType.mockResolvedValue({ siteType: 'parking_lot' });
      setupDbResults([FULL_SITE_ROW], [FULL_SITE_ROW]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { siteType: 'parking_lot' },
      });
      mockReadSiteLayoutDesignType.mockResolvedValue(null);
      expect(response.statusCode).toBe(200);
    });

    it('writes no type change when the site already has the type', async () => {
      mockSetSiteType.mockClear();
      vi.mocked(databaseModule.writeAudit).mockClear();
      setupDbResults([FULL_SITE_ROW], [FULL_SITE_ROW]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { siteType: 'parking_lot' },
      });
      expect(response.statusCode).toBe(200);
      expect(mockSetSiteType).toHaveBeenCalledTimes(1);
      expect(vi.mocked(databaseModule.writeAudit).mock.calls[0]?.[1]).not.toHaveProperty('notes');
    });

    it('still rejects an invalid email or coordinate', async () => {
      for (const payload of [{ contactEmail: 'not-an-email' }, { latitude: '91' }]) {
        const response = await app.inject({
          method: 'PATCH',
          url: `/sites/${VALID_SITE_ID}`,
          headers: { authorization: 'Bearer ' + token },
          payload,
        });
        expect(response.statusCode).toBe(400);
      }
    });

    it('does not push the OCPI location for a field partners do not see', async () => {
      const row = { ...FULL_SITE_ROW, reservationsEnabled: true };
      setupDbResults([row], [{ ...row, reservationsEnabled: false }]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { reservationsEnabled: false },
      });

      expect(response.statusCode).toBe(200);
      expect(publishOcpiLocationPush).not.toHaveBeenCalled();
    });

    it('answers 409 DUPLICATE_SITE_NAME when a concurrent rename takes the name', async () => {
      setupDbResults([{ id: VALID_SITE_ID, name: 'Old' }], []);
      vi.mocked(databaseModule.db.update).mockImplementationOnce(
        () =>
          ({
            set: () => ({
              where: () => ({
                returning: () => Promise.reject(Object.assign(new Error('dup'), { code: '23505' })),
              }),
            }),
          }) as never,
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'Taken' },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ code: 'DUPLICATE_SITE_NAME', field: 'name' });
    });

    it("re-renders the site's station screens when its display language changes", async () => {
      vi.mocked(requestStationMessageRepush).mockClear();
      const base = {
        id: VALID_SITE_ID,
        name: 'Site',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        autochargeEnabled: null,
        hoursOfOperation: null,
        metadata: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      setupDbResults(
        [{ ...base, stationMessageLanguage: null }],
        [{ ...base, stationMessageLanguage: 'de' }],
      );

      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { stationMessageLanguage: 'de' },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().stationMessageLanguage).toBe('de');
      expect(requestStationMessageRepush).toHaveBeenCalledWith(expect.anything(), {
        siteId: VALID_SITE_ID,
      });
    });

    it('does not re-render station screens when the display language is unchanged', async () => {
      vi.mocked(requestStationMessageRepush).mockClear();
      const row = {
        id: VALID_SITE_ID,
        name: 'Site',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: 'de',
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      setupDbResults([row], [row]);

      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { stationMessageLanguage: 'de' },
      });

      expect(response.statusCode).toBe(200);
      expect(requestStationMessageRepush).not.toHaveBeenCalled();
    });

    it('rejects an unsupported display language', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { stationMessageLanguage: 'fr' },
      });

      expect(response.statusCode).toBe(400);
    });

    it('returns 400 for a latitude outside [-90, 90]', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { latitude: '999' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Latitude must be a number from -90 to 90',
      });
    });

    it('returns 400 for a key the body does not define, naming the free vend route', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { name: 'Site', freeVendEnabled: true },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        message:
          'Unknown field freeVendEnabled: free vend is set with POST /v1/sites/:id/free-vend',
      });
    });

    it('returns 400 for any other unknown key', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { nmae: 'Typo' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: 'Unknown field nmae',
      });
    });

    it('returns 400 for an unknown country', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
        payload: { country: 'XX' },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });
  });

  // --- DELETE /v1/sites/:id ---

  describe('DELETE /v1/sites/:id', () => {
    it('deletes site when no stations attached', async () => {
      const site = {
        id: VALID_SITE_ID,
        name: 'Deleted Site',
        address: null,
        city: null,
        state: null,
        postalCode: null,
        country: null,
        latitude: null,
        longitude: null,
        timezone: null,
        hoursOfOperation: null,
        metadata: null,
        stationMessageLanguage: null,
        autochargeEnabled: null,
        aiInsightsEnabled: true,
        dataPlan: null,
        siteType: 'parking_lot',
        chargerPlacement: 'islands',
        carbonRegionCode: null,
        aiMonthlyTokenBudget: null,
        aiInsightsSuppressed: false,
        aiInsightsSuppressedSources: [],
        aiInsightsSuppressedAt: null,
        aiInsightsSuppressedUntil: null,
        aiInsightsSuppressedBy: null,
        aiInsightsSuppressedByName: null,
        aiInsightsSuppressedReason: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      setupDbResults(
        [site], // site row lock
        [], // no stations
        [], // no payment config
      );
      announceSiteChanged.mockClear();

      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().name).toBe('Deleted Site');
      // An open page of the site reads it again and says that it is gone.
      expect(announceSiteChanged.mock.calls).toEqual([[site.id]]);
      expect(databaseModule.db.transaction).toHaveBeenCalled();
    });

    it('publishes the location it captured before the delete, REMOVED to its partners', async () => {
      const captured = {
        siteId: VALID_SITE_ID,
        ocpiLocationId: 'LOC-1',
        partnerIds: ['opr_000000000001'],
        site: { id: VALID_SITE_ID },
        removedEvses: [],
      };
      vi.mocked(captureDeletedSiteLocation).mockResolvedValueOnce(captured as never);
      setupDbResults(
        [
          {
            id: VALID_SITE_ID,
            name: 'Gone',
            address: null,
            city: null,
            state: null,
            postalCode: null,
            country: null,
            latitude: null,
            longitude: null,
            timezone: null,
            hoursOfOperation: null,
            metadata: null,
            stationMessageLanguage: null,
            autochargeEnabled: null,
            aiInsightsEnabled: true,
            dataPlan: null,
            siteType: 'parking_lot',
            chargerPlacement: 'islands',
            carbonRegionCode: null,
            aiMonthlyTokenBudget: null,
            aiInsightsSuppressed: false,
            aiInsightsSuppressedSources: [],
            aiInsightsSuppressedAt: null,
            aiInsightsSuppressedUntil: null,
            aiInsightsSuppressedBy: null,
            aiInsightsSuppressedByName: null,
            aiInsightsSuppressedReason: null,
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
        ],
        [],
        [],
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(captureDeletedSiteLocation).toHaveBeenCalledWith(
        expect.objectContaining({ id: VALID_SITE_ID }),
        expect.anything(),
      );
      expect(publishOcpiDeletedSiteLocation).toHaveBeenCalledWith(captured, expect.anything());
    });

    it('deletes the floor plan pictures it read in the transaction, after the commit', async () => {
      const objects = [{ s3Key: `sites/${VALID_SITE_ID}/floor-plans/a-plan.png`, s3Bucket: 'b' }];
      mockReadSiteLayoutFloorPlanObjects.mockResolvedValueOnce(objects);
      setupDbResults([{ ...FULL_SITE_ROW, name: 'Plans' }], [], []);
      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(response.statusCode).toBe(200);
      expect(mockReadSiteLayoutFloorPlanObjects).toHaveBeenCalledWith(
        expect.anything(),
        VALID_SITE_ID,
      );
      expect(mockDeleteSiteFloorPlanObjects).toHaveBeenCalledWith(objects, expect.anything());
    });

    it('deletes no picture when the site is kept', async () => {
      setupDbResults([{ id: VALID_SITE_ID }], [{ id: 'sta_000000000002' }]);
      await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });
      expect(mockReadSiteLayoutFloorPlanObjects).not.toHaveBeenCalled();
      expect(mockDeleteSiteFloorPlanObjects).not.toHaveBeenCalled();
    });

    it('returns 409 when site has stations', async () => {
      setupDbResults([{ id: VALID_SITE_ID }], [{ id: 'sta_000000000002' }]);

      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SITE_HAS_STATIONS');
    });

    it('returns 409 SITE_PAYMENT_CONFIG_IN_USE when the payment config has payments', async () => {
      setupDbResults(
        [{ id: VALID_SITE_ID }],
        [], // no stations
        [{ id: 7, siteId: VALID_SITE_ID }], // payment config
        [{ id: 99 }], // a payment made with it
      );
      announceSiteChanged.mockClear();

      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SITE_PAYMENT_CONFIG_IN_USE');
      expect(databaseModule.writeAudit).not.toHaveBeenCalled();
      expect(announceSiteChanged).not.toHaveBeenCalled();
    });

    it('deletes a site whose payment config has no payments and audits the config', async () => {
      const config = { id: 7, siteId: VALID_SITE_ID, payoutAccountId: 'acct_1' };
      setupDbResults(
        [{ ...FULL_SITE_ROW, name: 'Paid Site' }],
        [], // no stations
        [config],
        [], // no payments
      );

      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(databaseModule.writeAudit).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'deleted',
          before: expect.objectContaining({ paymentConfig: config }),
        }),
        expect.anything(),
        expect.anything(),
      );
    });

    it('maps a foreign key race to 409 SITE_HAS_STATIONS', async () => {
      vi.mocked(databaseModule.db.transaction).mockRejectedValueOnce(
        Object.assign(new Error('fk'), { code: '23503' }),
      );
      setupDbResults([{ id: 'sta_000000000002' }]);

      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json().code).toBe('SITE_HAS_STATIONS');
    });

    it('returns 404 when site not found', async () => {
      setupDbResults([]); // no site row to lock

      const response = await app.inject({
        method: 'DELETE',
        url: `/sites/${VALID_SITE_ID}`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SITE_NOT_FOUND');
    });
  });

  // --- GET /v1/sites/:id/stations ---

  describe('GET /v1/sites/:id/stations', () => {
    it('returns paginated stations for a site', async () => {
      const stationRow = {
        id: 'st-1',
        stationId: 'STATION-001',
        siteId: VALID_SITE_ID,
        vendorId: 'vnd_1',
        vendorName: 'ABB',
        model: null,
        serialNumber: null,
        availability: 'available',
        securityProfile: 0,
        ocppProtocol: 'ocpp2.1',
        lastHeartbeat: null,
        isOnline: false,
        onboardingStatus: 'accepted',
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        status: 'available',
        statusReason: null,
        connectorCount: 0,
        connectorTypes: null,
        underMaintenance: false,
        offlineViaLocalController: false,
        isSimulator: true,
        siteFreeVendEnabled: true,
        aiInsightsSuppressed: true,
        unitCount: 1,
        units: [{ id: 'sun_1', name: 'Box 1', connectorTypes: ['CCS2'] }],
        unassignedConnectorTypes: [],
      };
      // 1: site exists, 2: data, 3: count
      setupDbResults([{ id: VALID_SITE_ID }], [stationRow], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/stations`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data).toHaveLength(1);
      expect(body.data[0].ocppProtocol).toBe('ocpp2.1');
      // The site Stations tab shows the Vendor column of the shared stations table.
      expect(body.data[0].vendorId).toBe('vnd_1');
      expect(body.data[0].vendorName).toBe('ABB');
      // And its badges and units.
      expect(body.data[0]).toMatchObject({
        isSimulator: true,
        siteFreeVendEnabled: true,
        aiInsightsSuppressed: true,
        units: [{ name: 'Box 1' }],
      });
      // Conformance test stations are never listed at a site.
      expect(databaseModule.isOperatorStation).toHaveBeenCalled();
    });

    it('returns 404 when site not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/stations`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SITE_NOT_FOUND');
    });

    it('accepts every sort key in both directions', async () => {
      for (const sort of [
        'stationId',
        'site',
        'vendor',
        'model',
        'securityProfile',
        'ocppProtocol',
        'status',
        'connectors',
        'online',
        'lastHeartbeat',
        'createdAt',
      ]) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([{ id: VALID_SITE_ID }], [], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/sites/${VALID_SITE_ID}/stations?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=charging_stations.id', 'sort=model&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/stations?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });
  });

  // --- GET /v1/sites/:id/energy-history ---

  describe('GET /v1/sites/:id/energy-history', () => {
    it('returns daily energy history', async () => {
      setupDbResults(
        [{ timezone: 'America/New_York' }],
        [{ date: calendarDateIn(new Date(), 'America/New_York'), energyWh: 10000 }],
      );

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/energy-history`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(8);
      // A day without charging is 0, not left out: the chart drew a line across it.
      expect(body.map((d: { energyWh: number }) => d.energyWh)).toEqual([
        0, 0, 0, 0, 0, 0, 0, 10000,
      ]);
      expect(body[0]).toHaveProperty('date');
      expect(body[0]).toHaveProperty('energyWh');
    });
  });

  // --- GET /v1/sites/:id/revenue-history ---

  describe('GET /v1/sites/:id/revenue-history', () => {
    it('returns daily revenue history zero-filled across the range', async () => {
      setupDbResults([{ timezone: 'UTC' }]);
      const { aggregateRevenueRows } = sessionRevenueModule;
      mockQueryRevenue.mockResolvedValueOnce(
        aggregateRevenueRows([
          { key: '2025-01-02', taxRate: '0', grossCents: 500, source: 'session', count: 10 },
        ]),
      );

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/revenue-history?from=2025-01-01&to=2025-01-03`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body: { date: string; revenueCents: number; sessionCount: number }[] = response.json();
      // Every requested day is present; days without rows are zero-filled.
      const dates = body.map((r) => r.date);
      expect(dates).toContain('2025-01-01');
      expect(dates).toContain('2025-01-02');
      expect(dates).toContain('2025-01-03');
      expect(body.find((r) => r.date === '2025-01-02')).toEqual({
        date: '2025-01-02',
        revenueCents: 5000,
        sessionCount: 10,
      });
      expect(body.find((r) => r.date === '2025-01-01')).toEqual({
        date: '2025-01-01',
        revenueCents: 0,
        sessionCount: 0,
      });
    });
  });

  // --- GET /v1/sites/:id/meter-values ---

  describe('GET /v1/sites/:id/meter-values', () => {
    it('returns grouped meter values for a site', async () => {
      const rows = [
        {
          measurand: 'Energy.Active.Import.Register',
          unit: 'Wh',
          timestamp: new Date(),
          value: '1000',
        },
      ];
      setupDbResults(rows);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/meter-values`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(1);
      expect(body[0].measurand).toBe('Energy.Active.Import.Register');
    });
  });

  // --- GET /v1/sites/:id/sessions ---

  describe('GET /v1/sites/:id/sessions', () => {
    it('accepts every sort key in both directions', async () => {
      for (const sort of [
        'sessionId',
        'station',
        'driver',
        'status',
        'startedAt',
        'duration',
        'energy',
        'cost',
      ]) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/sites/${VALID_SITE_ID}/sessions?sort=${sort}&order=${order}`,
            headers: { authorization: 'Bearer ' + token },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of [
        'sort=vehicle',
        'sort=id',
        'sort=charging_sessions.id',
        'sort=energy&order=up',
      ]) {
        const response = await app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/sessions?${query}`,
          headers: { authorization: 'Bearer ' + token },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns paginated sessions for site', async () => {
      const session = {
        id: 'sess-1',
        stationId: VALID_STATION_ID,
        stationName: 'STATION-001',
        siteName: 'Test Site',
        evseId: null,
        unitName: null,
        connectorId: null,
        connectorType: null,
        idleStartedAt: null,
        co2AvoidedKg: '0.74',
        driverId: null,
        driverName: null,
        transactionId: null,
        status: 'completed',
        energyDeliveredWh: '5000',
        currentCostCents: null,
        finalCostCents: null,
        currency: null,
        startedAt: '2024-01-01T00:00:00.000Z',
        endedAt: null,
        freeVend: false,
        guestSessionToken: null,
        vehicleId: 'veh_1',
        vehicleName: '2024 Tesla Model 3',
        vehicleIdValue: '92D50A693F80',
        vehicleIdType: 'MacAddress',
        vehicleIdSource: 'id_token',
        autocharge: true,
        checkBilling: true,
        rebillStatus: 'manual',
      };
      setupDbResults([session], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/sessions`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(body).toHaveProperty('total');
      expect(body.data[0]).toMatchObject({
        vehicleName: '2024 Tesla Model 3',
        vehicleCapture: { value: '92D50A693F80', type: 'MacAddress', source: 'id_token' },
        autocharge: true,
        checkBilling: true,
        rebillStatus: 'manual',
        isGuestSession: false,
      });
      expect(body.data[0]).not.toHaveProperty('vehicleIdValue');

      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'payments:read',
      );
      setupDbResults([{ ...session, manualBilling: true }], [{ count: 1 }]);
      const hidden = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/sessions`,
        headers: { authorization: 'Bearer ' + token },
      });
      vi.mocked(requestHasPermission).mockResolvedValue(true);
      expect(hidden.json().data[0]).toMatchObject({
        checkBilling: true,
        rebillStatus: null,
        manualBilling: null,
      });
      // Sessions of conformance test stations are never listed.
      expect(databaseModule.inOperatorStation).toHaveBeenCalledWith(
        databaseModule.chargingSessions.stationId,
      );
    });
  });

  // --- GET /v1/sites/:id/metrics ---

  describe('GET /v1/sites/:id/metrics', () => {
    it('returns site metrics', async () => {
      const sessionStats = {
        totalSessions: 20,
        completedSessions: 18,
        faultedSessions: 1,
        totalEnergyWh: 100000,
        avgDurationMinutes: 45,
      };
      const utilizationStats = { sessionHours: 15, portCount: 4 };
      // Revenue: 20 sessions of 1070 at 7%, 3600 at 20%, and a 595 fee at 19%.
      const { aggregateRevenueRows } = sessionRevenueModule;
      mockQueryRevenue.mockResolvedValueOnce(
        aggregateRevenueRows([
          {
            key: null,
            taxRate: '0.07',
            grossCents: 1070,
            source: 'session',
            electricityCostCents: 5000,
            count: 20,
          },
          { key: null, taxRate: '0.2', grossCents: 3600, source: 'session', count: 1 },
          { key: null, taxRate: '0.19', grossCents: 595, source: 'fee', count: 1 },
        ]),
      );

      setupDbResults([sessionStats], [utilizationStats]);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/metrics`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('uptimePercent');
      expect(body).toHaveProperty('totalSessions');
      expect(body).toHaveProperty('utilizationPercent');
      expect(body).toHaveProperty('totalRevenueCents', 20 * 1070 + 3600 + 595);
      expect(body).toHaveProperty('totalNetRevenueCents', 20 * 1000 + 3000 + 500);
      expect(body).toHaveProperty('totalTaxCents', 20 * 70 + 600 + 95);
      expect(body).toHaveProperty('totalTransactions', 22);
      expect(body).toHaveProperty('avgRevenueCentsPerSession', Math.round((20 * 1070 + 3600) / 21));
      // Profit is revenue excluding tax minus electricity cost.
      expect(body).toHaveProperty('totalProfitCents', 23500 - 5000);
      expect(body).toHaveProperty('periodMonths');
      expect(body).toHaveProperty('costMissingSessionCount', 0);
      expect(body).toHaveProperty('currency', 'EUR');
      // Conformance test stations and their sessions stay out of the metrics.
      expect(databaseModule.inOperatorStation).toHaveBeenCalledWith(
        databaseModule.chargingSessions.stationId,
      );
      // Ports, uptime, utilization and disconnects count accepted stations only.
      expect(databaseModule.countedStationSql).toHaveBeenCalledWith('charging_stations');
      expect(databaseModule.countedStationSql).toHaveBeenCalledWith('cs');
      expect(databaseModule.inCountedStation).toHaveBeenCalledWith(
        databaseModule.chargingSessions.stationId,
      );
    });

    it('leaves sessions without an electricity cost out of profit and reports them', async () => {
      const { aggregateRevenueRows } = sessionRevenueModule;
      mockQueryRevenue.mockResolvedValueOnce(
        aggregateRevenueRows([
          {
            key: null,
            taxRate: '0',
            grossCents: 1000,
            source: 'session',
            costMissing: false,
            electricityCostCents: 900,
            count: 3,
          },
          {
            key: null,
            taxRate: '0.25',
            grossCents: 1250,
            source: 'session',
            costMissing: true,
            count: 2,
          },
          { key: null, taxRate: '0', grossCents: 200, source: 'fee', costMissing: false, count: 1 },
        ]),
      );
      setupDbResults(
        [
          {
            totalSessions: 5,
            completedSessions: 5,
            faultedSessions: 0,
            totalEnergyWh: 1,
            avgDurationMinutes: 1,
          },
        ],
        [{ sessionHours: 1, portCount: 1 }],
      );

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/metrics`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      // Revenue keeps every session; profit only the sessions with a cost and the fee.
      expect(body).toHaveProperty('totalRevenueCents', 3000 + 2500 + 200);
      expect(body).toHaveProperty('totalNetRevenueCents', 3000 + 2000 + 200);
      expect(body).toHaveProperty('totalProfitCents', 3000 + 200 - 900);
      expect(body).toHaveProperty('costMissingSessionCount', 2);
      expect(body).toHaveProperty('costMissingRevenueCents', 2500);
    });
  });

  // --- GET /v1/sites/:id/layout ---

  describe('GET /v1/sites/:id/layout', () => {
    const unitStation = {
      id: 'sta_000000000003',
      stationId: 'ABL-EM4',
      model: 'eM4',
      status: 'charging',
      statusReason: null,
      isOnline: true,
      securityProfile: 0,
      inMaintenance: false,
      isSimulator: false,
    };
    const unitEvses = [
      { id: 'evs_1', stationId: unitStation.id, evseId: 1, unitId: 'unt_1' },
      { id: 'evs_2', stationId: unitStation.id, evseId: 2, unitId: 'unt_1' },
      { id: 'evs_3', stationId: unitStation.id, evseId: 3, unitId: null },
    ];
    const evseSession = {
      id: 'ses_2',
      startedAt: '2026-11-11T08:00:00.000Z',
      energyDeliveredWh: 3200,
      currentCostCents: 120,
      currency: 'EUR',
      driver: { id: 'drv_1', name: 'Ann Lee', avatar: null },
      vehicle: { color: 'blue', bodyType: 'suv' },
    };
    const box1 = (evseIds: string[], evseNumbers: number[]) =>
      new Map([
        [
          unitStation.id,
          [
            {
              id: 'unt_1',
              stationId: unitStation.id,
              name: 'Box 1',
              sortOrder: 0,
              evseIds,
              evseNumbers,
            },
          ],
        ],
      ]);
    const getLayout = () =>
      app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/layout`,
        headers: { authorization: 'Bearer ' + token },
      });

    it('answers a station without units as before: no units, and no EVSE session while none is active (D3)', async () => {
      vi.mocked(requestHasPermission).mockResolvedValue(true);
      mockReadUnitsOfStations.mockResolvedValueOnce(new Map());
      mockReadLayoutEvseSessions.mockClear();
      setupDbResults(
        [{ id: VALID_SITE_ID }],
        [unitStation],
        [{ id: 'evs_1', stationId: unitStation.id, evseId: 1, unitId: null }],
        [],
        [],
        [],
      );
      const response = await getLayout();
      expect(response.statusCode).toBe(200);
      const [station] = response.json();
      expect(station.units).toEqual([]);
      expect(station.evses).toEqual([
        { evseId: 1, unitId: null, retired: false, session: null, connectors: [] },
      ]);
      // Every station's EVSE sessions are read: each car parks at its own EVSE.
      expect(mockReadLayoutEvseSessions).toHaveBeenCalledWith([unitStation.id], true);
    });

    it('lists the units and the session of each unit EVSE', async () => {
      vi.mocked(requestHasPermission).mockResolvedValue(true);
      mockReadUnitsOfStations.mockResolvedValueOnce(box1(['evs_1', 'evs_2'], [1, 2]));
      mockReadLayoutEvseSessions.mockResolvedValueOnce(new Map([['evs_2', evseSession]]));
      setupDbResults([{ id: VALID_SITE_ID }], [unitStation], unitEvses, [], [], []);
      const response = await getLayout();
      expect(response.statusCode).toBe(200);
      const [station] = response.json();
      expect(station.units).toEqual([{ id: 'unt_1', name: 'Box 1', evseIds: [1, 2] }]);
      expect(
        station.evses.map((e: { evseId: number; unitId: string | null; session: unknown }) => [
          e.evseId,
          e.unitId,
          e.session,
        ]),
      ).toEqual([
        [1, 'unt_1', null],
        [2, 'unt_1', evseSession],
        [3, null, null],
      ]);
      expect(mockReadLayoutEvseSessions).toHaveBeenLastCalledWith([unitStation.id], true);
    });

    it('reads no EVSE session without sessions:read and no driver without drivers:read', async () => {
      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'sessions:read',
      );
      mockReadLayoutEvseSessions.mockClear();
      mockReadUnitsOfStations.mockResolvedValueOnce(box1(['evs_1'], [1]));
      setupDbResults([{ id: VALID_SITE_ID }], [unitStation], unitEvses, [], [], []);
      const hidden = await getLayout();
      expect(hidden.statusCode).toBe(200);
      expect(hidden.json()[0].evses.every((e: { session: unknown }) => e.session == null)).toBe(
        true,
      );
      expect(mockReadLayoutEvseSessions).not.toHaveBeenCalled();

      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'drivers:read',
      );
      mockReadUnitsOfStations.mockResolvedValueOnce(box1(['evs_1'], [1]));
      setupDbResults([{ id: VALID_SITE_ID }], [unitStation], unitEvses, [], [], []);
      await getLayout();
      expect(mockReadLayoutEvseSessions).toHaveBeenLastCalledWith([unitStation.id], false);
      vi.mocked(requestHasPermission).mockResolvedValue(true);
    });

    it('gives a DC station its price display prices with sites:read alone, an AC station none, another site none', async () => {
      const dcStation = { ...unitStation, id: 'sta_000000000005', stationId: 'DC-1' };
      const acStation = { ...unitStation, id: 'sta_000000000006', stationId: 'AC-1' };
      const prices = { currency: 'EUR', pricePerKwh: 0.59, pricePerMinute: 0.1 };
      mockResolvePriceDisplays.mockClear();
      mockResolvePriceDisplays.mockImplementation((ids) =>
        Promise.resolve(new Map(ids.map((id) => [id, prices]))),
      );
      // Public prices, as the screen text: no other permission than sites:read (the route's own).
      vi.mocked(requestHasPermission).mockResolvedValue(false);
      mockReadUnitsOfStations.mockResolvedValueOnce(new Map());
      mockReadStationDataPlans.mockResolvedValueOnce(
        new Map([
          [dcStation.id, { chargingKind: 'dc', plan: 'wifi_or_wired', hasConfirmedSim: false }],
          [acStation.id, { chargingKind: 'ac', plan: 'wifi_or_wired', hasConfirmedSim: false }],
        ]),
      );
      setupDbResults([{ id: VALID_SITE_ID }], [dcStation, acStation], [], [], [], []);
      const shown = await getLayout();
      expect(shown.statusCode).toBe(200);
      const byId = new Map(
        shown
          .json<Array<{ id: string; priceDisplay: unknown }>>()
          .map((st) => [st.id, st.priceDisplay]),
      );
      expect(byId.get(dcStation.id)).toEqual(prices);
      expect(byId.get(acStation.id)).toBeNull();
      // Only the DC stations' tariffs are read.
      expect(mockResolvePriceDisplays).toHaveBeenCalledWith([dcStation.id], expect.anything());

      // A site outside the user's sites: not found, no tariff read.
      mockResolvePriceDisplays.mockClear();
      vi.mocked(getUserSiteIds).mockResolvedValueOnce(['sit_other']);
      mockReadUnitsOfStations.mockResolvedValueOnce(new Map());
      mockReadStationDataPlans.mockResolvedValueOnce(
        new Map([
          [dcStation.id, { chargingKind: 'dc', plan: 'wifi_or_wired', hasConfirmedSim: false }],
        ]),
      );
      setupDbResults([{ id: VALID_SITE_ID }], [dcStation], [], [], [], []);
      const other = await getLayout();
      expect(other.statusCode).toBe(404);
      expect(mockResolvePriceDisplays).not.toHaveBeenCalled();
      vi.mocked(requestHasPermission).mockResolvedValue(true);
      mockResolvePriceDisplays.mockImplementation(() => Promise.resolve(new Map()));
    });

    it('returns layout with station positions and EVSEs', async () => {
      const stationRow = {
        id: 'sta_000000000003',
        stationId: 'STATION-001',
        model: 'Model X',
        status: 'available',
        statusReason: null,
        isOnline: true,
        securityProfile: 0,
        inMaintenance: false,
        isSimulator: false,
      };
      const evseRow = {
        id: 'evs_000000000001',
        stationId: 'sta_000000000003',
        evseId: 1,
        unitId: null,
      };
      const connectorRow = {
        id: 'con_000000000002',
        evseId: 'evs_000000000001',
        connectorId: 1,
        connectorType: 'CCS2',
        maxPowerKw: 150,
        status: 'available',
      };

      // 1: site exists, 2: stations, 3: evses, 4: connectors, 5: sessions, 6: display messages
      setupDbResults(
        [{ id: VALID_SITE_ID }],
        [stationRow],
        [evseRow],
        [connectorRow],
        [], // no active sessions
        [], // no display messages
      );

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/layout`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveLength(1);
      expect(body[0].stationId).toBe('STATION-001');
      expect(body[0]).toMatchObject({
        placed: false,
        freePosition: null,
        chargingKind: 'ac',
        cellular: false,
        // The layout popup offers its simulator actions only for a simulator station.
        isSimulator: false,
      });
      // The EVSEs and connectors come in the order of their numbers.
      const { db, evses, connectors } = await import('@evtivity/database');
      const columns = vi.mocked(db.select).mock.results.flatMap((r) => {
        const chain = r.value as unknown as Record<'from' | 'orderBy', ReturnType<typeof vi.fn>>;
        const table: unknown = chain.from.mock.calls[0]?.[0];
        return table === evses || table === connectors ? [chain.orderBy.mock.calls.length] : [];
      });
      expect(columns.slice(-2)).toEqual([1, 1]);
    });

    it('adds where each station stands, its charging kind and the cellular flag', async () => {
      const saved = {
        id: 'sta_000000000003',
        stationId: 'STATION-001',
        model: null,
        status: 'available',
        statusReason: null,
        isOnline: true,
        securityProfile: 0,
        inMaintenance: false,
        isSimulator: false,
      };
      const unplaced = {
        ...saved,
        id: 'sta_000000000004',
        stationId: 'STATION-002',
        inMaintenance: true,
        isSimulator: false,
      };
      mockReadStationDataPlans.mockResolvedValueOnce(
        new Map([
          [
            'sta_000000000003',
            { chargingKind: 'dc', plan: 'wifi_or_wired', hasConfirmedSim: true },
          ],
          ['sta_000000000004', { chargingKind: 'ac', plan: 'cellular', hasConfirmedSim: false }],
        ]),
      );
      mockReadSiteLayout.mockResolvedValueOnce({
        places: new Map([
          [saved.id, { x: 20, y: 20, free: null }],
          [unplaced.id, { x: 220, y: 20, free: { x: 4.5, z: -2, rotationDeg: 30 } }],
        ]),
        held: new Set([saved.id]),
      });
      setupDbResults([{ id: VALID_SITE_ID }], [saved, unplaced], [], [], [], []);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/layout`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      const [first, second] = response.json();
      expect(first).toMatchObject({
        positionX: 20,
        positionY: 20,
        placed: true,
        freePosition: null,
        chargingKind: 'dc',
        cellular: true,
        inMaintenance: false,
        isSimulator: false,
      });
      expect(second).toMatchObject({
        positionX: 220,
        positionY: 20,
        placed: false,
        freePosition: { x: 4.5, z: -2, rotationDeg: 30 },
        chargingKind: 'ac',
        cellular: true,
        inMaintenance: true,
        isSimulator: false,
      });
    });

    it('shows the active session only with sessions:read, and its driver only with drivers:read too', async () => {
      const station = {
        id: 'sta_000000000003',
        stationId: 'STATION-001',
        model: null,
        status: 'charging',
        statusReason: null,
        isOnline: true,
        securityProfile: 0,
        inMaintenance: false,
        isSimulator: false,
      };
      const session = {
        id: 'ses_1',
        startedAt: '2026-10-31T10:00:00.000Z',
        energyDeliveredWh: 1200,
        currentCostCents: 150,
        currency: 'USD',
        evseId: null,
        driver: null,
        vehicle: { color: 'red', bodyType: 'suv' },
      };
      const get = () =>
        app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/layout`,
          headers: { authorization: 'Bearer ' + token },
        });

      // No sessions:read: no session, and nothing read.
      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'sessions:read',
      );
      mockReadLayoutStationSessions.mockClear();
      setupDbResults([{ id: VALID_SITE_ID }], [station], [], [], [], []);
      const hidden = await get();
      expect(hidden.statusCode).toBe(200);
      expect(hidden.json()[0].session).toBeNull();
      expect(mockReadLayoutStationSessions).not.toHaveBeenCalled();

      // sessions:read without drivers:read: the reader is told to leave the driver out.
      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'drivers:read' && permission !== 'fleets:read',
      );
      mockReadLayoutStationSessions.mockResolvedValueOnce(new Map([[station.id, session]]));
      setupDbResults([{ id: VALID_SITE_ID }], [station], [], [], [], []);
      const shown = await get();
      expect(shown.json()[0].session).toEqual(session);
      expect(mockReadLayoutStationSessions).toHaveBeenLastCalledWith([station.id], false);

      // Both, without fleets:read: the driver is read, no departure.
      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'fleets:read',
      );
      setupDbResults([{ id: VALID_SITE_ID }], [station], [], [], [], []);
      await get();
      expect(mockReadLayoutStationSessions).toHaveBeenLastCalledWith([station.id], true);
    });

    it('asks for the departures of the site only with fleets:read while the Fleet feature is on', async () => {
      const station = {
        id: 'sta_000000000003',
        stationId: 'STATION-001',
        model: null,
        status: 'charging',
        statusReason: null,
        isOnline: true,
        securityProfile: 0,
        inMaintenance: false,
        isSimulator: false,
      };
      const departure = {
        id: 'vdp_1',
        departureAt: '2026-11-03T13:30:00.000Z',
        timezone: 'America/Los_Angeles',
        readiness: 'on_track',
        reason: null,
        targetKwh: 120,
        targetSocPercent: null,
        deliveredKwh: 45,
        shortfallKwh: 0,
        predictedReadyAt: '2026-11-03T12:10:00.000Z',
      };
      const session = {
        id: 'ses_1',
        startedAt: '2026-10-31T10:00:00.000Z',
        energyDeliveredWh: 1200,
        currentCostCents: 150,
        currency: 'USD',
        evseId: null,
        driver: null,
        vehicle: null,
        departure,
      };
      const get = () =>
        app.inject({
          method: 'GET',
          url: `/sites/${VALID_SITE_ID}/layout`,
          headers: { authorization: 'Bearer ' + token },
        });

      vi.mocked(requestHasPermission).mockResolvedValue(true);
      mockIsFleetEnabled.mockResolvedValue(true);
      mockReadLayoutStationSessions.mockResolvedValueOnce(new Map([[station.id, session]]));
      setupDbResults([{ id: VALID_SITE_ID }], [station], [], [], [], []);
      const shown = await get();
      expect(mockReadLayoutStationSessions).toHaveBeenLastCalledWith(
        [station.id],
        true,
        VALID_SITE_ID,
      );
      expect(shown.json()[0].session.departure).toEqual(departure);
      // No driver id in the departure.
      expect(JSON.stringify(shown.json()[0].session.departure)).not.toContain('drv_');

      // Without fleets:read: the reader is not asked for departures.
      vi.mocked(requestHasPermission).mockImplementation(
        async (_r, permission) => permission !== 'fleets:read',
      );
      setupDbResults([{ id: VALID_SITE_ID }], [station], [], [], [], []);
      await get();
      expect(mockReadLayoutStationSessions).toHaveBeenLastCalledWith([station.id], true);

      // The Fleet feature off: no departures either.
      vi.mocked(requestHasPermission).mockResolvedValue(true);
      mockIsFleetEnabled.mockResolvedValue(false);
      setupDbResults([{ id: VALID_SITE_ID }], [station], [], [], [], []);
      await get();
      expect(mockReadLayoutStationSessions).toHaveBeenLastCalledWith([station.id], true);
      mockIsFleetEnabled.mockResolvedValue(true);
    });

    it('returns 404 when site not found', async () => {
      setupDbResults([]);

      const response = await app.inject({
        method: 'GET',
        url: `/sites/${VALID_SITE_ID}/layout`,
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('SITE_NOT_FOUND');
    });
  });

  it('has no route that stores positions any more: the design is saved as a whole', async () => {
    const response = await app.inject({
      method: 'PUT',
      url: `/sites/${VALID_SITE_ID}/layout`,
      headers: { authorization: 'Bearer ' + token },
      payload: { positions: [] },
    });
    expect(response.statusCode).toBe(404);
  });

  // --- GET /v1/sites/export ---

  describe('GET /v1/sites/export', () => {
    it('returns CSV data with correct content type', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sites/export',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/csv');
    });
  });

  // --- GET /v1/sites/export/template ---

  describe('GET /v1/sites/export/template', () => {
    it('returns template CSV', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/sites/export/template',
        headers: { authorization: 'Bearer ' + token },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('text/csv');
    });
  });

  // --- POST /v1/sites/import ---

  describe('POST /v1/sites/import', () => {
    it('imports sites from rows and returns result', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sites/import',
        headers: { authorization: 'Bearer ' + token },
        payload: {
          rows: [{ siteName: 'Imported Site' }],
          updateExisting: false,
        },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toHaveProperty('sitesCreated');
    });

    it('refuses station rows without stations:write', async () => {
      vi.mocked(requestHasPermission).mockResolvedValueOnce(false);
      const response = await app.inject({
        method: 'POST',
        url: '/sites/import',
        headers: { authorization: 'Bearer ' + token },
        payload: {
          rows: [{ siteName: 'Imported Site', stationId: 'CS-1' }],
          updateExisting: true,
        },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json().code).toBe('INSUFFICIENT_PERMISSIONS');
      expect(requestHasPermission).toHaveBeenCalledWith(expect.anything(), 'stations:write');
      expect(importSitesCsv).not.toHaveBeenCalled();
    });

    it('imports site-only rows without asking for stations:write', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sites/import',
        headers: { authorization: 'Bearer ' + token },
        payload: { rows: [{ siteName: 'Only A Site', stationId: '' }], updateExisting: false },
      });

      expect(response.statusCode).toBe(200);
      expect(requestHasPermission).not.toHaveBeenCalled();
    });

    it('returns 400 for invalid body', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/sites/import',
        headers: { authorization: 'Bearer ' + token },
        payload: { rows: 'not-array', updateExisting: false },
      });

      expect(response.statusCode).toBe(400);
    });
  });
});
