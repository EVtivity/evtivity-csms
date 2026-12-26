// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The figures of a period from its revenue totals. The SQL sums against real rows are
// covered by integration 216-finance-permissions.
const { select, execute, queryRevenueTotal } = vi.hoisted(() => ({
  select: vi.fn(),
  execute: vi.fn().mockResolvedValue([{ cents: '2016', n: '1' }]),
  queryRevenueTotal: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  db: { select, execute },
  paymentRecords: {},
  operatorStationIdSql: vi.fn(() => ({})),
}));

vi.mock('../session-revenue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../session-revenue.js')>();
  return { ...actual, queryRevenueTotal };
});

import { EMPTY_REVENUE } from '../session-revenue.js';
import {
  financeSessionRevenue,
  sessionRevenueFigures,
} from '../finance-session-revenue.service.js';

const REVENUE = {
  ...EMPTY_REVENUE,
  grossCents: 30_000,
  netCents: 25_000,
  taxCents: 5_000,
  sessionCount: 9,
  sessionGrossCents: 27_000,
  itemCount: 10,
  costMissingCount: 1,
  costMissingGrossCents: 1_200,
  costMissingNetCents: 1_000,
  sessionElectricityCostCents: 6_000,
};

beforeEach(() => {
  select.mockReset();
  queryRevenueTotal.mockReset();
});

describe('sessionRevenueFigures', () => {
  it('builds the totals of the period', () => {
    const figures = sessionRevenueFigures({
      revenue: REVENUE,
      open: { owed: { cents: 2_016, count: 1 }, waiting: { cents: 700, count: 2 } },
      currency: 'EUR',
    });
    expect(figures).toEqual({
      currency: 'EUR',
      revenueCents: 30_000,
      revenuePerSessionCents: 3_000,
      transactions: 10,
      netRevenueCents: 25_000,
      taxCents: 5_000,
      electricityCostCents: 6_000,
      // Net revenue less the revenue without a cost, less the cost of the same items.
      profitCents: 18_000,
      costMissingSessionCount: 1,
      costMissingRevenueCents: 1_200,
      uncollectedCents: 0,
      uncollectedSessionCount: 0,
      owedCents: 2_016,
      owedSessionCount: 1,
      waitingCents: 700,
      waitingSessionCount: 2,
    });
  });

  it('answers 0 per session without billed sessions', () => {
    const figures = sessionRevenueFigures({
      revenue: EMPTY_REVENUE,
      open: { owed: { cents: 0, count: 0 }, waiting: { cents: 0, count: 0 } },
      currency: 'USD',
    });
    expect(figures.revenuePerSessionCents).toBe(0);
    expect(figures.profitCents).toBe(0);
  });
});

describe('financeSessionRevenue', () => {
  it('reads the revenue items of the period only, and their cost from the same items', async () => {
    queryRevenueTotal.mockResolvedValue({
      ...REVENUE,
      // The cost of unpaid account sessions is not the cost of a revenue item.
      billedOnAccountElectricityCostCents: 4_000,
    });
    const since = new Date('2026-11-01T00:00:00.000Z');
    const until = new Date('2026-12-01T00:00:00.000Z');
    const figures = await financeSessionRevenue({ since, until, currency: 'EUR' });
    expect(queryRevenueTotal).toHaveBeenCalledTimes(1);
    const input = queryRevenueTotal.mock.calls[0]?.[0] as {
      companyCurrency: string;
      occurredSince: Date;
      where: unknown[];
    };
    expect(input.companyCurrency).toBe('EUR');
    expect(input.occurredSince).toBe(since);
    // The end of the period bounds the items: one condition beside the indexed start.
    expect(input.where).toHaveLength(1);
    // No separate cost query by session start (PP-1): the cost moves with the revenue.
    expect(select).not.toHaveBeenCalled();
    expect(figures.electricityCostCents).toBe(6_000);
    expect(figures.profitCents).toBe(18_000);
  });

  it('counts no electricity cost without revenue items', async () => {
    queryRevenueTotal.mockResolvedValue(EMPTY_REVENUE);
    const figures = await financeSessionRevenue({
      since: new Date('2026-11-01T00:00:00.000Z'),
      until: new Date('2026-11-02T00:00:00.000Z'),
      currency: 'EUR',
    });
    expect(figures.electricityCostCents).toBe(0);
  });
});

describe('itemProfitCents', () => {
  it('subtracts the cost of the session items, not of unpaid account sessions', async () => {
    const { itemProfitCents } = await import('../session-revenue.js');
    expect(
      itemProfitCents({
        ...REVENUE,
        sessionElectricityCostCents: 6_000,
        billedOnAccountElectricityCostCents: 4_000,
      }),
    ).toBe(25_000 - 1_000 - 6_000);
  });
});
