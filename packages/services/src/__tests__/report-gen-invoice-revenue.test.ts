// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The invoice revenue export: the Dashboard revenue rule per month or billing period, the
// default 12 months, the 60 month bound and the total row in the company currency.

import { describe, expect, it, vi } from 'vitest';
import { csvCells } from './helpers/finance-report-db.js';

const { financeRevenue } = vi.hoisted(() => ({ financeRevenue: vi.fn() }));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  ...(await import('./helpers/finance-report-db.js')).financeReportDb,
}));
vi.mock('../finance-summary.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../finance-summary.service.js')>()),
  financeRevenue,
}));

import {
  generateInvoiceRevenueReport,
  revenueDays,
  revenueFiltersError,
} from '../report-generators/invoice-revenue-report.js';

describe('revenueDays', () => {
  it('defaults to the 12 months up to the month of today', () => {
    expect(revenueDays(undefined, undefined, '2026-04-15')).toEqual({
      fromDate: '2025-05-01',
      toDate: '2026-04-15',
    });
  });

  it('allows 60 months and refuses 61 or a range that runs backwards', () => {
    expect(revenueDays('2021-05-01', '2026-04-30', '2026-04-30')).not.toBeNull();
    expect(revenueDays('2021-04-30', '2026-04-30', '2026-04-30')).toBeNull();
    expect(revenueDays('2026-05-01', '2026-04-30', '2026-04-30')).toBeNull();
    expect(revenueFiltersError({ dateFrom: '2021-04-30', dateTo: '2026-04-30' })).toBe(
      'The revenue report covers at most 60 months',
    );
    expect(revenueFiltersError({ dateFrom: '2021-04-30' })).toBeNull();
  });
});

describe('generateInvoiceRevenueReport', () => {
  it('writes one row per month with a total row, in the company currency', async () => {
    financeRevenue.mockResolvedValue([
      {
        key: '2026-01',
        periodStart: null,
        periodEnd: null,
        netCents: 10000,
        taxCents: 1900,
        grossCents: 11900,
        creditedCents: 0,
        receivedCents: 11900,
      },
      {
        key: '2026-02',
        periodStart: null,
        periodEnd: null,
        netCents: -2000,
        taxCents: -380,
        grossCents: -2380,
        creditedCents: 2380,
        receivedCents: 2600,
      },
    ]);
    const { data, fileName } = await generateInvoiceRevenueReport(
      { dateFrom: '2026-01-01', dateTo: '2026-02-28' },
      'csv',
      'en',
      null,
    );
    expect(fileName).toBe('invoice-revenue-2026-01-01-to-2026-02-28.csv');
    expect(financeRevenue).toHaveBeenCalledWith({
      groupBy: 'month',
      fromDate: '2026-01-01',
      toDate: '2026-02-28',
      since: new Date('2026-01-01T00:00:00Z'),
      until: new Date('2026-03-01T00:00:00Z'),
      timeZone: 'UTC',
      currency: 'EUR',
    });
    expect(csvCells(data)).toEqual([
      ['Month', 'Net (EUR)', 'Tax (EUR)', 'Gross (EUR)', 'Credited (EUR)', 'Received (EUR)'],
      ['2026-01', '100.00', '19.00', '119.00', '0.00', '119.00'],
      ['2026-02', '-20.00', '-3.80', '-23.80', '23.80', '26.00'],
      ['Total', '80.00', '15.20', '95.20', '23.80', '145.00'],
    ]);
  });

  it('names each billing period when grouped by period', async () => {
    financeRevenue.mockResolvedValue([
      {
        key: '2026-01-01..2026-01-31',
        periodStart: '2026-01-01',
        periodEnd: '2026-01-31',
        netCents: 500,
        taxCents: 0,
        grossCents: 500,
        creditedCents: 0,
        receivedCents: 0,
      },
    ]);
    const { data } = await generateInvoiceRevenueReport(
      { groupBy: 'period', dateFrom: '2026-01-01', dateTo: '2026-01-31' },
      'csv',
      'en',
      null,
    );
    const cells = csvCells(data);
    expect(cells[0]?.[0]).toBe('Billing Period');
    expect(cells[1]?.[0]).toBe('2026-01-01 - 2026-01-31');
    expect(financeRevenue).toHaveBeenCalledWith(expect.objectContaining({ groupBy: 'period' }));
  });

  it('refuses a report scoped to sites and a range over 60 months', async () => {
    await expect(generateInvoiceRevenueReport({}, 'csv', 'en', [])).rejects.toThrow(
      'Finance reports cover every site',
    );
    await expect(
      generateInvoiceRevenueReport(
        { dateFrom: '2020-01-01', dateTo: '2026-01-01' },
        'csv',
        'en',
        null,
      ),
    ).rejects.toThrow('at most 60 months');
  });
});
