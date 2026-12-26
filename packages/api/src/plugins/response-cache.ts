// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { Redis } from 'ioredis';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createLogger, redisTlsOptions, REDIS_PROTOCOL } from '@evtivity/lib';
import { config } from '../lib/config.js';
import { authorize } from '../middleware/rbac.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { requestAccessScope } from '../lib/access-scope.js';
import { successResponse, errorWith } from '../lib/response-schemas.js';
import { optionalDriverId } from '../lib/optional-driver.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { routePath } from './encoded-path-guard.js';

const logger = createLogger('response-cache');

export interface CacheRule {
  pattern: string;
  ttlSeconds: number;
  tags: string[];
}

// First match wins. Patterns ending in '*' are prefix matches, everything
// else is an exact pathname match (query string is part of the cache key,
// not the rule match). Only application/json 200 responses are ever stored,
// so CSV exports and presigned-URL downloads under a prefix rule pass
// through untouched.
//
// Settings reads (/v1/settings*) are deliberately absent: the generic GET
// path decrypts *Enc credentials, and decrypted secrets must never persist
// in Redis. /v1/security/public is safe (publishable values only).
export const CACHE_RULES: CacheRule[] = [
  // Static reference data
  { pattern: '/v1/carbon/factors*', ttlSeconds: 300, tags: ['carbon'] },
  { pattern: '/v1/roles', ttlSeconds: 300, tags: ['roles'] },
  { pattern: '/v1/vendors', ttlSeconds: 300, tags: ['vendors'] },
  // Public config
  { pattern: '/v1/security/public', ttlSeconds: 60, tags: ['security'] },
  // Slow-changing lists
  { pattern: '/v1/sites', ttlSeconds: 30, tags: ['sites'] },
  { pattern: '/v1/users', ttlSeconds: 30, tags: ['users'] },
  { pattern: '/v1/drivers', ttlSeconds: 30, tags: ['drivers'] },
  { pattern: '/v1/fleets', ttlSeconds: 30, tags: ['fleets'] },
  { pattern: '/v1/tokens', ttlSeconds: 30, tags: ['tokens'] },
  { pattern: '/v1/pricing-groups', ttlSeconds: 30, tags: ['pricing'] },
  { pattern: '/v1/pricing-holidays', ttlSeconds: 30, tags: ['pricing'] },
  // Operational lists
  { pattern: '/v1/stations', ttlSeconds: 10, tags: ['stations'] },
  { pattern: '/v1/sessions', ttlSeconds: 10, tags: ['sessions'] },
  { pattern: '/v1/reservations', ttlSeconds: 10, tags: ['reservations'] },
  { pattern: '/v1/support-cases', ttlSeconds: 10, tags: ['support-cases'] },
  { pattern: '/v1/notifications', ttlSeconds: 10, tags: ['notifications'] },
  // Dashboard aggregations
  { pattern: '/v1/dashboard/*', ttlSeconds: 10, tags: ['dashboard'] },
  // Detail pages and sub-resources
  { pattern: '/v1/sites/*', ttlSeconds: 5, tags: ['sites'] },
  { pattern: '/v1/stations/*', ttlSeconds: 5, tags: ['stations'] },
  { pattern: '/v1/sessions/*', ttlSeconds: 5, tags: ['sessions'] },
  { pattern: '/v1/support-cases/*', ttlSeconds: 5, tags: ['support-cases'] },
  // Portal public charger browsing
  { pattern: '/v1/portal/chargers/*', ttlSeconds: 10, tags: ['portal'] },
];

// Writes to a resource bust its own tag plus these extras.
export const CROSS_INVALIDATION: Record<string, string[]> = {
  // Session lists show the site name and the electricity cost a site's
  // recalculation fills (POST /v1/sites/:id/electricity-cost/recalculate).
  sites: ['dashboard', 'sessions'],
  // Portal charger pages show station availability (stationUnavailable).
  stations: ['dashboard', 'portal'],
  sessions: ['dashboard'],
  // The page of a session shows its payment, what is owed and its invoice.
  payments: ['sessions', 'dashboard'],
  invoices: ['sessions'],
  'pricing-groups': ['pricing'],
  'pricing-holidays': ['pricing'],
  holidays: ['pricing'],
  // GET /v1/roles marks the Fleet Manager role unassignable while fleet.enabled is off.
  settings: ['security', 'roles'],
  security: ['security'],
  drivers: ['tokens'],
  tokens: ['drivers'],
  // A Local Controller join or leave changes the station's membership (station detail and
  // lists, the Connect Through Local Controller action), and a delegation changes the site's
  // panels and load management.
  'local-controllers': ['stations', 'sites'],
};

// A station's SIM status and timeline change with every Refresh of that
// station, the live OCPP messages of a site with every message, and a battery
// or solar reading every few seconds, which the 5 s station and site rules
// would hide. Checked before CACHE_RULES.
const UNCACHED_PATHS: readonly RegExp[] = [
  /^\/v1\/stations\/[^/]+\/sim(?:\/|$)/,
  /^\/v1\/sites\/[^/]+\/ocpp-messages$/,
  /^\/v1\/sites\/[^/]+\/energy-assets\/[^/]+\/reading$/,
];

export function matchCacheRule(pathname: string): CacheRule | null {
  if (UNCACHED_PATHS.some((pattern) => pattern.test(pathname))) return null;
  for (const rule of CACHE_RULES) {
    if (rule.pattern.endsWith('*')) {
      if (pathname.startsWith(rule.pattern.slice(0, -1))) return rule;
    } else if (pathname === rule.pattern) {
      return rule;
    }
  }
  return null;
}

// /v1/{resource}/... -> resource; /v1/portal/... -> 'portal'.
export function extractWriteResource(pathname: string): string | null {
  const match = /^\/v1\/([^/?]+)/.exec(pathname);
  if (match?.[1] == null) return null;
  return match[1] === 'portal' ? 'portal' : match[1];
}

export function tagsForWrite(resource: string): string[] {
  return [resource, ...(CROSS_INVALIDATION[resource] ?? [])];
}

function requestUserId(request: FastifyRequest): string {
  const user = request.user as { userId?: string; driverId?: string } | undefined;
  return user?.userId ?? user?.driverId ?? 'anon';
}

/**
 * The access fingerprint of an operator request (`requestAccessScope`): a
 * site, permission or role change never serves a response cached under the
 * old access. A deactivated user is refused by authentication before the
 * cache is read. '-' for drivers and anonymous requests.
 */
async function requestScopeHash(request: FastifyRequest): Promise<string> {
  const user = request.user as { userId?: string } | undefined;
  if (user?.userId == null) return '-';
  return requestAccessScope(request, user.userId);
}

export function buildCacheKey(
  tagVersions: string,
  userId: string,
  scopeHash: string,
  url: string,
): string {
  const urlHash = createHash('sha256').update(url).digest('hex').slice(0, 16);
  return `rc:${tagVersions}:${userId}:${scopeHash}:${urlHash}`;
}

interface CacheCtx {
  key: string;
  ttlSeconds: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    responseCacheCtx: CacheCtx | null;
    /**
     * A write handler sets it when the request changed nothing (for example
     * the same avatar again), so no cache tag is bumped.
     */
    responseCacheUnchanged: boolean;
  }
  interface FastifyContextConfig {
    /**
     * Cache tags a successful write of this route busts besides its own
     * resource's (tagsForWrite): a station route that ends a session also
     * changes the session lists.
     */
    invalidatesCacheTags?: readonly string[];
  }
}

export interface ResponseCacheRedis {
  mget(...keys: string[]): Promise<(string | null)[]>;
  get(key: string): Promise<string | null>;
  setex(key: string, seconds: number, value: string): Promise<unknown>;
  incr(key: string): Promise<number>;
  scan(
    cursor: string,
    matchToken: 'MATCH',
    pattern: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<[string, string[]]>;
  del(...keys: string[]): Promise<number>;
}

let cacheRedis: ResponseCacheRedis | null = null;

function getCacheRedis(): ResponseCacheRedis {
  if (cacheRedis == null) {
    // Unit tests inject a fake via setResponseCacheRedis; never let a test
    // run connect to a real Redis and leak cached bodies across tests.
    if (process.env['NODE_ENV'] === 'test') {
      throw new Error('response cache disabled in tests');
    }
    const redis = new Redis(config.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
      protocol: REDIS_PROTOCOL,
      ...redisTlsOptions(config.REDIS_URL),
    });
    // Fail-fast cache connection: commands throw while disconnected and every
    // call site degrades to an uncached pass-through.
    redis.on('error', (err: Error) => {
      logger.debug({ err: err.message }, 'response cache redis error');
    });
    void redis.connect().catch(() => {});
    realRedisClient = redis;
    cacheRedis = redis;
  }
  return cacheRedis;
}

let realRedisClient: Redis | null = null;

export function setResponseCacheRedis(redis: ResponseCacheRedis | null): void {
  cacheRedis = redis;
}

/**
 * CSMS events that change dashboard figures. The CSMS refetches the
 * dashboard on them, so the dashboard cache tag is bumped first and the
 * refetch reads fresh data instead of a response cached before the event.
 */
export const DASHBOARD_EVENT_TYPES: ReadonlySet<string> = new Set([
  'station.status',
  'session.started',
  'session.ended',
  'meter.values',
  'payment.settled',
  'ocpp.health',
  // The Load Management chart: a new allocation and its replies.
  'load.updated',
]);

/**
 * Shortest time between two bumps of the dashboard tag by one API process.
 * Below the CSMS refetch delay for events (5 s), so the refetch an event
 * triggers always comes after the bump that covers it.
 */
export const DASHBOARD_BUMP_INTERVAL_MS = 2_000;

let lastDashboardBumpAt = 0;
let trailingDashboardBump: ReturnType<typeof setTimeout> | null = null;

function bumpDashboardTag(now: number): void {
  lastDashboardBumpAt = now;
  try {
    void getCacheRedis()
      .incr('rc:ver:dashboard')
      .catch((err: unknown) => {
        logger.debug({ err }, 'Dashboard cache bump failed, entries expire by TTL');
      });
  } catch (err) {
    logger.debug({ err }, 'Dashboard cache bump skipped, no cache connection');
  }
}

/**
 * Bump the dashboard cache tag for a CSMS event, at most once per
 * DASHBOARD_BUMP_INTERVAL_MS: an event inside the interval schedules one
 * bump at its end, so the last event of a burst is always covered.
 */
export function noteDashboardEvent(eventType: unknown, now: number = Date.now()): void {
  if (typeof eventType !== 'string' || !DASHBOARD_EVENT_TYPES.has(eventType)) return;
  const wait = lastDashboardBumpAt + DASHBOARD_BUMP_INTERVAL_MS - now;
  if (wait <= 0) {
    bumpDashboardTag(now);
    return;
  }
  if (trailingDashboardBump != null) return;
  trailingDashboardBump = setTimeout(() => {
    trailingDashboardBump = null;
    bumpDashboardTag(Date.now());
  }, wait);
  trailingDashboardBump.unref();
}

/** Resets the bump throttle (tests). */
export function resetDashboardBumpThrottle(): void {
  if (trailingDashboardBump != null) clearTimeout(trailingDashboardBump);
  trailingDashboardBump = null;
  lastDashboardBumpAt = 0;
}

async function versionedKey(
  redis: ResponseCacheRedis,
  rule: CacheRule,
  request: FastifyRequest,
): Promise<string> {
  const [versions, scopeHash] = await Promise.all([
    redis.mget(...rule.tags.map((t) => `rc:ver:${t}`)),
    requestScopeHash(request),
  ]);
  const tagVersions = versions.map((v) => v ?? '0').join(':');
  return buildCacheKey(tagVersions, requestUserId(request), scopeHash, request.url);
}

export function registerResponseCache(app: FastifyInstance): void {
  app.decorateRequest('responseCacheCtx', null);
  app.decorateRequest('responseCacheUnchanged', false);

  // Tie the connection to the app lifecycle: a dangling auto-reconnecting
  // client keeps the event loop alive after app.close() and hangs one-shot
  // scripts (OpenAPI and AI-tools codegen build the app and exit).
  app.addHook('onClose', (_instance, done) => {
    if (realRedisClient != null) {
      realRedisClient.disconnect();
      if (cacheRedis === realRedisClient) cacheRedis = null;
      realRedisClient = null;
    }
    done();
  });

  // Start the Redis connection during app boot so the first requests are not
  // lost to the lazy-connect race (commands fail fast while disconnected).
  if (process.env['NODE_ENV'] !== 'test') {
    try {
      getCacheRedis();
    } catch (err) {
      logger.warn({ err }, 'Response cache Redis connect failed at boot, serving uncached');
    }
  }

  // Runs after route-level onRequest (auth), so request.user is populated
  // and unauthenticated requests were already rejected.
  app.addHook('preHandler', async (request, reply) => {
    if (request.method !== 'GET') return;
    const pathname = routePath(request);
    const rule = matchCacheRule(pathname);
    if (rule == null) return;
    // Public portal charger pages answer per caller for a signed-in driver
    // (reservedByMe), so only anonymous requests share the cached body.
    if (rule.tags.includes('portal') && (await optionalDriverId(request)) != null) return;

    try {
      const redis = getCacheRedis();
      const key = await versionedKey(redis, rule, request);
      const cached = await redis.get(key);
      if (cached != null) {
        return await reply
          .header('X-Cache', 'HIT')
          .type('application/json; charset=utf-8')
          .send(cached);
      }
      request.responseCacheCtx = { key, ttlSeconds: rule.ttlSeconds };
    } catch (err) {
      logger.debug(
        { err, route: request.routeOptions.url },
        'Response cache read failed, serving uncached',
      );
    }
    return;
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const ctx = request.responseCacheCtx;
    if (ctx == null) return payload;
    const contentType = String(reply.getHeader('content-type') ?? '');
    if (reply.statusCode !== 200 || typeof payload !== 'string') return payload;
    if (!contentType.includes('application/json')) return payload;

    reply.header('X-Cache', 'MISS');
    try {
      await getCacheRedis().setex(ctx.key, ctx.ttlSeconds, payload);
    } catch (err) {
      logger.debug(
        { err, route: request.routeOptions.url },
        'Response cache write failed, response not cached',
      );
    }
    return payload;
  });

  app.addHook('onResponse', async (request, reply) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return;
    if (reply.statusCode >= 400) return;
    if (request.responseCacheUnchanged) return;
    const pathname = routePath(request);
    const resource = extractWriteResource(pathname);
    if (resource == null) return;
    const tags = new Set([
      ...tagsForWrite(resource),
      ...(request.routeOptions.config.invalidatesCacheTags ?? []),
    ]);

    try {
      const redis = getCacheRedis();
      await Promise.all([...tags].map((tag) => redis.incr(`rc:ver:${tag}`)));
    } catch (err) {
      logger.debug(
        { err, resource },
        'Response cache invalidation failed, nothing was served from the cache either',
      );
    }
  });
}

export function cacheRoutes(app: FastifyInstance): void {
  app.post(
    '/cache/flush',
    {
      onRequest: [authorize('settings.system:write')],
      schema: {
        tags: ['Settings'],
        summary: 'Flush the HTTP response cache',
        operationId: 'flushResponseCache',
        security: [{ bearerAuth: [] }],
        response: {
          200: successResponse,
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
          500: errorWith('Cache backend unreachable', [ERROR_CODES.INTERNAL_ERROR]),
        },
      },
    },
    async (request, reply) => {
      // The cache is shared by every site: flushing it is company-wide.
      if (
        !(await requireAllSiteAccess(request, reply, {
          error: 'Setting not found',
          code: 'SETTING_NOT_FOUND',
        }))
      )
        return;
      try {
        const redis = getCacheRedis();
        let cursor = '0';
        let deleted = 0;
        do {
          const [next, keys] = await redis.scan(cursor, 'MATCH', 'rc:ver:*', 'COUNT', 200);
          cursor = next;
          if (keys.length > 0) deleted += await redis.del(...keys);
        } while (cursor !== '0');
        request.log.info({ deleted }, 'response cache flushed');
        return { success: true };
      } catch (err) {
        request.log.warn({ err }, 'Response cache flush failed, cache backend unreachable');
        await reply
          .status(500)
          .send({ error: 'Cache backend unreachable', code: 'INTERNAL_ERROR' });
        return;
      }
    },
  );
}
