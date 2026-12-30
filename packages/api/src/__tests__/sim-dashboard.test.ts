// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// GET /v1/sims/dashboard against a mocked database: permission, the SIM
// provider switches, the site scope and the reply built from the stored rows.
// The site scope with a real database runs in the site isolation matrix
// (integration 99) and integration 228.

import { describe, it, expect, beforeAll, afterAll, vi, beforeEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const state = vi.hoisted(() => ({
  permissions: new Set<string>(['sims:read']),
  siteIds: null as string[] | null,
  hologram: true,
  oneNce: false,
  stationSignal: false,
  selects: 0,
  scopeCalls: [] as Array<{ fn: string; siteIds: readonly string[] }>,
  results: {
    states: [] as unknown[],
    limitTotals: [{ withLimit: 0, overLimit: 0, nearLimit: 0 }] as unknown[],
    limitRows: [] as unknown[],
    usage: [] as unknown[],
    alerts: [] as unknown[],
  },
}));

vi.mock('@evtivity/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@evtivity/database')>();
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(rows).then(resolve, reject),
    };
    for (const m of ['from', 'where', 'groupBy', 'orderBy', 'limit', 'leftJoin', 'innerJoin']) {
      c[m] = () => c;
    }
    return c;
  };
  return {
    ...actual,
    db: {
      select: (fields: Record<string, unknown>) => {
        state.selects += 1;
        if ('state' in fields) return chain(state.results.states);
        if ('withLimit' in fields) return chain(state.results.limitTotals);
        if ('iccid' in fields) return chain(state.results.limitRows);
        if ('date' in fields) return chain(state.results.usage);
        return chain(state.results.alerts);
      },
    },
    getSystemTimezone: () => Promise.resolve('UTC'),
  };
});

vi.mock('../lib/sim.js', () => ({
  readSimSettings: () =>
    Promise.resolve({
      hologram: { enabled: state.hologram },
      '1nce': { enabled: state.oneNce },
      stationSignalEnabled: state.stationSignal,
    }),
  anySimProviderEnabled: (s: { hologram: { enabled: boolean }; '1nce': { enabled: boolean } }) =>
    s.hologram.enabled || s['1nce'].enabled,
  isSimFeatureOn: () => true,
}));

// Records each site scope condition the route builds, with the sites it names.
vi.mock('../lib/sim-site-scope.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/sim-site-scope.js')>();
  return {
    ...actual,
    simVisibleSql: (...args: Parameters<typeof actual.simVisibleSql>) => {
      state.scopeCalls.push({ fn: 'simVisibleSql', siteIds: args[1] });
      return actual.simVisibleSql(...args);
    },
    inSimSiteWindowsSql: (...args: Parameters<typeof actual.inSimSiteWindowsSql>) => {
      state.scopeCalls.push({ fn: 'inSimSiteWindowsSql', siteIds: args[2] });
      return actual.inSimSiteWindowsSql(...args);
    },
  };
});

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
  emptySimDashboard,
  simAlertCounts,
  simDashboardParts,
  simDashboardRoutes,
  simLimitItem,
  simStateCounts,
} from '../routes/sim-dashboard.js';

describe('simStateCounts', () => {
  it('buckets the provider states and keeps CSMS-deactivated SIMs apart', () => {
    expect(
      simStateCounts([
        { status: 'active', state: 'active', count: 3 },
        { status: 'active', state: 'suspended', count: 2 },
        { status: 'active', state: 'pending', count: 1 },
        { status: 'active', state: 'deactivated', count: 1 },
        { status: 'active', state: 'inactive', count: 1 },
        { status: 'active', state: 'test', count: 1 },
        { status: 'active', state: 'unknown', count: 1 },
        { status: 'active', state: null, count: 4 },
        // Deactivated in the CSMS: counted there, whatever the provider says.
        { status: 'inactive', state: 'active', count: 2 },
        { status: 'inactive', state: null, count: 1 },
      ]),
    ).toEqual({
      total: 17,
      active: 3,
      suspended: 2,
      pending: 1,
      inactive: 2,
      other: 2,
      notFetched: 4,
      deactivated: 3,
    });
  });
});

describe('simLimitItem and simAlertCounts', () => {
  it('computes the used share of the limit to two decimals', () => {
    expect(
      simLimitItem({
        id: 'sim_1',
        iccid: '8944',
        label: null,
        stationOcppId: 'CS-1',
        provider: 'hologram',
        usedBytes: '850',
        limitBytes: 1000,
      }),
    ).toMatchObject({ usedBytes: 850, limitBytes: 1000, usedPercent: 85 });
    expect(
      simLimitItem({
        id: 'sim_2',
        iccid: '8945',
        label: 'Spare',
        stationOcppId: null,
        provider: null,
        usedBytes: 1,
        limitBytes: 3,
      }).usedPercent,
    ).toBe(33.33);
  });

  it('counts the known alert kinds and drops any other', () => {
    expect(
      simAlertCounts([
        { kind: 'data_limit', count: 2 },
        { kind: 'device_changed', count: 1 },
        { kind: 'something_new', count: 5 },
      ]),
    ).toEqual({
      total: 3,
      byKind: {
        data_limit: 2,
        data_warning: 0,
        device_changed: 1,
        device_model_changed: 0,
        first_device: 0,
      },
    });
  });
});

describe('GET /sims/dashboard', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(
      (v1, _opts, done) => {
        simDashboardRoutes(v1);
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
    state.permissions = new Set(['sims:read']);
    state.siteIds = null;
    state.hologram = true;
    state.oneNce = false;
    state.stationSignal = false;
    state.selects = 0;
    state.scopeCalls = [];
    state.results = {
      states: [],
      limitTotals: [{ withLimit: 0, overLimit: 0, nearLimit: 0 }],
      limitRows: [],
      usage: [],
      alerts: [],
    };
  });

  const get = (url = '/v1/sims/dashboard?days=7') =>
    app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

  it('refuses a user without sims:read before any read', async () => {
    state.permissions = new Set(['dashboard:read', 'stations:read']);
    const res = await get();
    expect(res.statusCode).toBe(403);
    expect(state.selects).toBe(0);
  });

  it('answers 400 SIM_PROVIDER_NOT_CONFIGURED while no SIM provider is on, station signal reads included', async () => {
    state.hologram = false;
    state.stationSignal = true;
    const res = await get();
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('SIM_PROVIDER_NOT_CONFIGURED');
    expect(state.selects).toBe(0);

    // 1NCE alone turns it on.
    state.oneNce = true;
    expect((await get()).statusCode).toBe(200);
  });

  it('answers the empty reply for a user without a site, without a read', async () => {
    state.siteIds = [];
    const res = await get('/v1/sims/dashboard?from=2026-12-01&to=2026-12-03');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject(emptySimDashboard(['2026-12-01', '2026-12-02', '2026-12-03']));
    expect(state.selects).toBe(0);
  });

  it('scopes a site-restricted user: visible SIMs, status fetched inside their periods, sessions and alerts inside their periods', async () => {
    state.siteIds = ['sit_a'];
    const res = await get();
    expect(res.statusCode).toBe(200);
    const fns = state.scopeCalls.map((c) => c.fn).sort();
    // SIMs, their status fetch time, sessions and alerts.
    expect(fns).toEqual([
      'inSimSiteWindowsSql',
      'inSimSiteWindowsSql',
      'inSimSiteWindowsSql',
      'simVisibleSql',
    ]);
    for (const call of state.scopeCalls) expect(call.siteIds).toEqual(['sit_a']);
  });

  it('adds no site condition for a user with access to every site', async () => {
    const res = await get();
    expect(res.statusCode).toBe(200);
    expect(state.scopeCalls).toEqual([]);
  });

  it('answers zeros with every day of the period when nothing is stored', async () => {
    const res = await get('/v1/sims/dashboard?from=2026-12-01&to=2026-12-02');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      states: { total: 0, notFetched: 0 },
      dataLimit: { withLimit: 0, overLimit: 0, nearLimit: 0, sims: [] },
      usage: {
        totalBytes: 0,
        sessions: 0,
        days: [
          { date: '2026-12-01', bytes: 0, sessions: 0 },
          { date: '2026-12-02', bytes: 0, sessions: 0 },
        ],
      },
      alerts: { total: 0 },
    });
  });

  it('builds the reply from the stored rows', async () => {
    state.results = {
      states: [
        { status: 'active', state: 'active', count: 2 },
        { status: 'active', state: null, count: 1 },
      ],
      limitTotals: [{ withLimit: 2, overLimit: 1, nearLimit: 1 }],
      limitRows: [
        {
          id: 'sim_1',
          iccid: '8944',
          label: 'A',
          stationOcppId: 'CS-1',
          provider: '1nce',
          usedBytes: 1200,
          limitBytes: 1000,
        },
      ],
      usage: [{ date: '2026-12-02', bytes: '2048', sessions: 3 }],
      alerts: [{ kind: 'data_warning', count: 1 }],
    };
    const res = await get('/v1/sims/dashboard?from=2026-12-01&to=2026-12-02');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.states).toMatchObject({ total: 3, active: 2, notFetched: 1 });
    expect(body.dataLimit).toMatchObject({ withLimit: 2, overLimit: 1, nearLimit: 1 });
    expect(body.dataLimit.sims[0]).toMatchObject({
      id: 'sim_1',
      provider: '1nce',
      usedPercent: 120,
    });
    expect(body.usage).toEqual({
      totalBytes: 2048,
      sessions: 3,
      days: [
        { date: '2026-12-01', bytes: 0, sessions: 0 },
        { date: '2026-12-02', bytes: 2048, sessions: 3 },
      ],
    });
    expect(body.alerts.byKind.data_warning).toBe(1);
  });

  it('computes only the asked parts and leaves the others out of the reply', async () => {
    const usage = await get('/v1/sims/dashboard?parts=usage&days=7');
    expect(usage.statusCode).toBe(200);
    expect(Object.keys(usage.json()).sort()).toEqual(['since', 'until', 'usage']);
    expect(state.selects).toBe(1);

    state.selects = 0;
    const now = await get('/v1/sims/dashboard?parts=states,limit');
    expect(now.statusCode).toBe(200);
    expect(Object.keys(now.json()).sort()).toEqual(['dataLimit', 'since', 'states', 'until']);
    // The state count, the limit totals and the limit list.
    expect(state.selects).toBe(3);

    state.siteIds = [];
    const empty = await get('/v1/sims/dashboard?parts=alerts');
    expect(Object.keys(empty.json()).sort()).toEqual(['alerts', 'since', 'until']);
  });

  it('refuses an unknown part or a malformed list before any read', async () => {
    for (const parts of ['bogus', 'states,', 'states,,usage', 'STATES']) {
      const res = await get(`/v1/sims/dashboard?parts=${parts}`);
      expect(res.statusCode, parts).toBe(400);
    }
    expect(state.selects).toBe(0);
  });

  it('reads every part without parts', () => {
    expect([...simDashboardParts(undefined)]).toEqual(['states', 'limit', 'usage', 'alerts']);
    expect([...simDashboardParts('alerts,usage')]).toEqual(['alerts', 'usage']);
  });

  it('refuses an invalid period', async () => {
    expect((await get('/v1/sims/dashboard?days=0')).statusCode).toBe(400);
  });
});
