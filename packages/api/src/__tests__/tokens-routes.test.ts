// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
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
    'for',
    'onConflictDoNothing',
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

const fleetCardsPerm = vi.hoisted(() => ({ granted: true, sessions: true }));

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: (_request: unknown, permission: string) =>
    Promise.resolve(
      permission === 'sessions:read'
        ? fleetCardsPerm.sessions
        : permission !== 'fleetCards:write' || fleetCardsPerm.granted,
    ),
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

vi.mock('@evtivity/database', async () => {
  // The transaction runs on the same mocked db, so firstChainArg also sees
  // the writes the token service makes inside a transaction.
  const db: Record<string, unknown> = {
    select: vi.fn(() => makeChain()),
    insert: vi.fn(() => makeChain()),
    update: vi.fn(() => makeChain()),
    delete: vi.fn(() => makeChain()),
    execute: vi.fn(() => Promise.resolve([])),
  };
  db['transaction'] = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(db));
  return {
    SESSION_REBILL_STATUSES: ['in_progress', 'billed', 'manual'],
    applyLimitsToRunningSessions: vi.fn(() => Promise.resolve([])),
    lockCardFleets: vi.fn(),
    evses: {},
    connectors: {},
    stationUnits: {},
    ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
    getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
    getSessionsAtOncePerCard: vi.fn(() => Promise.resolve(2)),
    getSystemTimezone: vi.fn(() => Promise.resolve('UTC')),
    db,
    client: {},
    chargingSessions: {},
    chargingStations: {},
    sites: {},
    driverTokens: {},
    drivers: {},
    fleets: {},
    fleetDrivers: {},
    users: {},
    tokenAuditLog: {},
    pncContracts: {},
    stationLocalAuthEntries: {},
    vehicles: { id: 'id', driverId: 'driverId', vin: 'vin', evccid: 'evccid' },
    stationLocalAuthVersions: {},
    writeAudit: vi.fn().mockResolvedValue(undefined),
    insertAudits: vi.fn(
      (
        db: { insert: (table: unknown) => { values: (rows: unknown) => PromiseLike<unknown> } },
        config: { table: unknown },
        rows: unknown,
      ) => db.insert(config.table).values(rows),
    ),
  };
});

vi.mock('drizzle-orm', () => {
  const sqlFn = () => ({ as: vi.fn() });
  return {
    eq: vi.fn(),
    and: vi.fn(),
    or: vi.fn(),
    ilike: vi.fn(),
    sql: Object.assign(vi.fn(sqlFn), { raw: vi.fn(sqlFn) }),
    desc: vi.fn(),
    count: vi.fn(),
    asc: vi.fn(),
    inArray: vi.fn(),
    notInArray: vi.fn(),
    ne: vi.fn(),
    lt: vi.fn(),
  };
});

vi.mock('@evtivity/lib', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/lib')>();
  return {
    ...actual,
    dispatchDriverNotification: vi.fn().mockResolvedValue(undefined),
    createLogger: vi.fn(() => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    })),
  };
});

vi.mock('../lib/site-access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/site-access.js')>()),
  isAllSiteUser: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@evtivity/lib/pubsub-instance', () => ({
  getPubSub: vi.fn(() => ({
    publish: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue({ unsubscribe: vi.fn() }),
    close: vi.fn().mockResolvedValue(undefined),
  })),
  setPubSub: vi.fn(),
}));

import { db, inOperatorStation } from '@evtivity/database';
import { registerAuth } from '../plugins/auth.js';
import { tokenRoutes } from '../routes/tokens.js';

// The argument of the first `method` call on any chain returned by db[kind]().
function firstChainArg(kind: 'insert' | 'update', method: 'values' | 'set'): unknown {
  for (const result of vi.mocked(db[kind]).mock.results) {
    const chain = result.value as Record<string, { mock: { calls: unknown[][] } }>;
    const call = chain[method]?.mock.calls[0];
    if (call != null) return call[0];
  }
  return undefined;
}

const VALID_TOKEN_ID = 'dtk_000000000001';
const TOKEN_ID_2 = 'dtk_000000000002';
const VALID_DRIVER_ID = 'drv_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  app.register(async (instance) => {
    tokenRoutes(instance);
  });
  await app.ready();
  return app;
}

describe('Token routes - handler logic', () => {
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

  describe('GET /v1/tokens', () => {
    it('returns paginated tokens with defaults', async () => {
      const tokens = [
        {
          id: TOKEN_ID_2,
          driverId: VALID_DRIVER_ID,
          idToken: 'RFID001',
          tokenType: 'ISO14443',
          isActive: true,
          expiresAt: null,
          revokedAt: null,
          revokedReason: null,
          label: null,
          deactivatedBy: null,
          prepaidBalanceCents: null,
          vehicleId: null,
          fleetId: null,
          chargeScope: 'network',
          dailySessionLimit: null,
          concurrentSessionLimit: null,
          monthlyEnergyLimitKwh: null,
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
          driverFirstName: 'John',
          driverLastName: 'Doe',
          driverEmail: 'john@example.com',
          fleetName: null,
        },
      ];
      setupDbResults(tokens, [{ count: 1 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/tokens',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.total).toBe(1);
      expect(body.data[0].idToken).toBe('RFID001');
    });

    it('passes search parameter through to service', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/tokens?search=test',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(0);
      expect(body.total).toBe(0);
    });

    it('accepts every sort key in both directions', async () => {
      for (const sort of [
        'idToken',
        'label',
        'driver',
        'tokenType',
        'status',
        'expiresAt',
        'createdAt',
      ]) {
        for (const order of ['asc', 'desc']) {
          setupDbResults([], [{ count: 0 }]);
          const response = await app.inject({
            method: 'GET',
            url: `/tokens?sort=${sort}&order=${order}&status=active`,
            headers: { authorization: `Bearer ${token}` },
          });
          expect(response.statusCode, `${sort} ${order}`).toBe(200);
        }
      }
    });

    it('refuses a sort key it does not offer and an unknown order', async () => {
      for (const query of ['sort=id', 'sort=driver_tokens.id', 'sort=label&order=up']) {
        const response = await app.inject({
          method: 'GET',
          url: `/tokens?${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns empty list when no tokens exist', async () => {
      setupDbResults([], [{ count: 0 }]);
      const response = await app.inject({
        method: 'GET',
        url: '/tokens?page=1&limit=10',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });
  });

  describe('GET /v1/tokens/export', () => {
    it('returns CSV with correct headers', async () => {
      const tokens = [
        {
          id: TOKEN_ID_2,
          driverId: VALID_DRIVER_ID,
          idToken: 'RFID001',
          tokenType: 'ISO14443',
          isActive: true,
          createdAt: '2024-01-01',
          updatedAt: '2024-01-01',
          driverFirstName: 'John',
          driverLastName: 'Doe',
          driverEmail: 'john@example.com',
          fleetName: null,
        },
      ];
      setupDbResults(tokens);
      const response = await app.inject({
        method: 'GET',
        url: '/tokens/export',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/csv');
      expect(response.headers['content-disposition']).toBe('attachment; filename=tokens.csv');
      const csv = response.body;
      expect(csv).toContain('idToken,tokenType,driverEmail,isActive');
      expect(csv).toContain('RFID001');
    });

    it('returns CSV with empty data', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: '/tokens/export',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/csv');
      const csv = response.body;
      expect(csv).toBe('idToken,tokenType,driverEmail,isActive,expiresAt,label');
    });

    it('passes search to export service', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: '/tokens/export?search=rfid',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('text/csv');
    });
  });

  describe('POST /v1/tokens/import', () => {
    it('imports tokens from rows', async () => {
      // Inside the transaction:
      //  1. driver lookup by email
      //  2. existing tokens check (empty)
      //  3. vehicles of other drivers holding a row's value (none)
      //  4. insert returning the inserted row
      //  5. audit insert
      setupDbResults(
        [{ id: VALID_DRIVER_ID, email: 'john@example.com', isActive: true }],
        [],
        [],
        [{ id: TOKEN_ID_2, idToken: 'RFID001', tokenType: 'ISO14443', driverId: VALID_DRIVER_ID }],
        [],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/tokens/import',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          rows: [{ idToken: 'RFID001', tokenType: 'ISO14443', driverEmail: 'john@example.com' }],
        },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.imported).toBe(1);
      expect(body.errors).toEqual([]);
    });

    it('reports a bad row in errors instead of failing the whole file', async () => {
      // Each field is checked per row: a blank line is skipped, a missing
      // type or an unknown type is one error, the other rows still import.
      const response = await app.inject({
        method: 'POST',
        url: '/tokens/import',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          rows: [
            { idToken: '', tokenType: '' },
            { idToken: 'X1', tokenType: '' },
            { idToken: 'X2', tokenType: 'NotAType' },
          ],
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        imported: 0,
        errors: ['Row 2: missing idToken or tokenType', 'Row 3: unknown tokenType "NotAType"'],
        rowErrors: [
          { row: 2, code: 'missing_id_or_type', details: null },
          { row: 3, code: 'unknown_token_type', details: { value: '"NotAType"' } },
        ],
      });
    });

    it('takes 10,000 full rows, which are larger than 1 MB', async () => {
      setupDbResults([]);
      const payload = {
        rows: Array.from({ length: 10_000 }, (_, i) => ({
          idToken: `FULL${String(i).padStart(5, '0')}`.padEnd(36, 'A'),
          tokenType: 'ISO14443',
          driverEmail: `${'d'.repeat(240)}@example.com`,
          isActive: 'false',
          expiresAt: '2030-01-01T00:00:00.000Z',
          label: 'L'.repeat(100),
        })),
      };
      expect(JSON.stringify(payload).length).toBeGreaterThan(4 * 1024 * 1024);
      const response = await app.inject({
        method: 'POST',
        url: '/tokens/import',
        headers: { authorization: `Bearer ${token}` },
        payload,
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().rowErrors).toHaveLength(10_000);
    });

    it('returns errors when driver email not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'POST',
        url: '/tokens/import',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          rows: [
            { idToken: 'RFID002', tokenType: 'ISO14443', driverEmail: 'notfound@example.com' },
          ],
        },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.imported).toBe(0);
      expect(body.errors).toHaveLength(1);
      expect(body.errors[0]).toContain('driver not found');
    });

    it('imports tokens without driverEmail', async () => {
      // No driver email -> skip driver lookup. Inside tx:
      //  1. existing tokens check (empty)
      //  2. insert returning
      //  3. audit insert
      setupDbResults(
        [],
        [],
        [{ id: TOKEN_ID_2, idToken: 'RFID003', tokenType: 'ISO14443', driverId: null }],
        [],
      );
      const response = await app.inject({
        method: 'POST',
        url: '/tokens/import',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          rows: [{ idToken: 'RFID003', tokenType: 'ISO14443' }],
        },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.imported).toBe(1);
      expect(body.errors).toEqual([]);
    });

    it('imports empty rows array', async () => {
      const response = await app.inject({
        method: 'POST',
        url: '/tokens/import',
        headers: { authorization: `Bearer ${token}` },
        payload: { rows: [] },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.imported).toBe(0);
      expect(body.errors).toEqual([]);
    });
  });

  describe('GET /v1/tokens/:id/sessions', () => {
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
          setupDbResults([{ id: TOKEN_ID_2, driverId: null, idToken: 'RFID001' }]);
          const response = await app.inject({
            method: 'GET',
            url: `/tokens/${VALID_TOKEN_ID}/sessions?sort=${sort}&order=${order}`,
            headers: { authorization: `Bearer ${token}` },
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
          url: `/tokens/${VALID_TOKEN_ID}/sessions?${query}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode, query).toBe(400);
      }
    });

    it('returns 404 when token not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: `/tokens/${VALID_TOKEN_ID}/sessions`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('TOKEN_NOT_FOUND');
    });

    it('returns empty data when token has no driverId', async () => {
      const tokenData = {
        id: TOKEN_ID_2,
        driverId: null,
        idToken: 'RFID001',
        tokenType: 'ISO14443',
        isActive: true,
        createdAt: '2024-01-01',
        updatedAt: '2024-01-01',
        driverFirstName: null,
        driverLastName: null,
        driverEmail: null,
        fleetName: null,
      };
      setupDbResults([tokenData]);
      const response = await app.inject({
        method: 'GET',
        url: `/tokens/${VALID_TOKEN_ID}/sessions`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns sessions when token has a driverId', async () => {
      const tokenData = {
        id: TOKEN_ID_2,
        driverId: VALID_DRIVER_ID,
        idToken: 'RFID001',
        tokenType: 'ISO14443',
        isActive: true,
        createdAt: '2024-01-01',
        updatedAt: '2024-01-01',
        driverFirstName: 'John',
        driverLastName: 'Doe',
        driverEmail: 'john@example.com',
        fleetName: null,
      };
      const sessions = [
        {
          id: 'ses_000000000001',
          stationId: 'sta_000000000001',
          stationName: 'Station-A',
          siteName: 'Main Site',
          evseId: null,
          unitName: null,
          connectorId: null,
          connectorType: null,
          idleStartedAt: null,
          co2AvoidedKg: '0.74',
          driverId: VALID_DRIVER_ID,
          driverName: 'John Doe',
          transactionId: 'TX-001',
          status: 'completed',
          startedAt: '2024-01-01T10:00:00.000Z',
          endedAt: '2024-01-01T11:00:00.000Z',
          energyDeliveredWh: '15000',
          currentCostCents: null,
          finalCostCents: 450,
          currency: 'USD',
          vehicleId: 'veh_000000000001',
          vehicleName: '2024 VW ID.3',
          vehicleIdValue: 'WVWZZZ1JZXW000001',
          vehicleIdType: 'VIN',
          vehicleIdSource: 'autocharge',
          autocharge: true,
        },
      ];
      // First DB call: getToken (service)
      // Second and third: session data + count in Promise.all
      setupDbResults([tokenData], sessions, [{ count: 1 }]);
      vi.mocked(inOperatorStation).mockClear();
      const response = await app.inject({
        method: 'GET',
        url: `/tokens/${VALID_TOKEN_ID}/sessions?page=1&limit=10`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toHaveLength(1);
      expect(body.total).toBe(1);
      expect(body.data[0].transactionId).toBe('TX-001');
      expect(body.data[0].status).toBe('completed');
      // Sessions of conformance test stations are never listed.
      expect(vi.mocked(inOperatorStation)).toHaveBeenCalledTimes(1);
      expect(body.data[0]).toMatchObject({
        vehicleName: '2024 VW ID.3',
        vehicleCapture: { value: 'WVWZZZ1JZXW000001', type: 'VIN', source: 'autocharge' },
      });

      // The name can be a license plate and the id a VIN: nothing of it without sessions:read.
      fleetCardsPerm.sessions = false;
      setupDbResults([tokenData], sessions, [{ count: 1 }]);
      const without = await app.inject({
        method: 'GET',
        url: `/tokens/${VALID_TOKEN_ID}/sessions?page=1&limit=10`,
        headers: { authorization: `Bearer ${token}` },
      });
      fleetCardsPerm.sessions = true;
      expect(without.json().data[0]).toMatchObject({ transactionId: 'TX-001' });
      for (const field of ['vehicleId', 'vehicleName', 'vehicleCapture', 'autocharge']) {
        expect(without.json().data[0]).not.toHaveProperty(field);
      }
    });

    it('returns total 0 when count row is empty', async () => {
      const tokenData = {
        id: TOKEN_ID_2,
        driverId: VALID_DRIVER_ID,
        idToken: 'RFID001',
        tokenType: 'ISO14443',
        isActive: true,
        createdAt: '2024-01-01',
        updatedAt: '2024-01-01',
        driverFirstName: 'John',
        driverLastName: 'Doe',
        driverEmail: 'john@example.com',
        fleetName: null,
      };
      // getToken, sessions data, count returns empty array
      setupDbResults([tokenData], [], []);
      const response = await app.inject({
        method: 'GET',
        url: `/tokens/${VALID_TOKEN_ID}/sessions`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.data).toEqual([]);
      expect(body.total).toBe(0);
    });

    it('returns 400 for invalid id param', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/tokens/not-a-nanoid/sessions',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('GET /v1/tokens/:id', () => {
    it('returns token when found', async () => {
      const tokenData = {
        id: TOKEN_ID_2,
        driverId: VALID_DRIVER_ID,
        idToken: 'RFID001',
        tokenType: 'ISO14443',
        isActive: true,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: null,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
        driverFirstName: 'John',
        driverLastName: 'Doe',
        driverEmail: 'john@example.com',
        fleetName: null,
      };
      setupDbResults([tokenData]);
      const response = await app.inject({
        method: 'GET',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.idToken).toBe('RFID001');
      expect(body.driverFirstName).toBe('John');
      // The company sessions-at-once setting the card follows without its own value.
      expect(body.companySessionsAtOnce).toBe(2);
    });

    it('returns 404 when token not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'GET',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('TOKEN_NOT_FOUND');
    });

    it('returns 400 for invalid id param', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/tokens/not-a-nanoid',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('POST /v1/tokens', () => {
    it('creates a token and returns 201', async () => {
      const created = {
        id: TOKEN_ID_2,
        driverId: null,
        idToken: 'RFID-NEW',
        tokenType: 'ISO14443',
        isActive: true,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: null,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // dup check (empty), no vehicle with the value, then insert returning
      setupDbResults([], [], [created]);
      const response = await app.inject({
        method: 'POST',
        url: '/tokens',
        headers: { authorization: `Bearer ${token}` },
        payload: { idToken: 'RFID-NEW', tokenType: 'ISO14443' },
      });
      expect(response.statusCode).toBe(201);
      const body = response.json();
      expect(body.idToken).toBe('RFID-NEW');
      expect(body.tokenType).toBe('ISO14443');
    });

    it('creates a token with driverId', async () => {
      const created = {
        id: TOKEN_ID_2,
        driverId: VALID_DRIVER_ID,
        idToken: 'RFID-DRIVER',
        tokenType: 'ISO14443',
        isActive: true,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: null,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // existing check (none), the driver (active), no vehicle, insert returning
      setupDbResults([], [{ isActive: true }], [], [created]);
      const response = await app.inject({
        method: 'POST',
        url: '/tokens',
        headers: { authorization: `Bearer ${token}` },
        payload: { idToken: 'RFID-DRIVER', tokenType: 'ISO14443', driverId: VALID_DRIVER_ID },
      });
      expect(response.statusCode).toBe(201);
      const body = response.json();
      expect(body.driverId).toBe(VALID_DRIVER_ID);
    });

    it('stores expiresAt as a Date, not the raw request string', async () => {
      setupDbResults([], []);
      await app.inject({
        method: 'POST',
        url: '/tokens',
        headers: { authorization: `Bearer ${token}` },
        payload: {
          idToken: 'RFID-EXPIRES',
          tokenType: 'ISO14443',
          expiresAt: '2027-01-01T00:00:00Z',
        },
      });
      // The timestamp column serializes its value with toISOString().
      expect(firstChainArg('insert', 'values')).toMatchObject({
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      });
    });
  });

  describe('PATCH /v1/tokens/:id', () => {
    it('stores expiresAt as a Date, not the raw request string', async () => {
      setupDbResults([{ idToken: 'OLD', tokenType: 'ISO14443' }], []);
      await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { expiresAt: '2027-01-01T00:00:00Z' },
      });
      expect(firstChainArg('update', 'set')).toMatchObject({
        expiresAt: new Date('2027-01-01T00:00:00Z'),
      });
    });

    it('updates a token when found', async () => {
      const updated = {
        id: TOKEN_ID_2,
        driverId: null,
        idToken: 'RFID-UPDATED',
        tokenType: 'eMAID',
        isActive: false,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: null,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      };
      // current-row SELECT, dup check (empty), vehicle check (none), update returning
      setupDbResults([{ idToken: 'OLD', tokenType: 'ISO14443' }], [], [], [updated]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { idToken: 'RFID-UPDATED', tokenType: 'eMAID', isActive: false },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.idToken).toBe('RFID-UPDATED');
      expect(body.isActive).toBe(false);
    });

    it('sets a prepaid balance', async () => {
      const updated = {
        id: TOKEN_ID_2,
        driverId: null,
        idToken: 'RFID-PREPAID',
        tokenType: 'ISO14443',
        isActive: true,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: 2500,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      };
      // current-row SELECT, update returning
      setupDbResults(
        [{ idToken: 'RFID-PREPAID', tokenType: 'ISO14443', prepaidBalanceCents: null }],
        [updated],
      );
      const response = await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { prepaidBalanceCents: 2500, expectedPrepaidBalanceCents: null },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().prepaidBalanceCents).toBe(2500);
    });

    it('refuses a balance change without expectedPrepaidBalanceCents (PP2 Info 3)', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { prepaidBalanceCents: 2500 },
      });
      expect(response.statusCode).toBe(400);
    });

    it('rejects a fractional prepaid balance', async () => {
      const response = await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { prepaidBalanceCents: 10.5 },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 404 when token not found', async () => {
      setupDbResults([]);
      const response = await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { isActive: false },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('TOKEN_NOT_FOUND');
    });

    it('updates driverId to null', async () => {
      const updated = {
        id: TOKEN_ID_2,
        driverId: null,
        idToken: 'RFID001',
        tokenType: 'ISO14443',
        isActive: true,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: null,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      };
      // current-row SELECT, vehicle check for the new driver (none), then
      // update returning (no dup check because idToken/tokenType not in payload)
      setupDbResults(
        [{ id: TOKEN_ID_2, idToken: 'RFID001', tokenType: 'ISO14443', isActive: true }],
        [],
        [updated],
      );
      const response = await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { driverId: null },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().driverId).toBeNull();
    });

    it('assigns a driverId', async () => {
      const updated = {
        id: TOKEN_ID_2,
        driverId: VALID_DRIVER_ID,
        idToken: 'RFID001',
        tokenType: 'ISO14443',
        isActive: true,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: null,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-02T00:00:00.000Z',
      };
      // current-row SELECT, the new driver (active), vehicle check (none), then
      // update returning
      setupDbResults(
        [{ id: TOKEN_ID_2, idToken: 'RFID001', tokenType: 'ISO14443', isActive: true }],
        [{ isActive: true }],
        [],
        [updated],
      );
      const response = await app.inject({
        method: 'PATCH',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { driverId: VALID_DRIVER_ID },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().driverId).toBe(VALID_DRIVER_ID);
    });
  });

  describe('DELETE /v1/tokens/:id', () => {
    it('deletes a token when found', async () => {
      const deleted = {
        id: TOKEN_ID_2,
        driverId: null,
        idToken: 'RFID-DELETED',
        tokenType: 'ISO14443',
        isActive: true,
        expiresAt: null,
        revokedAt: null,
        revokedReason: null,
        label: null,
        deactivatedBy: null,
        prepaidBalanceCents: null,
        vehicleId: null,
        fleetId: null,
        chargeScope: 'network',
        dailySessionLimit: null,
        concurrentSessionLimit: null,
        monthlyEnergyLimitKwh: null,
        createdAt: '2024-01-01T00:00:00.000Z',
        updatedAt: '2024-01-01T00:00:00.000Z',
      };
      // Preflight active-session check (empty), stations holding the token
      // (none), then delete returning
      setupDbResults([], [], [deleted]);
      const response = await app.inject({
        method: 'DELETE',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.idToken).toBe('RFID-DELETED');
    });

    it('returns 404 when token not found', async () => {
      // Preflight active-session check (empty), then delete returning (empty)
      setupDbResults([], []);
      const response = await app.inject({
        method: 'DELETE',
        url: `/tokens/${VALID_TOKEN_ID}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(404);
      expect(response.json().code).toBe('TOKEN_NOT_FOUND');
    });

    it('returns 400 for invalid id param', async () => {
      const response = await app.inject({
        method: 'DELETE',
        url: '/tokens/not-a-nanoid',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode).toBe(400);
    });
  });
});
