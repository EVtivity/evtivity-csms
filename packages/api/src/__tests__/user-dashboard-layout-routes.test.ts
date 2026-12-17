// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { defaultDashboardLayout } from '@evtivity/lib/dashboard-layout';

const store = vi.hoisted(() => new Map<string, unknown>());
// Sites that exist, and the site scope per user (null: every site).
const existingSites = vi.hoisted(() => new Set(['sit_a', 'sit_b']));
const siteScopes = vi.hoisted(
  () =>
    new Map<string, string[] | null>([
      ['usr_000000000001', null],
      ['usr_000000000002', ['sit_a']],
    ]),
);

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn((userId: string) =>
    Promise.resolve(siteScopes.has(userId) ? (siteScopes.get(userId) ?? null) : []),
  ),
}));

// The sites with load management on (its chart shows by default for a user with one).
const lmState = vi.hoisted(() => ({ anySite: false, sites: new Set<string>() }));

// The Fleets switch and the fleet users (a fleet user sees its fleet items by default).
const fleetState = vi.hoisted(() => ({ enabled: true, fleetUsers: new Set<string>() }));
vi.mock('../lib/fleet-scope.js', () => ({
  isFleetUser: vi.fn((userId: string) => Promise.resolve(fleetState.fleetUsers.has(userId))),
}));

// The Local Controllers switch (off by default): its charts are in no layout while off.
const lcState = vi.hoisted(() => ({ enabled: false }));

// The SIM provider switches (off by default): the SIM charts are in no layout while off.
const simState = vi.hoisted(() => ({ hologram: false, oneNce: false }));
vi.mock('../lib/sim.js', () => ({
  readSimSettings: vi.fn(() =>
    Promise.resolve({
      hologram: { enabled: simState.hologram },
      '1nce': { enabled: simState.oneNce },
      stationSignalEnabled: true,
    }),
  ),
  anySimProviderEnabled: (s: { hologram: { enabled: boolean }; '1nce': { enabled: boolean } }) =>
    s.hologram.enabled || s['1nce'].enabled,
}));

vi.mock('@evtivity/database', () => ({
  isFleetEnabled: vi.fn(() => Promise.resolve(fleetState.enabled)),
  isLocalControllerEnabled: vi.fn(() => Promise.resolve(lcState.enabled)),
  anyLoadManagementSite: vi.fn((siteIds: readonly string[] | null) =>
    Promise.resolve(
      siteIds == null ? lmState.anySite : siteIds.some((id) => lmState.sites.has(id)),
    ),
  ),
  getUserDashboardLayout: vi.fn((userId: string) => Promise.resolve(store.get(userId) ?? null)),
  saveUserDashboardLayout: vi.fn((userId: string, layout: unknown) => {
    store.set(userId, layout);
    return Promise.resolve();
  }),
  deleteUserDashboardLayout: vi.fn((userId: string) => {
    store.delete(userId);
    return Promise.resolve();
  }),
  existingDashboardSiteIds: vi.fn((ids: readonly string[]) =>
    Promise.resolve(new Set(ids.filter((id) => existingSites.has(id)))),
  ),
}));

// The real guard (middleware/rbac.ts) authenticates with the database; this
// stand-in keeps its decision: a signed-in session, never an API key.
// Users without loadManagement:read (everyone else holds it).
const noLoadManagementRead = vi.hoisted(() => new Set<string>());
vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn((request: { user: { userId: string } }, permission: string) =>
    Promise.resolve(
      !(permission === 'loadManagement:read' && noLoadManagementRead.has(request.user.userId)),
    ),
  ),
  selfService:
    (opts?: { allowApiKey?: boolean }) =>
    async (
      request: { jwtVerify: () => Promise<void>; user?: { isApiKey?: boolean } },
      reply: { status: (n: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      try {
        await request.jwtVerify();
      } catch {
        await reply.status(401).send({ error: 'Unauthorized', code: 'UNAUTHORIZED' });
        return;
      }
      if (request.user?.isApiKey === true && opts?.allowApiKey !== true) {
        await reply.status(403).send({ error: 'Session required', code: 'SESSION_REQUIRED' });
      }
    },
}));

import { registerAuth } from '../plugins/auth.js';
import { userDashboardLayoutRoutes } from '../routes/user-dashboard-layout.js';
import { matchCacheRule } from '../plugins/response-cache.js';
import { saveUserDashboardLayout } from '@evtivity/database';

const URL = '/users/me/dashboard-layout';

describe('dashboard layout routes', () => {
  let app: FastifyInstance;
  let token: string;
  let otherToken: string;
  let apiKeyToken: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    userDashboardLayoutRoutes(app);
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
    otherToken = app.jwt.sign({ userId: 'usr_000000000002', roleId: 'rol_000000000001' });
    apiKeyToken = app.jwt.sign({
      userId: 'usr_000000000001',
      roleId: 'rol_000000000001',
      isApiKey: true,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    store.clear();
  });

  // The load management chart enters right before the 3D site layout.
  const siteLayoutItem = (c: { id: string }): boolean => c.id === 'chart.siteLayout3d';

  const send = (method: 'GET' | 'PUT' | 'DELETE', bearer = token, payload?: unknown) =>
    app.inject({
      method,
      url: URL,
      headers: { authorization: `Bearer ${bearer}` },
      ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
    });

  it('gives the default layout to a user without a stored one', async () => {
    const res = await send('GET');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ layout: defaultDashboardLayout(), customized: false });
  });

  it('stores a layout and reads it back resolved, per user', async () => {
    const put = await send('PUT', token, {
      version: 1,
      charts: [{ id: 'chart.freeVend', hidden: false }],
    });
    expect(put.statusCode).toBe(200);
    const body = put.json();
    expect(body.customized).toBe(true);
    expect(body.layout.charts[0]).toEqual({ id: 'chart.freeVend', hidden: false });
    expect(body.layout.charts).toHaveLength(defaultDashboardLayout().charts.length);
    expect(body.layout.cards).toBeUndefined();

    expect((await send('GET')).json()).toEqual(body);
    expect((await send('GET', otherToken)).json().customized).toBe(false);
  });

  it('ignores the stat cards an earlier client sends and cleans them from a stored layout', async () => {
    const put = await send('PUT', token, {
      version: 1,
      cards: [{ id: 'card.uptime', hidden: true }],
      charts: [],
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().layout).toEqual(defaultDashboardLayout());
    // Stored with the Local Controller and SIM items while their switch is off, so they keep their place.
    expect(store.get('usr_000000000001')).toEqual(
      defaultDashboardLayout({ localControllersEnabled: true, simProvidersEnabled: true }),
    );

    store.set('usr_000000000002', {
      version: 1,
      cards: [{ id: 'card.totalStations', hidden: true }],
      charts: [
        { id: 'card.uptime', hidden: true },
        { id: 'chart.plugAndCharge', hidden: false },
      ],
    });
    const res = await send('GET', otherToken);
    expect(res.statusCode).toBe(200);
    const { layout } = res.json();
    expect(layout.cards).toBeUndefined();
    expect(layout.charts[0]).toEqual({ id: 'chart.plugAndCharge', hidden: false });
    expect(layout.charts).toHaveLength(defaultDashboardLayout().charts.length);
  });

  it('refuses an unknown chart, a repeated one and a stat card among the charts', async () => {
    vi.mocked(saveUserDashboardLayout).mockClear();
    for (const payload of [
      { version: 1, charts: [{ id: 'chart.nope', hidden: false }] },
      {
        version: 1,
        charts: [
          { id: 'chart.energy', hidden: false },
          { id: 'chart.energy', hidden: true },
        ],
      },
      { version: 1, charts: [{ id: 'card.uptime', hidden: false }] },
    ]) {
      const res = await send('PUT', token, payload);
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
    }
    // The body schema refuses another version (the app error handler codes it VALIDATION_ERROR).
    expect((await send('PUT', token, { version: 2, charts: [] })).statusCode).toBe(400);
    expect(vi.mocked(saveUserDashboardLayout)).not.toHaveBeenCalled();
  });

  it('stores the site of the 3D site layout only when the user may access it', async () => {
    const choose = (bearer: string, siteId: string | null) =>
      send('PUT', bearer, {
        version: 1,
        charts: [{ id: 'chart.siteLayout3d', hidden: false, siteId }],
      });

    const put = await choose(otherToken, 'sit_a');
    expect(put.statusCode).toBe(200);
    expect(put.json().layout.charts.find(siteLayoutItem)).toEqual({
      id: 'chart.siteLayout3d',
      hidden: false,
      siteId: 'sit_a',
    });
    expect((await send('GET', otherToken)).json().layout.charts.find(siteLayoutItem).siteId).toBe(
      'sit_a',
    );

    // Another site, a deleted one, and a site on a chart that takes none are refused.
    vi.mocked(saveUserDashboardLayout).mockClear();
    for (const res of [
      await choose(otherToken, 'sit_b'),
      await choose(token, 'sit_gone'),
      await send('PUT', token, {
        version: 1,
        charts: [{ id: 'chart.energy', hidden: false, siteId: 'sit_a' }],
      }),
    ]) {
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('VALIDATION_ERROR');
    }
    expect(vi.mocked(saveUserDashboardLayout)).not.toHaveBeenCalled();

    // An all-site user picks any site; null returns to the default site.
    expect((await choose(token, 'sit_b')).statusCode).toBe(200);
    const reset = await choose(token, null);
    expect(reset.statusCode).toBe(200);
    expect(reset.json().layout.charts.find(siteLayoutItem)).toEqual({
      id: 'chart.siteLayout3d',
      hidden: false,
    });
  });

  it('drops a chosen site the user lost access to or that was deleted, and says so', async () => {
    store.set('usr_000000000002', {
      version: 1,
      charts: [{ id: 'chart.siteLayout3d', hidden: false, siteId: 'sit_b' }],
    });
    store.set('usr_000000000001', {
      version: 1,
      charts: [{ id: 'chart.siteLayout3d', hidden: false, siteId: 'sit_deleted' }],
    });
    for (const bearer of [otherToken, token]) {
      const res = await send('GET', bearer);
      expect(res.statusCode).toBe(200);
      expect(res.json().layout.charts.find(siteLayoutItem)).toEqual({
        id: 'chart.siteLayout3d',
        hidden: false,
        siteId: null,
        siteUnavailable: true,
      });
    }
  });

  it('resets to the default layout, also when nothing was stored', async () => {
    await send('PUT', token, {
      version: 1,
      charts: [{ id: 'chart.energy', hidden: true }],
    });
    for (let i = 0; i < 2; i++) {
      const res = await send('DELETE');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ layout: defaultDashboardLayout(), customized: false });
    }
    expect((await send('GET')).json().customized).toBe(false);
  });

  it('refuses API keys and anonymous requests', async () => {
    for (const method of ['GET', 'PUT', 'DELETE'] as const) {
      const res = await send(
        method,
        apiKeyToken,
        method === 'PUT' ? defaultDashboardLayout() : undefined,
      );
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe('SESSION_REQUIRED');
      const anon = await app.inject({ method, url: URL });
      expect(anon.statusCode).toBe(401);
    }
  });

  it('is never served from the response cache', () => {
    expect(matchCacheRule('/v1/users/me/dashboard-layout')).toBeNull();
  });

  it('shows a fleet user its fleet charts by default and skips them while Fleets is off', async () => {
    fleetState.fleetUsers.add('usr_000000000003');
    const fleetToken = app.jwt.sign({ userId: 'usr_000000000003', roleId: 'rol_000000000004' });
    const fleetIds = [
      'chart.fleetEnergy',
      'chart.fleetSessions',
      'chart.fleetCost',
      'chart.fleetInvoices',
      'chart.fleetChargingSessions',
    ];
    try {
      const res = await app.inject({
        method: 'GET',
        url: URL,
        headers: { authorization: `Bearer ${fleetToken}` },
      });
      expect(res.statusCode).toBe(200);
      const charts = res.json().layout.charts as Array<{ id: string; hidden: boolean }>;
      for (const id of fleetIds) expect(charts.find((c) => c.id === id)?.hidden, id).toBe(false);

      fleetState.enabled = false;
      const off = await app.inject({
        method: 'GET',
        url: URL,
        headers: { authorization: `Bearer ${fleetToken}` },
      });
      const offCharts = off.json().layout.charts as Array<{ id: string }>;
      expect(offCharts.some((c) => fleetIds.includes(c.id))).toBe(false);
    } finally {
      fleetState.enabled = true;
      fleetState.fleetUsers.delete('usr_000000000003');
    }
  });

  it('shows the load management chart by default only to a user with a site that has it on', async () => {
    const chartOf = async (bearer: string) => {
      const res = await send('GET', bearer);
      expect(res.statusCode).toBe(200);
      return (res.json().layout.charts as Array<{ id: string; hidden: boolean }>).find(
        (c) => c.id === 'chart.loadManagement',
      );
    };
    const siteToken = app.jwt.sign({ userId: 'usr_000000000002', roleId: 'rol_000000000004' });
    try {
      expect((await chartOf(token))?.hidden).toBe(true);
      lmState.anySite = true;
      expect((await chartOf(token))?.hidden).toBe(false);
      // Only the user's own sites count: sit_b is not one of usr_000000000002's.
      lmState.sites.add('sit_b');
      expect((await chartOf(siteToken))?.hidden).toBe(true);
      lmState.sites.add('sit_a');
      expect((await chartOf(siteToken))?.hidden).toBe(false);
      // A saved layout keeps the user's own choice.
      const charts = defaultDashboardLayout({ loadManagementSites: true }).charts.map((c) =>
        c.id === 'chart.loadManagement' ? { ...c, hidden: true } : c,
      );
      expect((await send('PUT', siteToken, { version: 1, charts })).statusCode).toBe(200);
      expect((await chartOf(siteToken))?.hidden).toBe(true);
    } finally {
      lmState.anySite = false;
      lmState.sites.clear();
    }
  });

  it('keeps the load management chart hidden by default from a user without loadManagement:read', async () => {
    const hiddenFor = async () => {
      const res = await send('GET', otherToken);
      expect(res.statusCode).toBe(200);
      return (res.json().layout.charts as Array<{ id: string; hidden: boolean }>).find(
        (c) => c.id === 'chart.loadManagement',
      )?.hidden;
    };
    lmState.sites.add('sit_a');
    try {
      expect(await hiddenFor()).toBe(false);
      noLoadManagementRead.add('usr_000000000002');
      expect(await hiddenFor()).toBe(true);
      // The reset answers the same default.
      const reset = await send('DELETE', otherToken);
      expect(
        (reset.json().layout.charts as Array<{ id: string; hidden: boolean }>).find(
          (c) => c.id === 'chart.loadManagement',
        )?.hidden,
      ).toBe(true);
    } finally {
      noLoadManagementRead.clear();
      lmState.sites.clear();
    }
  });

  it('leaves the Local Controller charts out while the switch is off, stores them on PUT, and offers them hidden while on', async () => {
    const lcIds = [
      'chart.localControllerStatus',
      'chart.localControllerHeldMessages',
      'chart.localControllerBudget',
    ];
    const ids = (body: { layout: { charts: Array<{ id: string }> } }): string[] =>
      body.layout.charts.map((c) => c.id);
    try {
      const off = (await send('GET')).json();
      for (const id of lcIds) expect(ids(off)).not.toContain(id);

      // A save while off is not refused and keeps the items' place for later.
      const put = await send('PUT', token, {
        version: 1,
        charts: [
          { id: 'chart.localControllerBudget', hidden: false },
          { id: 'chart.energy', hidden: false },
        ],
      });
      expect(put.statusCode, put.body).toBe(200);
      for (const id of lcIds) expect(ids(put.json())).not.toContain(id);
      expect(put.json().layout.charts[0]).toEqual({ id: 'chart.energy', hidden: false });

      lcState.enabled = true;
      const on = (await send('GET')).json();
      expect(on.layout.charts[0]).toEqual({ id: 'chart.localControllerBudget', hidden: false });
      // The two the user never placed enter hidden at the end, before the four worker charts.
      expect(on.layout.charts.slice(-6, -4)).toEqual([
        { id: 'chart.localControllerStatus', hidden: true },
        { id: 'chart.localControllerHeldMessages', hidden: true },
      ]);

      // The default layout while on: all three, hidden, right before the four worker charts.
      const reset = (await send('DELETE')).json();
      expect(reset.layout.charts.slice(-7, -4)).toEqual(lcIds.map((id) => ({ id, hidden: true })));
      expect(reset.layout.charts.slice(-4)).toEqual(
        [
          'chart.workerJobsByQueue',
          'chart.workerJobThroughput',
          'chart.workerJobDuration',
          'chart.cronJobs',
        ].map((id) => ({ id, hidden: true })),
      );
    } finally {
      lcState.enabled = false;
    }
  });
  it('leaves the SIM charts out while no SIM provider is on (station signal reads alone included), stores them on PUT, and offers them hidden while one is on', async () => {
    const simIds = [
      'chart.simStates',
      'chart.simDataLimit',
      'chart.simDataUsage',
      'chart.simAlerts',
    ];
    const ids = (body: { layout: { charts: Array<{ id: string }> } }): string[] =>
      body.layout.charts.map((c) => c.id);
    try {
      const off = (await send('GET')).json();
      for (const id of simIds) expect(ids(off)).not.toContain(id);

      const put = await send('PUT', token, {
        version: 1,
        charts: [
          { id: 'chart.simAlerts', hidden: false },
          { id: 'chart.energy', hidden: false },
        ],
      });
      expect(put.statusCode, put.body).toBe(200);
      for (const id of simIds) expect(ids(put.json())).not.toContain(id);
      expect(put.json().layout.charts[0]).toEqual({ id: 'chart.energy', hidden: false });

      // 1NCE alone switches them on.
      simState.oneNce = true;
      const on = (await send('GET')).json();
      expect(on.layout.charts[0]).toEqual({ id: 'chart.simAlerts', hidden: false });
      // Before the four worker charts, which close every layout.
      expect(on.layout.charts.slice(-7, -4)).toEqual(
        ['chart.simStates', 'chart.simDataLimit', 'chart.simDataUsage'].map((id) => ({
          id,
          hidden: true,
        })),
      );

      simState.oneNce = false;
      simState.hologram = true;
      const reset = (await send('DELETE')).json();
      expect(reset.layout.charts.slice(-8, -4)).toEqual(simIds.map((id) => ({ id, hidden: true })));
    } finally {
      simState.hologram = false;
      simState.oneNce = false;
    }
  });
});
