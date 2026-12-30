// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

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
    'onConflictDoNothing',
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

const { mockWriteAudit, stationAuditLogTable } = vi.hoisted(() => ({
  mockWriteAudit: vi.fn(() => Promise.resolve()),
  stationAuditLogTable: { name: 'station_audit_log' },
}));

function auditRows(): Array<Record<string, unknown>> {
  return mockWriteAudit.mock.calls.map((c) => (c as unknown[])[1] as Record<string, unknown>);
}

vi.mock('@evtivity/database', async () => ({
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  writeAudit: mockWriteAudit,
  stationAuditLog: stationAuditLogTable,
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
  neviStationData: { stationId: 'stationId' },
  neviExcludedDowntime: {},
  chargingStations: { id: 'id', stationId: 'stationId' },
  evses: { id: 'id', stationId: 'stationId', evseId: 'evseId' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ilike: vi.fn(),
  sql: Object.assign(vi.fn(), { raw: vi.fn(), join: vi.fn() }),
  desc: vi.fn(),
  count: vi.fn(),
  asc: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn().mockResolvedValue(null),
  userCanAccessSite: vi.fn().mockResolvedValue(true),
  invalidateSiteAccessCache: vi.fn(),
}));

vi.mock('../middleware/rbac.js', () => {
  const guard =
    () =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized' });
      }
    };
  return { authorizeStationData: guard, authorizeStationWrite: guard };
});

import { registerAuth } from '../plugins/auth.js';
import { neviRoutes } from '../routes/nevi.js';

const VALID_STATION_ID = 'sta_000000000001';
const VALID_USER_ID = 'usr_000000000001';
const VALID_ROLE_ID = 'rol_000000000001';

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  neviRoutes(app);
  await app.ready();
  return app;
}

describe('NEVI routes', () => {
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
  });

  it('GET /v1/nevi/station-data returns 401 without auth', async () => {
    const response = await app.inject({ method: 'GET', url: '/nevi/station-data' });
    expect(response.statusCode).toBe(401);
  });

  it('GET /v1/nevi/station-data returns station data list', async () => {
    setupDbResults([
      {
        id: 1,
        stationId: VALID_STATION_ID,
        operatorName: 'Test',
        operatorAddress: null,
        operatorPhone: null,
        operatorEmail: null,
        installationCost: null,
        gridConnectionCost: null,
        maintenanceCostAnnual: null,
        maintenanceCostYear: null,
        derCapacityKw: null,
        derCapacityKwh: null,
        derType: null,
        programParticipation: null,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    const response = await app.inject({
      method: 'GET',
      url: '/nevi/station-data',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].operatorName).toBe('Test');
  });

  it('PUT /v1/nevi/station-data/:stationId returns 404 when station not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'PUT',
      url: `/nevi/station-data/1`,
      headers: { authorization: `Bearer ${token}` },
      payload: { operatorName: 'Test Operator', operatorEmail: 'test@example.com' },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('STATION_NOT_FOUND');
  });

  it('PUT /v1/nevi/station-data/:stationId upserts station data when found', async () => {
    mockWriteAudit.mockClear();
    setupDbResults(
      [{ id: 1 }],
      [], // the insert meets the stored row
      [{ stationId: '1', operatorName: 'Old Operator', operatorEmail: 'test@example.com' }],
      [
        {
          id: 1,
          stationId: VALID_STATION_ID,
          operatorName: 'Test Operator',
          operatorAddress: null,
          operatorPhone: null,
          operatorEmail: 'test@example.com',
          installationCost: null,
          gridConnectionCost: null,
          maintenanceCostAnnual: null,
          maintenanceCostYear: null,
          derCapacityKw: null,
          derCapacityKwh: null,
          derType: null,
          programParticipation: null,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    );
    const response = await app.inject({
      method: 'PUT',
      url: `/nevi/station-data/1`,
      headers: { authorization: `Bearer ${token}` },
      payload: { operatorName: 'Test Operator', operatorEmail: 'test@example.com' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.operatorName).toBe('Test Operator');
    // Changed fields only: the email did not change.
    expect(auditRows()).toHaveLength(1);
    expect(auditRows()[0]).toMatchObject({
      entityId: '1',
      action: 'nevi_data_changed',
      before: { stationData: { operatorName: 'Old Operator' } },
      after: { stationData: { operatorName: 'Test Operator' } },
    });
    expect(
      (auditRows()[0]?.['after'] as { stationData: Record<string, unknown> }).stationData,
    ).not.toHaveProperty('operatorEmail');
  });

  it('GET /v1/nevi/excluded-downtime returns paginated list', async () => {
    setupDbResults(
      [
        {
          id: 1,
          stationId: VALID_STATION_ID,
          evseId: 1,
          reason: 'utility_outage',
          startedAt: '2026-01-01T00:00:00Z',
          endedAt: null,
          notes: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
      [{ count: 1 }],
    );
    const response = await app.inject({
      method: 'GET',
      url: '/nevi/excluded-downtime',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.data).toHaveLength(1);
    expect(body.total).toBe(1);
  });

  it('accepts every sort key in both directions', async () => {
    for (const sort of ['station', 'evseId', 'reason', 'startedAt', 'endedAt']) {
      for (const order of ['asc', 'desc']) {
        setupDbResults([], [{ count: 0 }]);
        const response = await app.inject({
          method: 'GET',
          url: `/nevi/excluded-downtime?sort=${sort}&order=${order}`,
          headers: { authorization: `Bearer ${token}` },
        });
        expect(response.statusCode, `${sort} ${order}`).toBe(200);
      }
    }
  });

  it('takes the order of the translated reasons', async () => {
    setupDbResults([], [{ count: 0 }]);
    const response = await app.inject({
      method: 'GET',
      url: '/nevi/excluded-downtime?sort=reason&valueOrder=vandalism,utility_outage',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
  });

  it('refuses a sort key it does not offer and an unknown order', async () => {
    for (const query of ['sort=id', 'sort=notes', 'sort=reason&order=up']) {
      const response = await app.inject({
        method: 'GET',
        url: `/nevi/excluded-downtime?${query}`,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.statusCode, query).toBe(400);
    }
  });

  it('POST /v1/nevi/excluded-downtime creates excluded downtime record', async () => {
    setupDbResults(
      [{ siteId: 'sit_000000000001' }],
      [{ id: 'evs_000000000001' }],
      [
        {
          id: 1,
          stationId: VALID_STATION_ID,
          evseId: 1,
          reason: 'utility_outage',
          startedAt: '2025-01-01T00:00:00Z',
          endedAt: null,
          notes: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    );
    const response = await app.inject({
      method: 'POST',
      url: '/nevi/excluded-downtime',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        stationId: VALID_STATION_ID,
        evseId: 1,
        reason: 'utility_outage',
        startedAt: '2025-01-01T00:00:00Z',
      },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.reason).toBe('utility_outage');
    expect(auditRows().at(-1)).toMatchObject({
      entityId: VALID_STATION_ID,
      action: 'nevi_data_changed',
      after: { excludedDowntime: { id: 1, evseId: 1, reason: 'utility_outage' } },
      notes: 'Excluded downtime 1 created',
    });
  });

  it('PATCH /v1/nevi/excluded-downtime/:id returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'PATCH',
      url: `/nevi/excluded-downtime/1`,
      headers: { authorization: `Bearer ${token}` },
      payload: { reason: 'vandalism' },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('DOWNTIME_NOT_FOUND');
  });

  it('PATCH /v1/nevi/excluded-downtime/:id updates record when found', async () => {
    mockWriteAudit.mockClear();
    setupDbResults(
      [{ id: 1, stationId: VALID_STATION_ID, evseId: 1, reason: 'utility_outage' }],
      [
        {
          id: 1,
          stationId: VALID_STATION_ID,
          evseId: 1,
          reason: 'vandalism',
          startedAt: '2025-01-01T00:00:00Z',
          endedAt: null,
          notes: null,
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    );
    const response = await app.inject({
      method: 'PATCH',
      url: `/nevi/excluded-downtime/1`,
      headers: { authorization: `Bearer ${token}` },
      payload: { reason: 'vandalism' },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.reason).toBe('vandalism');
    expect(auditRows()).toHaveLength(1);
    expect(auditRows()[0]).toMatchObject({
      entityId: VALID_STATION_ID,
      action: 'nevi_data_changed',
      before: { excludedDowntime: { reason: 'utility_outage' } },
      after: { excludedDowntime: { reason: 'vandalism' } },
    });
  });

  it('DELETE /v1/nevi/excluded-downtime/:id returns 404 when not found', async () => {
    setupDbResults([]);
    const response = await app.inject({
      method: 'DELETE',
      url: `/nevi/excluded-downtime/1`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(404);
    const body = JSON.parse(response.body);
    expect(body.code).toBe('DOWNTIME_NOT_FOUND');
  });

  it('DELETE /v1/nevi/excluded-downtime/:id deletes record when found', async () => {
    mockWriteAudit.mockClear();
    setupDbResults([{ id: 1, stationId: VALID_STATION_ID, reason: 'vandalism' }]);
    const response = await app.inject({
      method: 'DELETE',
      url: `/nevi/excluded-downtime/1`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.success).toBe(true);
    expect(auditRows()[0]).toMatchObject({
      entityId: VALID_STATION_ID,
      action: 'nevi_data_changed',
      before: { excludedDowntime: { id: 1, reason: 'vandalism' } },
      notes: 'Excluded downtime 1 deleted',
    });
  });
});
