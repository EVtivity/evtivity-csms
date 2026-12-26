// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';

const SITE = 'sit_000000000001';
const STATION = 'sta_000000000001';

const { getUserSiteIds, getSiteWebPayments, startSiteBatch, authorizeCalls } = vi.hoisted(() => ({
  getUserSiteIds: vi.fn(),
  getSiteWebPayments: vi.fn(),
  startSiteBatch: vi.fn(),
  authorizeCalls: [] as string[],
}));

vi.mock('@evtivity/database', () => ({ db: {}, chargingStations: {} }));
vi.mock('../lib/site-access.js', () => ({ getUserSiteIds }));
vi.mock('../services/site-web-payment.service.js', () => ({
  SITE_WEB_PAYMENT_STATUSES: ['on', 'off', 'not_supported', 'unknown'],
  getSiteWebPayments,
  startSiteBatch,
}));
vi.mock('../services/web-payment-change.service.js', () => ({
  WEB_PAYMENT_CHANGE_REASONS: ['already_on', 'offline'],
}));
vi.mock('../middleware/rbac.js', () => ({
  authorize: (permission: string) => {
    authorizeCalls.push(permission);
    return async (request: { jwtVerify: () => Promise<void> }) => {
      await request.jwtVerify();
    };
  },
}));

import { registerAuth } from '../plugins/auth.js';
import { siteWebPaymentRoutes } from '../routes/site-web-payments.js';

describe('site web payment routes', () => {
  let app: FastifyInstance;
  let token: string;

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    await app.register(rateLimit, { global: true, max: 1000, timeWindow: '1 minute' });
    await app.register(siteWebPaymentRoutes);
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_1', roleId: 'role_1' });
  });
  afterAll(() => app.close());
  beforeEach(() => {
    vi.clearAllMocks();
    getUserSiteIds.mockResolvedValue(null);
    startSiteBatch.mockResolvedValue({ batchId: 'b1', queued: 1, skipped: [] });
    getSiteWebPayments.mockResolvedValue({
      data: [],
      total: 0,
      enableStationIds: [],
      disableStationIds: [],
      latestBatch: null,
      defaults: { validitySeconds: 60, totpLength: 8, qrCodeQuality: null },
      portalUrlLoopback: false,
    });
  });

  const list = (query = '') =>
    app.inject({
      url: `/sites/${SITE}/web-payments${query}`,
      headers: { authorization: `Bearer ${token}` },
    });
  const batch = (payload: Record<string, unknown>, as = token) =>
    app.inject({
      method: 'POST',
      url: `/sites/${SITE}/web-payments/batch`,
      headers: { authorization: `Bearer ${as}` },
      payload,
    });

  it('needs stations:read to see and stations:write to change', () => {
    expect(authorizeCalls).toEqual(['stations:read', 'stations:write']);
  });

  it('lists a page of the site', async () => {
    const res = await list('?page=2&limit=25');
    expect(res.statusCode).toBe(200);
    expect(getSiteWebPayments).toHaveBeenCalledWith(SITE, { page: 2, limit: 25 });
  });

  it('passes the search, the filters and the sort on, and refuses unknown values', async () => {
    const res = await list(
      '?search=har&status=not_supported&isOnline=false&sort=stationId&order=desc',
    );
    expect(res.statusCode).toBe(200);
    expect(getSiteWebPayments).toHaveBeenCalledWith(SITE, {
      page: 1,
      limit: 10,
      search: 'har',
      status: 'not_supported',
      isOnline: 'false',
      sort: 'stationId',
      order: 'desc',
    });
    for (const query of ['status=broken', 'isOnline=maybe', 'sort=status', 'order=up']) {
      expect((await list(`?${query}`)).statusCode, query).toBe(400);
    }
    expect(getSiteWebPayments).toHaveBeenCalledTimes(1);
  });

  it('starts a batch as the signed-in operator and answers 202', async () => {
    const res = await batch({ action: 'enable', stationIds: [STATION] });
    expect(res.statusCode).toBe(202);
    expect(startSiteBatch).toHaveBeenCalledWith(
      SITE,
      'enable',
      [STATION],
      expect.objectContaining({ actor: 'operator', actorUserId: 'usr_1' }),
    );
  });

  it('refuses a site outside the caller scope on both routes', async () => {
    getUserSiteIds.mockResolvedValue(['sit_000000000002']);
    for (const res of [await list(), await batch({ action: 'enable', stationIds: [STATION] })]) {
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('SITE_NOT_FOUND');
    }
    expect(getSiteWebPayments).not.toHaveBeenCalled();
    expect(startSiteBatch).not.toHaveBeenCalled();
  });

  it('refuses an empty list, too many stations and an unknown action', async () => {
    const many = Array.from({ length: 501 }, () => STATION);
    for (const payload of [
      { action: 'enable', stationIds: [] },
      { action: 'enable', stationIds: many },
      { action: 'rotate', stationIds: [STATION] },
    ]) {
      expect((await batch(payload)).statusCode).toBe(400);
    }
    expect(startSiteBatch).not.toHaveBeenCalled();
  });

  it('allows 30 batches a minute per user', async () => {
    const other = app.jwt.sign({ userId: 'usr_2', roleId: 'role_1' });
    const body = { action: 'enable', stationIds: [STATION] };
    for (let i = 0; i < 30; i++) expect((await batch(body, other)).statusCode).toBe(202);
    expect((await batch(body, other)).statusCode).toBe(429);
    expect((await batch(body)).statusCode).toBe(202);
  });
});
