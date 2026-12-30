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
  CACHE_RULES,
  CROSS_INVALIDATION,
  matchCacheRule,
  extractWriteResource,
  tagsForWrite,
  buildCacheKey,
  registerResponseCache,
  cacheRoutes,
  setResponseCacheRedis,
  noteCsmsEvent,
  noteWatchedStationEvent,
  resetEventBumpThrottle,
  EVENT_BUMP_INTERVAL_MS,
  EVENT_CACHE_TAGS,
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

  it('never caches what a maintenance window would do to the stations', () => {
    expect(matchCacheRule('/v1/sites/:siteId/maintenance/station-preview')).toBeNull();
    expect(matchCacheRule('/v1/sites/sit_a/maintenance/station-preview')).toBeNull();
    expect(matchCacheRule('/v1/sites/sit_a/maintenance/status')?.ttlSeconds).toBe(5);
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
  // What a write changes, and the cached reads that show it.
  it.each([
    ['sites', ['dashboard', 'sessions', 'stations', 'reservations', 'portal']],
    ['stations', ['dashboard', 'portal', 'sites']],
    ['sessions', ['dashboard', 'sites', 'stations']],
    ['payments', ['sessions', 'dashboard', 'sites', 'stations']],
    ['invoices', ['sessions']],
    ['reservations', ['sites', 'stations', 'portal']],
    ['fleet-reservations', ['reservations', 'sites', 'stations', 'portal']],
    ['departures', ['sites']],
    ['departure-schedules', ['sites']],
    ['depot-systems', ['sites']],
    ['fleets', ['sites', 'tokens', 'reservations', 'users']],
    ['pricing-groups', ['pricing', 'sites', 'stations', 'portal']],
    ['pricing-holidays', ['pricing', 'sites', 'stations', 'portal']],
    ['settings', ['security', 'roles', 'sites', 'stations', 'dashboard', 'portal']],
    ['drivers', ['tokens', 'fleets', 'sessions', 'reservations', 'support-cases', 'sites']],
    ['tokens', ['drivers']],
    ['local-controllers', ['stations', 'sites', 'dashboard']],
    ['css', ['stations', 'sites', 'dashboard', 'portal']],
    ['firmware-campaigns', ['stations']],
    ['config-templates', ['stations']],
    ['event-alert-rules', ['stations']],
    ['received-payments', ['sessions']],
    ['sims', ['stations']],
    ['smart-charging', ['stations']],
    ['pnc', ['stations']],
    ['ocpi', ['sessions', 'portal']],
  ])('a write to %s busts the cached reads that show it', (resource, tags) => {
    expect(tagsForWrite(resource)).toEqual([resource, ...tags]);
  });

  it('names only tags that a cache rule reads', () => {
    const read = new Set(CACHE_RULES.flatMap((rule) => rule.tags));
    const unread = Object.entries(CROSS_INVALIDATION).flatMap(([resource, tags]) =>
      tags.filter((tag) => !read.has(tag)).map((tag) => `${resource}: ${tag}`),
    );
    expect(unread).toEqual([]);
  });

  it('returns only the resource tag when unmapped', () => {
    expect(tagsForWrite('reports')).toEqual(['reports']);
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
        const key = request.headers['x-test-api-key'];
        (request as { user?: unknown }).user = {
          userId: header,
          ...(typeof scope === 'string' ? { apiKeyPermissions: scope.split(',') } : {}),
          ...(typeof key === 'string' ? { isApiKey: true, apiKeyId: key } : {}),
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

  it('keeps the answers of a session and of each API key of the same user apart', async () => {
    const callers = [{}, { 'x-test-api-key': '7' }, { 'x-test-api-key': '8' }];
    for (const expected of ['MISS', 'HIT']) {
      for (const caller of callers) {
        const res = await app.inject({
          method: 'GET',
          url: '/v1/stations',
          headers: { 'x-test-user': 'usr_k', ...caller },
        });
        expect(res.headers['x-cache']).toBe(expected);
      }
    }
    expect(handlerCalls).toBe(callers.length);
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

    // The first flush after the start, while the counters stand at 0, and one after it.
    for (let flush = 1; flush <= 2; flush++) {
      const calls = handlerCalls;
      const flushed = await app.inject({
        method: 'POST',
        url: '/v1/cache/flush',
        headers: { 'x-test-user': 'usr_all' },
      });
      expect(flushed.statusCode).toBe(200);
      expect(redis.store.get('rc:ver:stations')).toBe(String(flush));
      const read = await app.inject({ method: 'GET', url: '/v1/stations' });
      expect(read.headers['x-cache']).toBe('MISS');
      expect(handlerCalls).toBe(calls + 1);
    }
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

describe('noteCsmsEvent', () => {
  let redis: FakeRedis;

  beforeEach(() => {
    vi.useFakeTimers();
    redis = new FakeRedis();
    setResponseCacheRedis(redis);
    resetEventBumpThrottle();
  });

  afterEach(() => {
    resetEventBumpThrottle();
    setResponseCacheRedis(null);
    vi.useRealTimers();
  });

  const version = (): string | undefined => redis.store.get('rc:ver:dashboard');

  it('bumps the dashboard tag at once for a dashboard event, so the refetch reads fresh data', async () => {
    noteCsmsEvent('session.ended', Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(version()).toBe('1');
  });

  it('bumps the sites tag for a changed site, also while the dashboard waits, once per burst', async () => {
    const sites = (): string | undefined => redis.store.get('rc:ver:sites');
    noteCsmsEvent('session.ended', Date.now());
    for (let i = 0; i < 50; i += 1) noteCsmsEvent('site.changed', Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect([sites(), version()]).toEqual(['1', '1']);
    await vi.advanceTimersByTimeAsync(EVENT_BUMP_INTERVAL_MS * 3);
    expect([sites(), version()]).toEqual(['2', '1']);
  });

  it('ignores events that change no dashboard figure', async () => {
    noteCsmsEvent('supportCase.newMessage', Date.now());
    noteCsmsEvent(undefined, Date.now());
    await vi.advanceTimersByTimeAsync(EVENT_BUMP_INTERVAL_MS * 2);
    expect(version()).toBeUndefined();
  });

  it('bumps once more at the end of the interval for a burst, never more often', async () => {
    noteCsmsEvent('meter.values', Date.now());
    await vi.advanceTimersByTimeAsync(100);
    noteCsmsEvent('meter.values', Date.now());
    noteCsmsEvent('station.status', Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(version()).toBe('1');
    await vi.advanceTimersByTimeAsync(EVENT_BUMP_INTERVAL_MS);
    expect(version()).toBe('2');
    // The trailing bump covered the burst: nothing else is pending.
    await vi.advanceTimersByTimeAsync(EVENT_BUMP_INTERVAL_MS * 2);
    expect(version()).toBe('2');
  });

  it('covers every event type the CSMS refetches the dashboard on', () => {
    const types = [...EVENT_CACHE_TAGS].filter(([, tags]) => tags.includes('dashboard'));
    expect(types.map(([type]) => type).sort()).toEqual([
      'load.updated',
      'meter.values',
      'ocpp.health',
      'payment.settled',
      'session.ended',
      'session.started',
      'station.status',
    ]);
  });

  const bumped = (): string[] =>
    [...redis.store.keys()]
      .filter((key) => key.startsWith('rc:ver:'))
      .map((key) => key.slice('rc:ver:'.length))
      .sort();

  it.each([
    ['station.status', ['dashboard', 'portal', 'site-pages', 'stations']],
    ['session.started', ['dashboard', 'sessions', 'site-pages', 'stations', 'tokens']],
    ['session.ended', ['dashboard', 'sessions', 'site-pages', 'stations', 'tokens']],
    ['reservation.changed', ['portal', 'reservations', 'site-pages', 'stations']],
    ['maintenance.changed', ['portal', 'reservations', 'sites', 'stations']],
    ['token.changed', ['drivers', 'tokens']],
    ['payment.settled', ['dashboard', 'sessions']],
    ['notification.logged', ['notifications']],
    ['supportCase.newMessage', ['support-cases']],
    // They come with every meter value: no page cache is emptied for them.
    ['meter.values', ['dashboard']],
    ['session.updated', []],
  ])('%s clears the cached reads that show the state it changed', async (type, tags) => {
    noteCsmsEvent(type, Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(bumped()).toEqual(tags);
  });

  it('clears each tag at most once per interval, however many stations send events', async () => {
    for (let ms = 0; ms < EVENT_BUMP_INTERVAL_MS; ms += 10) {
      noteCsmsEvent('station.status', Date.now());
      noteCsmsEvent('session.started', Date.now());
      await vi.advanceTimersByTimeAsync(10);
    }
    await vi.advanceTimersByTimeAsync(EVENT_BUMP_INTERVAL_MS * 2);
    for (const tag of bumped()) expect([tag, redis.store.get(`rc:ver:${tag}`)]).toEqual([tag, '2']);
  });

  it('clears the pages of a site on its events, and leaves the site list cached', () => {
    expect(matchCacheRule('/v1/sites/sit_a/layout')?.tags).toEqual(['sites', 'site-pages']);
    expect(matchCacheRule('/v1/sites')?.tags).toEqual(['sites']);
  });

  it('names only tags that a cache rule reads', () => {
    const read = new Set(CACHE_RULES.flatMap((rule) => rule.tags));
    for (const [type, tags] of EVENT_CACHE_TAGS) {
      for (const tag of tags) expect([type, tag, read.has(tag)]).toEqual([type, tag, true]);
    }
  });

  it('clears the public charger pages for each event of a watched station, with no wait', async () => {
    noteCsmsEvent('station.status', Date.now());
    noteWatchedStationEvent();
    noteWatchedStationEvent();
    await vi.advanceTimersByTimeAsync(0);
    expect(redis.store.get('rc:ver:portal')).toBe('3');
  });

  it('keeps going when the cache is down', async () => {
    redis.failing = true;
    expect(() => {
      noteCsmsEvent('session.started', Date.now());
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(0);
    expect(version()).toBeUndefined();
  });
});
