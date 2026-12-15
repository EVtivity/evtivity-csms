// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

// The figures of a period from its revenue totals. The SQL sums against real rows are
// covered by integration 216-finance-permissions.
const { select, queryRevenueTotal } = vi.hoisted(() => ({
  select: vi.fn(),
  queryRevenueTotal: vi.fn(),
}));

vi.mock('@evtivity/database', () => ({
  db: { select },
  chargingSessions: { electricityCostCents: {}, currency: {}, stationId: {}, startedAt: {} },
  inOperatorStation: vi.fn(() => ({})),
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
};

beforeEach(() => {
  select.mockReset();
  queryRevenueTotal.mockReset();
});

describe('sessionRevenueFigures', () => {
  it('builds the totals of the period', () => {
    const figures = sessionRevenueFigures({
      revenue: REVENUE,
      electricityCostCents: 6_000,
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
      // Net revenue less the revenue without a cost, less the electricity cost.
      profitCents: 18_000,
      costMissingSessionCount: 1,
      costMissingRevenueCents: 1_200,
    });
  });

  it('answers 0 per session without billed sessions', () => {
    const figures = sessionRevenueFigures({
      revenue: EMPTY_REVENUE,
      electricityCostCents: 0,
      currency: 'USD',
    });
    expect(figures.revenuePerSessionCents).toBe(0);
    expect(figures.profitCents).toBe(0);
  });
});

describe('financeSessionRevenue', () => {
  it('reads the revenue items of the period only and the cost of its sessions', async () => {
    queryRevenueTotal.mockResolvedValue(REVENUE);
    const where = vi.fn().mockResolvedValue([{ electricityCostCents: 6_000 }]);
    select.mockReturnValue({ from: () => ({ where }) });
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
    expect(where).toHaveBeenCalledTimes(1);
    expect(figures.electricityCostCents).toBe(6_000);
    expect(figures.profitCents).toBe(18_000);
  });

  it('counts no electricity cost when no session started in the period', async () => {
    queryRevenueTotal.mockResolvedValue(EMPTY_REVENUE);
    select.mockReturnValue({ from: () => ({ where: vi.fn().mockResolvedValue([]) }) });
    const figures = await financeSessionRevenue({
      since: new Date('2026-11-01T00:00:00.000Z'),
      until: new Date('2026-11-02T00:00:00.000Z'),
      currency: 'EUR',
    });
    expect(figures.electricityCostCents).toBe(0);
  });
});
