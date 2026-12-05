// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Hoisted {
  attachPdf: boolean;
  logo: { contentType: string; bytes: Buffer } | null;
  accent: string | undefined;
}
const h = vi.hoisted((): Hoisted => ({ attachPdf: false, logo: null, accent: '#0a7f5a' }));

vi.mock('@evtivity/database', () => ({
  getInvoiceAttachPdfToDriverEmail: vi.fn(() => Promise.resolve(h.attachPdf)),
}));
vi.mock('../invoice-pdf-store.js', () => ({
  loadInvoiceAsset: vi.fn(() => Promise.resolve(h.logo)),
  invoicePdfBytes: vi.fn(() => Promise.resolve(Buffer.from('%PDF-1.7'))),
}));
vi.mock('../invoice-snapshot.js', () => ({ ensureInvoiceSnapshot: vi.fn() }));
vi.mock('../einvoice-store.js', () => ({
  decidedEInvoiceFormat: (snapshot: { einvoice?: { format: string } | null } | null) =>
    snapshot?.einvoice?.format ?? null,
  invoiceFileStem: (n: string) => n.replace(/[^A-Za-z0-9._-]/g, '_'),
  // As the store: ZUGFeRD replaces the PDF, an XML file goes beside it.
  invoiceEmailAttachments: vi.fn(
    (d: { snapshot: { einvoice: { format: string } } }, pdf: { filename: string }) =>
      Promise.resolve(
        d.snapshot.einvoice.format === 'zugferd'
          ? [{ filename: 'INV-202612-0001-zugferd.pdf' }]
          : [pdf, { filename: 'INV-202612-0001-xrechnung-cii.xml' }],
      ),
  ),
}));
vi.mock('../invoice-template.service.js', () => ({
  loadTemplateRevision: vi.fn(() =>
    Promise.resolve(h.accent == null ? null : { document: { accentColor: h.accent } }),
  ),
}));

import { invoicePdfBytes, loadInvoiceAsset } from '../invoice-pdf-store.js';
import {
  driverInvoiceEmailExtras,
  invoiceEmailBranding,
  invoiceEmailBrandingOrDefault,
} from '../invoice-email-branding.js';

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as never;

function detail(einvoiceFormat?: string): never {
  return {
    invoice: { id: 'inv_1', invoiceNumber: 'INV-202612-0001' },
    snapshot: {
      branding: { logoSha256: 'a'.repeat(64) },
      templateRevisionId: 'ivr_1',
      einvoice: einvoiceFormat != null ? { format: einvoiceFormat, reason: 'choice' } : null,
    },
  } as never;
}

beforeEach(() => {
  h.attachPdf = false;
  h.logo = { contentType: 'image/png', bytes: Buffer.from('png') };
  h.accent = '#0a7f5a';
});

describe('invoice email branding', () => {
  it('attaches the logo of the snapshot inline and passes the accent of its revision', async () => {
    const branding = await invoiceEmailBranding(detail());
    expect(loadInvoiceAsset).toHaveBeenCalledWith('a'.repeat(64));
    expect(branding).toEqual({
      variables: { invoiceLogo: true, invoiceAccentColor: '#0a7f5a' },
      attachments: [
        {
          filename: 'logo.png',
          content: Buffer.from('png'),
          contentType: 'image/png',
          cid: 'invoice-logo',
        },
      ],
    });
  });

  it('leaves out a logo mail clients do not show inline and an accent that is not #rrggbb', async () => {
    h.logo = { contentType: 'image/svg+xml', bytes: Buffer.from('<svg/>') };
    h.accent = 'red;background:url(x)';
    expect(await invoiceEmailBranding(detail())).toEqual({
      variables: { invoiceLogo: false },
      attachments: [],
    });
  });

  it('falls back to the default look when the branding cannot be read', async () => {
    vi.mocked(loadInvoiceAsset).mockRejectedValueOnce(new Error('db down'));
    expect(await invoiceEmailBrandingOrDefault(detail(), log)).toEqual({
      variables: { invoiceLogo: false },
      attachments: [],
    });
  });

  it('adds the PDF to a driver email only while the setting is on', async () => {
    const off = await driverInvoiceEmailExtras(detail(), {}, log);
    expect(off.attachments.map((a) => a.filename)).toEqual(['logo.png']);
    expect(invoicePdfBytes).not.toHaveBeenCalled();

    h.attachPdf = true;
    const on = await driverInvoiceEmailExtras(detail(), {}, log);
    expect(on.attachments.map((a) => a.filename)).toEqual(['logo.png', 'INV-202612-0001.pdf']);
  });

  // Security review PP-I1: a driver who opted in gets the e-invoice by email too.
  it('attaches the e-invoice of an opted-in driver, with or without the PDF setting', async () => {
    const zugferd = await driverInvoiceEmailExtras(detail('zugferd'), {}, log);
    expect(zugferd.attachments.map((a) => a.filename)).toEqual([
      'logo.png',
      'INV-202612-0001-zugferd.pdf',
    ]);
    const xmlOnly = await driverInvoiceEmailExtras(detail('xrechnung_cii'), {}, log);
    expect(xmlOnly.attachments.map((a) => a.filename)).toEqual([
      'logo.png',
      'INV-202612-0001-xrechnung-cii.xml',
    ]);
    h.attachPdf = true;
    const both = await driverInvoiceEmailExtras(detail('xrechnung_cii'), {}, log);
    expect(both.attachments.map((a) => a.filename)).toEqual([
      'logo.png',
      'INV-202612-0001.pdf',
      'INV-202612-0001-xrechnung-cii.xml',
    ]);
  });

  it('fails the driver email when the PDF the setting asks for cannot be rendered', async () => {
    h.attachPdf = true;
    vi.mocked(invoicePdfBytes).mockRejectedValueOnce(new Error('render failed'));
    await expect(driverInvoiceEmailExtras(detail(), {}, log)).rejects.toThrow('render failed');
  });
});
