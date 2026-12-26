// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { loggablePath, serializeRequestForLog } from '@evtivity/lib/request-log';
import { scanRoutes } from './helpers/route-scan.js';

/** Token-like parameter names that identify a row and open nothing by themselves. */
const IDENTIFIERS = new Set(['tokenId', 'keyId', 'key', 'regionCode', 'invitationId']);
const TOKEN_LIKE = /token|secret|password|signature|otp|code|key|invit|nonce|hash/i;

const { routes, portal, unparsed } = scanRoutes();
const paths = [...routes, ...portal].map((r) => `/v1${r.slice(r.indexOf(' ') + 1)}`);
const params = (path: string): string[] =>
  [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1] ?? '');

describe('secrets in the path of a route', () => {
  it('reads every route', () => {
    expect(unparsed).toEqual([]);
    expect(paths.length).toBeGreaterThan(500);
  });

  it('logs the route pattern for every token-like parameter that is no identifier', () => {
    const secret = '0123456789abcdef0123';
    const leaking = paths.flatMap((route) =>
      params(route)
        .filter((name) => TOKEN_LIKE.test(name) && !IDENTIFIERS.has(name))
        .filter((name) =>
          loggablePath(`${route.replace(`:${name}`, secret)}?x=1`, route).includes(secret),
        )
        .map((name) => `${route} (${name})`),
    );
    // A new parameter here: name it ...Token or ...Secret when its value opens something,
    // else add it to IDENTIFIERS.
    expect(leaking).toEqual([]);
  });

  it('covers every route of a guest session', () => {
    const guest = paths.filter((p) => p.includes('/guest/') && p.includes(':sessionToken'));
    expect(guest.length).toBeGreaterThanOrEqual(6);
    for (const route of guest) expect(loggablePath('/v1/x/secret', route)).toBe(route);
  });

  it('keeps the path of other routes, and hides a random value when no route matched', () => {
    expect(loggablePath('/v1/tokens/dtk_1?q=1', '/v1/tokens/:tokenId')).toBe('/v1/tokens/dtk_1');
    expect(loggablePath('/v1/portal/guest/status/0123456789abcdef0123/', undefined)).toBe(
      '/v1/portal/guest/status/[REDACTED]/',
    );
    const logged = serializeRequestForLog({
      method: 'GET',
      url: '/v1/portal/guest/status/0123456789abcdef0123',
      hostname: 'h',
      ip: '192.0.2.1',
      routeOptions: { url: '/v1/portal/guest/status/:sessionToken' },
    });
    expect(JSON.stringify(logged)).not.toContain('0123456789abcdef0123');
  });
});
