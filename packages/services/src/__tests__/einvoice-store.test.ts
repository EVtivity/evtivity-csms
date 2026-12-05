// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

const invoices = vi.hoisted(() => ({ getInvoice: vi.fn() }));
vi.mock('../invoice.service.js', () => invoices);

import {
  decidedEInvoiceFormat,
  einvoiceFileName,
  invoiceFileStem,
  generateIssuedEInvoice,
  invoiceEmailAttachments,
} from '../einvoice-store.js';
import type { EInvoiceFile } from '../einvoice-store.js';

const log = () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() });

describe('einvoice store', () => {
  it('names the file after the invoice number and the format, safe for a header', () => {
    expect(einvoiceFileName('INV-202606-0001', 'zugferd')).toBe('INV-202606-0001-zugferd.pdf');
    expect(einvoiceFileName('RE/2026"1', 'xrechnung_ubl')).toBe('RE_2026_1-xrechnung-ubl.xml');
    expect(einvoiceFileName('X', 'xrechnung_cii')).toBe('X-xrechnung-cii.xml');
  });

  // Security review OO-I1: one cleaner for every invoice download name.
  it('cleans an invoice number for every download file name', () => {
    expect(invoiceFileStem('INV-2026/06.0001_a')).toBe('INV-2026_06.0001_a');
    expect(invoiceFileStem('A"; filename=evil.exe\r\n')).toBe('A___filename_evil.exe__');
  });

  it('reads the decided format from the snapshot', () => {
    expect(decidedEInvoiceFormat(null)).toBeNull();
    expect(decidedEInvoiceFormat({ einvoice: null })).toBeNull();
    expect(
      decidedEInvoiceFormat({
        einvoice: { format: 'zugferd', reason: 'choice', buyerReference: null, buyerEmail: null },
      }),
    ).toBe('zugferd');
    // A default that did not apply to the invoice gives no file.
    expect(
      decidedEInvoiceFormat({
        einvoice: {
          format: 'zugferd',
          reason: 'not_applicable',
          notApplicable: 'buyer_country',
          buyerReference: null,
          buyerEmail: null,
        },
      }),
    ).toBeNull();
  });

  it('never throws when the generation after an issue fails, and logs at error', async () => {
    invoices.getInvoice.mockRejectedValueOnce(new Error('database down'));
    const l = log();
    await expect(generateIssuedEInvoice('inv_1', l as never)).resolves.toBe('failed');
    expect(l.error).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: 'inv_1' }),
      'E-invoice not generated; the invoice stays issued and the e-invoice shows as missing',
    );
  });

  it('does nothing for an invoice without a decided e-invoice', async () => {
    invoices.getInvoice.mockResolvedValueOnce({ invoice: { id: 'inv_1' }, snapshot: null });
    await expect(generateIssuedEInvoice('inv_1', log() as never)).resolves.toBe('none');
  });
});

describe('invoiceEmailAttachments (OD-15)', () => {
  const plain = {
    filename: 'INV-1.pdf',
    content: Buffer.from('%PDF plain'),
    contentType: 'application/pdf',
  };
  const zugferd: EInvoiceFile = {
    format: 'zugferd',
    fileName: 'INV-1-zugferd.pdf',
    contentType: 'application/pdf',
    bytes: Buffer.from('%PDF zugferd'),
  };
  const xml: EInvoiceFile = {
    format: 'xrechnung_ubl',
    fileName: 'INV-1-xrechnung-ubl.xml',
    contentType: 'application/xml',
    bytes: Buffer.from('<Invoice/>'),
  };
  const detail = (format: string | null) =>
    ({
      invoice: { id: 'inv_1' },
      snapshot:
        format == null
          ? { einvoice: null }
          : { einvoice: { format, reason: 'choice', buyerReference: null, buyerEmail: null } },
    }) as never;
  const files = (made: EInvoiceFile | Error | null) => ({
    make: vi.fn(() => (made instanceof Error ? Promise.reject(made) : Promise.resolve(made))),
  });
  const attachment = (f: EInvoiceFile) => ({
    filename: f.fileName,
    content: f.bytes,
    contentType: f.contentType,
  });

  it('sends the ZUGFeRD PDF alone in place of the plain PDF', async () => {
    const deps = files(zugferd);
    const result = await invoiceEmailAttachments(detail('zugferd'), plain, log(), deps);
    expect(result).toEqual([attachment(zugferd)]);
    expect(deps.make).toHaveBeenCalledWith(expect.anything(), 'zugferd');
  });

  it('sends the plain PDF and the XRechnung XML for a fleet that chose XRechnung', async () => {
    const result = await invoiceEmailAttachments(detail('xrechnung_ubl'), plain, log(), files(xml));
    expect(result).toEqual([plain, attachment(xml)]);
  });

  it('never attaches a format made on request: only the decided one (review L2)', async () => {
    const deps = files(xml);
    const result = await invoiceEmailAttachments(detail('xrechnung_cii'), plain, log(), deps);
    expect(result).toEqual([plain, attachment(xml)]);
    expect(deps.make).toHaveBeenCalledTimes(1);
    expect(deps.make).toHaveBeenCalledWith(expect.anything(), 'xrechnung_cii');
  });

  it('sends the plain PDF alone without an e-invoice', async () => {
    const deps = files(null);
    expect(await invoiceEmailAttachments(detail(null), plain, log() as never, deps)).toEqual([
      plain,
    ]);
    expect(deps.make).not.toHaveBeenCalled();
  });

  it('falls back to the plain PDF and logs at error when the ZUGFeRD file cannot be made', async () => {
    const l = log();
    const result = await invoiceEmailAttachments(
      detail('zugferd'),
      plain,
      l,
      files(new Error('fonts missing')),
    );
    expect(result).toEqual([plain]);
    expect(l.error).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: 'inv_1', format: 'zugferd' }),
      'E-invoice not attached; the invoice email goes out with the plain PDF',
    );
  });
});
