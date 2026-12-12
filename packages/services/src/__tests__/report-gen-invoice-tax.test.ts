// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The invoice tax export: one row per tax rate and a total row in the company currency.

import { describe, expect, it, vi } from 'vitest';
import { csvCells, queueResults } from './helpers/finance-report-db.js';

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  ...(await import('./helpers/finance-report-db.js')).financeReportDb,
}));

import { generateInvoiceTaxReport } from '../report-generators/invoice-tax-report.js';

describe('generateInvoiceTaxReport', () => {
  it('writes each rate in percent with its gross and a total row', async () => {
    queueResults([
      { rate: '0', invoiceCount: 1, netCents: 500, taxCents: 0 },
      { rate: '0.19', invoiceCount: 3, netCents: 8000, taxCents: 1520 },
      { rate: '0.075', invoiceCount: 1, netCents: 1000, taxCents: 75 },
    ]);
    const { data, fileName } = await generateInvoiceTaxReport(
      { dateFrom: '2026-01-01', dateTo: '2026-03-31' },
      'csv',
      'en',
      null,
    );
    expect(fileName).toBe('invoice-tax-2026-01-01-to-2026-03-31.csv');
    expect(csvCells(data)).toEqual([
      ['Tax Rate (%)', 'Invoices', 'Net (EUR)', 'Tax (EUR)', 'Gross (EUR)'],
      ['0.00', '1', '5.00', '0.00', '5.00'],
      ['19.00', '3', '80.00', '15.20', '95.20'],
      ['7.50', '1', '10.00', '0.75', '10.75'],
      ['Total', '', '95.00', '15.95', '110.95'],
    ]);
  });

  it('refuses a report scoped to sites', async () => {
    await expect(generateInvoiceTaxReport({}, 'csv', 'en', ['s1'])).rejects.toThrow(
      'Finance reports cover every site',
    );
  });
});
