// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const SITE_ID = 'sit_000000000001';
const OTHER_SITE_ID = 'sit_000000000999';
const USER_ID = 'usr_000000000001';
const ROLE_ID = 'rol_000000000001';
const STATION_ID = 'sta_000000000001';
const PRICING_GROUP_ID = 'pgr_000000000001';

// -- DB mock: each awaited chain consumes the next queued result. An Error
// result makes that query reject. `values` and `set` arguments are recorded.

let dbResults: unknown[] = [];
let dbCallIndex = 0;
const writes: { method: 'values' | 'set'; arg: unknown }[] = [];

function setupDbResults(...results: unknown[]) {
  dbResults = results;
  dbCallIndex = 0;
}

function makeChain() {
  const chain: Record<string, unknown> = {};
  const methods = [
    'select',
    'selectDistinct',
    'from',
    'where',
    'orderBy',
    'limit',
    'offset',
    'innerJoin',
    'leftJoin',
    'groupBy',
    'having',
    'returning',
    'onConflictDoUpdate',
    'as',
    'for',
  ];
  for (const m of methods) {
    chain[m] = vi.fn(() => chain);
  }
  chain['values'] = vi.fn((arg: unknown) => {
    writes.push({ method: 'values', arg });
    return chain;
  });
  chain['set'] = vi.fn((arg: unknown) => {
    writes.push({ method: 'set', arg });
    return chain;
  });
  chain['then'] = (resolve?: (v: unknown) => unknown, reject?: (r: unknown) => unknown) => {
    const r = dbResults[dbCallIndex] ?? [];
    dbCallIndex++;
    if (r instanceof Error) return Promise.reject(r).then(resolve, reject);
    return Promise.resolve(r).then(resolve, reject);
  };
  return chain;
}

// The AI insights scope reads the database; these tests cover the routes only.
// The station and site pricing assignment runs on the mocked db (the scope
// lock and the Selected Sites check are covered in tariff-sites.test.ts).
vi.mock('../lib/tariff-sites.js', async () => {
  const { db } = await import('@evtivity/database');
  class SiteLimitedGroupError extends Error {}
  return {
    SiteLimitedGroupError,
    SITE_LIMITED_GROUP_REPLY: {
      error: 'site limited',
      code: 'PRICING_GROUP_HAS_SITE_LIMITED_TARIFFS',
    },
    assignToStationOrSite: (_groupId: string, run: (tx: unknown) => unknown) => run(db),
  };
});

vi.mock('../services/ai-insight-scope.service.js', () => ({
  initialSiteAiInsightsSelected: vi.fn().mockResolvedValue(true),
  isOutsideAiInsightScope: () => false,
  siteAiInsightsScopeStatus: vi.fn().mockResolvedValue({ enabled: true, reason: 'all_sites' }),
  stationAiInsightsScopeStatus: vi.fn().mockResolvedValue({ enabled: true, reason: 'all_sites' }),
}));
const { mockReadLayoutStationSessions, mockIsFleetEnabled } = vi.hoisted(() => ({
  mockIsFleetEnabled: vi.fn(async () => true),
  mockReadLayoutStationSessions: vi.fn(async () => new Map()),
}));
vi.mock('../lib/site-layout-sessions.js', () => ({
  readLayoutStationSessions: mockReadLayoutStationSessions,
  readLayoutEvseSessions: vi.fn(() => Promise.resolve(new Map())),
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

vi.mock('@evtivity/database', async () => {
  const rawTimestamp = await import('@evtivity/database/src/lib/raw-timestamp.js');
  const tx = {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
  };
  return {
    stationUnits: {},
    ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
    siteLiveDrawKwSql: vi.fn((siteId: string) => `SITE_LIVE_DRAW(${siteId})`),
    ...(await import('@evtivity/database/src/lib/ai-insight-suppression.js')),
    ...(await import('./helpers/departure-schema-mocks.js')).departureSchemaMocks(),
    isFleetEnabled: mockIsFleetEnabled,
    ...rawTimestamp,
    getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
    readStationDataPlans: vi.fn(() => Promise.resolve(new Map())),
    boardOf: (r: { boardX?: number | null; boardY?: number | null }) =>
      r.boardX != null && r.boardY != null ? { x: r.boardX, y: r.boardY } : null,
    saveSiteLayout: vi.fn(() => Promise.resolve()),
    readSiteLayoutSettings: vi.fn(async () =>
      (await import('@evtivity/lib/site-layout')).effectiveLayoutSettings(null),
    ),
    readStationLayoutKinds: vi.fn(() => Promise.resolve(new Map())),
    readUnitsOfStations: vi.fn(() => Promise.resolve(new Map())),
    readSiteUnitBoardPositions: vi.fn(() => Promise.resolve(new Map())),
    LayoutUnitNotFoundError: class extends Error {},
    ChargerPlacementSiteTypeError: class extends Error {},
    db: {
      select: vi.fn(() => makeChain()),
      selectDistinct: vi.fn(() => makeChain()),
      insert: vi.fn(() => makeChain()),
      update: vi.fn(() => makeChain()),
      delete: vi.fn(() => makeChain()),
      execute: vi.fn(() => Promise.resolve([])),
      transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
    },
    writeAudit: vi.fn().mockResolvedValue(undefined),
    clearFreeVendCache: vi.fn(),
    clearElectricityRateCache: vi.fn(),
    pgErrorCode: (err: unknown) => (err as { code?: string } | null)?.code,
    PG_FOREIGN_KEY_VIOLATION: '23503',
    siteAuditLog: { name: 'site_audit_log' },
    configTemplateAuditLog: { name: 'config_template_audit_log' },
    pricingAssignmentAuditLog: { name: 'pricing_assignment_audit_log' },
    sites: {},
    vendors: {},
    chargingStations: {
      id: { name: 'id', table: {} },
      siteId: { name: 'site_id', table: {} },
    },
    chargingSessions: { status: 'charging_sessions.status', idleStartedAt: 'idle_started_at' },
    maintenanceEvents: {},
    drivers: {},
    meterValues: {},
    stationLayoutPositions: {},
    evses: {},
    connectors: {},
    siteLoadManagement: {},
    displayMessages: {},
    pricingGroupSites: {},
    pricingGroups: {},
    configTemplates: {},
    carbonIntensityFactors: {},
    siteElectricityRatePeriods: {},
    paymentRecords: {},
  };
});

vi.mock('drizzle-orm', () => {
  const sqlFn = () => ({ as: vi.fn(), mapWith: vi.fn() });
  return {
    eq: vi.fn((a: unknown, b: unknown) => ({ eq: [a, b] })),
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
    isNull: vi.fn(),
    lte: vi.fn(),
    desc: vi.fn(),
    count: vi.fn(),
    inArray: vi.fn(),
    isNotNull: vi.fn((a: unknown) => ({ isNotNull: a })),
  };
});

vi.mock('@evtivity/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/lib')>();
  return {
    ...actual,
    deriveElectricityRatePriority: vi.fn(() => 7),
  };
});

vi.mock('@evtivity/services/station-message.service', () => ({
  requestStationMessageRepush: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/site-import.service.js', () => ({
  exportSitesCsv: vi.fn().mockResolvedValue('name\n'),
  exportSitesTemplateCsv: vi.fn().mockReturnValue('siteName\n'),
  importSitesCsv: vi.fn(),
}));

vi.mock('@evtivity/services/session-revenue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/services/session-revenue')>();
  return {
    ...actual,
    queryRevenue: vi.fn().mockResolvedValue(new Map()),
    queryRevenueTotal: vi.fn().mockResolvedValue(actual.EMPTY_REVENUE),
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

vi.mock('../lib/pricing-events.js', () => ({
  publishPricingChanged: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../lib/pricing-group-lookup.js', () => ({
  pricingGroupExists: vi.fn().mockResolvedValue(true),
}));

vi.mock('../lib/ocpi-location-push.js', () => ({
  publishOcpiLocationPush: vi.fn().mockResolvedValue(undefined),
  captureDeletedSiteLocation: vi.fn().mockResolvedValue(null),
  publishOcpiDeletedSiteLocation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../services/site-ai-insights.service.js', () => ({
  suppressSiteAiInsights: vi.fn(),
  resumeSiteAiInsights: vi.fn(),
}));

vi.mock('../services/free-vend.service.js', () => ({
  setSiteFreeVend: vi.fn().mockResolvedValue({ pushId21: 'push-21', pushId16: '' }),
}));

import { db, writeAudit, clearElectricityRateCache } from '@evtivity/database';
import { ilike, sql, eq, isNotNull, inArray } from 'drizzle-orm';
import { getUserSiteIds } from '../lib/site-access.js';
import { publishPricingChanged } from '../lib/pricing-events.js';
import { pricingGroupExists } from '../lib/pricing-group-lookup.js';
import { setSiteFreeVend } from '../services/free-vend.service.js';
import {
  resumeSiteAiInsights,
  suppressSiteAiInsights,
} from '../services/site-ai-insights.service.js';
import { registerAuth } from '../plugins/auth.js';
import { siteRoutes } from '../routes/sites.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(siteRoutes);
  await app.ready();
  return app;
}

function valuesWrites(): Record<string, unknown>[] {
  return writes.filter((w) => w.method === 'values').map((w) => w.arg as Record<string, unknown>);
}
function setWrites(): Record<string, unknown>[] {
  return writes.filter((w) => w.method === 'set').map((w) => w.arg as Record<string, unknown>);
}
function auditCalls(): { action: string; notes?: string; before?: unknown; after?: unknown }[] {
  return vi
    .mocked(writeAudit)
    .mock.calls.map(
      (c) => c[1] as { action: string; notes?: string; before?: unknown; after?: unknown },
    );
}
// Template text of every sql`...` call, joined, so filters built with sql can be asserted.
function sqlTexts(): string[] {
  return vi
    .mocked(sql)
    .mock.calls.map((c) => (Array.isArray(c[0]) ? (c[0] as string[]).join('?') : ''));
}

const siteRow = {
  id: SITE_ID,
  name: 'Main Street',
  freeVendEnabled: false,
  freeVendTemplateId21: null as string | null,
  freeVendTemplateId16: null as string | null,
  carbonRegionCode: null as string | null,
};

describe('Site routes - extra coverage', () => {
  let app: FastifyInstance;
  let token: string;
  const auth = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: USER_ID, roleId: ROLE_ID });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setupDbResults();
    writes.length = 0;
  });

  describe('site access isolation', () => {
    const notFound = { code: 'SITE_NOT_FOUND', error: 'Site not found' };
    const rateNotFound = {
      code: 'ELECTRICITY_RATE_NOT_FOUND',
      error: 'Electricity rate not found',
    };
    const cases: {
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      url: string;
      payload?: unknown;
      expected: { code: string; error: string };
    }[] = [
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}`, expected: notFound },
      {
        method: 'PATCH',
        url: `/sites/${OTHER_SITE_ID}`,
        payload: { name: 'X' },
        expected: notFound,
      },
      { method: 'DELETE', url: `/sites/${OTHER_SITE_ID}`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/metrics`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/stations`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/energy-history`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/revenue-history`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/popular-times`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/meter-values`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/sessions`, expected: notFound },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/layout`, expected: notFound },
      {
        method: 'PUT',
        url: `/sites/${OTHER_SITE_ID}/layout`,
        payload: { positions: [] },
        expected: notFound,
      },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/pricing-groups`, expected: notFound },
      {
        method: 'POST',
        url: `/sites/${OTHER_SITE_ID}/pricing-groups`,
        payload: { pricingGroupId: PRICING_GROUP_ID },
        expected: notFound,
      },
      {
        method: 'DELETE',
        url: `/sites/${OTHER_SITE_ID}/pricing-groups/${PRICING_GROUP_ID}`,
        expected: notFound,
      },
      {
        method: 'POST',
        url: `/sites/${OTHER_SITE_ID}/free-vend`,
        payload: { enabled: true },
        expected: notFound,
      },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/carbon-region`, expected: notFound },
      {
        method: 'PUT',
        url: `/sites/${OTHER_SITE_ID}/carbon-region`,
        payload: { regionCode: null },
        expected: notFound,
      },
      { method: 'GET', url: `/sites/${OTHER_SITE_ID}/electricity-rates`, expected: notFound },
      {
        method: 'POST',
        url: `/sites/${OTHER_SITE_ID}/electricity-rates`,
        payload: { name: 'Flat', ratePerKwh: 0.1 },
        expected: notFound,
      },
      {
        method: 'PATCH',
        url: `/sites/${OTHER_SITE_ID}/electricity-rates/1`,
        payload: { name: 'Flat', ratePerKwh: 0.1 },
        expected: rateNotFound,
      },
      {
        method: 'DELETE',
        url: `/sites/${OTHER_SITE_ID}/electricity-rates/1`,
        expected: rateNotFound,
      },
    ];

    it.each(cases)(
      '$method $url returns 404 for a site outside the user scope',
      async ({ method, url, payload, expected }) => {
        vi.mocked(getUserSiteIds).mockResolvedValueOnce([SITE_ID]);
        const res = await app.inject({
          method,
          url,
          headers: auth(),
          ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
        });
        expect(res.statusCode).toBe(404);
        expect(res.json()).toEqual(expected);
        expect(getUserSiteIds).toHaveBeenCalledWith(USER_ID);
        expect(db.select).not.toHaveBeenCalled();
        expect(db.update).not.toHaveBeenCalled();
        expect(db.delete).not.toHaveBeenCalled();
        expect(db.insert).not.toHaveBeenCalled();
        expect(db.execute).not.toHaveBeenCalled();
      },
    );
  });

  describe('GET /sites', () => {
    it('returns an empty page without querying when the user has no sites', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce([]);
      const res = await app.inject({ method: 'GET', url: '/sites', headers: auth() });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [], total: 0 });
      expect(db.select).not.toHaveBeenCalled();
    });

    it('limits the list to the user site scope', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce([SITE_ID]);
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({ method: 'GET', url: '/sites', headers: auth() });
      expect(res.statusCode).toBe(200);
      expect(inArray).toHaveBeenCalledWith(undefined, [SITE_ID]);
    });

    it('applies search, city and state filters with the right patterns', async () => {
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({
        method: 'GET',
        url: '/sites?search=main&city=Portland&state=OR',
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [], total: 0 });
      const patterns = vi.mocked(ilike).mock.calls.map((c) => c[1]);
      // id, name, address, city, state, postal code and country (the Location
      // text is a concat_ws comparison, not an ilike).
      expect(patterns.filter((p) => p === '%main%')).toHaveLength(7);
      expect(patterns).toContain('Portland');
      expect(patterns).toContain('OR');
    });

    it('filters to sites with load management enabled', async () => {
      setupDbResults([], [{ count: 0 }]);
      await app.inject({ method: 'GET', url: '/sites?loadManagement=true', headers: auth() });
      const texts = sqlTexts();
      expect(texts.some((t) => t.includes(', false) = true'))).toBe(true);
      expect(texts.some((t) => t.includes(', false) = false'))).toBe(false);
    });

    it('filters to sites with load management disabled', async () => {
      setupDbResults([], [{ count: 0 }]);
      await app.inject({ method: 'GET', url: '/sites?loadManagement=false', headers: auth() });
      const texts = sqlTexts();
      expect(texts.some((t) => t.includes(', false) = false'))).toBe(true);
      expect(texts.some((t) => t.includes(', false) = true'))).toBe(false);
    });

    it('rejects an invalid loadManagement value', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/sites?loadManagement=maybe',
        headers: auth(),
      });
      expect(res.statusCode).toBe(400);
      expect(db.select).not.toHaveBeenCalled();
    });
  });

  describe('GET /sites/filter-options', () => {
    it('returns no locations without querying for a user with no sites', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce([]);
      const res = await app.inject({
        method: 'GET',
        url: '/sites/filter-options',
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ locations: [] });
      expect(db.selectDistinct).not.toHaveBeenCalled();
    });

    it('returns distinct city and state pairs', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce([SITE_ID]);
      setupDbResults([
        { city: 'Austin', state: 'TX' },
        { city: 'Portland', state: 'OR' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/sites/filter-options',
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        locations: [
          { city: 'Austin', state: 'TX' },
          { city: 'Portland', state: 'OR' },
        ],
      });
    });
  });

  describe('POST /sites and PATCH /sites/:id name uniqueness', () => {
    it('rejects a longitude outside [-180, 180] on create', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: auth(),
        payload: { name: 'Far Away', longitude: '180.5', hoursOfOperation: '  Mon-Fri  ' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
      expect(res.json().message).toBe('Longitude must be a number in [-180, 180]');
      expect(db.select).not.toHaveBeenCalled();
    });

    it('stores a trimmed name and whitespace-only hours as null', async () => {
      setupDbResults([], [{ ...siteRow }]);
      await app.inject({
        method: 'POST',
        url: '/sites',
        headers: auth(),
        payload: { name: '  Main Street ', hoursOfOperation: '   ' },
      });
      expect(valuesWrites()[0]).toMatchObject({ name: 'Main Street', hoursOfOperation: null });
    });

    it('returns 409 DUPLICATE_SITE_NAME on create when the name exists', async () => {
      setupDbResults([{ id: OTHER_SITE_ID }]);
      const res = await app.inject({
        method: 'POST',
        url: '/sites',
        headers: auth(),
        payload: { name: '  Main Street ' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('DUPLICATE_SITE_NAME');
      expect(db.insert).not.toHaveBeenCalled();
      expect(writeAudit).not.toHaveBeenCalled();
    });

    it('returns 409 DUPLICATE_SITE_NAME on rename to a taken name', async () => {
      setupDbResults([{ ...siteRow }], [{ id: OTHER_SITE_ID }]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${SITE_ID}`,
        headers: auth(),
        payload: { name: 'Taken Name' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('DUPLICATE_SITE_NAME');
      expect(db.update).not.toHaveBeenCalled();
    });

    it('skips the uniqueness check when the name is unchanged', async () => {
      const fullRow = {
        ...siteRow,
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
        aiMonthlyTokenBudget: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      setupDbResults([fullRow], [{ ...fullRow, city: 'Austin' }]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/sites/${SITE_ID}`,
        headers: auth(),
        payload: { name: 'Main Street', city: 'Austin' },
      });
      expect(res.statusCode).toBe(200);
      // One select for the before row only; no duplicate lookup.
      expect(db.select).toHaveBeenCalledTimes(1);
      expect(res.json().city).toBe('Austin');
      expect(auditCalls()[0]).toMatchObject({ action: 'updated', before: fullRow });
    });

    it('updates with a trimmed name and whitespace-only hours as null', async () => {
      const fullRow = { ...siteRow, hoursOfOperation: '9-5', metadata: null };
      setupDbResults([fullRow], [{ ...fullRow, hoursOfOperation: null }]);
      await app.inject({
        method: 'PATCH',
        url: `/sites/${SITE_ID}`,
        headers: auth(),
        payload: { name: '  Main Street  ', hoursOfOperation: '  ' },
      });
      expect(setWrites()[0]).toMatchObject({ name: 'Main Street', hoursOfOperation: null });
    });
  });

  describe('GET /sites/:id/popular-times', () => {
    it('averages session counts over the requested weeks', async () => {
      setupDbResults(
        [{ timezone: 'Europe/Berlin' }],
        [
          { dow: 1, hour: 8, totalSessions: 7 },
          { dow: 5, hour: 18, totalSessions: 2 },
        ],
      );
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/popular-times?weeks=4`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([
        { dow: 1, hour: 8, avgSessions: 1.8 },
        { dow: 5, hour: 18, avgSessions: 0.5 },
      ]);
    });

    it('falls back to America/New_York when the site has no timezone', async () => {
      setupDbResults([], []);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/popular-times`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
      const tzArgs = vi.mocked(sql).mock.calls.flatMap((c) => c.slice(1));
      expect(tzArgs).toContain('America/New_York');
    });

    it('rejects weeks above 12', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/popular-times?weeks=13`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe('GET /sites/:id/meter-values', () => {
    it('returns one per-minute summed series when a measurand is given', async () => {
      setupDbResults([
        // A sql field returns postgres text on the shared client.
        { timestamp: '2024-01-01 00:00:00+00', value: '22.5', unit: 'kW' },
        { timestamp: '2024-01-01 00:01:00+00', value: '30', unit: 'kW' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/meter-values?measurand=Power.Active.Import`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([
        {
          measurand: 'Power.Active.Import',
          unit: 'kW',
          values: [
            { timestamp: '2024-01-01T00:00:00.000Z', value: '22.5' },
            { timestamp: '2024-01-01T00:01:00.000Z', value: '30' },
          ],
        },
      ]);
      expect(eq).toHaveBeenCalledWith(undefined, 'Power.Active.Import');
    });

    it('returns a null unit for a measurand with no readings', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/meter-values?measurand=Voltage`,
        headers: auth(),
      });
      expect(res.json()).toEqual([{ measurand: 'Voltage', unit: null, values: [] }]);
    });

    it('groups readings without a measurand under "unknown"', async () => {
      setupDbResults([
        { measurand: null, unit: null, timestamp: '2024-01-01T00:00:00.000Z', value: '1' },
        { measurand: null, unit: null, timestamp: '2024-01-01T00:01:00.000Z', value: '2' },
      ]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/meter-values`,
        headers: auth(),
      });
      expect(res.json()).toEqual([
        {
          measurand: 'unknown',
          unit: null,
          values: [
            { timestamp: '2024-01-01T00:00:00.000Z', value: '1' },
            { timestamp: '2024-01-01T00:01:00.000Z', value: '2' },
          ],
        },
      ]);
    });
  });

  describe('GET /sites/:id/sessions filters', () => {
    it('maps status=idling to active sessions with an idle start', async () => {
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/sessions?status=idling&stationId=${STATION_ID}`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(eq).toHaveBeenCalledWith('charging_sessions.status', 'active');
      expect(eq).not.toHaveBeenCalledWith('charging_sessions.status', 'idling');
      expect(isNotNull).toHaveBeenCalledWith('idle_started_at');
      expect(eq).toHaveBeenCalledWith(undefined, STATION_ID);
    });

    it('filters by a plain status directly', async () => {
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/sessions?status=faulted`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(eq).toHaveBeenCalledWith('charging_sessions.status', 'faulted');
      expect(isNotNull).not.toHaveBeenCalledWith('idle_started_at');
    });
  });

  describe('GET /sites/:id/layout', () => {
    it('returns an empty list when the site has no stations', async () => {
      setupDbResults([{ id: SITE_ID }], []);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/layout`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
      expect(db.select).toHaveBeenCalledTimes(2);
    });

    it('marks plugged-in connectors and uses the newest display message', async () => {
      setupDbResults(
        [{ id: SITE_ID }],
        [
          {
            id: 'st-uuid-1',
            stationId: 'CS-1',
            model: 'M1',
            status: 'charging',
            statusReason: null,
            isOnline: true,
            securityProfile: 1,
            positionX: null,
            positionY: null,
            inMaintenance: false,
            isSimulator: false,
          },
        ],
        [{ id: 'evse-1', stationId: 'st-uuid-1', evseId: 1 }],
        [
          {
            id: 'conn-1',
            evseId: 'evse-1',
            connectorId: 1,
            connectorType: 'CCS2',
            maxPowerKw: 150,
            status: 'occupied',
          },
          {
            id: 'conn-2',
            evseId: 'evse-1',
            connectorId: 2,
            connectorType: 'Type2',
            maxPowerKw: 22,
            status: 'available',
          },
        ],
        [
          { stationId: 'st-uuid-1', connectorId: 'conn-1', energyDeliveredWh: '1234.5' },
          { stationId: 'st-uuid-1', connectorId: null, energyDeliveredWh: '99' },
        ],
        [
          { stationId: 'st-uuid-1', content: 'Newest message', priority: 'NormalCycle' },
          { stationId: 'st-uuid-1', content: 'Older message', priority: 'NormalCycle' },
        ],
      );
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/layout`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      const [station] = res.json();
      // No saved position: the first free slot, marked not placed.
      expect(station).toMatchObject({ positionX: 20, positionY: 20, placed: false });
      expect(station.displayMessage).toBe('Newest message');
      expect(station.screenMessage).toEqual({ text: 'Newest message', source: 'display_message' });
      expect(station.evses[0].connectors).toEqual([
        {
          connectorId: 1,
          connectorType: 'CCS2',
          maxPowerKw: 150,
          status: 'occupied',
          isPluggedIn: true,
          energyDeliveredWh: 1234.5,
          retired: false,
        },
        {
          connectorId: 2,
          connectorType: 'Type2',
          maxPowerKw: 22,
          status: 'available',
          isPluggedIn: false,
          energyDeliveredWh: null,
          retired: false,
        },
      ]);
    });
  });

  describe('GET /sites/:id/pricing-groups', () => {
    it('returns the assigned pricing group', async () => {
      const group = {
        id: PRICING_GROUP_ID,
        name: 'Standard',
        description: null,
        isDefault: false,
        tariffCount: 3,
      };
      setupDbResults([group]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/pricing-groups`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(group);
    });

    it('returns null when the site has no pricing group', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: `/sites/${SITE_ID}/pricing-groups`,
        headers: auth(),
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe('null');
    });
  });

  describe('POST /sites/:id/pricing-groups', () => {
    const url = `/sites/${SITE_ID}/pricing-groups`;
    const payload = { pricingGroupId: PRICING_GROUP_ID };

    it('returns 404 SITE_NOT_FOUND when the site does not exist', async () => {
      setupDbResults([]);
      const res = await app.inject({ method: 'POST', url, headers: auth(), payload });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('SITE_NOT_FOUND');
      expect(pricingGroupExists).not.toHaveBeenCalled();
    });

    it('returns 404 PRICING_GROUP_NOT_FOUND when the group does not exist', async () => {
      vi.mocked(pricingGroupExists).mockResolvedValueOnce(false);
      setupDbResults([{ id: SITE_ID }]);
      const res = await app.inject({ method: 'POST', url, headers: auth(), payload });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('PRICING_GROUP_NOT_FOUND');
      expect(pricingGroupExists).toHaveBeenCalledWith(PRICING_GROUP_ID);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('maps a foreign key race on insert to 404 PRICING_GROUP_NOT_FOUND', async () => {
      setupDbResults(
        [{ id: SITE_ID }],
        [],
        Object.assign(new Error('fk violation'), { code: '23503' }),
      );
      const res = await app.inject({ method: 'POST', url, headers: auth(), payload });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('PRICING_GROUP_NOT_FOUND');
      expect(writeAudit).not.toHaveBeenCalled();
      expect(publishPricingChanged).not.toHaveBeenCalled();
    });

    it('returns 500 for any other insert error', async () => {
      setupDbResults([{ id: SITE_ID }], [], Object.assign(new Error('boom'), { code: '08006' }));
      const res = await app.inject({ method: 'POST', url, headers: auth(), payload });
      expect(res.statusCode).toBe(500);
      expect(publishPricingChanged).not.toHaveBeenCalled();
    });

    it('creates a new assignment, audits it as created and publishes the change', async () => {
      const record = { siteId: SITE_ID, pricingGroupId: PRICING_GROUP_ID };
      setupDbResults([{ id: SITE_ID }], [], [record]);
      const res = await app.inject({ method: 'POST', url, headers: auth(), payload });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual(record);
      expect(valuesWrites()[0]).toEqual(record);
      expect(auditCalls()[0]).toMatchObject({
        action: 'created',
        before: null,
        after: { scope: 'site', siteId: SITE_ID, pricingGroupId: PRICING_GROUP_ID },
      });
      expect(publishPricingChanged).toHaveBeenCalledWith({
        pricingGroupId: PRICING_GROUP_ID,
        action: 'assignment.changed',
        siteId: SITE_ID,
      });
    });

    it('audits a replaced assignment as updated with the previous group', async () => {
      const record = { siteId: SITE_ID, pricingGroupId: PRICING_GROUP_ID };
      setupDbResults(
        [{ id: SITE_ID }],
        [{ siteId: SITE_ID, pricingGroupId: 'pgr_000000000077' }],
        [record],
      );
      const res = await app.inject({ method: 'POST', url, headers: auth(), payload });
      expect(res.statusCode).toBe(201);
      expect(auditCalls()[0]).toMatchObject({
        action: 'updated',
        before: { scope: 'site', siteId: SITE_ID, pricingGroupId: 'pgr_000000000077' },
      });
    });

    it('rejects a malformed pricing group id', async () => {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: auth(),
        payload: { pricingGroupId: 'not-an-id' },
      });
      expect(res.statusCode).toBe(400);
      expect(db.select).not.toHaveBeenCalled();
    });
  });

  describe('DELETE /sites/:id/pricing-groups/:pricingGroupId', () => {
    const url = `/sites/${SITE_ID}/pricing-groups/${PRICING_GROUP_ID}`;

    it('returns 404 PRICING_ASSIGNMENT_NOT_FOUND when nothing was removed', async () => {
      setupDbResults([]);
      const res = await app.inject({ method: 'DELETE', url, headers: auth() });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('PRICING_ASSIGNMENT_NOT_FOUND');
      expect(writeAudit).not.toHaveBeenCalled();
      expect(publishPricingChanged).not.toHaveBeenCalled();
    });

    it('removes the assignment, audits it and publishes the change', async () => {
      const record = { siteId: SITE_ID, pricingGroupId: PRICING_GROUP_ID };
      setupDbResults([record]);
      const res = await app.inject({ method: 'DELETE', url, headers: auth() });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(record);
      expect(auditCalls()[0]).toMatchObject({
        action: 'deleted',
        before: { scope: 'site', siteId: SITE_ID, pricingGroupId: PRICING_GROUP_ID },
      });
      expect(publishPricingChanged).toHaveBeenCalledWith({
        pricingGroupId: PRICING_GROUP_ID,
        action: 'assignment.changed',
        siteId: SITE_ID,
      });
    });
  });

  // The switch itself (templates, restore capture, pushes) is covered against a
  // real database in 112-site-lifecycle.integration.test.ts.
  describe('POST /sites/:id/free-vend', () => {
    const url = `/sites/${SITE_ID}/free-vend`;

    it('returns 404 when the site does not exist', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url,
        headers: auth(),
        payload: { enabled: true },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('SITE_NOT_FOUND');
      expect(setSiteFreeVend).not.toHaveBeenCalled();
    });

    it.each([true, false])('switches free vend to %s and returns the push ids', async (enabled) => {
      setupDbResults([siteRow]);
      const res = await app.inject({ method: 'POST', url, headers: auth(), payload: { enabled } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, pushId21: 'push-21', pushId16: '' });
      expect(setSiteFreeVend).toHaveBeenCalledWith(
        expect.objectContaining({ id: SITE_ID }),
        enabled,
        expect.objectContaining({ actor: 'operator' }),
        expect.anything(),
      );
    });
  });

  describe('carbon region', () => {
    const url = `/sites/${SITE_ID}/carbon-region`;

    it('GET returns 404 when the site does not exist', async () => {
      setupDbResults([]);
      const res = await app.inject({ method: 'GET', url, headers: auth() });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('SITE_NOT_FOUND');
    });

    it('GET returns nulls when no region is set', async () => {
      setupDbResults([{ carbonRegionCode: null }]);
      const res = await app.inject({ method: 'GET', url, headers: auth() });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        regionCode: null,
        regionName: null,
        carbonIntensityKgPerKwh: null,
      });
      expect(db.select).toHaveBeenCalledTimes(1);
    });

    it('GET returns the region with its intensity factor', async () => {
      setupDbResults(
        [{ carbonRegionCode: 'DE' }],
        [{ regionName: 'Germany', carbonIntensityKgPerKwh: '0.380' }],
      );
      const res = await app.inject({ method: 'GET', url, headers: auth() });
      expect(res.json()).toEqual({
        regionCode: 'DE',
        regionName: 'Germany',
        carbonIntensityKgPerKwh: '0.380',
      });
    });

    it('GET returns the code with null details when the factor row is missing', async () => {
      setupDbResults([{ carbonRegionCode: 'XX' }], []);
      const res = await app.inject({ method: 'GET', url, headers: auth() });
      expect(res.json()).toEqual({
        regionCode: 'XX',
        regionName: null,
        carbonIntensityKgPerKwh: null,
      });
    });

    it('PUT returns 404 when the site does not exist', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PUT',
        url,
        headers: auth(),
        payload: { regionCode: 'DE' },
      });
      expect(res.statusCode).toBe(404);
      expect(db.update).not.toHaveBeenCalled();
    });

    it('PUT returns 400 INVALID_REGION_CODE for an unknown region', async () => {
      setupDbResults([siteRow], []);
      const res = await app.inject({
        method: 'PUT',
        url,
        headers: auth(),
        payload: { regionCode: 'NOPE' },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('INVALID_REGION_CODE');
      expect(db.update).not.toHaveBeenCalled();
    });

    it('PUT stores a valid region and audits the change', async () => {
      setupDbResults([siteRow], [{ id: 1 }], [{ ...siteRow, carbonRegionCode: 'DE' }]);
      const res = await app.inject({
        method: 'PUT',
        url,
        headers: auth(),
        payload: { regionCode: 'DE' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(setWrites()[0]?.['carbonRegionCode']).toBe('DE');
      expect(auditCalls()[0]).toMatchObject({
        action: 'updated',
        notes: 'carbon-region updated',
        after: { carbonRegionCode: 'DE' },
      });
    });

    it('PUT clears the region without a factor lookup', async () => {
      setupDbResults([{ ...siteRow, carbonRegionCode: 'DE' }], []);
      const res = await app.inject({
        method: 'PUT',
        url,
        headers: auth(),
        payload: { regionCode: null },
      });
      expect(res.statusCode).toBe(200);
      expect(db.select).toHaveBeenCalledTimes(1);
      expect(setWrites()[0]?.['carbonRegionCode']).toBeNull();
      // The update returned no row, so the audit falls back to the before row.
      expect(auditCalls()[0]?.after).toMatchObject({ carbonRegionCode: 'DE' });
    });
  });

  describe('electricity rates', () => {
    const url = `/sites/${SITE_ID}/electricity-rates`;

    it('POST returns 404 when the site does not exist', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'POST',
        url,
        headers: auth(),
        payload: { name: 'Flat', ratePerKwh: 0.12 },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('SITE_NOT_FOUND');
      expect(db.insert).not.toHaveBeenCalled();
      expect(clearElectricityRateCache).not.toHaveBeenCalled();
    });

    it('POST returns 500 when the insert returns no row', async () => {
      setupDbResults([{ id: SITE_ID }], []);
      const res = await app.inject({
        method: 'POST',
        url,
        headers: auth(),
        payload: { name: 'Flat', ratePerKwh: 0.12 },
      });
      expect(res.statusCode).toBe(500);
      expect(clearElectricityRateCache).not.toHaveBeenCalled();
    });

    it('POST stores a flat default rate as a string and clears the cache', async () => {
      setupDbResults(
        [{ id: SITE_ID }],
        [
          {
            id: 5,
            siteId: SITE_ID,
            name: 'Flat',
            ratePerKwh: '0.12',
            restrictions: null,
            priority: 7,
            isDefault: true,
          },
        ],
      );
      const res = await app.inject({
        method: 'POST',
        url,
        headers: auth(),
        payload: { name: 'Flat', ratePerKwh: 0.12 },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({
        id: 5,
        siteId: SITE_ID,
        name: 'Flat',
        ratePerKwh: 0.12,
        restrictions: null,
        priority: 7,
        isDefault: true,
      });
      expect(valuesWrites()[0]).toEqual({
        siteId: SITE_ID,
        name: 'Flat',
        ratePerKwh: '0.12',
        restrictions: null,
        priority: 7,
        isDefault: true,
      });
      expect(clearElectricityRateCache).toHaveBeenCalledWith(SITE_ID);
    });

    it('PATCH returns 404 when the period does not belong to the site', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: `${url}/42`,
        headers: auth(),
        payload: { name: 'Peak', ratePerKwh: 0.3 },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('ELECTRICITY_RATE_NOT_FOUND');
      expect(clearElectricityRateCache).not.toHaveBeenCalled();
    });

    it('DELETE returns 404 when no period was deleted', async () => {
      setupDbResults([]);
      const res = await app.inject({ method: 'DELETE', url: `${url}/42`, headers: auth() });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('ELECTRICITY_RATE_NOT_FOUND');
      expect(clearElectricityRateCache).not.toHaveBeenCalled();
    });

    it('DELETE removes the period and clears the cache', async () => {
      setupDbResults([{ id: 42 }]);
      const res = await app.inject({ method: 'DELETE', url: `${url}/42`, headers: auth() });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(clearElectricityRateCache).toHaveBeenCalledWith(SITE_ID);
    });
  });

  describe('AI insight suppression of a site', () => {
    const suppression = {
      suppressedAt: new Date('2026-10-15T10:00:00Z'),
      suppressedUntil: null,
      suppressedBy: USER_ID,
      suppressedByName: 'Ada Lovelace',
      reason: 'Rebuild',
    };

    it('filters the list to suppressed sites and to sites in scope', async () => {
      setupDbResults([], [{ count: 0 }]);
      await app.inject({ method: 'GET', url: '/sites?aiInsights=in_scope', headers: auth() });
      expect(sqlTexts().some((t) => t.startsWith('NOT '))).toBe(true);
      vi.clearAllMocks();
      setupDbResults([], [{ count: 0 }]);
      await app.inject({ method: 'GET', url: '/sites?aiInsights=suppressed', headers: auth() });
      expect(sqlTexts().some((t) => t.startsWith('NOT '))).toBe(false);
      const res = await app.inject({
        method: 'GET',
        url: '/sites?aiInsights=maybe',
        headers: auth(),
      });
      expect(res.statusCode).toBe(400);
    });

    it('suppresses until a date and returns the counts', async () => {
      vi.mocked(suppressSiteAiInsights).mockResolvedValueOnce({
        ...suppression,
        suppressedUntil: new Date('2030-01-01T00:00:00Z'),
        insightsDismissed: 3,
        actionsExpired: 1,
      });
      const res = await app.inject({
        method: 'POST',
        url: `/sites/${SITE_ID}/ai-insights/suppress`,
        headers: auth(),
        payload: { reason: ' Rebuild ', until: '2030-01-01T00:00:00Z' },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json<Record<string, unknown>>();
      expect(body).toMatchObject({
        aiInsightsSuppressedByName: 'Ada Lovelace',
        aiInsightsSuppressedReason: 'Rebuild',
        insightsDismissed: 3,
        actionsExpired: 1,
      });
      const [siteId, input] = vi.mocked(suppressSiteAiInsights).mock.calls[0] ?? [];
      expect(siteId).toBe(SITE_ID);
      expect(input).toEqual({ reason: 'Rebuild', until: new Date('2030-01-01T00:00:00Z') });
    });

    it('refuses an end date in the past and an empty reason', async () => {
      const past = await app.inject({
        method: 'POST',
        url: `/sites/${SITE_ID}/ai-insights/suppress`,
        headers: auth(),
        payload: { reason: 'Rebuild', until: '2020-01-01T00:00:00Z' },
      });
      expect(past.statusCode).toBe(400);
      expect(past.json<{ code: string }>().code).toBe('VALIDATION_ERROR');
      const empty = await app.inject({
        method: 'POST',
        url: `/sites/${SITE_ID}/ai-insights/suppress`,
        headers: auth(),
        payload: { reason: '  ' },
      });
      expect(empty.statusCode).toBe(400);
      expect(suppressSiteAiInsights).not.toHaveBeenCalled();
    });

    it('answers 404 for a site outside the user scope and for an unknown site', async () => {
      vi.mocked(getUserSiteIds).mockResolvedValueOnce([OTHER_SITE_ID]);
      const hidden = await app.inject({
        method: 'POST',
        url: `/sites/${SITE_ID}/ai-insights/suppress`,
        headers: auth(),
        payload: { reason: 'Rebuild' },
      });
      expect(hidden.statusCode).toBe(404);
      expect(hidden.json<{ code: string }>().code).toBe('SITE_NOT_FOUND');
      expect(suppressSiteAiInsights).not.toHaveBeenCalled();

      vi.mocked(resumeSiteAiInsights).mockResolvedValueOnce(null);
      const unknown = await app.inject({
        method: 'POST',
        url: `/sites/${SITE_ID}/ai-insights/resume`,
        headers: auth(),
        payload: {},
      });
      expect(unknown.statusCode).toBe(404);
    });

    it('resumes the site', async () => {
      vi.mocked(resumeSiteAiInsights).mockResolvedValueOnce({
        suppressedAt: null,
        suppressedUntil: null,
        suppressedBy: null,
        suppressedByName: null,
        reason: null,
      });
      const res = await app.inject({
        method: 'POST',
        url: `/sites/${SITE_ID}/ai-insights/resume`,
        headers: auth(),
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(res.json<Record<string, unknown>>().aiInsightsSuppressedAt).toBeNull();
      expect(vi.mocked(resumeSiteAiInsights).mock.calls[0]?.[0]).toBe(SITE_ID);
    });
  });
});
