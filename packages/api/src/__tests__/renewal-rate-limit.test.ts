// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

vi.mock('../lib/config.js', () => ({
  config: {
    RATE_LIMIT_MAX: 1000,
    RATE_LIMIT_WINDOW: '1 minute',
    AUTH_RATE_LIMIT_MAX: 30,
    AUTH_RATE_LIMIT_WINDOW: '1 minute',
  },
}));

const { registerRateLimit } = await import('../plugins/rate-limit.js');

let app: FastifyInstance;
/** The renewals that reached a route. */
let reached = 0;

beforeEach(async () => {
  reached = 0;
  app = Fastify({ logger: false });
  await app.register(cookie, { secret: 'a-secret-of-the-test' });
  await registerRateLimit(app);
  for (const realm of ['csms', 'portal'] as const) {
    app.post(`/${realm}`, { config: { rateLimit: false, sessionRenewal: realm } }, () => {
      reached++;
      return { ok: true };
    });
  }
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

const token = (n: number) => n.toString(16).padStart(64, '0');
const signed = (n: number) => app.signCookie(token(n));

interface Client {
  ip?: string;
  cookie?: string;
  headers?: Record<string, string>;
  /** The refresh token of the app, in the body. */
  appToken?: string;
  realm?: 'csms' | 'portal';
}
const renew = ({
  ip = '203.0.113.1',
  cookie: value,
  headers = {},
  realm = 'portal',
  appToken,
}: Client) =>
  app.inject({
    method: 'POST',
    url: `/${realm}`,
    remoteAddress: ip,
    headers,
    ...(appToken == null ? {} : { payload: { refreshToken: appToken } }),
    ...(value == null ? {} : { cookies: { [`${realm}_refresh`]: value } }),
  });
/** How many of `n` renewals went through, and the last answer. */
async function pass(n: number, client: (i: number) => Client) {
  let last = await renew(client(0));
  let ok = last.statusCode === 200 ? 1 : 0;
  for (let i = 1; i < n; i++) {
    last = await renew(client(i));
    if (last.statusCode === 200) ok++;
  }
  return { ok, last };
}

describe('limits of the session renewal', () => {
  it('never counts a visitor without a refresh cookie, whatever else came from the address', async () => {
    expect((await pass(200, () => ({}))).ok).toBe(200);
    expect((await renew({ cookie: signed(1) })).statusCode).toBe(200);
  });

  it('allows 30 a minute per cookie, and other people at the address go on', async () => {
    const { ok, last } = await pass(35, () => ({ cookie: signed(1) }));
    expect(ok).toBe(30);
    expect(last.statusCode).toBe(429);
    expect(last.json()).toEqual({ error: 'Too many requests', code: 'RATE_LIMITED' });
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
    expect((await renew({ cookie: signed(2) })).statusCode).toBe(200);
    // From another address it stays the same cookie.
    expect((await renew({ cookie: signed(1), ip: '203.0.113.2' })).statusCode).toBe(429);
    // The same token in the other app is another one.
    expect((await renew({ cookie: signed(1), realm: 'csms' })).statusCode).toBe(200);
  });

  it('stops a client that changes its cookies at 300 a minute per address', async () => {
    expect((await pass(320, (i) => ({ cookie: signed(i) }))).ok).toBe(300);
    expect(reached).toBe(300);
    expect((await renew({ cookie: signed(999), ip: '203.0.113.2' })).statusCode).toBe(200);
  });

  it('counts the refused repeats of one cookie not for its address', async () => {
    await pass(400, () => ({ cookie: signed(1) }));
    expect((await renew({ cookie: signed(2) })).statusCode).toBe(200);
  });

  it('allows 30 a minute per address for cookies that do not verify', async () => {
    expect((await pass(35, (i) => ({ cookie: `${token(i)}.forged` }))).ok).toBe(30);
    expect((await renew({ cookie: signed(1) })).statusCode).toBe(200);
  });

  it('takes no other signed cookie for a refresh cookie', async () => {
    const other = (i: number) => ({ cookie: app.signCookie(`header.payload${String(i)}.end`) });
    expect((await pass(35, other)).ok).toBe(30);
  });

  describe('of the mobile app', () => {
    const headers = { 'x-client': 'mobile' };

    it('allows 30 a minute per address without a refresh token, and other people go on', async () => {
      // A cookie of the page does not count for the app.
      expect((await pass(35, (i) => ({ headers, cookie: signed(i) }))).ok).toBe(30);
      expect((await renew({ headers, appToken: 'made-up' })).statusCode).toBe(429);
      expect((await renew({ headers, appToken: token(1) })).statusCode).toBe(200);
      expect((await renew({ headers, ip: '203.0.113.2' })).statusCode).toBe(200);
    });

    it('allows 30 a minute per refresh token and 300 per address', async () => {
      expect((await pass(35, () => ({ headers, appToken: token(1) }))).ok).toBe(30);
      const { ok, last } = await pass(320, (i) => ({ headers, appToken: token(i + 2) }));
      expect(ok).toBe(270);
      expect(last.statusCode).toBe(429);
      expect((await renew({ cookie: signed(1) })).statusCode).toBe(200);
    });
  });
});
