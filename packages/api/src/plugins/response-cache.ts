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
  // Two tags: a station or session event clears the pages of the sites (layout, stations, metrics),
  // never the site list: of its live figures it shows only the power draw, which waits for the TTL
  // as every meter value does. A write clears both through 'sites'.
  { pattern: '/v1/sites/*', ttlSeconds: 5, tags: ['sites', 'site-pages'] },
  { pattern: '/v1/stations/*', ttlSeconds: 5, tags: ['stations'] },
  { pattern: '/v1/sessions/*', ttlSeconds: 5, tags: ['sessions'] },
  { pattern: '/v1/support-cases/*', ttlSeconds: 5, tags: ['support-cases'] },
  // Portal public charger browsing
  { pattern: '/v1/portal/chargers/*', ttlSeconds: 10, tags: ['portal'] },
];

const ALL_CACHE_TAGS: readonly string[] = [...new Set(CACHE_RULES.flatMap((rule) => rule.tags))];

// Writes to a resource bust its own tag plus these extras: the tags of every
// cached read that shows what the write changed. Only writes of people and
// their API clients land here; the one frequent write, the reading of a battery
// or solar array, marks itself unchanged.
export const CROSS_INVALIDATION: Record<string, string[]> = {
  // Session, station and reservation lists show the site name, and session lists the
  // electricity cost a site's recalculation fills (POST
  // /v1/sites/:id/electricity-cost/recalculate). The circuit, priority and limit method of a
  // station, its pricing and its maintenance are written under its site; maintenance also
  // cancels reservations. The portal shows the site, its prices and its free chargers.
  sites: ['dashboard', 'sessions', 'stations', 'reservations', 'portal'],
  // Portal charger pages show station availability (stationUnavailable). The site list counts
  // the stations, and the site's own tabs and layout show them.
  stations: ['dashboard', 'portal', 'sites'],
  // The Sessions and Metrics tabs of a site and a station; a site's depot plan shows the
  // vehicle of a session.
  sessions: ['dashboard', 'sites', 'stations'],
  // The page of a session shows its payment, what is owed and its invoice. The Sessions and
  // Metrics tabs of its site and station show the payment and the revenue.
  payments: ['sessions', 'dashboard', 'sites', 'stations'],
  invoices: ['sessions'],
  'received-payments': ['sessions'],
  // The site layout and the station show what is reserved, the portal which chargers are free.
  reservations: ['sites', 'stations', 'portal'],
  'fleet-reservations': ['reservations', 'sites', 'stations', 'portal'],
  // The depot plan and the layout of a site show its departures and its depot system. Departures
  // are created under /v1/fleets/:id too, as are fleet cards and reservations; users show the
  // names of their fleets.
  departures: ['sites'],
  'departure-schedules': ['sites'],
  'depot-systems': ['sites'],
  fleets: ['sites', 'tokens', 'reservations', 'users'],
  // Prices show on the station (active tariff), the site layout and the portal.
  'pricing-groups': ['pricing', 'sites', 'stations', 'portal'],
  'pricing-holidays': ['pricing', 'sites', 'stations', 'portal'],
  holidays: ['pricing'],
  // GET /v1/roles marks the Fleet Manager role unassignable while fleet.enabled is off. The AI
  // insights scope, fleet charging, currency and price display change what the others show.
  settings: ['security', 'roles', 'sites', 'stations', 'dashboard', 'portal'],
  security: ['security'],
  // Lists name the driver, fleets count their drivers, and the depot plan names the vehicle.
  drivers: ['tokens', 'fleets', 'sessions', 'reservations', 'support-cases', 'sites'],
  tokens: ['drivers'],
  // A Local Controller join or leave changes the station's membership (station detail and
  // lists, the Connect Through Local Controller action), and a delegation changes the site's
  // panels and load management.
  'local-controllers': ['stations', 'sites', 'dashboard'],
  // Simulated stations are stations (POST /v1/css/stations creates one).
  css: ['stations', 'sites', 'dashboard', 'portal'],
  // The Firmware tab, the template differences and the event alerts of a station.
  'firmware-campaigns': ['stations'],
  'config-templates': ['stations'],
  'event-alert-rules': ['stations'],
  // The SIM and its connection show on the station, the template names on its charging profiles.
  sims: ['stations'],
  'smart-charging': ['stations'],
  // Sign and Reject change the certificate list and the requests of a station.
  pnc: ['stations'],
  // A roaming session names the partner, the portal shows the chargers of the partners.
  ocpi: ['sessions', 'portal'],
};

// A station's SIM status and timeline change with every Refresh of that
// station, the live OCPP messages of a site with every message, and a battery
// or solar reading every few seconds, which the 5 s station and site rules
// would hide. The impact of a maintenance window on its stations also follows
// what drivers do in the portal, and an operator decides by it. Checked before
// CACHE_RULES.
const UNCACHED_PATHS: readonly RegExp[] = [
  /^\/v1\/stations\/[^/]+\/sim(?:\/|$)/,
  // The steps of a certificate installation, each some seconds apart.
  /^\/v1\/stations\/[^/]+\/certificate-install$/,
  /^\/v1\/sites\/[^/]+\/ocpp-messages$/,
  /^\/v1\/sites\/[^/]+\/energy-assets\/[^/]+\/reading$/,
  /^\/v1\/sites\/[^/]+\/maintenance\/station-preview$/,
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

/**
 * Who asked. An API key is a caller of its own: some answers tell it less than the session of
 * its user (`userForCaller`), so neither ever gets an answer made for the other.
 */
function requestCaller(request: FastifyRequest): string {
  const user = request.user as
    | { userId?: string; driverId?: string; isApiKey?: boolean; apiKeyId?: string }
    | undefined;
  const id = user?.userId ?? user?.driverId ?? 'anon';
  return user?.isApiKey === true ? `${id}:key:${user.apiKeyId ?? ''}` : id;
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
  caller: string,
  scopeHash: string,
  url: string,
): string {
  const urlHash = createHash('sha256').update(url).digest('hex').slice(0, 16);
  return `rc:${tagVersions}:${caller}:${scopeHash}:${urlHash}`;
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
 * The cache tags a CSMS event makes old: the tags of every cached read that shows the state it
 * changed. Nothing else clears them, since the change comes from a station, a worker job or a
 * driver, not from a write under /v1. They are bumped before the event is forwarded, so the
 * refetch it triggers reads fresh data.
 *
 * Changes of state only: `meter.values` and `session.updated` come with every meter value, and
 * clear no more than the dashboard figures. The other pages show a new value within their TTL.
 */
export const EVENT_CACHE_TAGS: ReadonlyMap<string, readonly string[]> = new Map([
  ['station.status', ['dashboard', 'stations', 'site-pages', 'portal']],
  // The token list says which RFID card charges now.
  ['session.started', ['dashboard', 'sessions', 'stations', 'site-pages', 'tokens']],
  ['session.ended', ['dashboard', 'sessions', 'stations', 'site-pages', 'tokens']],
  ['reservation.changed', ['reservations', 'stations', 'site-pages', 'portal']],
  // The site list shows the maintenance too; a started one cancels reservations.
  ['maintenance.changed', ['sites', 'stations', 'reservations', 'portal']],
  // Also a prepaid balance after a session, and an RFID card the driver changed in the portal.
  ['token.changed', ['tokens', 'drivers']],
  ['meter.values', ['dashboard']],
  ['payment.settled', ['dashboard', 'sessions']],
  ['ocpp.health', ['dashboard']],
  // The Load Management chart: a new allocation and its replies.
  ['load.updated', ['dashboard']],
  // Published before the write has answered, and the hook that clears the tags runs after that,
  // so a page that is told of the change could read the old list again.
  ['site.changed', ['sites']],
  ['notification.logged', ['notifications']],
]);

/**
 * Events a page reads again on at once, not after the CSMS delay: their tag is bumped for each
 * one. People write these messages, so they are few.
 */
const IMMEDIATE_EVENT_TAGS: ReadonlyMap<string, string> = new Map([
  ['supportCase.created', 'support-cases'],
  ['supportCase.updated', 'support-cases'],
  ['supportCase.newMessage', 'support-cases'],
]);

/**
 * Shortest time between two bumps of one tag by one API process. Below the
 * CSMS refetch delay for events (5 s), so the refetch an event triggers
 * comes after the bump that covers it. For an event late in a running delay
 * the CSMS reads once more (`LATE_EVENT_MS`, `use-event-stream.ts`).
 */
export const EVENT_BUMP_INTERVAL_MS = 2_000;

const eventBumps = new Map<
  string,
  { at: number; trailing: ReturnType<typeof setTimeout> | null }
>();

function bumpEventTag(tag: string, now: number): void {
  eventBumps.set(tag, { at: now, trailing: null });
  incrementTag(tag);
}

function incrementTag(tag: string): void {
  try {
    void getCacheRedis()
      .incr(`rc:ver:${tag}`)
      .catch((err: unknown) => {
        logger.debug({ err, tag }, 'Cache bump for an event failed, entries expire by TTL');
      });
  } catch (err) {
    logger.debug({ err, tag }, 'Cache bump for an event skipped, no cache connection');
  }
}

/**
 * Bump the cache tags of a CSMS event before it is forwarded, each at most once
 * per EVENT_BUMP_INTERVAL_MS: an event inside the interval schedules one bump
 * at its end, so the last event of a burst is always covered.
 */
export function noteCsmsEvent(eventType: unknown, now: number = Date.now()): void {
  if (typeof eventType !== 'string') return;
  const immediate = IMMEDIATE_EVENT_TAGS.get(eventType);
  if (immediate != null) incrementTag(immediate);
  for (const tag of EVENT_CACHE_TAGS.get(eventType) ?? []) noteTag(tag, now);
}

/**
 * Bump the tag of the public charger pages for a status event of a station a
 * guest watches. The portal reads again at once, so no bump may wait; it is
 * called for watched stations only.
 */
export function noteWatchedStationEvent(): void {
  incrementTag('portal');
}

function noteTag(tag: string, now: number): void {
  const last = eventBumps.get(tag);
  const wait = last == null ? 0 : last.at + EVENT_BUMP_INTERVAL_MS - now;
  if (last == null || wait <= 0) {
    if (last?.trailing != null) clearTimeout(last.trailing);
    bumpEventTag(tag, now);
    return;
  }
  if (last.trailing != null) return;
  last.trailing = setTimeout(() => {
    bumpEventTag(tag, Date.now());
  }, wait);
  last.trailing.unref();
}

/** Resets the bump throttle (tests). */
export function resetEventBumpThrottle(): void {
  for (const { trailing } of eventBumps.values()) if (trailing != null) clearTimeout(trailing);
  eventBumps.clear();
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
  return buildCacheKey(tagVersions, requestCaller(request), scopeHash, request.url);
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
        // A counter goes up and is never deleted: starting at 0 again, a version would be used
        // twice, and the answers cached under it before the flush would be served again.
        await Promise.all(ALL_CACHE_TAGS.map((tag) => redis.incr(`rc:ver:${tag}`)));
        request.log.info({ tags: ALL_CACHE_TAGS.length }, 'response cache flushed');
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
