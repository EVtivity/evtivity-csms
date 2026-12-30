// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';

vi.mock('../lib/site-access.js', async () =>
  (await import('./helpers/site-access-mock.js')).siteAccessMock(),
);
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// DB mock helpers
let dbResults: unknown[][] = [];
let dbCallIndex = 0;
let dbError: Error | null = null;

function setupDbResults(...results: unknown[][]) {
  dbResults = results;
  dbCallIndex = 0;
  dbError = null;
}

function setupDbError(error: Error) {
  dbError = error;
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
    'values',
    'returning',
    'set',
    'onConflictDoNothing',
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
      if (dbError != null) {
        return Promise.reject(dbError).then(resolve, reject);
      }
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

vi.mock('@evtivity/database', async () => ({
  // The real SQLSTATE readers, so the mocked errors map as in production.
  ...(await vi.importActual<Record<string, unknown>>('../../../database/src/lib/pg-errors.js')),
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
  },
  pricingHolidays: { id: 'id', date: 'date' },
  holidayAuditLog: {},
  writeAudit: vi.fn().mockResolvedValue(undefined),
  clearTariffResolutionCache: vi.fn(),
}));

// The change notice (OCPI push, station message repush) has its own tests.
vi.mock('../lib/pricing-events.js', () => ({
  publishPricingChanged: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  sql: vi.fn(),
  asc: vi.fn(),
  count: vi.fn(),
}));

import { registerAuth } from '../plugins/auth.js';
import { clearTariffResolutionCache } from '@evtivity/database';
import { holidayRoutes } from '../routes/holidays.js';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  holidayRoutes(app);
  await app.ready();
  return app;
}

describe('Holiday routes', () => {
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

  // ---------- GET /v1/pricing-holidays ----------

  describe('GET /v1/pricing-holidays', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({ method: 'GET', url: '/pricing-holidays' });
      expect(res.statusCode).toBe(401);
    });

    it('returns all holidays', async () => {
      const holidays = [
        { id: 1, name: "New Year's Day", date: '2026-01-01', createdAt: '2026-01-01T00:00:00Z' },
        { id: 2, name: 'Independence Day', date: '2026-07-04', createdAt: '2026-01-01T00:00:00Z' },
      ];
      setupDbResults(holidays, [{ count: 2 }]);
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-holidays',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.total).toBe(2);
      expect(body.data).toHaveLength(2);
    });

    it('returns an empty page when no holidays exist', async () => {
      setupDbResults([], [{ count: 0 }]);
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-holidays',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ data: [], total: 0 });
    });

    it('refuses a page size above 100', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/pricing-holidays?limit=101',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- POST /v1/pricing-holidays ----------

  describe('POST /v1/pricing-holidays', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays',
        payload: { name: 'Test', date: '2026-01-01' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('creates a holiday', async () => {
      const created = {
        id: 1,
        name: "New Year's Day",
        date: '2026-01-01',
        createdAt: '2026-01-01T00:00:00Z',
      };
      setupDbResults([created]);
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: "New Year's Day", date: '2026-01-01' },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      expect(body.name).toBe("New Year's Day");
      expect(body.date).toBe('2026-01-01');
      // The new holiday applies to this pod's next tariff resolution at once.
      expect(vi.mocked(clearTariffResolutionCache)).toHaveBeenCalled();
    });

    it('returns 400 when name is missing', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays',
        headers: { authorization: `Bearer ${token}` },
        payload: { date: '2026-01-01' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 400 when date format is invalid', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Test', date: '01-01-2026' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 409 on duplicate date', async () => {
      const pgError = new Error('duplicate key') as Error & { code: string };
      pgError.code = '23505';
      setupDbError(pgError);
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays',
        headers: { authorization: `Bearer ${token}` },
        payload: { name: 'Duplicate', date: '2026-01-01' },
      });
      expect(res.statusCode).toBe(409);
      expect(res.json().code).toBe('DUPLICATE_HOLIDAY');
    });
  });

  // ---------- DELETE /v1/pricing-holidays/:id ----------

  describe('DELETE /v1/pricing-holidays/:id', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: '/pricing-holidays/1',
      });
      expect(res.statusCode).toBe(401);
    });

    it('deletes a holiday', async () => {
      const existing = {
        id: 1,
        name: "New Year's Day",
        date: '2026-01-01',
        createdAt: '2026-01-01T00:00:00Z',
      };
      setupDbResults([existing], []);
      const res = await app.inject({
        method: 'DELETE',
        url: '/pricing-holidays/1',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(204);
      expect(res.body).toBe('');
    });

    it('returns 404 when holiday not found', async () => {
      setupDbResults([]);
      const res = await app.inject({
        method: 'DELETE',
        url: '/pricing-holidays/999',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('HOLIDAY_NOT_FOUND');
    });

    it('returns 400 when id is not a number', async () => {
      const res = await app.inject({
        method: 'DELETE',
        url: '/pricing-holidays/abc',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ---------- POST /v1/pricing-holidays/bulk ----------

  describe('POST /v1/pricing-holidays/bulk', () => {
    it('returns 401 without token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays/bulk',
        payload: { holidays: [{ name: 'Test', date: '2026-01-01' }] },
      });
      expect(res.statusCode).toBe(401);
    });

    it('bulk creates holidays', async () => {
      const created = [
        { id: 1, name: "New Year's Day", date: '2026-01-01', createdAt: '2026-01-01T00:00:00Z' },
        {
          id: 2,
          name: 'Independence Day',
          date: '2026-07-04',
          createdAt: '2026-01-01T00:00:00Z',
        },
      ];
      setupDbResults(created);
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays/bulk',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          holidays: [
            { name: "New Year's Day", date: '2026-01-01' },
            { name: 'Independence Day', date: '2026-07-04' },
          ],
        },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json();
      // Bulk endpoint now returns { created, skipped } so the operator can
      // see which submitted dates collided with existing rows.
      expect(body).toEqual({
        created,
        skipped: [],
      });
    });

    it('returns 400 when holidays array is empty', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays/bulk',
        headers: { authorization: `Bearer ${token}` },
        payload: { holidays: [] },
      });
      expect(res.statusCode).toBe(400);
    });

    it('returns 400 for a day the calendar does not have', async () => {
      for (const [url, payload] of [
        ['/pricing-holidays', { name: 'Test', date: '2027-02-30' }],
        ['/pricing-holidays/bulk', { holidays: [{ name: 'Test', date: '2027-02-30' }] }],
      ] as const) {
        const res = await app.inject({
          method: 'POST',
          url,
          headers: { authorization: `Bearer ${token}` },
          payload,
        });
        expect(res.statusCode, url).toBe(400);
        expect(res.json().code, url).toBe('VALIDATION_ERROR');
      }
    });

    it('reports every line of a date named before as skipped', async () => {
      const first = { id: 1, name: 'First', date: '2026-01-01', createdAt: '2026-01-01T00:00:00Z' };
      setupDbResults([first]);
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays/bulk',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          holidays: [
            { name: 'First', date: '2026-01-01' },
            { name: 'Second', date: '2026-01-01' },
            { name: 'Third', date: '2026-01-01' },
          ],
        },
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({
        created: [first],
        skipped: [
          { date: '2026-01-01', reason: 'duplicate' },
          { date: '2026-01-01', reason: 'duplicate' },
        ],
      });
    });

    it('returns 400 when date format is invalid in bulk', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/pricing-holidays/bulk',
        headers: { authorization: `Bearer ${token}` },
        payload: { holidays: [{ name: 'Test', date: 'bad-date' }] },
      });
      expect(res.statusCode).toBe(400);
    });
  });
});
