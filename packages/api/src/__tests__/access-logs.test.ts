// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach, type Mock } from 'vitest';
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

vi.mock('@evtivity/database', () => ({
  db: {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  },
  accessLogs: {},
  users: {},
  drivers: {},
}));

vi.mock('drizzle-orm', () => {
  const sqlFn = () => ({ as: vi.fn() });
  return {
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    ilike: vi.fn(),
    inArray: vi.fn(),
    sql: Object.assign(vi.fn(sqlFn), { raw: vi.fn(sqlFn) }),
    desc: vi.fn(),
    count: vi.fn(),
    asc: vi.fn(),
    gte: vi.fn(),
    lte: vi.fn(),
  };
});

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
  selfService:
    () =>
    async (
      request: { jwtVerify: () => Promise<void>; user?: { isApiKey?: boolean } },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
        return;
      }
      if (request.user?.isApiKey === true) {
        await reply.status(403).send({ error: 'Session required', code: 'SESSION_REQUIRED' });
      }
    },
  invalidatePermissionCache: vi.fn(),
}));

const siteAccess = vi.hoisted(() => ({ isAllSiteUser: vi.fn() }));
vi.mock('../lib/site-access.js', () => ({ isAllSiteUser: siteAccess.isAllSiteUser }));

import { registerAuth } from '../plugins/auth.js';
import { accessLogRoutes } from '../routes/access-logs.js';
import { db } from '@evtivity/database';
import { gte, lte } from 'drizzle-orm';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  await app.register(accessLogRoutes);
  await app.ready();
  return app;
}

describe('Access log routes', () => {
  let app: FastifyInstance;
  let operatorToken: string;
  let driverToken: string;

  beforeAll(async () => {
    app = await buildApp();
    operatorToken = app.jwt.sign({ userId: 'test-id', roleId: 'test-role' });
    driverToken = app.jwt.sign({ driverId: 'driver-id', type: 'driver' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    vi.clearAllMocks();
    siteAccess.isAllSiteUser.mockResolvedValue(true);
  });

  describe('POST /v1/access-logs (operator)', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs',
        payload: { action: 'login' },
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 400 when action is missing', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('stores a client-posted login as a client-reported action, never an auth entry', async () => {
      setupDbResults([]);
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { action: 'login', metadata: { category: 'auth', clientReported: false } },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ success: true });
      const chain = vi.mocked(db.insert).mock.results[0]?.value as { values: Mock };
      expect(chain.values).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'login',
          category: 'action',
          metadata: { category: 'auth', clientReported: true, bodyRedacted: true },
        }),
      );
    });

    it('returns 201 with action="logout"', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { action: 'logout' },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ success: true });
    });

    it('returns 201 with action="page_view" and sets category to action', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { action: 'page_view' },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ success: true });
    });

    it('returns 201 with metadata field', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { action: 'login', metadata: { browser: 'Chrome', version: '120' } },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ success: true });
    });
  });

  describe('POST /v1/access-logs/me (own sign-in and sign-out)', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs/me',
        payload: { action: 'login' },
      });
      expect(response.statusCode).toBe(401);
    });

    it.each(['login', 'logout'])(
      'stores %s under the session user, client-reported',
      async (action) => {
        vi.mocked(db.insert).mockClear();
        const response = await app.inject({
          method: 'POST',
          url: '/access-logs/me',
          headers: { authorization: `Bearer ${operatorToken}` },
          payload: { action },
        });
        expect(response.statusCode).toBe(201);
        const chain = vi.mocked(db.insert).mock.results[0]?.value as { values: Mock };
        expect(chain.values).toHaveBeenCalledWith(
          expect.objectContaining({
            userId: 'test-id',
            action,
            category: 'action',
            metadata: { clientReported: true },
          }),
        );
      },
    );

    it('refuses any other action without storing', async () => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs/me',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { action: 'station.update' },
      });
      expect(response.statusCode).toBe(400);
      expect(db.insert).not.toHaveBeenCalled();
    });

    it('never takes the actor or metadata from the body', async () => {
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/access-logs/me',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { action: 'login', userId: 'usr_other', metadata: { forged: true } },
      });
      expect(response.statusCode).toBe(201);
      const chain = vi.mocked(db.insert).mock.results[0]?.value as { values: Mock };
      expect(chain.values).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'test-id', metadata: { clientReported: true } }),
      );
    });
  });

  describe('POST /v1/portal/access-logs (driver)', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/access-logs',
        payload: { action: 'login' },
      });
      expect(response.statusCode).toBe(401);
    });

    it('returns 403 with operator token (not driver token)', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/portal/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
        payload: { action: 'login' },
      });
      expect(response.statusCode).toBe(403);
    });

    it('returns 201 with valid driver token and marks the row client-reported', async () => {
      setupDbResults([]);
      vi.mocked(db.insert).mockClear();
      const response = await app.inject({
        method: 'POST',
        url: '/portal/access-logs',
        headers: { authorization: `Bearer ${driverToken}` },
        payload: { action: 'page_view' },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toEqual({ success: true });
      const chain = vi.mocked(db.insert).mock.results[0]?.value as { values: Mock };
      expect(chain.values).toHaveBeenCalledWith(
        expect.objectContaining({
          category: 'portal',
          metadata: { clientReported: true, bodyRedacted: true },
        }),
      );
    });
  });

  describe('GET /v1/access-logs', () => {
    it('returns 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs',
      });
      expect(response.statusCode).toBe(401);
    });

    it('accepts every sort key in both directions', async () => {
      for (const sort of [
        'createdAt',
        'user',
        'action',
        'remoteAddress',
        'apiKeyName',
        'method',
        'path',
        'statusCode',
        'durationMs',
      ]) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/access-logs?sort=${sort}&order=${order}`,
            headers: { authorization: `Bearer ${operatorToken}` },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=access_logs.id', 'sort=path&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/access-logs?${query}`,
          headers: { authorization: `Bearer ${operatorToken}` },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns 200 with no filters', async () => {
      const logEntry = {
        id: 1,
        userId: 'test-id',
        driverId: null,
        action: 'login',
        category: 'auth',
        authType: 'session',
        apiKeyName: null,
        method: null,
        path: null,
        statusCode: null,
        durationMs: null,
        remoteAddress: '127.0.0.1',
        userAgent: 'test-agent',
        metadata: null,
        createdAt: new Date().toISOString(),
        userEmail: 'user@test.com',
        userFirstName: 'Test',
        userLastName: 'User',
      };
      // First db.select call returns data rows, second returns count
      setupDbResults([logEntry], [{ count: 1 }]);

      const response = await app.inject({
        method: 'GET',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([logEntry]);
      expect(body.total).toBe(1);
    });

    it('returns 200 with category=browser filter (maps to auth + action)', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?category=browser',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns 200 with category=csms filter (same as browser)', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?category=csms',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns 200 with category=api filter', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?category=api',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns 200 with category=portal filter', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?category=portal',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns 400 when category is not in the enum', async () => {
      // category was tightened from z.string() to z.enum(['browser','csms','api','portal'])
      // so unknown values are now rejected at the validation layer.
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?category=custom_category',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 200 with method filter', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?method=GET',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('filters by a date range, both bounds included', async () => {
      setupDbResults([], [{ count: 0 }]);
      const from = '2026-10-01T00:00:00.000+02:00';
      const to = '2026-10-02T00:00:00.000+02:00';
      const response = await app.inject({
        method: 'GET',
        url: `/access-logs?category=api&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      expect(vi.mocked(gte)).toHaveBeenCalledWith(undefined, new Date(from));
      expect(vi.mocked(lte)).toHaveBeenCalledWith(undefined, new Date(to));
    });

    it('refuses a from after to', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?from=2026-10-02T00:00:00Z&to=2026-10-01T00:00:00Z',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe('VALIDATION_ERROR');
    });

    it('returns 200 with search filter', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?search=login',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns 200 with pagination params', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs?page=2&limit=5',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns total 0 when count row is empty', async () => {
      setupDbResults([], []);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.total).toBe(0);
    });

    it('answers a site-restricted user with the route-not-found 404 without querying', async () => {
      siteAccess.isAllSiteUser.mockResolvedValue(false);
      setupDbResults([{ id: 1 }], [{ count: 1 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/access-logs',
        headers: { authorization: `Bearer ${operatorToken}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBeUndefined();
      expect(siteAccess.isAllSiteUser).toHaveBeenCalledWith('test-id');
      expect(db.select).not.toHaveBeenCalled();
    });
  });
});
