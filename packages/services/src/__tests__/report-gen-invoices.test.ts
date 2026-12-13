// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The invoice list and outstanding invoice exports: the columns, each row in its own
// currency, driver identity only with drivers:read, and all-site scope only.

import { describe, expect, it, vi } from 'vitest';
import ExcelJS from 'exceljs';
import { csvCells, queueResults } from './helpers/finance-report-db.js';

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  ...(await import('./helpers/finance-report-db.js')).financeReportDb,
}));

import {
  generateInvoicesReport,
  generateOutstandingInvoicesReport,
  type InvoiceReportRow,
} from '../report-generators/invoices-report.js';

/** The named worksheet of a loaded workbook; exceljs answers undefined for a missing one. */
function worksheet(book: ExcelJS.Workbook, name: string): ExcelJS.Worksheet {
  const sheet = book.getWorksheet(name);
  if (sheet == null) throw new Error(`worksheet ${name} missing`);
  return sheet;
}

const FULL = { driverData: true, money: true };

function row(overrides: Partial<InvoiceReportRow> = {}): InvoiceReportRow {
  return {
    invoiceNumber: 'INV-1',
    kind: 'invoice',
    status: 'issued',
    paymentState: 'partially_paid',
    issuedDay: '2026-03-01',
    dueDay: '2026-03-31',
    recipientType: 'fleet',
    recipientName: 'Acme GmbH',
    driverName: 'Ada Lovelace',
    fleetName: 'Acme Fleet',
    periodStart: '2026-02-01',
    periodEnd: '2026-02-28',
    netCents: 10000,
    taxCents: 1900,
    grossCents: 11900,
    paidCents: 5000,
    outstandingCents: 6900,
    currency: 'EUR',
    paymentMethod: 'bank_transfer',
    creditsInvoiceNumber: null,
    daysPastDue: null,
    ...overrides,
  };
}

describe('generateInvoicesReport', () => {
  it('writes one row per invoice with its amounts in its own currency and localized values', async () => {
    queueResults([
      row(),
      row({
        invoiceNumber: 'CN-1',
        kind: 'credit_note',
        status: 'issued',
        paymentState: null,
        netCents: -2000,
        taxCents: -380,
        grossCents: -2380,
        paidCents: 0,
        outstandingCents: 0,
        currency: 'USD',
        paymentMethod: null,
        creditsInvoiceNumber: 'INV-0',
      }),
    ]);
    const { data, fileName } = await generateInvoicesReport(
      { dateFrom: '2026-03-01', dateTo: '2026-03-31' },
      'csv',
      'en',
      null,
      FULL,
    );
    expect(fileName).toBe('invoices-2026-03-01-to-2026-03-31.csv');
    const [header, first, second] = csvCells(data);
    expect(header).toEqual([
      'Number',
      'Kind',
      'Status',
      'Payment State',
      'Issued',
      'Due',
      'Recipient Type',
      'Recipient',
      'Driver',
      'Fleet',
      'Billing Period Start',
      'Billing Period End',
      'Net',
      'Tax',
      'Gross',
      'Paid',
      'Outstanding',
      'Currency',
      'Payment Method',
      'Credits Invoice',
    ]);
    expect(first).toEqual([
      'INV-1',
      'Invoice',
      'Issued',
      'Partially Paid',
      '2026-03-01',
      '2026-03-31',
      'Fleet',
      'Acme GmbH',
      'Ada Lovelace',
      'Acme Fleet',
      '2026-02-01',
      '2026-02-28',
      '100.00',
      '19.00',
      '119.00',
      '50.00',
      '69.00',
      'EUR',
      'Bank Transfer',
      '',
    ]);
    expect(second?.slice(0, 4)).toEqual(['CN-1', 'Credit Note', 'Issued', '']);
    expect(second?.slice(12, 20)).toEqual([
      '-20.00',
      '-3.80',
      '-23.80',
      '0.00',
      '0.00',
      'USD',
      '',
      'INV-0',
    ]);
  });

  it('leaves out the recipient and driver names without drivers:read', async () => {
    queueResults([row()]);
    const { data } = await generateInvoicesReport({}, 'csv', 'en', null, {
      driverData: false,
      money: true,
    });
    const [header, first] = csvCells(data);
    expect(header).not.toContain('Recipient');
    expect(header).not.toContain('Driver');
    expect(header).toContain('Fleet');
    expect(first).not.toContain('Ada Lovelace');
    expect(first).not.toContain('Acme GmbH');
  });

  it('writes an XLSX sheet in the report language', async () => {
    queueResults([row()]);
    const { data, fileName } = await generateInvoicesReport({}, 'xlsx', 'de', null, FULL);
    expect(fileName).toMatch(/^invoices-\d+\.xlsx$/);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(new Uint8Array(data).buffer);
    const sheet = worksheet(book, 'Rechnungen');
    expect(sheet.getRow(1).getCell(1).value).toBe('Nummer');
    expect(sheet.getRow(2).getCell(13).value).toBe(100);
  });

  it('refuses a report scoped to sites', async () => {
    await expect(generateInvoicesReport({}, 'csv', 'en', ['site-1'], FULL)).rejects.toThrow(
      'Finance reports cover every site',
    );
  });
});

describe('generateOutstandingInvoicesReport', () => {
  it('lists what each invoice still owes with its days past due', async () => {
    queueResults([row({ paymentState: 'overdue', daysPastDue: 12 })]);
    const { data, fileName } = await generateOutstandingInvoicesReport({}, 'csv', 'en', null, FULL);
    expect(fileName).toMatch(/^outstanding-invoices-/);
    const [header, first] = csvCells(data);
    expect(header).toEqual([
      'Number',
      'Issued',
      'Due',
      'Days Past Due',
      'Payment State',
      'Recipient Type',
      'Recipient',
      'Driver',
      'Fleet',
      'Billing Period Start',
      'Billing Period End',
      'Gross',
      'Paid',
      'Outstanding',
      'Currency',
      'Payment Method',
    ]);
    expect(first?.slice(0, 5)).toEqual(['INV-1', '2026-03-01', '2026-03-31', '12', 'Overdue']);
    expect(first?.slice(11, 15)).toEqual(['119.00', '50.00', '69.00', 'EUR']);
  });

  it('leaves out the recipient and driver names without drivers:read', async () => {
    queueResults([row({ daysPastDue: 3 })]);
    const { data } = await generateOutstandingInvoicesReport({}, 'csv', 'en', null, {
      driverData: false,
      money: true,
    });
    const [header, first] = csvCells(data);
    expect(header).not.toContain('Recipient');
    expect(header).not.toContain('Driver');
    expect(header).toContain('Fleet');
    expect(first).not.toContain('Ada Lovelace');
    expect(first).not.toContain('Acme GmbH');
  });
});
