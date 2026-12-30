// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockExecute = vi.fn();
vi.mock('@evtivity/database', () => ({
  db: { execute: (q: unknown) => mockExecute(q) },
  standingPaymentSql: (alias: string) => `STANDING(${alias})`,
  operatorStationIdSql: (column: string) => `OPERATOR_STATION(${column})`,
}));

import {
  aggregateRevenueRows,
  sumRevenue,
  queryRevenue,
  queryRevenueTotal,
  EMPTY_REVENUE,
  itemProfitCents,
} from '../session-revenue.js';

describe('aggregateRevenueRows', () => {
  it('splits every amount at its own rate and counts sessions apart from fees', () => {
    const byKey = aggregateRevenueRows([
      { key: 'a', taxRate: '0.19', grossCents: '1190', source: 'session', count: '3' },
      { key: 'a', taxRate: '0.07', grossCents: 480, source: 'session', count: 1 },
      { key: 'a', taxRate: '0.19', grossCents: 595, source: 'fee', count: 2 },
      { key: null, taxRate: '0', grossCents: 100, source: 'session', count: 1 },
    ]);
    expect(byKey.get('a')).toEqual({
      grossCents: 3 * 1190 + 480 + 2 * 595,
      netCents: 3 * 1000 + 449 + 2 * 500,
      taxCents: 3 * 190 + 31 + 2 * 95,
      sessionCount: 4,
      sessionGrossCents: 3 * 1190 + 480,
      itemCount: 6,
      billedOnAccountCents: 0,
      billedOnAccountCount: 0,
      billedOnAccountElectricityCostCents: 0,
      uncollectedCents: 0,
      uncollectedCount: 0,
      uncollectedElectricityCostCents: 0,
      sessionElectricityCostCents: 0,
      costMissingCount: 0,
      costMissingGrossCents: 0,
      costMissingNetCents: 0,
    });
    expect(byKey.get(null)).toEqual({
      grossCents: 100,
      netCents: 100,
      taxCents: 0,
      sessionCount: 1,
      sessionGrossCents: 100,
      itemCount: 1,
      billedOnAccountCents: 0,
      billedOnAccountCount: 0,
      billedOnAccountElectricityCostCents: 0,
      uncollectedCents: 0,
      uncollectedCount: 0,
      uncollectedElectricityCostCents: 0,
      sessionElectricityCostCents: 0,
      costMissingCount: 0,
      costMissingGrossCents: 0,
      costMissingNetCents: 0,
    });
  });

  it('totals the electricity cost of session items, not of fees or unpaid account sessions', () => {
    const byKey = aggregateRevenueRows([
      {
        key: null,
        taxRate: '0',
        grossCents: 500,
        source: 'session',
        electricityCostCents: 120,
        count: 2,
      },
      { key: null, taxRate: '0', grossCents: 300, source: 'fee', count: 1 },
      {
        key: null,
        taxRate: '0',
        grossCents: 900,
        source: 'account',
        electricityCostCents: 400,
        count: 1,
      },
    ]);
    const totals = byKey.get(null);
    expect(totals?.sessionElectricityCostCents).toBe(120);
    expect(totals?.billedOnAccountElectricityCostCents).toBe(400);
  });

  it('keeps unpaid account sessions out of revenue and totals them as billed on account', () => {
    const byKey = aggregateRevenueRows([
      { key: null, taxRate: '0.19', grossCents: 1190, source: 'session', count: 1 },
      {
        key: null,
        taxRate: '0.19',
        grossCents: 2380,
        netCents: 2000,
        taxCents: 380,
        source: 'account',
        count: 2,
      },
    ]);
    expect(byKey.get(null)).toEqual({
      grossCents: 1190,
      netCents: 1000,
      taxCents: 190,
      sessionCount: 1,
      sessionGrossCents: 1190,
      itemCount: 1,
      billedOnAccountCents: 4760,
      billedOnAccountCount: 2,
      billedOnAccountElectricityCostCents: 0,
      uncollectedCents: 0,
      uncollectedCount: 0,
      uncollectedElectricityCostCents: 0,
      sessionElectricityCostCents: 0,
      costMissingCount: 0,
      costMissingGrossCents: 0,
      costMissingNetCents: 0,
    });
  });

  it('keeps sessions nobody can be billed for out of revenue, tax and profit', () => {
    const totals = aggregateRevenueRows([
      {
        key: null,
        taxRate: '0.19',
        grossCents: 1190,
        source: 'session',
        electricityCostCents: 100,
        count: 1,
      },
      {
        key: null,
        taxRate: '0.19',
        grossCents: 238,
        source: 'uncollected',
        electricityCostCents: 40,
        costMissing: true,
        count: 3,
      },
    ]).get(null);
    expect(totals).toMatchObject({
      grossCents: 1190,
      netCents: 1000,
      taxCents: 190,
      sessionCount: 1,
      itemCount: 1,
      sessionElectricityCostCents: 100,
      costMissingCount: 0,
      billedOnAccountCents: 0,
      uncollectedCents: 3 * 238,
      uncollectedCount: 3,
      uncollectedElectricityCostCents: 40,
    });
    expect(itemProfitCents(totals ?? EMPTY_REVENUE)).toBe(1000 - 100);
    expect(sumRevenue([totals ?? EMPTY_REVENUE, totals ?? EMPTY_REVENUE])).toMatchObject({
      uncollectedCents: 6 * 238,
      uncollectedCount: 6,
      uncollectedElectricityCostCents: 80,
    });
  });

  it('returns no keys without rows', () => {
    expect(aggregateRevenueRows([]).size).toBe(0);
  });
});

describe('aggregateRevenueRows with stored splits', () => {
  it('counts the stored net and tax of a session and splits the rest at its rate', () => {
    const byKey = aggregateRevenueRows([
      // A split-billed session: 1130 with a stored 1000 net and 130 tax.
      {
        key: null,
        taxRate: '0.19',
        grossCents: 1130,
        netCents: 1000,
        taxCents: 130,
        source: 'session',
        count: 2,
      },
      // A partly refunded session: no stored split for what is left.
      {
        key: null,
        taxRate: '0.19',
        grossCents: 119,
        netCents: null,
        taxCents: null,
        source: 'session',
        count: 1,
      },
    ]);
    expect(byKey.get(null)).toEqual({
      netCents: 2000 + 100,
      taxCents: 260 + 19,
      grossCents: 2260 + 119,
      sessionCount: 3,
      sessionGrossCents: 2379,
      itemCount: 3,
      billedOnAccountCents: 0,
      billedOnAccountCount: 0,
      billedOnAccountElectricityCostCents: 0,
      uncollectedCents: 0,
      uncollectedCount: 0,
      uncollectedElectricityCostCents: 0,
      sessionElectricityCostCents: 0,
      costMissingCount: 0,
      costMissingGrossCents: 0,
      costMissingNetCents: 0,
    });
  });
});

describe('sessions without an electricity cost', () => {
  it('counts them apart, with their revenue tax included and excluded', () => {
    const byKey = aggregateRevenueRows([
      {
        key: 'a',
        taxRate: '0.19',
        grossCents: '1190',
        source: 'session',
        costMissing: false,
        electricityCostCents: '700',
        count: '2',
      },
      {
        key: 'a',
        taxRate: '0.19',
        grossCents: '595',
        source: 'session',
        costMissing: true,
        count: '2',
      },
      // A stored split is used as is.
      {
        key: 'a',
        taxRate: '0.2',
        grossCents: 120,
        netCents: 100,
        taxCents: 20,
        source: 'session',
        costMissing: true,
        count: 1,
      },
      // Fees and unpaid account sessions are never cost missing.
      { key: 'a', taxRate: '0', grossCents: 300, source: 'fee', costMissing: false, count: 1 },
      { key: 'a', taxRate: '0', grossCents: 900, source: 'account', costMissing: true, count: 1 },
    ]);
    const a = byKey.get('a');
    expect(a).toMatchObject({
      grossCents: 2 * 1190 + 2 * 595 + 120 + 300,
      netCents: 2 * 1000 + 2 * 500 + 100 + 300,
      sessionCount: 5,
      costMissingCount: 3,
      costMissingGrossCents: 2 * 595 + 120,
      costMissingNetCents: 2 * 500 + 100,
    });
    // Profit: net revenue of the sessions with a cost (2000) plus the fee (300), minus the cost.
    expect(itemProfitCents(a ?? EMPTY_REVENUE)).toBe(2000 + 300 - 700);
  });

  it('gives the plain net revenue minus cost when every session has a cost', () => {
    const byKey = aggregateRevenueRows([
      {
        key: null,
        taxRate: '0',
        grossCents: 500,
        source: 'session',
        costMissing: false,
        electricityCostCents: 400,
        count: 2,
      },
    ]);
    const total = byKey.get(null) ?? EMPTY_REVENUE;
    expect(total.costMissingCount).toBe(0);
    expect(total.costMissingGrossCents).toBe(0);
    expect(itemProfitCents(total)).toBe(600);
  });

  it('marks a session with energy and no electricity cost in the query', async () => {
    mockExecute.mockReset();
    mockExecute.mockResolvedValueOnce([
      {
        key: null,
        tax_rate: '0',
        gross_cents: 500,
        source: 'session',
        cost_missing: true,
        count: 1,
      },
    ]);
    const total = await queryRevenueTotal({ companyCurrency: 'EUR' });
    expect(total.costMissingCount).toBe(1);
    expect(total.costMissingGrossCents).toBe(500);
    const text = JSON.stringify(mockExecute.mock.calls[0]?.[0]);
    expect(text).toContain('cs.electricity_cost_cents IS NULL');
    expect(text).toContain('coalesce(cs.energy_delivered_wh, 0) > 0');
    expect(text).toContain('false AS cost_missing');
  });
});

describe('unpaid account sessions and profit', () => {
  it('leaves the electricity cost of unpaid account sessions out of profit until paid', () => {
    const byKey = aggregateRevenueRows([
      {
        key: null,
        taxRate: '0',
        grossCents: 1000,
        source: 'session',
        electricityCostCents: 300,
        count: 1,
      },
      {
        key: null,
        taxRate: '0',
        grossCents: 2000,
        source: 'account',
        electricityCostCents: '500',
        count: 2,
      },
    ]);
    const total = byKey.get(null) ?? EMPTY_REVENUE;
    expect(total.billedOnAccountElectricityCostCents).toBe(500);
    // Only the paid session's electricity (300) counts.
    expect(itemProfitCents(total)).toBe(1000 - 300);
  });

  it('reads the electricity cost of each item and filters by the indexed dates with occurredSince', async () => {
    mockExecute.mockReset();
    mockExecute.mockResolvedValueOnce([]);
    await queryRevenueTotal({
      companyCurrency: 'EUR',
      occurredSince: new Date('2026-10-14T04:00:00.000Z'),
    });
    const text = JSON.stringify(mockExecute.mock.calls[0]?.[0]);
    expect(text).toContain('sum(ri.electricity_cost_cents)');
    expect(text).toContain('AND cs.started_at >= ');
    expect(text).toContain('AND cs.started_at < ');
    expect(text).toContain('inv.paid_at >= ');
    expect(text).toContain('AND pr.created_at >= ');
    expect(text).toContain('2026-10-14T04:00:00.000Z');
  });
});

describe('sumRevenue', () => {
  it('adds every amount and count', () => {
    const a = { ...EMPTY_REVENUE, grossCents: 119, netCents: 100, taxCents: 19, itemCount: 1 };
    const b = {
      grossCents: 50,
      netCents: 50,
      taxCents: 0,
      sessionCount: 1,
      sessionGrossCents: 50,
      itemCount: 1,
      billedOnAccountCents: 300,
      billedOnAccountCount: 1,
      billedOnAccountElectricityCostCents: 0,
      uncollectedCents: 0,
      uncollectedCount: 0,
      uncollectedElectricityCostCents: 0,
      sessionElectricityCostCents: 20,
      costMissingCount: 0,
      costMissingGrossCents: 0,
      costMissingNetCents: 0,
    };
    expect(sumRevenue([a, b])).toEqual({
      grossCents: 169,
      netCents: 150,
      taxCents: 19,
      sessionCount: 1,
      sessionGrossCents: 50,
      itemCount: 2,
      billedOnAccountCents: 300,
      billedOnAccountCount: 1,
      billedOnAccountElectricityCostCents: 0,
      uncollectedCents: 0,
      uncollectedCount: 0,
      uncollectedElectricityCostCents: 0,
      sessionElectricityCostCents: 20,
      costMissingCount: 0,
      costMissingGrossCents: 0,
      costMissingNetCents: 0,
    });
    expect(sumRevenue([])).toEqual(EMPTY_REVENUE);
  });
});

describe('sessions that cost nothing', () => {
  it('leaves free vend out of the transactions and the average, not its electricity cost', () => {
    const total = aggregateRevenueRows([
      {
        key: null,
        taxRate: '0',
        grossCents: 450,
        source: 'session',
        electricityCostCents: 100,
        count: 1,
      },
      {
        key: null,
        taxRate: '0',
        grossCents: 0,
        source: 'not_billed',
        electricityCostCents: 80,
        count: 1,
      },
      { key: null, taxRate: '0', grossCents: 0, source: 'not_billed', costMissing: true, count: 1 },
    ]).get(null);
    expect(total).toMatchObject({
      grossCents: 450,
      sessionCount: 1,
      sessionGrossCents: 450,
      itemCount: 1,
      sessionElectricityCostCents: 180,
      costMissingCount: 1,
    });
    expect(itemProfitCents(total ?? EMPTY_REVENUE)).toBe(450 - 180);
  });

  it('counts a session at a normal station that ended at 0', () => {
    const total = aggregateRevenueRows([
      { key: null, taxRate: '0', grossCents: 450, source: 'session', count: 1 },
      { key: null, taxRate: '0', grossCents: 0, source: 'session', count: 1 },
    ]).get(null);
    expect(total).toMatchObject({ sessionCount: 2, itemCount: 2 });
  });
});

describe('queryRevenue', () => {
  beforeEach(() => mockExecute.mockReset());

  it('maps the grouped rows of the database', async () => {
    mockExecute.mockResolvedValueOnce([
      { key: '2026-01-01', tax_rate: '0.2', gross_cents: '1200', source: 'session', count: '2' },
    ]);
    const byDay = await queryRevenue({ companyCurrency: 'EUR' });
    expect(byDay.get('2026-01-01')).toMatchObject({
      grossCents: 2400,
      netCents: 2000,
      taxCents: 400,
      sessionCount: 2,
    });
  });

  it('counts an account session as revenue only once its invoice is paid', async () => {
    mockExecute.mockResolvedValueOnce([]);
    await queryRevenue({ companyCurrency: 'EUR' });
    const text = JSON.stringify(mockExecute.mock.calls[0]?.[0]);
    expect(text).toContain("cs.billing_mode = 'account' AND (pr.id IS NULL OR NOT ");
    expect(text).toContain("inv.status IS DISTINCT FROM 'paid'");
    expect(text).toContain('LEFT JOIN invoices inv ON inv.id = cs.invoice_id');
    // Dated by the collection date once paid; a zero-cost one is not billed on account.
    expect(text).toContain('THEN coalesce(inv.paid_at, cs.started_at) ELSE cs.started_at END');
    expect(text).toContain('cs.final_cost_cents > 0');
  });

  it('marks a free vend session as not billed, and no other session that cost 0', async () => {
    mockExecute.mockResolvedValueOnce([]);
    await queryRevenue({ companyCurrency: 'EUR' });
    const text = JSON.stringify(mockExecute.mock.calls[0]?.[0]);
    expect(text).toContain('.free_vend IS TRUE AND ');
    expect(text).toContain("THEN 'not_billed'");
  });

  it('leaves sessions and reservation fees of conformance test stations out', async () => {
    mockExecute.mockResolvedValueOnce([]);
    await queryRevenue({ companyCurrency: 'EUR' });
    const text = JSON.stringify(mockExecute.mock.calls[0]?.[0]);
    expect(text).toContain('OPERATOR_STATION(cs.station_id)');
    expect(text).toContain('OPERATOR_STATION(r.station_id)');
  });

  it('gives an empty total without revenue', async () => {
    mockExecute.mockResolvedValueOnce([]);
    await expect(queryRevenueTotal({ companyCurrency: 'EUR' })).resolves.toEqual(EMPTY_REVENUE);
  });
});
