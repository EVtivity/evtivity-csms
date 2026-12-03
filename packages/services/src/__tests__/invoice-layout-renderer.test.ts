// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, inject, it, vi } from 'vitest';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  createLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { plainRichText } from '@evtivity/lib/invoice-rich-text';
import { layoutColumns, smallInvoiceApplies } from '../invoice-layout-renderer.js';
import { sanitizeLetterheadPdf } from '../invoice-letterhead.js';
import { pdfContent } from './helpers/pdf-text.js';
import { renderTestInvoice } from './helpers/render-invoice.js';
import type { TestRenderOptions } from './helpers/render-invoice.js';
import { cleanLetterhead } from './helpers/letterhead-fixtures.js';
import {
  DRIVER_BILL_TO,
  GOLDEN_SETTINGS,
  golLine,
  goldenCases,
} from './fixtures/invoice-golden/cases.js';
import type { GoldenCase } from './fixtures/invoice-golden/cases.js';

declare module 'vitest' {
  export interface ProvidedContext {
    coverageRun: boolean;
  }
}

const BANK = {
  accountHolder: 'Acme Charging GmbH',
  iban: 'DE89370400440532013000',
  bic: 'COBADEFFXXX',
  bankName: 'Commerzbank',
  epcQrEnabled: true,
};

function goldenCase(name: string): GoldenCase {
  const c = goldenCases().find((x) => x.name === name);
  if (c == null) throw new Error(`missing case ${name}`);
  return c;
}

function doc(patch: Partial<InvoiceTemplateDocument> = {}): InvoiceTemplateDocument {
  return { ...structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic), ...patch };
}

async function text(c: GoldenCase, options: TestRenderOptions = {}): Promise<string[]> {
  const pdf = await renderTestInvoice(c.detail, {
    settings: GOLDEN_SETTINGS,
    billTo: c.billTo,
    servicePeriod: c.servicePeriod,
    ...options,
  });
  return pdfContent(pdf).pages.flat();
}

describe('invoice layout renderer', () => {
  it('lays the columns out in document order, the description taking the rest', () => {
    const columns = layoutColumns(['description', 'quantity', 'unitPrice', 'taxRate', 'net']);
    expect(columns.map((c) => Math.round(c.x))).toEqual([0, 210, 250, 335, 400]);
    expect(Math.round(columns[0]?.width ?? 0)).toBe(205);
    const ten = layoutColumns([
      'description',
      'date',
      'station',
      'driver',
      'energyKwh',
      'pricePerKwh',
      'quantity',
      'taxRate',
      'tax',
      'net',
    ]);
    expect(ten[0]?.width).toBeGreaterThanOrEqual(90);
    const last = ten.at(-1);
    expect((last?.x ?? 0) + (last?.width ?? 0)).toBeLessThanOrEqual(495.29);
  });

  it('a column order change moves the header labels', async () => {
    const before = await text(goldenCase('driver-aggregated-en'));
    const after = await text(goldenCase('driver-aggregated-en'), {
      document: doc({ columns: ['net', 'taxRate', 'quantity', 'description'] }),
    });
    const header = (lines: string[]): string[] =>
      lines.slice(lines.indexOf('DESCRIPTION') - 4, lines.indexOf('DESCRIPTION') + 5);
    expect(before.indexOf('DESCRIPTION')).toBeLessThan(before.indexOf('AMOUNT'));
    expect(after.indexOf('AMOUNT')).toBeLessThan(after.indexOf('DESCRIPTION'));
    expect(header(after)).not.toContain('UNIT PRICE');
  });

  it('prints the intro text with its variables and leaves a hidden intro out', async () => {
    const texts = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic.texts);
    texts.en.intro = plainRichText('Hello {{customerName}}, invoice {{invoiceNumber}}.');
    const shown = await text(goldenCase('driver-aggregated-en'), { document: doc({ texts }) });
    expect(shown).toContain('Hello Jana Weber, invoice INV-202606-0001.');
    const hidden = await text(goldenCase('driver-aggregated-en'), {
      document: doc({
        texts,
        blocks: DEFAULT_INVOICE_DOCUMENTS.classic.blocks.map((b) =>
          b.type === 'introText' ? { ...b, visible: false } : b,
        ),
      }),
    });
    expect(hidden.join('\n')).not.toContain('Hello Jana');
  });

  it('draws a locked block even when a raw document hides it', async () => {
    const lines = await text(goldenCase('driver-aggregated-en'), {
      document: doc({
        blocks: DEFAULT_INVOICE_DOCUMENTS.classic.blocks.map((b) =>
          b.type === 'taxSummary' ? { ...b, visible: false } : b,
        ),
      }),
    });
    expect(lines).toContain('TAX SUMMARY');
  });

  it('falls back to the system document when the recipient does not fit the DIN window', async () => {
    warn.mockClear();
    const c = goldenCase('driver-aggregated-en');
    const lines = await text(c, {
      document: doc({ addressPreset: 'din5008A' }),
      billTo: { ...DRIVER_BILL_TO, name: 'N'.repeat(300) },
    });
    expect(lines).toContain('BILLED TO');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: 'inv_g' }),
      'Invoice did not fit the template layout, rendered with the system template of its style',
    );
  });

  it('a DIN 5008 Form B document draws the sender line and no Billed To heading', async () => {
    const lines = await text(goldenCase('driver-aggregated-en'), {
      document: doc({ addressPreset: 'din5008B' }),
    });
    expect(lines.some((l) => l.startsWith('Acme Charging GmbH · Hauptstrasse 1'))).toBe(true);
    expect(lines).not.toContain('BILLED TO');
    expect(lines).toContain('Lindenweg 4');
  });

  it('applies the number format to amounts, quantities and tax rates', async () => {
    const lines = await text(goldenCase('driver-aggregated-en'), {
      document: doc({ numberFormat: 'dotComma' }),
    });
    expect(lines).toContain('\u008018,40');
    expect(lines).not.toContain('\u008018.40');
  });

  it('prints a discount sub-row under a discounted line and the discount totals', async () => {
    const c = goldenCase('single-session-components');
    const line = golLine('energy', 900, 0.19);
    line.listNetCents = 1000;
    line.listTaxCents = 190;
    line.discountCents = 100;
    line.discountKind = 'percent';
    line.discountPercent = '10.00';
    line.discountLabel = 'Partner rate';
    line.taxCents = 171;
    const detail = {
      ...c.detail,
      lineItems: [line],
      invoice: { ...c.detail.invoice, subtotalCents: 900, taxCents: 171, totalCents: 1071 },
      taxBreakdown: [{ taxRate: 0.19, netCents: 900, taxCents: 171, grossCents: 1071 }],
    };
    const lines = pdfContent(
      await renderTestInvoice(detail, { settings: GOLDEN_SETTINGS, billTo: c.billTo }),
    ).pages.flat();
    expect(lines).toContain('Discount: Partner rate');
    expect(lines).toContain('-\u00801.00');
    expect(lines).toContain('Subtotal before discounts');
    expect(lines).toContain('Discounts');
    expect(lines).toContain('\u008010.71');
  });

  it('prints the fallback QR code hint when the invoice has no EPC code', async () => {
    const lines = await text(goldenCase('driver-aggregated-en'), {
      payment: { ...BANK, iban: null, qrFallback: 'https://pay.example/{invoiceNumber}' },
    });
    expect(lines).toContain('Scan the QR code to pay.');
    expect(lines).not.toContain('PAYMENT INFORMATION');
    const credit = await text(goldenCase('credit-note-of-paid'), {
      payment: { ...BANK, iban: null, qrFallback: 'https://pay.example/{invoiceNumber}' },
    });
    expect(credit).not.toContain('Scan the QR code to pay.');
  });

  it('the small invoice profile leaves out the recipient and the seller tax lines for EUR at most 250', async () => {
    const c = goldenCase('single-session-components');
    expect(smallInvoiceApplies(doc({ smallInvoiceProfile: true }), c.detail.invoice)).toBe(true);
    const lines = await text(c, { document: doc({ smallInvoiceProfile: true }) });
    expect(lines).not.toContain('BILLED TO');
    expect(lines).not.toContain('VAT ID: DE123456789');
    expect(lines).toContain('Acme Charging GmbH');
    const big = { ...c.detail.invoice, totalCents: 25_001 };
    expect(smallInvoiceApplies(doc({ smallInvoiceProfile: true }), big)).toBe(false);
    expect(
      smallInvoiceApplies(doc({ smallInvoiceProfile: true }), {
        ...c.detail.invoice,
        currency: 'USD',
      }),
    ).toBe(false);
  });

  it('leaves the seller block to a letterhead that carries it', async () => {
    const lines = await text(goldenCase('driver-aggregated-en'), {
      document: doc({ letterheadCarriesSellerDetails: true }),
    });
    expect(lines).not.toContain('FROM');
    expect(lines).not.toContain('VAT ID: DE123456789');
  });

  it('uses Noto Sans for Łódź without a missing glyph', async () => {
    const c = goldenCase('driver-aggregated-en');
    const pdf = await renderTestInvoice(c.detail, {
      settings: { ...GOLDEN_SETTINGS, 'company.city': 'Łódź' },
      billTo: c.billTo,
      document: doc({ font: 'notoSans' }),
    });
    const content = pdfContent(pdf);
    expect(content.fonts.some((f) => /\+NotoSans/.test(f))).toBe(true);
    expect(content.missingGlyphs).toEqual([]);
    expect(content.text).toContain('Łódź');
  });

  it.skipIf(inject('coverageRun'))(
    'renders the 40-line sample with a letterhead within 500 ms',
    async () => {
      const sanitized = await sanitizeLetterheadPdf(await cleanLetterhead(2));
      if (!sanitized.ok) throw new Error('fixture refused');
      const c = goldenCase('long-40-lines');
      // Warm the font and module caches once.
      await renderTestInvoice(c.detail, { settings: GOLDEN_SETTINGS });
      const started = performance.now();
      await renderTestInvoice(c.detail, {
        settings: GOLDEN_SETTINGS,
        letterhead: sanitized.pdf,
        payment: BANK,
      });
      const elapsed = performance.now() - started;
      expect(elapsed, 'render budget 500 ms').toBeLessThan(500);
    },
    30_000,
  );
});

describe('operator text fonts', () => {
  it('draws Łódź with Noto Sans in a Helvetica document, never a missing glyph', async () => {
    const c = goldenCases().find((x) => x.name === 'driver-aggregated-en');
    if (c == null) throw new Error('missing case');
    const pdf = await renderTestInvoice(c.detail, {
      settings: { ...GOLDEN_SETTINGS, 'company.city': 'Łódź' },
      billTo: c.billTo,
    });
    const content = pdfContent(pdf);
    expect(content.fonts).toContain('Helvetica');
    expect(content.fonts.some((f) => /\+NotoSans/.test(f))).toBe(true);
    expect(content.missingGlyphs).toEqual([]);
    expect(content.text).toContain('Łódź');
  });
});
