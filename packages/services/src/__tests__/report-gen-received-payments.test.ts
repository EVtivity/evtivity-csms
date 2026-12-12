// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The received payments export: amounts in each payment's currency, nothing left to
// assign on a reversed payment, the payer's name only with drivers:read.

import { describe, expect, it, vi } from 'vitest';
import { csvCells, queueResults } from './helpers/finance-report-db.js';

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  ...(await import('./helpers/finance-report-db.js')).financeReportDb,
}));

import { generateReceivedPaymentsReport } from '../report-generators/received-payments-report.js';

const FULL = { driverData: true, money: true };

const raw = (overrides: Record<string, unknown> = {}) => ({
  received_day: '2026-02-05',
  amount_cents: 3000,
  allocated_cents: '2000',
  refunded_cents: 400,
  currency: 'EUR',
  method: 'bank_transfer',
  reference: 'REF-1',
  driver_name: 'Ada Lovelace',
  fleet_name: null,
  invoice_numbers: 'INV-1, INV-2',
  reversed_day: null,
  reversed_reason: null,
  note: null,
  ...overrides,
});

describe('generateReceivedPaymentsReport', () => {
  it('writes the allocated, unallocated and refunded amounts of each payment', async () => {
    queueResults([
      raw(),
      raw({
        amount_cents: 500,
        allocated_cents: 0,
        refunded_cents: 0,
        currency: 'USD',
        method: 'cash',
        reversed_day: '2026-02-06',
        reversed_reason: 'Recorded twice',
        invoice_numbers: null,
      }),
    ]);
    const { data, fileName } = await generateReceivedPaymentsReport(
      { dateFrom: '2026-02-01', dateTo: '2026-02-28' },
      'csv',
      'en',
      null,
      FULL,
    );
    expect(fileName).toBe('received-payments-2026-02-01-to-2026-02-28.csv');
    const [header, first, second] = csvCells(data);
    expect(header).toEqual([
      'Received On',
      'Amount',
      'Allocated',
      'Unallocated',
      'Refunded',
      'Currency',
      'Method',
      'Reference',
      'Payer',
      'Fleet',
      'Allocated Invoices',
      'Reversed On',
      'Reversal Reason',
      'Note',
    ]);
    expect(first?.slice(0, 9)).toEqual([
      '2026-02-05',
      '30.00',
      '20.00',
      '6.00',
      '4.00',
      'EUR',
      'Bank Transfer',
      'REF-1',
      'Ada Lovelace',
    ]);
    expect(second?.slice(1, 7)).toEqual(['5.00', '0.00', '0.00', '0.00', 'USD', 'Cash']);
    expect(second?.slice(-3)).toEqual(['2026-02-06', 'Recorded twice', '']);
  });

  it('leaves out the payer name without drivers:read', async () => {
    queueResults([raw()]);
    const { data } = await generateReceivedPaymentsReport({}, 'csv', 'en', null, {
      driverData: false,
      money: true,
    });
    const [header, first] = csvCells(data);
    expect(header).not.toContain('Payer');
    expect(first).not.toContain('Ada Lovelace');
  });

  it('refuses a report scoped to sites', async () => {
    await expect(generateReceivedPaymentsReport({}, 'csv', 'en', ['s1'], FULL)).rejects.toThrow(
      'Finance reports cover every site',
    );
  });
});
