// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

// The user's access, keyed by userId: sites (null is every site) and
// permissions. Requests read it through the mocked helpers below.
const access = vi.hoisted(() => ({
  sites: new Map<string, string[] | null>(),
  permissions: new Map<string, string[]>(),
}));

vi.mock('../lib/fleet-scope.js', async () =>
  (await import('./helpers/fleet-scope-mock.js')).fleetScopeMock(),
);

vi.mock('../lib/site-access.js', () => ({
  getUserSiteIds: vi.fn((userId: string) => Promise.resolve(access.sites.get(userId) ?? null)),
  requireAllSiteAccess: vi.fn(
    async (
      request: { user: { userId: string } },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<unknown> } },
      notFound: unknown,
    ) => {
      if (access.sites.get(request.user.userId) == null) return true;
      await reply.status(404).send(notFound);
      return false;
    },
  ),
}));

// A signed-in driver on a public portal route: the x-test-driver header.
vi.mock('../lib/optional-driver.js', () => ({
  optionalDriverId: vi.fn((request: { headers: Record<string, unknown> }) => {
    const driver = request.headers['x-test-driver'];
    return Promise.resolve(typeof driver === 'string' ? driver : null);
  }),
}));

vi.mock('../middleware/rbac.js', () => ({
  authorize: vi.fn(() => async () => undefined),
  getEffectivePermissions: vi.fn(
    (request: { user: { userId: string; apiKeyPermissions?: string[] } }) => {
      const own = access.permissions.get(request.user.userId) ?? [];
      const scope = request.user.apiKeyPermissions;
      return Promise.resolve(scope == null ? own : own.filter((p) => scope.includes(p)));
    },
  ),
}));

import {
  matchCacheRule,
  extractWriteResource,
  tagsForWrite,
  buildCacheKey,
  registerResponseCache,
  cacheRoutes,
  setResponseCacheRedis,
  noteDashboardEvent,
  resetDashboardBumpThrottle,
  DASHBOARD_BUMP_INTERVAL_MS,
  DASHBOARD_EVENT_TYPES,
  type ResponseCacheRedis,
} from '../plugins/response-cache.js';
import { buildScopeHash } from '../lib/access-scope.js';

class FakeRedis implements ResponseCacheRedis {
  store = new Map<string, string>();
  failing = false;

  private check(): void {
    if (this.failing) throw new Error('redis down');
  }

  async mget(...keys: string[]): Promise<(string | null)[]> {
    this.check();
    return keys.map((k) => this.store.get(k) ?? null);
  }

  async get(key: string): Promise<string | null> {
    this.check();
    return this.store.get(key) ?? null;
  }

  async setex(key: string, _seconds: number, value: string): Promise<unknown> {
    this.check();
    this.store.set(key, value);
    return 'OK';
  }

  async incr(key: string): Promise<number> {
    this.check();
    const next = Number(this.store.get(key) ?? '0') + 1;
    this.store.set(key, String(next));
    return next;
  }

  async scan(
    _cursor: string,
    _matchToken: 'MATCH',
    pattern: string,
    _countToken: 'COUNT',
    _count: number,
  ): Promise<[string, string[]]> {
    this.check();
    const prefix = pattern.replace(/\*$/, '');
    const keys = [...this.store.keys()].filter((k) => k.startsWith(prefix));
    return ['0', keys];
  }

  async del(...keys: string[]): Promise<number> {
    this.check();
    let n = 0;
    for (const k of keys) if (this.store.delete(k)) n++;
    return n;
  }
}

describe('matchCacheRule', () => {
  it('matches exact list paths', () => {
    expect(matchCacheRule('/v1/stations')?.tags).toEqual(['stations']);
    expect(matchCacheRule('/v1/stations')?.ttlSeconds).toBe(10);
  });

  it('matches prefix patterns for details and dashboard', () => {
    expect(matchCacheRule('/v1/stations/sta_abc')?.ttlSeconds).toBe(5);
    expect(matchCacheRule('/v1/dashboard/stats')?.tags).toEqual(['dashboard']);
  });

  it('never caches the SIM status and timeline of a station', () => {
    expect(matchCacheRule('/v1/stations/:id/sim')).toBeNull();
    expect(matchCacheRule('/v1/stations/:id/sim/timeline')).toBeNull();
    expect(matchCacheRule('/v1/stations/sta_abc/sim')).toBeNull();
    expect(matchCacheRule('/v1/stations/sta_abc/sim/timeline')).toBeNull();
    expect(matchCacheRule('/v1/stations/sta_abc/simulator')?.ttlSeconds).toBe(5);
  });

  it('never caches the battery and solar reading route', () => {
    expect(matchCacheRule('/v1/sites/:siteId/energy-assets/:assetId/reading')).toBeNull();
    expect(matchCacheRule('/v1/sites/sit_a/energy-assets/ena_a/reading')).toBeNull();
    expect(matchCacheRule('/v1/sites/sit_a/energy-assets')?.ttlSeconds).toBe(5);
  });

  it('does not match uncacheable routes', () => {
    expect(matchCacheRule('/v1/events')).toBeNull();
    expect(matchCacheRule('/v1/auth/login')).toBeNull();
    expect(matchCacheRule('/v1/settings')).toBeNull();
    expect(matchCacheRule('/health')).toBeNull();
  });

  it('prefers the exact list rule over the detail prefix rule', () => {
    expect(matchCacheRule('/v1/sites')?.ttlSeconds).toBe(30);
    expect(matchCacheRule('/v1/sites/sit_abc')?.ttlSeconds).toBe(5);
  });
});

describe('extractWriteResource', () => {
  it('extracts the first path segment after /v1', () => {
    expect(extractWriteResource('/v1/stations/sta_abc/evses')).toBe('stations');
    expect(extractWriteResource('/v1/pricing-groups')).toBe('pricing-groups');
  });

  it('collapses portal writes to the portal tag', () => {
    expect(extractWriteResource('/v1/portal/tokens/dtk_1')).toBe('portal');
  });

  it('returns null outside /v1', () => {
    expect(extractWriteResource('/health')).toBeNull();
  });
});

describe('tagsForWrite', () => {
  it('adds cross-resource tags', () => {
    expect(tagsForWrite('stations')).toEqual(['stations', 'dashboard', 'portal']);
    expect(tagsForWrite('pricing-holidays')).toEqual(['pricing-holidays', 'pricing']);
  });

  it('busts the dashboard and session lists on a site write (electricity cost recalculation)', () => {
    expect(tagsForWrite('sites')).toEqual(['sites', 'dashboard', 'sessions']);
  });

  it('busts the station and site reads on a Local Controller join, leave or delegation', () => {
    expect(tagsForWrite('local-controllers')).toEqual(['local-controllers', 'stations', 'sites']);
  });

  it('busts the session page on a payment action and on an invoice, which it shows', () => {
    expect(tagsForWrite('payments')).toEqual(['payments', 'sessions', 'dashboard']);
    expect(tagsForWrite('invoices')).toEqual(['invoices', 'sessions']);
  });

  it('returns only the resource tag when unmapped', () => {
    expect(tagsForWrite('fleets')).toEqual(['fleets']);
  });
});

describe('buildCacheKey', () => {
  it('varies by version, user, scope, and url', () => {
    const a = buildCacheKey('0', 'usr_1', 's1', '/v1/stations?page=1');
    expect(a).not.toBe(buildCacheKey('1', 'usr_1', 's1', '/v1/stations?page=1'));
    expect(a).not.toBe(buildCacheKey('0', 'usr_2', 's1', '/v1/stations?page=1'));
    expect(a).not.toBe(buildCacheKey('0', 'usr_1', 's2', '/v1/stations?page=1'));
    expect(a).not.toBe(buildCacheKey('0', 'usr_1', 's1', '/v1/stations?page=2'));
    expect(a).toBe(buildCacheKey('0', 'usr_1', 's1', '/v1/stations?page=1'));
  });
});

describe('buildScopeHash', () => {
  it('ignores order and varies by sites and permissions', () => {
    const a = buildScopeHash(['site_b', 'site_a'], ['stations:read', 'sites:read']);
    expect(a).toBe(buildScopeHash(['site_a', 'site_b'], ['sites:read', 'stations:read']));
    expect(a).not.toBe(buildScopeHash(['site_a'], ['sites:read', 'stations:read']));
    expect(a).not.toBe(buildScopeHash(null, ['sites:read', 'stations:read']));
    expect(a).not.toBe(buildScopeHash(['site_a', 'site_b'], ['sites:read']));
    expect(buildScopeHash(null, [])).not.toBe(buildScopeHash([], []));
    // The access scope and its fleets count; a sites user keeps its earlier hash.
    expect(buildScopeHash([], [], { kind: 'sites' })).toBe(buildScopeHash([], []));
    const fleets = buildScopeHash([], ['fleets:read'], {
      kind: 'fleets',
      fleetIds: ['flt_b', 'flt_a'],
    });
    expect(fleets).toBe(
      buildScopeHash([], ['fleets:read'], { kind: 'fleets', fleetIds: ['flt_a', 'flt_b'] }),
    );
    expect(fleets).not.toBe(buildScopeHash([], ['fleets:read']));
    expect(fleets).not.toBe(
      buildScopeHash([], ['fleets:read'], { kind: 'fleets', fleetIds: ['flt_a'] }),
    );
  });
});

describe('response cache hooks', () => {
  let app: FastifyInstance;
  let redis: FakeRedis;
  let handlerCalls: number;

  beforeEach(async () => {
    redis = new FakeRedis();
    setResponseCacheRedis(redis);
    handlerCalls = 0;

    app = Fastify();
    registerResponseCache(app);
    access.sites.clear();
    access.permissions.clear();
    app.addHook('onRequest', async (request) => {
      const header = request.headers['x-test-user'];
      if (typeof header === 'string') {
        const scope = request.headers['x-test-api-key-scope'];
        (request as { user?: unknown }).user = {
          userId: header,
          ...(typeof scope === 'string' ? { apiKeyPermissions: scope.split(',') } : {}),
        };
      }
    });
    app.get('/v1/stations', async () => {
      handlerCalls++;
      return { data: [{ id: 'sta_1' }], total: 1 };
    });
    app.get('/v1/sites/export', async (_request, reply) => {
      handlerCalls++;
      return reply.type('text/csv').send('a,b\n1,2\n');
    });
    app.post('/v1/stations', async () => ({ id: 'sta_new' }));
    app.put('/v1/stations', async (request) => {
      request.responseCacheUnchanged = true;
      return { id: 'sta_1' };
    });
    app.get('/v1/portal/chargers/:id', async (request) => {
      handlerCalls++;
      const driver = request.headers['x-test-driver'];
      return { reservedByMe: typeof driver === 'string' };
    });
    await app.register(cacheRoutes, { prefix: '/v1' });
    await app.ready();
  });

  afterEach(async () => {
    setResponseCacheRedis(null);
    await app.close();
  });

  it('serves the second identical GET from cache', async () => {
    const first = await app.inject({ method: 'GET', url: '/v1/stations' });
    expect(first.statusCode).toBe(200);
    expect(first.headers['x-cache']).toBe('MISS');

    const second = await app.inject({ method: 'GET', url: '/v1/stations' });
    expect(second.statusCode).toBe(200);
    expect(second.headers['x-cache']).toBe('HIT');
    expect(second.json()).toEqual({ data: [{ id: 'sta_1' }], total: 1 });
    expect(handlerCalls).toBe(1);
  });

  it('busts cached responses after a write to the resource', async () => {
    await app.inject({ method: 'GET', url: '/v1/stations' });
    await app.inject({ method: 'POST', url: '/v1/stations' });

    const after = await app.inject({ method: 'GET', url: '/v1/stations' });
    expect(after.headers['x-cache']).toBe('MISS');
    expect(handlerCalls).toBe(2);
    expect(redis.store.get('rc:ver:stations')).toBe('1');
    expect(redis.store.get('rc:ver:dashboard')).toBe('1');
  });

  it('bumps no tag for a write the handler marked unchanged', async () => {
    await app.inject({ method: 'GET', url: '/v1/stations' });
    await app.inject({ method: 'PUT', url: '/v1/stations' });

    const after = await app.inject({ method: 'GET', url: '/v1/stations' });
    expect(after.headers['x-cache']).toBe('HIT');
    expect(redis.store.get('rc:ver:stations')).toBeUndefined();
  });

  it('separates cache entries per user', async () => {
    await app.inject({ method: 'GET', url: '/v1/stations', headers: { 'x-test-user': 'usr_a' } });
    const other = await app.inject({
      method: 'GET',
      url: '/v1/stations',
      headers: { 'x-test-user': 'usr_b' },
    });
    expect(other.headers['x-cache']).toBe('MISS');
    expect(handlerCalls).toBe(2);
  });

  it('misses after the user loses a site, so a revoked site is never served', async () => {
    access.sites.set('usr_r', ['site_a', 'site_b']);
    const headers = { 'x-test-user': 'usr_r' };
    await app.inject({ method: 'GET', url: '/v1/stations', headers });
    const hit = await app.inject({ method: 'GET', url: '/v1/stations', headers });
    expect(hit.headers['x-cache']).toBe('HIT');

    access.sites.set('usr_r', ['site_a']);
    const after = await app.inject({ method: 'GET', url: '/v1/stations', headers });
    expect(after.headers['x-cache']).toBe('MISS');
    expect(handlerCalls).toBe(2);
  });

  it('misses after a permission change', async () => {
    access.permissions.set('usr_p', ['stations:read', 'sessions:read']);
    const headers = { 'x-test-user': 'usr_p' };
    await app.inject({ method: 'GET', url: '/v1/stations', headers });
    access.permissions.set('usr_p', ['stations:read']);
    const after = await app.inject({ method: 'GET', url: '/v1/stations', headers });
    expect(after.headers['x-cache']).toBe('MISS');
  });

  it('separates an API key scope from the same user without it', async () => {
    access.permissions.set('usr_k', ['stations:read', 'sessions:read']);
    await app.inject({ method: 'GET', url: '/v1/stations', headers: { 'x-test-user': 'usr_k' } });
    const scoped = await app.inject({
      method: 'GET',
      url: '/v1/stations',
      headers: { 'x-test-user': 'usr_k', 'x-test-api-key-scope': 'stations:read' },
    });
    expect(scoped.headers['x-cache']).toBe('MISS');
    expect(handlerCalls).toBe(2);
  });

  it('passes through uncached when redis is down', async () => {
    redis.failing = true;
    const res = await app.inject({ method: 'GET', url: '/v1/stations' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-cache']).toBeUndefined();
    expect(res.json()).toEqual({ data: [{ id: 'sta_1' }], total: 1 });
  });

  it('caches anonymous portal charger pages but never a signed-in driver one', async () => {
    await app.inject({ method: 'GET', url: '/v1/portal/chargers/CS-1' });
    const driverView = await app.inject({
      method: 'GET',
      url: '/v1/portal/chargers/CS-1',
      headers: { 'x-test-driver': 'drv_1' },
    });
    expect(driverView.headers['x-cache']).toBeUndefined();
    expect(driverView.json()).toEqual({ reservedByMe: true });

    const anon = await app.inject({ method: 'GET', url: '/v1/portal/chargers/CS-1' });
    expect(anon.headers['x-cache']).toBe('HIT');
    expect(anon.json()).toEqual({ reservedByMe: false });
    expect(handlerCalls).toBe(2);
  });

  it('refuses a cache flush to a site-restricted user and allows an all-site user', async () => {
    await app.inject({ method: 'GET', url: '/v1/stations' });
    access.sites.set('usr_site_a', ['site_a']);
    const refused = await app.inject({
      method: 'POST',
      url: '/v1/cache/flush',
      headers: { 'x-test-user': 'usr_site_a' },
    });
    expect(refused.statusCode).toBe(404);
    expect(refused.json()).toEqual({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
    expect(redis.store.get('rc:ver:stations')).toBeUndefined();

    redis.store.set('rc:ver:stations', '3');
    const flushed = await app.inject({
      method: 'POST',
      url: '/v1/cache/flush',
      headers: { 'x-test-user': 'usr_all' },
    });
    expect(flushed.statusCode).toBe(200);
    expect(redis.store.has('rc:ver:stations')).toBe(false);
  });

  it('never stores non-JSON responses matched by a prefix rule', async () => {
    const first = await app.inject({ method: 'GET', url: '/v1/sites/export' });
    expect(first.statusCode).toBe(200);
    expect(first.headers['x-cache']).toBeUndefined();

    const second = await app.inject({ method: 'GET', url: '/v1/sites/export' });
    expect(second.headers['x-cache']).toBeUndefined();
    expect(handlerCalls).toBe(2);
  });
});

describe('noteDashboardEvent', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    vi.useFakeTimers();
    redis = new FakeRedis();
    setResponseCacheRedis(redis);
    resetDashboardBumpThrottle();
  });

  afterEach(() => {
    resetDashboardBumpThrottle();
    setResponseCacheRedis(null);
    vi.useRealTimers();
  });

  const version = (): string | undefined => redis.store.get('rc:ver:dashboard');

  it('bumps the dashboard tag at once for a dashboard event, so the refetch reads fresh data', async () => {
    noteDashboardEvent('session.ended', Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(version()).toBe('1');
  });

  it('ignores events that change no dashboard figure', async () => {
    noteDashboardEvent('supportCase.newMessage', Date.now());
    noteDashboardEvent(undefined, Date.now());
    await vi.advanceTimersByTimeAsync(DASHBOARD_BUMP_INTERVAL_MS * 2);
    expect(version()).toBeUndefined();
  });

  it('bumps once more at the end of the interval for a burst, never more often', async () => {
    noteDashboardEvent('meter.values', Date.now());
    await vi.advanceTimersByTimeAsync(100);
    noteDashboardEvent('meter.values', Date.now());
    noteDashboardEvent('station.status', Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(version()).toBe('1');
    await vi.advanceTimersByTimeAsync(DASHBOARD_BUMP_INTERVAL_MS);
    expect(version()).toBe('2');
    // The trailing bump covered the burst: nothing else is pending.
    await vi.advanceTimersByTimeAsync(DASHBOARD_BUMP_INTERVAL_MS * 2);
    expect(version()).toBe('2');
  });

  it('covers every event type the CSMS refetches the dashboard on', () => {
    expect([...DASHBOARD_EVENT_TYPES].sort()).toEqual([
      'load.updated',
      'meter.values',
      'ocpp.health',
      'payment.settled',
      'session.ended',
      'session.started',
      'station.status',
    ]);
  });

  it('keeps going when the cache is down', async () => {
    redis.failing = true;
    expect(() => {
      noteDashboardEvent('session.started', Date.now());
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(version()).toBeUndefined();
  });
});
