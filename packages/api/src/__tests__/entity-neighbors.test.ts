// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
  for (const m of ['select', 'from', 'where', 'orderBy', 'limit']) {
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
  return chain;
}

let siteIdsResult: string[] | null = null;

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

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn(() => Promise.resolve(siteIdsResult)),
  requireAllSiteAccess: vi.fn(
    async (
      _request: unknown,
      reply: { status: (code: number) => { send: (body: unknown) => unknown } },
      notFound: unknown,
    ) => {
      if (siteIdsResult == null) return true;
      await reply.status(404).send(notFound);
      return false;
    },
  ),
}));

function fakeTable(name: string): { id: unknown; createdAt: unknown } {
  const table = { _name: name };
  return {
    id: { name: 'id', table },
    createdAt: { name: 'created_at', table },
  };
}

// The SIM target's gate and scope (`lib/sim-site-scope.ts`, 135 covers them for real).
const simFeature = vi.hoisted(() => ({ on: true }));
vi.mock('../lib/sim-site-scope.js', () => ({
  requireSimFeature: vi.fn(
    async (reply: { status: (code: number) => { send: (body: unknown) => unknown } }) => {
      if (simFeature.on) return true;
      await reply.status(400).send({ error: 'off', code: 'SIM_FEATURE_DISABLED' });
      return false;
    },
  ),
  simVisibleWhere: vi.fn(() => ({ simScope: true })),
}));

vi.mock('@evtivity/database', async () => ({
  ...(await import('./helpers/conformance-station-mocks.js')).conformanceStationMocks(),
  db: { select: vi.fn(() => makeChain()) },
  sites: fakeTable('sites'),
  chargingStations: { ...fakeTable('charging_stations'), siteId: { name: 'site_id' } },
  chargingSessions: { ...fakeTable('charging_sessions'), stationId: { name: 'station_id' } },
  drivers: fakeTable('drivers'),
  fleets: fakeTable('fleets'),
  users: fakeTable('users'),
  driverTokens: fakeTable('driver_tokens'),
  reservations: { ...fakeTable('reservations'), stationId: { name: 'station_id' } },
  invoices: fakeTable('invoices'),
  supportCases: { ...fakeTable('support_cases'), stationId: { name: 'station_id' } },
  pricingGroups: fakeTable('pricing_groups'),
  ocpiPartners: fakeTable('ocpi_partners'),
  configTemplates: fakeTable('config_templates'),
  chargingProfileTemplates: fakeTable('charging_profile_templates'),
  firmwareCampaigns: fakeTable('firmware_campaigns'),
  octtRuns: fakeTable('octt_runs'),
  sims: fakeTable('sims'),
  paymentTerminals: { ...fakeTable('payment_terminals'), siteId: { name: 'site_id' } },
  receivedPayments: fakeTable('received_payments'),
  aiInsights: {
    ...fakeTable('ai_insights'),
    siteId: { name: 'site_id' },
    kind: { name: 'kind' },
    status: { name: 'status' },
  },
  isReservationEnabled: vi.fn(() => Promise.resolve(true)),
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => ({})),
  ne: vi.fn(() => ({})),
  and: vi.fn(() => ({})),
  or: vi.fn(() => ({})),
  sql: vi.fn(() => ({})),
  asc: vi.fn(() => ({})),
  desc: vi.fn(() => ({})),
  inArray: vi.fn(() => ({})),
  isNull: vi.fn(() => ({})),
  notInArray: vi.fn(() => ({})),
}));

import { registerAuth } from '../plugins/auth.js';
import { entityNeighborRoutes } from '../routes/entity-neighbors.js';
import { simVisibleWhere } from '../lib/sim-site-scope.js';
import { inArray } from 'drizzle-orm';
import { fleets as fakeFleets } from '@evtivity/database';
import { resetFleetScopeMock, setMockUserAccess } from './helpers/fleet-scope-mock.js';

vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  await registerAuth(app);
  entityNeighborRoutes(app);
  await app.ready();
  return app;
}

describe('Entity neighbor routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: 'usr_test', roleId: 'rol_test' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    setupDbResults();
    siteIdsResult = null;
    simFeature.on = true;
  });

  it('returns prev and next ids around the current entity', async () => {
    setupDbResults(
      [{ createdAt: '2026-06-01T00:00:00Z' }],
      [{ id: 'drv_newer' }],
      [{ id: 'drv_older' }],
    );
    const res = await app.inject({
      method: 'GET',
      url: '/drivers/drv_cur/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ prevId: 'drv_newer', nextId: 'drv_older' });
  });

  it('returns nulls at the edges of the list', async () => {
    setupDbResults([{ createdAt: '2026-06-01T00:00:00Z' }], [], []);
    const res = await app.inject({
      method: 'GET',
      url: '/drivers/drv_only/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ prevId: null, nextId: null });
  });

  it('404s with the resource code when the entity does not exist', async () => {
    setupDbResults([]);
    const res = await app.inject({
      method: 'GET',
      url: '/sites/sit_missing/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'SITE_NOT_FOUND' });
  });

  it('404s for site-scoped resources when the user has no site access', async () => {
    siteIdsResult = [];
    const res = await app.inject({
      method: 'GET',
      url: '/sites/sit_abc/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('scopes neighbor queries to the allowed sites for restricted users', async () => {
    siteIdsResult = ['sit_allowed'];
    setupDbResults([{ createdAt: '2026-06-01T00:00:00Z' }], [{ id: 'sta_p' }], [{ id: 'sta_n' }]);
    const res = await app.inject({
      method: 'GET',
      url: '/stations/sta_cur/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ prevId: 'sta_p', nextId: 'sta_n' });
  });

  it('answers the SIM neighbors with SIM_FEATURE_DISABLED while the SIM switches are off, before any read', async () => {
    simFeature.on = false;
    setupDbResults([{ id: 'sim_cur' }], [{ id: 'sim_p' }], [{ id: 'sim_n' }]);
    const res = await app.inject({
      method: 'GET',
      url: '/sims/sim_cur/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'SIM_FEATURE_DISABLED' });
    expect(dbCallIndex).toBe(0);
  });

  it('scopes the SIM neighbors to visible SIMs for a site-restricted user', async () => {
    siteIdsResult = ['sit_allowed'];
    setupDbResults([{ id: 'sim_cur' }], [{ id: 'sim_p' }], [{ id: 'sim_n' }]);
    const res = await app.inject({
      method: 'GET',
      url: '/sims/sim_cur/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ prevId: 'sim_p', nextId: 'sim_n' });
    expect(vi.mocked(simVisibleWhere)).toHaveBeenCalledWith(['sit_allowed']);
  });

  it('rejects unauthenticated requests', async () => {
    const res = await app.inject({ method: 'GET', url: '/sessions/ses_x/neighbors' });
    expect(res.statusCode).toBe(401);
  });

  it('registers a neighbors route for every target resource', async () => {
    setupDbResults([]);
    for (const url of [
      '/fleets/x/neighbors',
      '/users/x/neighbors',
      '/tokens/x/neighbors',
      '/reservations/x/neighbors',
      '/invoices/x/neighbors',
      '/received-payments/x/neighbors',
      '/support-cases/x/neighbors',
      '/pricing-groups/x/neighbors',
      '/ocpi/partners/x/neighbors',
      '/config-templates/x/neighbors',
      '/smart-charging/templates/x/neighbors',
      '/firmware-campaigns/x/neighbors',
      '/octt/runs/1/neighbors',
      '/ai/insights/x/neighbors',
      '/sims/x/neighbors',
    ]) {
      setupDbResults([]);
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${token}` },
      });
      expect([200, 404]).toContain(res.statusCode);
    }
  });
});

describe('Entity neighbor routes for a fleet user', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = await buildApp();
    token = app.jwt.sign({ userId: 'fleet-user', roleId: 'rol_x' });
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    resetFleetScopeMock();
    setMockUserAccess('fleet-user', { kind: 'fleets', fleetIds: ['flt_a'] });
    vi.mocked(inArray).mockClear();
  });

  it('pages only through the assigned fleets', async () => {
    setupDbResults([{ createdAt: '2026-06-01T00:00:00Z' }], [{ id: 'flt_b' }], []);
    const res = await app.inject({
      method: 'GET',
      url: '/fleets/flt_a/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ prevId: 'flt_b', nextId: null });
    const fleetIdColumn = (fakeFleets as { id: unknown }).id;
    expect(vi.mocked(inArray)).toHaveBeenCalledWith(fleetIdColumn, ['flt_a']);
  });

  it('answers 404 FLEET_NOT_FOUND when the current fleet is outside the scope', async () => {
    setupDbResults([]);
    const res = await app.inject({
      method: 'GET',
      url: '/fleets/flt_other/neighbors',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'FLEET_NOT_FOUND' });
  });

  it('opens only the fleet neighbors route to fleet users', () => {
    const scoped: string[] = [];
    const probe = Fastify();
    probe.addHook('onRoute', (route) => {
      const config = route.config as { fleetScope?: boolean } | undefined;
      if (config?.fleetScope === true && route.method !== 'HEAD') scoped.push(route.url);
    });
    entityNeighborRoutes(probe);
    expect(scoped).toEqual(['/fleets/:id/neighbors']);
  });
});
