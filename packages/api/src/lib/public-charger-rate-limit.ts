// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/**
 * Requests one open charger page sends in a busy minute: the load, three slow polls
 * (every 20 s, `STATION_POLL_FALLBACK_MS` in the portal) and a few refreshes the event
 * stream asks for.
 */
export const CHARGER_PAGE_REQUESTS_PER_MINUTE = 7;

/** One charger seen from one address: a queue of phones in front of it. */
export const CHARGER_LIMIT_PER_MINUTE = 120;

/**
 * Every charger from one address: about 40 open pages behind a garage Wi-Fi or a mobile
 * operator. Counted before the lookup, so invented charger ids use it up.
 */
export const CHARGER_IP_LIMIT_PER_MINUTE = 300;

/** Route config of the public charger pages: the limit per client address. */
export const publicChargerIpRateLimit = {
  max: CHARGER_IP_LIMIT_PER_MINUTE,
  timeWindow: '1 minute',
  keyGenerator: (request: FastifyRequest): string => `charger-ip:${request.ip}`,
};

/** The database id of the charger a request asks for, set once it is found. */
const foundCharger = new WeakMap<FastifyRequest, string>();

/**
 * The limit per client address and charger, in the shared Redis store like every route
 * limit. The caller passes the id of a charger it found, never one from the URL, so
 * invented ids make no keys. Answers 429 `RATE_LIMITED` and returns false over it.
 */
export function publicChargerRateLimit(
  app: FastifyInstance,
): (request: FastifyRequest, reply: FastifyReply, chargerId: string) => Promise<boolean> {
  const count = app.createRateLimit({
    max: CHARGER_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    keyGenerator: (request: FastifyRequest): string =>
      `charger:${request.ip}:${foundCharger.get(request) ?? ''}`,
  });
  return async (request, reply, chargerId) => {
    foundCharger.set(request, chargerId);
    const result = await count(request);
    if (result.isAllowed || !result.isExceeded) return true;
    await reply
      .header('Retry-After', String(result.ttlInSeconds))
      .status(429)
      .send({ error: 'Too many requests', code: 'RATE_LIMITED' });
    return false;
  };
}
