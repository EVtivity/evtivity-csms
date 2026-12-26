// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// GET /v1/local-controllers/dashboard against a mocked database: permission,
// site scope, the Local Controllers switch and the reply built from the
// stored controller rows. The site scope with a real database runs in the
// site isolation matrix (integration 99) and integration 143.

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { evenLoad } from '@evtivity/load-rules/load-management-zone';

const state = vi.hoisted(() => ({
  permissions: new Set<string>(['stations:read']),
  siteIds: null as string[] | null,
  rows: [] as Array<Record<string, unknown>>,
  total: { controllers: 0, controllersOnline: 0 },
  selects: 0,
  scope: [] as unknown[][],
  enabled: true,
}));

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return {
    ...actual,
    inArray: (column: unknown, values: unknown[]) => {
      state.scope.push(values);
      return actual.inArray(column as never, values as never);
    },
  };
});

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  const listChain = {
    from: () => listChain,
    innerJoin: () => listChain,
    leftJoin: () => listChain,
    where: () => listChain,
    orderBy: () => listChain,
    limit: () => Promise.resolve(state.rows),
  };
  const countChain = {
    from: () => countChain,
    innerJoin: () => countChain,
    where: () => Promise.resolve([state.total]),
  };
  return {
    ...actual,
    db: {
      select: (fields: Record<string, unknown>) => {
        state.selects += 1;
        return 'controllers' in fields ? countChain : listChain;
      },
    },
    getSystemTimezone: () => Promise.resolve('UTC'),
    isLocalControllerEnabled: () => Promise.resolve(state.enabled),
  };
});

// The controller routes module holds the switch hook; its write service is not under test.
vi.mock('../services/local-controller.service.js', () => ({}));

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn(() => Promise.resolve(state.siteIds)),
}));

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn(() => Promise.resolve(true)),
  authorize:
    (...required: string[]) =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
        return;
      }
      if (required.some((p) => !state.permissions.has(p))) {
        await reply.status(403).send({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
      }
    },
}));

import { registerAuth } from '../plugins/auth.js';
import {
  dashboardController,
  localControllerDashboardReply,
  localControllerDashboardRoutes,
  type DashboardControllerRow,
} from '../routes/local-controller-dashboard.js';
import { localControllerSwitchHook } from '../routes/local-controllers.js';

const NOW = Date.parse('2026-12-16T12:00:00.000Z');

const zone = (over: Record<string, unknown> = {}) => ({
  schemaVersion: 2,
  configHash: 'h1',
  budgetKw: 27.7,
  counted: { most: evenLoad(22), least: evenLoad(0) },
  members: [],
  ...over,
});

const row = (over: Partial<DashboardControllerRow> = {}): DashboardControllerRow => ({
  id: 'sta_lc1',
  stationId: 'LC-1',
  siteName: 'Site A',
  isOnline: true,
  memberCount: 4,
  membersOnline: 3,
  delegatedPanel: true,
  zoneStatus: zone(),
  zoneStatusAt: new Date(NOW - 10_000),
  zoneConfigHash: 'h1',
  heldMessages: null,
  heldMessagesAt: null,
  drawKw: '12.345',
  linkDrops: 0,
  ...over,
});

describe('dashboardController', () => {
  it('reports the confirmed zone budget beside the members draw', () => {
    const c = dashboardController(row(), NOW);
    expect(c.budgetKw).toBe(27.7);
    expect(c.budgetConfirmed).toBe(true);
    expect(c.budgetAt).toBe(new Date(NOW - 10_000).toISOString());
    expect(c.drawKw).toBe(12.35);
  });

  it('does not confirm a budget that is stale, unbound or for another zone configuration', () => {
    // Older than 60 s while the controller is online.
    expect(dashboardController(row({ zoneStatusAt: new Date(NOW - 61_000) }), NOW)).toMatchObject({
      budgetKw: 27.7,
      budgetConfirmed: false,
    });
    expect(
      dashboardController(row({ zoneStatus: zone({ counted: null }) }), NOW).budgetConfirmed,
    ).toBe(false);
    const above = { most: evenLoad(30), least: evenLoad(0) };
    expect(
      dashboardController(row({ zoneStatus: zone({ counted: above }) }), NOW).budgetConfirmed,
    ).toBe(false);
    expect(dashboardController(row({ zoneConfigHash: 'h2' }), NOW).budgetConfirmed).toBe(false);
    expect(dashboardController(row({ zoneConfigHash: null }), NOW).budgetConfirmed).toBe(false);
  });

  it('shows no budget without a delegated panel or a zone status that parses', () => {
    expect(dashboardController(row({ delegatedPanel: false }), NOW)).toMatchObject({
      budgetKw: null,
      budgetConfirmed: false,
      budgetAt: null,
    });
    expect(dashboardController(row({ zoneStatus: { broken: true } }), NOW)).toMatchObject({
      budgetKw: null,
      budgetConfirmed: false,
    });
  });

  it('counts the offline members through an offline controller apart from the others', () => {
    expect(dashboardController(row(), NOW)).toMatchObject({
      membersOnline: 3,
      membersOfflineViaController: 0,
      membersOffline: 1,
    });
    expect(dashboardController(row({ isOnline: false, membersOnline: 0 }), NOW)).toMatchObject({
      membersOnline: 0,
      membersOfflineViaController: 4,
      membersOffline: 0,
    });
  });

  it('sums the held messages and names the oldest; an invalid report counts none', () => {
    const held = {
      schemaVersion: 1,
      held: [
        { stationId: 'CS-1', count: 3, oldestAt: '2026-12-16T10:00:00.000Z' },
        { stationId: 'CS-2', count: 2, oldestAt: '2026-12-16T09:00:00.000Z' },
      ],
    };
    expect(
      dashboardController(row({ heldMessages: held, heldMessagesAt: new Date(NOW) }), NOW),
    ).toMatchObject({
      heldMessages: 5,
      heldOldestAt: '2026-12-16T09:00:00.000Z',
      heldMessagesAt: new Date(NOW).toISOString(),
    });
    expect(dashboardController(row({ heldMessages: { held: 'x' } }), NOW)).toMatchObject({
      heldMessages: 0,
      heldOldestAt: null,
    });
  });

  it('totals the listed controllers and says when the list is cut', () => {
    const reply = localControllerDashboardReply(
      [row({ linkDrops: 2 }), row({ id: 'sta_lc2', isOnline: false, membersOnline: 0 })],
      { controllers: 3, controllersOnline: 2 },
      NOW,
    );
    expect(reply.totals).toEqual({
      controllers: 3,
      controllersOnline: 2,
      members: 8,
      membersOnline: 3,
      membersOfflineViaController: 4,
      membersOffline: 1,
      heldMessages: 0,
      linkDrops: 2,
    });
    expect(reply.truncated).toBe(true);
  });
});

describe('GET /local-controllers/dashboard', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    // As app.ts: the switch hook on the whole /v1 scope.
    await app.register(
      (v1, _opts, done) => {
        v1.addHook('preHandler', localControllerSwitchHook);
        localControllerDashboardRoutes(v1);
        done();
      },
      { prefix: '/v1' },
    );
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    state.permissions = new Set(['stations:read']);
    state.siteIds = null;
    state.rows = [];
    state.total = { controllers: 0, controllersOnline: 0 };
    state.selects = 0;
    state.scope = [];
    state.enabled = true;
  });

  const get = (url = '/v1/local-controllers/dashboard?days=7') =>
    app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

  it('refuses a user without stations:read before any read', async () => {
    state.permissions = new Set(['dashboard:read']);
    const res = await get();
    expect(res.statusCode).toBe(403);
    expect(state.selects).toBe(0);
  });

  it('answers 400 LOCAL_CONTROLLER_DISABLED while Local Controllers are off', async () => {
    state.enabled = false;
    const res = await get();
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('LOCAL_CONTROLLER_DISABLED');
    expect(state.selects).toBe(0);
  });

  it('reads only the user sites, and nothing for a user without a site', async () => {
    state.siteIds = [];
    const empty = await get();
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({
      totals: { controllers: 0, members: 0 },
      controllers: [],
      truncated: false,
    });
    expect(state.selects).toBe(0);

    state.siteIds = ['sit_a'];
    state.rows = [row() as unknown as Record<string, unknown>];
    state.total = { controllers: 1, controllersOnline: 1 };
    const scoped = await get();
    expect(scoped.statusCode).toBe(200);
    // One site condition, shared by the list and its count.
    expect(state.scope).toEqual([['sit_a']]);
    const body = scoped.json();
    expect(body.controllers).toHaveLength(1);
    expect(body.controllers[0]).toMatchObject({ id: 'sta_lc1', budgetKw: 27.7, drawKw: 12.35 });
    expect(typeof body.since).toBe('string');
    expect(typeof body.until).toBe('string');
  });

  it('refuses an invalid period', async () => {
    const res = await get('/v1/local-controllers/dashboard?days=0');
    expect(res.statusCode).toBe(400);
  });
});
