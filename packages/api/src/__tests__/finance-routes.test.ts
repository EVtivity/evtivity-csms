// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The finance routes against a mocked service: permissions, all-site access, the range
// checks and what each route asks the service for. The sums against a real database run
// in integration 218-finance-summary.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';

const state = vi.hoisted(() => ({
  permissions: new Set<string>(),
  allSites: true,
}));

const service = vi.hoisted(() => ({
  financeSummary: vi.fn(),
  financeRevenue: vi.fn(),
  outstandingByAge: vi.fn(),
  paymentsToAssign: vi.fn(),
  listRefunds: vi.fn(),
  listFinancePayments: vi.fn(),
  financeSessionRevenue: vi.fn(),
}));

vi.mock('@evtivity/services/finance-summary.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/finance-summary.service')>()),
  ...service,
}));

vi.mock('@evtivity/services/finance-payments.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/finance-payments.service')>()),
  listFinancePayments: service.listFinancePayments,
}));

vi.mock('@evtivity/services/finance-session-revenue.service', () => ({
  financeSessionRevenue: service.financeSessionRevenue,
}));

vi.mock('@evtivity/database', () => ({
  getCompanyCurrency: vi.fn(() => Promise.resolve('EUR')),
  getSystemTimezone: vi.fn(() => Promise.resolve('UTC')),
}));

vi.mock('../lib/site-access.js', () => ({
  requireAllSiteAccess: vi.fn(
    async (
      _request: unknown,
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
      notFound: unknown,
    ) => {
      if (state.allSites) return true;
      await reply.status(404).send(notFound);
      return false;
    },
  ),
}));

vi.mock('../middleware/rbac.js', () => ({
  requestHasPermission: vi.fn((_request: unknown, perm: string) =>
    Promise.resolve(state.permissions.has(perm)),
  ),
  authorize:
    (...required: string[]) =>
    async (
      request: { jwtVerify: () => Promise<void> },
      reply: { status: (code: number) => { send: (body: unknown) => Promise<void> } },
    ) => {
      await request.jwtVerify();
      if (required.some((p) => !state.permissions.has(p))) {
        await reply.status(403).send({ error: 'Forbidden', code: 'INSUFFICIENT_PERMISSIONS' });
      }
    },
}));

import { registerAuth } from '../plugins/auth.js';
import { financeRoutes } from '../routes/finance.js';
import { MAX_REVENUE_MONTHS } from '@evtivity/services/finance-summary.service';
import { financePaymentListSort } from '../lib/sorts/finance-payment-list-sort.js';

const SUMMARY = {
  currency: 'EUR',
  issuedCount: 2,
  invoiced: { netCents: 100, taxCents: 19, grossCents: 119 },
  creditNotes: { count: 0, grossCents: 0 },
  received: {
    arrivedCents: 60,
    refundedCents: 10,
    totalCents: 50,
    allocatedCents: 50,
    unallocatedCents: 0,
    heldCents: 0,
    otherCurrencyCount: 0,
  },
  outstandingCents: 69,
  overdue: { cents: 0, count: 0 },
  unpaidCount: 1,
  otherCurrencies: [{ currency: 'USD', openCount: 1, overdueCount: 0 }],
  partiallyPaid: { count: 1, cents: 19 },
  refunds: null,
  notInvoiced: null,
};

const SESSION_REVENUE = {
  currency: 'EUR',
  revenueCents: 30_000,
  revenuePerSessionCents: 3_000,
  transactions: 10,
  netRevenueCents: 25_000,
  taxCents: 5_000,
  electricityCostCents: 6_000,
  profitCents: 18_000,
  costMissingSessionCount: 1,
  costMissingRevenueCents: 1_200,
  uncollectedCents: 440,
  uncollectedSessionCount: 2,
  owedCents: 0,
  owedSessionCount: 0,
  waitingCents: 0,
  waitingSessionCount: 0,
};

describe('finance routes', () => {
  let app: FastifyInstance;
  let token = '';

  beforeAll(async () => {
    app = Fastify();
    await registerAuth(app);
    financeRoutes(app);
    await app.ready();
    token = app.jwt.sign({ userId: 'usr_000000000001', roleId: 'rol_000000000001' });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    state.permissions = new Set(['invoices:read', 'payments:read']);
    state.allSites = true;
    service.financeSummary.mockResolvedValue(SUMMARY);
    service.financeRevenue.mockResolvedValue([]);
    service.outstandingByAge.mockResolvedValue({
      currency: 'EUR',
      buckets: [],
      totalCents: 0,
      totalCount: 0,
      customers: [],
    });
    service.paymentsToAssign.mockResolvedValue({
      currency: 'EUR',
      data: [],
      total: 0,
      totalUnassignedCents: 0,
      otherCurrencyCount: 0,
    });
    service.listRefunds.mockResolvedValue({ data: [], total: 0 });
    service.listFinancePayments.mockResolvedValue({ data: [], total: 0 });
    service.financeSessionRevenue.mockResolvedValue(SESSION_REVENUE);
  });

  const get = (url: string) =>
    app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

  describe('permissions', () => {
    it.each([
      ['/finance/summary', 'invoices:read'],
      ['/finance/revenue', 'invoices:read'],
      ['/finance/session-revenue', 'payments:read'],
      ['/finance/outstanding-by-age', 'invoices:read'],
      ['/finance/payments-to-assign', 'payments:read'],
      ['/finance/refunds', 'payments:read'],
      ['/finance/payments', 'payments:read'],
    ])('%s needs %s', async (url, perm) => {
      state.permissions = new Set(['invoices:read', 'payments:read'].filter((p) => p !== perm));
      expect((await get(url)).statusCode).toBe(403);
      state.permissions.add(perm);
      expect((await get(url)).statusCode).toBe(200);
    });

    it.each([
      '/finance/summary',
      '/finance/revenue',
      '/finance/session-revenue',
      '/finance/outstanding-by-age',
      '/finance/payments-to-assign',
      '/finance/refunds',
      '/finance/payments',
    ])('%s refuses a user restricted to some sites with 404 NOT_FOUND', async (url) => {
      state.allSites = false;
      const res = await get(url);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'Not found', code: 'NOT_FOUND' });
      expect(Object.values(service).every((fn) => fn.mock.calls.length === 0)).toBe(true);
    });
  });

  describe('GET /finance/summary', () => {
    it('includes refunds only with payments:read', async () => {
      await get('/finance/summary');
      expect(service.financeSummary.mock.calls[0]?.[0]).toMatchObject({
        includeRefunds: true,
        currency: 'EUR',
      });
      state.permissions = new Set(['invoices:read']);
      await get('/finance/summary');
      expect(service.financeSummary.mock.calls[1]?.[0]).toMatchObject({ includeRefunds: false });
    });

    it('turns the calendar days into instants and echoes them', async () => {
      const res = await get('/finance/summary?from=2026-01-01&to=2026-01-31');
      expect(res.json()).toMatchObject({
        from: '2026-01-01',
        to: '2026-01-31',
        unpaidCount: 1,
        otherCurrencies: [{ currency: 'USD', openCount: 1, overdueCount: 0 }],
        partiallyPaid: { count: 1, cents: 19 },
      });
      expect(service.financeSummary.mock.calls[0]?.[0].range).toEqual({
        since: new Date('2026-01-01T00:00:00Z'),
        until: new Date('2026-02-01T00:00:00Z'),
      });
    });

    it('leaves an open range open', async () => {
      const res = await get('/finance/summary');
      expect(res.json()).toMatchObject({ from: null, to: null });
      expect(service.financeSummary.mock.calls[0]?.[0].range).toEqual({
        since: undefined,
        until: undefined,
      });
    });

    it('refuses an inverted range with 400 VALIDATION_ERROR', async () => {
      const res = await get('/finance/summary?from=2026-02-01&to=2026-01-31');
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(service.financeSummary).not.toHaveBeenCalled();
    });

    // The app error handler adds VALIDATION_ERROR to these schema refusals.
    it.each([
      ['an impossible date', '?from=2026-02-30'],
      ['a non-date', '?to=yesterday'],
    ])('refuses %s with 400', async (_label, query) => {
      expect((await get(`/finance/summary${query}`)).statusCode).toBe(400);
      expect(service.financeSummary).not.toHaveBeenCalled();
    });
  });

  describe('GET /finance/revenue', () => {
    it('defaults to the 12 months up to this month, grouped by month', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-12T10:00:00Z'), toFake: ['Date'] });
      try {
        const res = await get('/finance/revenue');
        expect(res.json()).toMatchObject({
          from: '2026-01-01',
          to: '2026-12-12',
          groupBy: 'month',
        });
        expect(service.financeRevenue.mock.calls[0]?.[0]).toMatchObject({
          groupBy: 'month',
          fromDate: '2026-01-01',
          toDate: '2026-12-12',
          since: new Date('2026-01-01T00:00:00Z'),
          until: new Date('2026-12-13T00:00:00Z'),
          timeZone: 'UTC',
          currency: 'EUR',
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it(`accepts ${String(MAX_REVENUE_MONTHS)} months and refuses one more`, async () => {
      expect((await get('/finance/revenue?from=2022-01-01&to=2026-12-31')).statusCode).toBe(200);
      const res = await get('/finance/revenue?from=2021-12-31&to=2026-12-31');
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('passes the billing period grouping', async () => {
      await get('/finance/revenue?groupBy=period&from=2026-01-01&to=2026-03-31');
      expect(service.financeRevenue.mock.calls[0]?.[0]).toMatchObject({ groupBy: 'period' });
    });

    it('refuses an inverted range', async () => {
      expect((await get('/finance/revenue?from=2026-03-01&to=2026-01-01')).statusCode).toBe(400);
    });
  });

  describe('GET /finance/session-revenue', () => {
    it('turns the period into instants and echoes it', async () => {
      const res = await get('/finance/session-revenue?from=2026-01-01&to=2026-01-31');
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ...SESSION_REVENUE, from: '2026-01-01', to: '2026-01-31' });
      expect(service.financeSessionRevenue).toHaveBeenCalledWith({
        since: new Date('2026-01-01T00:00:00Z'),
        until: new Date('2026-02-01T00:00:00Z'),
        currency: 'EUR',
      });
    });

    it('covers a one-day period whole', async () => {
      await get('/finance/session-revenue?from=2026-03-29&to=2026-03-29');
      expect(service.financeSessionRevenue.mock.calls[0]?.[0]).toMatchObject({
        since: new Date('2026-03-29T00:00:00Z'),
        until: new Date('2026-03-30T00:00:00Z'),
      });
    });

    it('defaults to the last 30 days up to today', async () => {
      vi.useFakeTimers({ now: new Date('2026-12-12T10:00:00Z'), toFake: ['Date'] });
      try {
        const res = await get('/finance/session-revenue');
        expect(res.json()).toMatchObject({ from: '2026-11-13', to: '2026-12-12' });
        expect(service.financeSessionRevenue.mock.calls[0]?.[0]).toMatchObject({
          since: new Date('2026-11-13T00:00:00Z'),
          until: new Date('2026-12-13T00:00:00Z'),
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('refuses an inverted range with 400 VALIDATION_ERROR and asks nothing', async () => {
      const res = await get('/finance/session-revenue?from=2026-02-01&to=2026-01-31');
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(service.financeSessionRevenue).not.toHaveBeenCalled();
    });

    it.each([
      ['an impossible date', '?from=2026-02-30&to=2026-03-01'],
      ['a non-date', '?to=yesterday'],
    ])('refuses %s with 400', async (_label, query) => {
      expect((await get(`/finance/session-revenue${query}`)).statusCode).toBe(400);
      expect(service.financeSessionRevenue).not.toHaveBeenCalled();
    });
  });

  describe('GET /finance/payments-to-assign and /finance/refunds', () => {
    it('pages payments to assign in the company currency', async () => {
      await get('/finance/payments-to-assign?page=2&limit=5');
      expect(service.paymentsToAssign).toHaveBeenCalledWith({ currency: 'EUR', page: 2, limit: 5 });
    });

    it('pages refunds with a source and a range', async () => {
      await get('/finance/refunds?source=recorded&from=2026-01-01&page=3&limit=20');
      expect(service.listRefunds).toHaveBeenCalledWith({
        range: { since: new Date('2026-01-01T00:00:00Z'), until: undefined },
        source: 'recorded',
        page: 3,
        limit: 20,
      });
    });

    it('refuses an unknown refund source', async () => {
      expect((await get('/finance/refunds?source=bank')).statusCode).toBe(400);
    });
  });

  describe('GET /finance/payments', () => {
    it('lists every source newest first by default, operator stations only', async () => {
      await get('/finance/payments');
      expect(service.listFinancePayments).toHaveBeenCalledWith(
        expect.objectContaining({
          source: undefined,
          method: undefined,
          status: undefined,
          from: undefined,
          to: undefined,
          searchPattern: undefined,
          unassigned: false,
          page: 1,
          limit: 10,
        }),
      );
      const input = service.listFinancePayments.mock.calls[0]?.[0] as { orderBy: unknown };
      expect(input.orderBy).toEqual(financePaymentListSort.orderBy({}));
    });

    it('passes every filter, the escaped search and the page', async () => {
      await get(
        '/finance/payments?source=ledger&method=cash&status=not_reversed&currency=EUR&from=2026-01-01T00:00:00.000Z&to=2026-01-31T23:59:59.999Z&search=%2050%25_x%20&unassigned=true&page=2&limit=20',
      );
      expect(service.listFinancePayments).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'ledger',
          method: 'cash',
          status: 'not_reversed',
          currency: 'EUR',
          from: new Date('2026-01-01T00:00:00.000Z'),
          to: new Date('2026-01-31T23:59:59.999Z'),
          searchPattern: '%50\\%\\_x%',
          unassigned: true,
          page: 2,
          limit: 20,
        }),
      );
    });

    it.each(
      financePaymentListSort.keys.flatMap((key) => [
        [key, 'asc'],
        [key, 'desc'],
      ]),
    )('sorts by %s %s', async (key, order) => {
      const res = await get(`/finance/payments?sort=${key}&order=${order}`);
      expect(res.statusCode).toBe(200);
      const input = service.listFinancePayments.mock.calls[0]?.[0] as { orderBy: unknown };
      expect(input.orderBy).toEqual(
        financePaymentListSort.orderBy({ sort: key, order: order as 'asc' | 'desc' }),
      );
    });

    it.each([
      'sort=id',
      'order=up&sort=amountCents',
      'source=refunds',
      'method=mixed',
      'status=paid',
      'currency=eur',
      'unassigned=yes',
      'from=2026-01-01',
    ])('refuses %s with 400', async (q) => {
      const res = await get(`/finance/payments?${q}`);
      expect(res.statusCode).toBe(400);
      expect(service.listFinancePayments).not.toHaveBeenCalled();
    });

    it('refuses a range whose start is after its end', async () => {
      const res = await get(
        '/finance/payments?from=2026-02-01T00:00:00Z&to=2026-01-31T18:00:00-05:00',
      );
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'VALIDATION_ERROR' });
    });

    it('compares the range as instants, not as text', async () => {
      const res = await get(
        '/finance/payments?from=2026-02-01T04:00:00Z&to=2026-01-31T23:30:00-05:00',
      );
      expect(res.statusCode).toBe(200);
    });
  });
});
