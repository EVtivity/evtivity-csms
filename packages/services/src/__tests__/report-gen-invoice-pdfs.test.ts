// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The invoice PDF ZIP: one entry per issued invoice with the bytes of the invoice PDF
// path (stored copy or snapshot render, with the worker's storage), unique entry names
// and the 2000 invoice bound.

import { describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { queueResults } from './helpers/finance-report-db.js';

const { getInvoice, invoicePdfBytes } = vi.hoisted(() => ({
  getInvoice: vi.fn(),
  invoicePdfBytes: vi.fn(),
}));

vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/database')>()),
  ...(await import('./helpers/finance-report-db.js')).financeReportDb,
}));
vi.mock('../invoice.service.js', () => ({ getInvoice }));
vi.mock('../invoice-pdf-store.js', () => ({ invoicePdfBytes }));

import {
  MAX_INVOICE_PDF_BYTES,
  MAX_INVOICE_PDFS,
  generateInvoicePdfsReport,
  invoicePdfsVolumeError,
  zipEntryNames,
} from '../report-generators/invoice-pdfs-report.js';

const FULL = { driverData: true, money: true };

describe('zipEntryNames', () => {
  it('names each file after its invoice number and keeps names unique', () => {
    expect(zipEntryNames(['INV/1', 'INV_1', 'CN-1'])).toEqual([
      'INV_1.pdf',
      'INV_1-2.pdf',
      'CN-1.pdf',
    ]);
  });
});

describe('generateInvoicePdfsReport', () => {
  it('zips the PDF of each selected invoice through the invoice PDF path', async () => {
    queueResults([
      { id: 'inv_1', invoiceNumber: 'INV-1' },
      { id: 'inv_2', invoiceNumber: 'CN-1' },
    ]);
    getInvoice.mockImplementation((id: string) => Promise.resolve({ invoice: { id } }));
    invoicePdfBytes.mockImplementation((detail: { invoice: { id: string } }) =>
      Promise.resolve(Buffer.from(`%PDF ${detail.invoice.id}`)),
    );
    const loadStorage = vi.fn(() => Promise.resolve(null));
    const { data, fileName } = await generateInvoicePdfsReport(
      { dateFrom: '2026-01-01', dateTo: '2026-01-31' },
      'zip',
      'en',
      null,
      FULL,
      { loadStorage },
    );
    expect(fileName).toBe('invoice-pdfs-2026-01-01-to-2026-01-31.zip');
    const files = unzipSync(new Uint8Array(data));
    expect(Object.keys(files)).toEqual(['INV-1.pdf', 'CN-1.pdf']);
    expect(Buffer.from(files['INV-1.pdf'] ?? []).toString()).toBe('%PDF inv_1');
    expect(Buffer.from(files['CN-1.pdf'] ?? []).toString()).toBe('%PDF inv_2');
    expect(invoicePdfBytes).toHaveBeenCalledWith({ invoice: { id: 'inv_1' } }, { loadStorage });
  });

  it(`fails rather than zip more than ${String(MAX_INVOICE_PDFS)} invoices`, async () => {
    queueResults(
      Array.from({ length: MAX_INVOICE_PDFS + 1 }, (_, i) => ({
        id: `inv_${String(i)}`,
        invoiceNumber: `INV-${String(i)}`,
      })),
    );
    await expect(generateInvoicePdfsReport({}, 'zip', 'en', null, FULL)).rejects.toThrow(
      'at most 2000 invoices',
    );
    expect(getInvoice).not.toHaveBeenCalled();
  });

  it('fails once the PDF data passes 100 MB, before reading more invoices (review EX-M1)', async () => {
    queueResults(
      ['inv_1', 'inv_2', 'inv_3', 'inv_4'].map((id) => ({ id, invoiceNumber: id.toUpperCase() })),
    );
    getInvoice.mockImplementation((id: string) => Promise.resolve({ invoice: { id } }));
    // One shared 40 MB buffer: three of them pass the bound.
    const pdf = Buffer.alloc(40 * 1024 * 1024, 1);
    invoicePdfBytes.mockResolvedValue(pdf);
    expect(MAX_INVOICE_PDF_BYTES).toBe(100 * 1024 * 1024);
    await expect(generateInvoicePdfsReport({}, 'zip', 'en', null, FULL)).rejects.toThrow(
      'at most 100 MB of PDF data',
    );
    expect(getInvoice).toHaveBeenCalledTimes(3);
  });

  it('builds a ZIP of up to 100 MB of PDF data', async () => {
    queueResults(['inv_1', 'inv_2'].map((id) => ({ id, invoiceNumber: id.toUpperCase() })));
    getInvoice.mockImplementation((id: string) => Promise.resolve({ invoice: { id } }));
    const pdf = Buffer.alloc(40 * 1024 * 1024, 1);
    invoicePdfBytes.mockResolvedValue(pdf);
    const { data } = await generateInvoicePdfsReport({}, 'zip', 'en', null, FULL);
    expect(data.length).toBeGreaterThan(80 * 1024 * 1024);
    expect(data.length).toBeLessThan(80 * 1024 * 1024 + 4096);
    const files = unzipSync(new Uint8Array(data));
    expect(Object.keys(files)).toEqual(['INV_1.pdf', 'INV_2.pdf']);
    expect(files['INV_2.pdf']?.length).toBe(pdf.length);
  });

  it('refuses a report scoped to sites', async () => {
    await expect(generateInvoicePdfsReport({}, 'zip', 'en', ['s1'], FULL)).rejects.toThrow(
      'Finance reports cover every site',
    );
  });
});

describe('invoicePdfsVolumeError', () => {
  it('accepts 2000 invoices and refuses 2001 with the count found', async () => {
    queueResults([{ n: MAX_INVOICE_PDFS }]);
    await expect(invoicePdfsVolumeError({})).resolves.toBeNull();
    queueResults([{ n: MAX_INVOICE_PDFS + 1 }]);
    await expect(invoicePdfsVolumeError({})).resolves.toBe(
      'The invoice PDF report holds at most 2000 invoices and the filters select 2001; choose a shorter period or more filters',
    );
  });
});
