// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';

vi.mock('../lib/ocpi-location-push.js', () => ({
  publishedSitesOfPricingGroup: vi.fn(async () => ['sit_000000000001']),
  publishOcpiLocationPush: vi.fn(async () => undefined),
}));
vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// DB mock helpers
let dbResults: unknown[][] = [];
// Values of every insert run inside db.transaction.
const lastTxInsertValues: unknown[] = [];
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
    'for',
    'delete',
    'insert',
    'update',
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

const { pricingGroupExistsMock } = vi.hoisted(() => ({
  pricingGroupExistsMock: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('../lib/pricing-group-lookup.js', () => ({ pricingGroupExists: pricingGroupExistsMock }));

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
}));

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
    transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        select: vi.fn(() => makeChain()),
        insert: vi.fn(() => {
          const chain = makeChain();
          const values = chain['values'] as (v: unknown) => unknown;
          chain['values'] = (v: unknown) => {
            lastTxInsertValues.push(v);
            return values(v);
          };
          return chain;
        }),
        update: vi.fn(() => makeChain()),
        delete: vi.fn(() => makeChain()),
        execute: vi.fn(() => Promise.resolve([])),
      };
      return fn(tx);
    }),
  },
  client: {},
  pricingGroups: { id: 'id', pricingGroupId: 'pricingGroupId', isDefault: 'isDefault' },
  tariffs: {
    id: 'id',
    pricingGroupId: 'pricingGroupId',
    isActive: 'isActive',
    priority: 'priority',
    isDefault: 'isDefault',
    restrictions: 'restrictions',
    chargingType: 'chargingType',
    siteScope: 'siteScope',
  },
  pricingHolidays: { date: 'date' },
  tariffSites: { tariffId: 'tariffId', siteId: 'siteId' },
  sites: { id: 'id' },
  pricingGroupStations: { id: 'id', pricingGroupId: 'pricingGroupId' },
  pricingGroupSites: { id: 'id', pricingGroupId: 'pricingGroupId' },
  pricingGroupDrivers: { id: 'id', pricingGroupId: 'pricingGroupId' },
  pricingGroupFleets: { id: 'id', pricingGroupId: 'pricingGroupId' },
  ocpiTariffMappings: { ocpiTariffId: 'ocpiTariffId', pricingGroupId: 'pricingGroupId' },
  chargingSessions: { tariffId: 'tariffId' },
  sessionTariffSegments: { tariffId: 'tariffId' },
  pricingGroupAuditLog: {},
  tariffAuditLog: {},
  holidayAuditLog: {},
  pricingAssignmentAuditLog: {},
  stationAuditLog: {},
  siteAuditLog: {},
  driverAuditLog: {},
  fleetAuditLog: {},
  writeAudit: vi.fn().mockResolvedValue(undefined),
  insertAudits: vi.fn().mockResolvedValue(undefined),
  resolveGroupTariffs: vi.fn(() => Promise.resolve({ tariffs: [], current: null })),
  pickTariff: vi.fn(() => null),
  getPricingHolidays: vi.fn(() => Promise.resolve([])),
  getSystemTimezone: vi.fn(() => Promise.resolve('Europe/Berlin')),
  isRoamingEnabled: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ne: vi.fn(),
  inArray: vi.fn(),
  ilike: vi.fn(),
  sql: vi.fn(),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  getTableColumns: vi.fn(() => ({})),
}));

import { registerAuth } from '../plugins/auth.js';
import { pricingRoutes } from '../routes/pricing.js';
import { resolveGroupTariffs } from '@evtivity/database';

const VALID_GROUP_ID = 'pgr_000000000001';
const VALID_TARIFF_ID = 'trf_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  pricingRoutes(app);
  await app.ready();
  return app;
}

describe('Pricing routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: 'test-id', roleId: 'test-role' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
  });

  // ---------- GET /v1/pricing-groups ----------

  describe('GET /v1/pricing-groups', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'GET', url: '/pricing-groups' });
      expect(res.statusCode).toBe(401);
    });

    it('returns all pricing groups', async () => {
      const groups = [
        {
          id: VALID_GROUP_ID,
          name: 'Default',
          description: null,
          isDefault: true,
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
      ];
      setupDbResults(groups, [{ count: 1 }]);
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-groups',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.total).toBe(1);
      expect(body.data).toHaveLength(1);
      expect(body.data[0].name).toBe('Default');
    });

    it('returns an empty page when no groups exist', async () => {
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-groups',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [], total: 0 });
    });

    it('refuses a page size above 100', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-groups?limit=101',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- GET /v1/pricing-groups/:id ----------

  describe('GET /v1/pricing-groups/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns a pricing group by ID', async () => {
      const group = {
        id: VALID_GROUP_ID,
        name: 'Default',
        description: 'Default group',
        isDefault: true,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      setupDbResults([group]);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.id).toBe(VALID_GROUP_ID);
      expect(body.name).toBe('Default');
    });

    it('returns 404 when pricing group not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('PRICING_GROUP_NOT_FOUND');
    });

    it('returns 400 when id is invalid', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-groups/not-a-nanoid',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- POST /v1/pricing-groups ----------

  describe('GET /v1/pricing-groups/:id/schedule', () => {
    const group = { id: VALID_GROUP_ID, name: 'Default' };

    it('resolves the current tariff in the timezone given', async () => {
      setupDbResults([group]);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/schedule?timezone=Asia/Tokyo`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(vi.mocked(resolveGroupTariffs).mock.calls.at(-1)?.[1]).toMatchObject({
        timezone: 'Asia/Tokyo',
      });
    });

    it('defaults to the system timezone setting', async () => {
      setupDbResults([group]);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/schedule`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(vi.mocked(resolveGroupTariffs).mock.calls.at(-1)?.[1]).toMatchObject({
        timezone: 'Europe/Berlin',
      });
    });

    it('returns 400 for an invalid timezone', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/schedule?timezone=Not/AZone`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
    });
  });

  describe('POST /v1/pricing-groups', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-groups',
        payload: { name: 'Test' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('creates a pricing group', async () => {
      const created = {
        id: VALID_GROUP_ID,
        name: 'Premium',
        description: 'Premium pricing',
        isDefault: false,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      setupDbResults([created]);
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-groups',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Premium', description: 'Premium pricing' },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.name).toBe('Premium');
      expect(body.description).toBe('Premium pricing');
    });

    it('creates a pricing group with isDefault flag', async () => {
      const created = {
        id: VALID_GROUP_ID,
        name: 'Default Group',
        description: null,
        isDefault: true,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      // Q1: no default group yet, Q2: insert
      setupDbResults([], [created]);
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-groups',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Default Group', isDefault: true },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().isDefault).toBe(true);
    });

    it('creates a pricing group with only required fields', async () => {
      const created = {
        id: VALID_GROUP_ID,
        name: 'Minimal',
        description: null,
        isDefault: false,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      setupDbResults([created]);
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-groups',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Minimal' },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().name).toBe('Minimal');
    });

    it('returns 400 when name is missing', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-groups',
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- GET /v1/pricing-groups/:id/tariffs ----------

  describe('GET /v1/pricing-groups/:id/tariffs', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns tariffs for a pricing group', async () => {
      const tariffList = [
        {
          id: VALID_TARIFF_ID,
          pricingGroupId: VALID_GROUP_ID,
          name: 'Standard',
          pricePerKwh: '0.25',
          pricePerMinute: null,
          pricePerSession: null,
          isActive: true,
          idleFeePricePerMinute: null,
          taxRate: null,
          restrictions: null,
          reservationFeePerMinute: null,
          priority: 0,
          isDefault: true,
          chargingType: 'both',
          maxCurrentA: null,
          loadPriority: 5,
          siteScope: 'all',
          createdAt: '2024-01-01T00:00:00Z',
          updatedAt: '2024-01-01T00:00:00Z',
        },
      ];
      setupDbResults(tariffList);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(Array.isArray(body)).toBe(true);
      expect(body).toHaveLength(1);
      expect(body[0].name).toBe('Standard');
    });

    it('returns empty array when group has no tariffs', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    });

    it('returns 400 when id is invalid', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-groups/not-a-nanoid/tariffs',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- GET /v1/pricing-groups/:id/tariffs/:tariffId ----------

  describe('GET /v1/pricing-groups/:id/tariffs/:tariffId', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns a single tariff', async () => {
      const tariff = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Standard',
        pricePerKwh: '0.25',
        pricePerMinute: null,
        pricePerSession: null,
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority: 5,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      setupDbResults([tariff]);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.id).toBe(VALID_TARIFF_ID);
      expect(body.name).toBe('Standard');
    });

    it('returns 404 when tariff not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('TARIFF_NOT_FOUND');
    });

    it('returns 400 when tariffId is invalid', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/not-a-nanoid`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- POST /v1/pricing-groups/:id/tariffs ----------

  describe('POST /v1/pricing-groups/:id/tariffs', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        payload: { name: 'Test Tariff' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('answers 404 for a pricing group that is gone', async () => {
      pricingGroupExistsMock.mockResolvedValueOnce(false);
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Night' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json<{ code: string }>().code).toBe('PRICING_GROUP_NOT_FOUND');
    });

    it('creates a tariff in a pricing group', async () => {
      const created = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Peak Rate',
        pricePerKwh: '0.35',
        pricePerMinute: '0.05',
        pricePerSession: '1.00',
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority: 5,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      // Q1: existing tariffs for overlap check (empty = no overlap)
      // Q2: unset other defaults (isDefault=true because priority=0)
      // Q3: insert tariff
      // The group tariffs again, read under the scope lock in the transaction.
      setupDbResults([], [], [], [created]);
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: {
          name: 'Peak Rate',
          pricePerKwh: '0.35',
          pricePerMinute: '0.05',
          pricePerSession: '1.00',
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.name).toBe('Peak Rate');
      expect(body.pricingGroupId).toBe(VALID_GROUP_ID);
      expect(body.pricePerKwh).toBe('0.35');
    });

    it('does not store a currency on the tariff', async () => {
      const created = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Simple',
        pricePerKwh: '0.20',
        pricePerMinute: null,
        pricePerSession: null,
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority: 5,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      // Q1: the group tariffs, Q2: unset defaults, Q3: insert (in the transaction)
      // The group tariffs again, read under the scope lock in the transaction.
      setupDbResults([], [], [], [created]);
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Simple', pricePerKwh: '0.20', currency: 'EUR' },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).not.toHaveProperty('currency');
      const insertValues = lastTxInsertValues.at(-1);
      expect(insertValues).toBeDefined();
      expect(insertValues).not.toHaveProperty('currency');
    });

    it('creates a tariff with only required fields', async () => {
      const created = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Bare Minimum',
        pricePerKwh: null,
        pricePerMinute: null,
        pricePerSession: null,
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority: 5,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      // Q1: existing tariffs, Q2: unset defaults, Q3: insert
      // The group tariffs again, read under the scope lock in the transaction.
      setupDbResults([], [], [], [created]);
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Bare Minimum' },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json().name).toBe('Bare Minimum');
    });

    it('stores the Load Management Priority, 5 by default', async () => {
      const row = (loadPriority: number) => ({
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Premium',
        pricePerKwh: null,
        pricePerMinute: null,
        pricePerSession: null,
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      });
      for (const [payload, stored] of [
        [{ name: 'Premium', loadPriority: 8 }, 8],
        [{ name: 'Premium' }, 5],
      ] as const) {
        setupDbResults([], [], [], [row(stored)]);
        const res = await app.inject({
          method: 'POST',
          url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
          headers: { authorization: `Bearer ${token}` },
          payload,
        });
        expect(res.statusCode).toBe(201);
        expect(res.json().loadPriority).toBe(stored);
        expect(lastTxInsertValues.at(-1)).toMatchObject({ loadPriority: stored });
      }
    });

    it.each([0, 11, 2.5, -1])('refuses a Load Management Priority of %s', async (loadPriority) => {
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Premium', loadPriority },
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 400 when name is missing', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(res.statusCode).toBe(400);
    });

    it.each([
      ['pricePerKwh', '0,49'],
      ['pricePerKwh', 'abc'],
      ['pricePerKwh', '-1'],
      ['pricePerKwh', ''],
      ['pricePerMinute', '1,5'],
      ['pricePerSession', '1.000,00'],
      ['idleFeePricePerMinute', '0.1.2'],
      ['reservationFeePerMinute', '.'],
      ['taxRate', '0,19'],
      ['taxRate', '1.5'],
      ['taxRate', '19'],
    ])('returns 400 when %s is %j', async (field, value) => {
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Test', [field]: value },
      });
      expect(res.statusCode).toBe(400);
    });

    it.each([
      ['pricePerKwh', '0.49'],
      ['pricePerKwh', '0'],
      ['pricePerKwh', '.5'],
      ['taxRate', '0.19'],
      ['taxRate', '1'],
      ['taxRate', '1.0'],
    ])('accepts %s of %j', async (field, value) => {
      const created = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Test',
        pricePerKwh: null,
        pricePerMinute: null,
        pricePerSession: null,
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority: 5,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
        [field]: value,
      };
      setupDbResults([], [], [created]);
      const res = await app.inject({
        method: 'POST',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Test', [field]: value },
      });
      expect(res.statusCode).toBe(201);
    });

    it('returns 400 when id param is invalid', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-groups/invalid/tariffs',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Test' },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- DELETE /v1/pricing-groups/:id ----------

  describe('DELETE /v1/pricing-groups/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when pricing group not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('PRICING_GROUP_NOT_FOUND');
      expect(res.json().error).toBe('Pricing group not found');
    });

    it('deletes a pricing group and its tariffs', async () => {
      const group = {
        id: VALID_GROUP_ID,
        name: 'To Delete',
        description: null,
        isDefault: false,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      // select group, two usage checks (empty = no sessions), its tariffs, the locked group
      setupDbResults([group], [], [], [], [{ isDefault: false }]);
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
    });

    it('returns 400 when id is invalid', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: '/pricing-groups/not-a-nanoid',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- DELETE /v1/pricing-groups/:id/tariffs/:tariffId ----------

  describe('DELETE /v1/pricing-groups/:id/tariffs/:tariffId', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
      });
      expect(res.statusCode).toBe(401);
    });

    it('returns 404 when tariff not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('TARIFF_NOT_FOUND');
      expect(res.json().error).toBe('Tariff not found');
    });

    it('deletes a tariff', async () => {
      const tariff = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'To Delete',
        pricePerKwh: '0.25',
        pricePerMinute: null,
        pricePerSession: null,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      // select tariff, count usage check (empty = no sessions), delete tariff
      setupDbResults([tariff], [], []);
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
    });

    it('returns 400 when id param is invalid', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/not-a-nanoid/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 400 when tariffId param is invalid', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/not-a-nanoid`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- PATCH /v1/pricing-groups/:id ----------

  describe('PATCH /v1/pricing-groups/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('updates a pricing group', async () => {
      const existing = {
        id: VALID_GROUP_ID,
        name: 'Old Name',
        description: null,
        isDefault: false,
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      const updated = { ...existing, name: 'New Name', updatedAt: '2024-06-01T00:00:00Z' };
      // Q1: select existing, Q2: update and return
      setupDbResults([existing], [updated]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'New Name' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().name).toBe('New Name');
    });

    it('returns 404 when pricing group not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('PRICING_GROUP_NOT_FOUND');
    });

    it('returns 400 when id is invalid', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: '/pricing-groups/not-a-nanoid',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- PATCH /v1/pricing-groups/:id/tariffs/:tariffId ----------

  describe('PATCH /v1/pricing-groups/:id/tariffs/:tariffId', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('updates a tariff name', async () => {
      const existing = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Old Rate',
        pricePerKwh: '0.25',
        pricePerMinute: null,
        pricePerSession: null,
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority: 5,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      const updated = { ...existing, name: 'New Rate' };
      // Q1: select existing, Q2: existing tariffs for overlap, Q3: update and return
      setupDbResults([existing], [], [], [updated]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'New Rate' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().name).toBe('New Rate');
    });

    it('returns 404 when tariff not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('TARIFF_NOT_FOUND');
    });

    it('returns 400 when a price uses a comma as decimal separator', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { pricePerKwh: '0,49' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 400 when taxRate is above 1', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { taxRate: '8.25' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('accepts null to clear a price', async () => {
      const existing = {
        id: VALID_TARIFF_ID,
        pricingGroupId: VALID_GROUP_ID,
        name: 'Old Rate',
        pricePerKwh: '0.25',
        pricePerMinute: null,
        pricePerSession: null,
        isActive: true,
        idleFeePricePerMinute: null,
        taxRate: null,
        restrictions: null,
        reservationFeePerMinute: null,
        priority: 0,
        isDefault: true,
        chargingType: 'both',
        maxCurrentA: null,
        loadPriority: 5,
        siteScope: 'all',
        createdAt: '2024-01-01T00:00:00Z',
        updatedAt: '2024-01-01T00:00:00Z',
      };
      setupDbResults([existing], [], [], [{ ...existing, pricePerKwh: null }]);
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/${VALID_TARIFF_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { pricePerKwh: null },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().pricePerKwh).toBeNull();
    });

    it('returns 400 when tariffId is invalid', async () => {
      const res = await app.inject({
        method: 'PATCH',
        url: `/pricing-groups/${VALID_GROUP_ID}/tariffs/not-a-nanoid`,
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Updated' },
      });
      expect(res.statusCode).toBe(400);
    });
  });
});
