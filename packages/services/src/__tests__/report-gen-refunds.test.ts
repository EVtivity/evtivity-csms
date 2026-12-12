// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The refunds export: every page of the refund history, oldest first, each refund in
// its own currency with the number of the invoice it belongs to.

import { describe, expect, it, vi } from 'vitest';
import { csvCells, queueResults } from './helpers/finance-report-db.js';

const { listRefunds } = vi.hoisted(() => ({ listRefunds: vi.fn() }));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  ...(await import('./helpers/finance-report-db.js')).financeReportDb,
}));
vi.mock('../finance-summary.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../finance-summary.service.js')>()),
  listRefunds,
}));

import { allRefunds, generateRefundsReport } from '../report-generators/refunds-report.js';
import type { RefundRow } from '../finance-summary.service.js';

const FULL = { driverData: true, money: true };

function refund(overrides: Partial<RefundRow> = {}): RefundRow {
  return {
    id: 'provider:1:re_1',
    source: 'provider',
    refundedAt: new Date('2026-03-15T10:00:00Z'),
    amountCents: 300,
    currency: 'EUR',
    state: 'succeeded',
    provider: 'stripe',
    method: null,
    reference: 're_1',
    paymentRecordId: 1,
    sessionId: 'ses_1',
    reservationId: null,
    receivedPaymentId: null,
    invoiceId: 'inv_1',
    driverId: null,
    ...overrides,
  };
}

describe('allRefunds', () => {
  it('reads every page of the refund history', async () => {
    const page = Array.from({ length: 1000 }, (_, i) => refund({ id: `r${String(i)}` }));
    listRefunds
      .mockResolvedValueOnce({ data: page, total: 1001 })
      .mockResolvedValueOnce({ data: [refund({ id: 'last' })], total: 1001 });
    const rows = await allRefunds({ range: {} });
    expect(rows).toHaveLength(1001);
    expect(listRefunds).toHaveBeenNthCalledWith(2, { range: {}, page: 2, limit: 1000 });
  });
});

describe('generateRefundsReport', () => {
  it('writes each refund oldest first with its invoice number and source', async () => {
    listRefunds.mockResolvedValue({
      data: [
        refund({
          id: 'recorded:rp_1',
          source: 'recorded',
          refundedAt: new Date('2026-03-20T23:30:00Z'),
          amountCents: 250,
          currency: 'USD',
          provider: null,
          method: 'bank_transfer',
          reference: 'RF-1',
          paymentRecordId: null,
          sessionId: null,
          invoiceId: null,
          receivedPaymentId: 'rp_1',
        }),
        refund(),
      ],
      total: 2,
    });
    queueResults([{ id: 'inv_1', number: 'INV-1' }]);
    const { data, fileName } = await generateRefundsReport(
      { dateFrom: '2026-03-01', dateTo: '2026-03-31', refundSource: 'provider' },
      'csv',
      'en',
      null,
      FULL,
    );
    expect(fileName).toBe('refunds-2026-03-01-to-2026-03-31.csv');
    expect(listRefunds).toHaveBeenCalledWith({
      range: { since: new Date('2026-03-01T00:00:00Z'), until: new Date('2026-04-01T00:00:00Z') },
      source: 'provider',
      page: 1,
      limit: 1000,
    });
    expect(csvCells(data)).toEqual([
      [
        'Date',
        'Source',
        'State',
        'Amount',
        'Currency',
        'Provider',
        'Method',
        'Reference',
        'Invoice',
        'Session',
        'Received Payment',
      ],
      [
        '2026-03-15',
        'Payment Provider',
        'Succeeded',
        '3.00',
        'EUR',
        'stripe',
        '',
        're_1',
        'INV-1',
        'ses_1',
        '',
      ],
      [
        '2026-03-20',
        'Recorded',
        'Succeeded',
        '2.50',
        'USD',
        '',
        'Bank Transfer',
        'RF-1',
        '',
        '',
        'rp_1',
      ],
    ]);
  });

  it('refuses a report scoped to sites', async () => {
    await expect(generateRefundsReport({}, 'csv', 'en', ['s1'], FULL)).rejects.toThrow(
      'Finance reports cover every site',
    );
  });
});
