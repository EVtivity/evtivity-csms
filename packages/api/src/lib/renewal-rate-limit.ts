// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { readRefreshCookie, type AuthRealm } from './auth-cookies.js';
import { config } from './config.js';
import { isMobileClient } from './driver-session.js';
import { hashToken } from './token-hash.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** The route renews sessions of this realm: `limitSessionRenewals` counts its requests. */
    sessionRenewal?: AuthRealm;
  }
}

/** Renewals with a signed cookie from one IP address: ten times the limit of one cookie. */
const RENEWALS_PER_ADDRESS_FACTOR = 10;

/**
 * A refresh token as the API makes it. The signature of a cookie does not cover its name, so
 * another signed cookie sent under the name of the refresh cookie verifies too.
 */
const REFRESH_TOKEN = /^[0-9a-f]{64}$/;

/**
 * The limits of the session renewal routes. People behind one IP address (an office, a garage
 * Wi-Fi, a mobile operator) do not use up each other's renewals:
 *
 * - without a refresh cookie: only the global limit, since the route answers 401 at once,
 * - a signed refresh cookie: `AUTH_RATE_LIMIT_MAX` per cookie, ten times that per IP address,
 * - a refresh cookie that does not verify: `AUTH_RATE_LIMIT_MAX` per IP address,
 * - the mobile app, whose token is in the body: the same limits per token and per IP address,
 *   and a body without a token of that form counts toward its own limit per IP address.
 *
 * Every renewal gives a new token, so the limit per address is the one that stops a client
 * that changes its tokens. Needs `@fastify/rate-limit` and `@fastify/cookie`.
 */
export function limitSessionRenewals(app: FastifyInstance): void {
  /** What the running count of a request is about. The limiter reads its key from here. */
  const counted = new WeakMap<FastifyRequest, string>();
  const limiter = (max: number) => {
    const count = app.createRateLimit({
      max,
      timeWindow: config.AUTH_RATE_LIMIT_WINDOW,
      keyGenerator: (request: FastifyRequest): string => counted.get(request) ?? '',
    });
    return (request: FastifyRequest, key: string) => {
      counted.set(request, `renewal:${key}`);
      return count(request);
    };
  };
  /** The renewals of the app that still have to be counted, with their IP address. */
  const mobileAddress = new WeakMap<FastifyRequest, string>();
  const everyRequest = app.createRateLimit();
  const one = limiter(config.AUTH_RATE_LIMIT_MAX);
  const address = limiter(config.AUTH_RATE_LIMIT_MAX * RENEWALS_PER_ADDRESS_FACTOR);

  type Counted = Awaited<ReturnType<typeof everyRequest>>;
  /** Answers 429 when the count is over its limit. */
  const refused = async (reply: FastifyReply, result: Counted): Promise<boolean> => {
    if (result.isAllowed || !result.isExceeded) return false;
    await reply
      .header('Retry-After', String(result.ttlInSeconds))
      .status(429)
      .send({ error: 'Too many requests', code: 'RATE_LIMITED' });
    return true;
  };

  app.addHook('onRequest', async (request, reply) => {
    const realm = request.routeOptions.config.sessionRenewal;
    if (realm == null) return;
    const all = await everyRequest(request);
    if (await refused(reply, all)) return;
    // The IP address as the global limit counts it (an IPv6 network as one).
    const ip = all.key;
    if (realm === 'portal' && isMobileClient(request)) {
      mobileAddress.set(request, ip);
      return;
    }
    const cookie = readRefreshCookie(realm, request);
    if (cookie.status === 'absent') return;
    if (cookie.status === 'invalid' || !REFRESH_TOKEN.test(cookie.value)) {
      await refused(reply, await one(request, `invalid:${ip}`));
      return;
    }
    // The cookie first: one page that repeats itself does not use up its address.
    if (await refused(reply, await one(request, `${realm}:${hashToken(cookie.value)}`))) return;
    await refused(reply, await address(request, `signed:${ip}`));
  });

  // The token of the app is known once the body is read.
  app.addHook('preValidation', async (request, reply) => {
    const ip = mobileAddress.get(request);
    if (ip == null) return;
    const token = (request.body as { refreshToken?: unknown } | null | undefined)?.refreshToken;
    if (typeof token !== 'string' || !REFRESH_TOKEN.test(token)) {
      await refused(reply, await one(request, `app-invalid:${ip}`));
      return;
    }
    if (await refused(reply, await one(request, `app:${hashToken(token)}`))) return;
    await refused(reply, await address(request, `app:${ip}`));
  });
}
