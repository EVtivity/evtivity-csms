// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, inject, it, vi } from 'vitest';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  createLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

import {
  DEFAULT_INVOICE_DOCUMENTS,
  INVOICE_FONTS,
  defaultInvoiceColumn,
  newCustomInvoiceColumn,
} from '@evtivity/lib/invoice-template-document';
import type { InvoiceTableColumn } from '@evtivity/lib/invoice-template-document';
import {
  INVOICE_TABLE_LAYOUT,
  INVOICE_TABLE_WIDTH,
  layoutInvoiceColumns,
} from '@evtivity/lib/invoice-table-layout';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { plainRichText } from '@evtivity/lib/invoice-rich-text';
import { INVOICE_LABELS } from '@evtivity/lib/invoice-labels';
import { DIN5008_PRESETS, mmToPt } from '@evtivity/lib/invoice-din5008';
import {
  billToDetailLines,
  measureInvoiceTableColumns,
  smallInvoiceApplies,
} from '../invoice-layout-renderer.js';
import { sanitizeLetterheadPdf } from '../invoice-letterhead.js';
import { pdfContent, pdfObjects, pdfTextRuns, pdfTextStyles } from './helpers/pdf-text.js';
import type { PdfTextRun } from './helpers/pdf-text.js';
import { renderTestInvoice, testSnapshot } from './helpers/render-invoice.js';
import type { TestRenderOptions } from './helpers/render-invoice.js';
import { cleanLetterhead } from './helpers/letterhead-fixtures.js';
import { reverseChargeCase } from './fixtures/einvoice-cases.js';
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
  it('a column order change moves the header labels', async () => {
    const before = await text(goldenCase('driver-aggregated-en'));
    const after = await text(goldenCase('driver-aggregated-en'), {
      document: doc({
        columns: (['net', 'taxRate', 'quantity', 'description'] as const).map(defaultInvoiceColumn),
      }),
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

  it.each(['sessionTable', 'taxSummary', 'totals', 'paymentDetails'] as const)(
    'leaves the hidden block %s out',
    async (type) => {
      const marker = {
        sessionTable: 'DESCRIPTION',
        taxSummary: 'TAX SUMMARY',
        totals: 'Subtotal',
        paymentDetails: 'IBAN',
      }[type];
      const shown = await text(goldenCase('driver-aggregated-en'), { payment: BANK });
      expect(shown.join('\n')).toContain(marker);
      const lines = await text(goldenCase('driver-aggregated-en'), {
        payment: BANK,
        document: doc({
          blocks: DEFAULT_INVOICE_DOCUMENTS.classic.blocks.map((b) =>
            b.type === type ? { ...b, visible: false } : b,
          ),
        }),
      });
      expect(lines.join('\n')).not.toContain(marker);
    },
  );

  it('prints the exemption note under the line table when the tax summary is hidden', async () => {
    const texts = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic.texts);
    texts.en.zeroRateNote = 'Exempt under section 4 Nr. 8.';
    const shown = await text(goldenCase('zero-rate-line'), { document: doc({ texts }) });
    expect(shown.indexOf('Exempt under section 4 Nr. 8.')).toBeGreaterThan(
      shown.indexOf('TAX SUMMARY'),
    );
    const lines = await text(goldenCase('zero-rate-line'), {
      document: doc({
        texts,
        blocks: DEFAULT_INVOICE_DOCUMENTS.classic.blocks.map((b) =>
          b.type === 'taxSummary' ? { ...b, visible: false } : b,
        ),
      }),
    });
    expect(lines).not.toContain('TAX SUMMARY');
    const note = lines.indexOf('Exempt under section 4 Nr. 8.');
    expect(note).toBeGreaterThan(lines.indexOf('DESCRIPTION'));
    expect(note).toBeLessThan(lines.indexOf('Subtotal (net)'));
    expect(lines.filter((l) => l === 'Exempt under section 4 Nr. 8.')).toHaveLength(1);
    // Without a 0 % line the note is never printed.
    const taxed = await text(goldenCase('driver-aggregated-en'), {
      document: doc({
        texts,
        blocks: DEFAULT_INVOICE_DOCUMENTS.classic.blocks.map((b) =>
          b.type === 'taxSummary' ? { ...b, visible: false } : b,
        ),
      }),
    });
    expect(taxed).not.toContain('Exempt under section 4 Nr. 8.');
  });

  describe('reverse charge', () => {
    const hiddenTaxIds = (): InvoiceTemplateDocument => {
      const texts = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic.texts);
      texts.en.zeroRateNote = 'Exempt under section 4 Nr. 8.';
      return doc({
        texts,
        smallInvoiceProfile: true,
        sellerFields: DEFAULT_INVOICE_DOCUMENTS.classic.sellerFields.map((f) =>
          f.field === 'vatId' ? { ...f, visible: false } : f,
        ),
        recipientFields: DEFAULT_INVOICE_DOCUMENTS.classic.recipientFields.map((f) =>
          f.field === 'taxId' ? { ...f, visible: false } : f,
        ),
      });
    };

    it('prints the note instead of the exemption note, and both VAT IDs the template hides', async () => {
      const c = reverseChargeCase();
      const lines = await text(c, { document: hiddenTaxIds(), reverseCharge: true });
      const all = lines.join('\n');
      expect(lines).toContain(INVOICE_LABELS.en.reverseChargeNote);
      expect(all).not.toContain('Exempt under section 4 Nr. 8.');
      expect(all).toContain('DE123456789');
      expect(all).toContain('FR40303265045');
      const plain = await text(c, { document: hiddenTaxIds() });
      expect(plain).not.toContain(INVOICE_LABELS.en.reverseChargeNote);
      expect(plain.join('\n')).not.toContain('FR40303265045');
      expect(plain.join('\n')).toContain('Exempt under section 4 Nr. 8.');
    });

    it('prints the note in the invoice language', async () => {
      const c = reverseChargeCase();
      const de = {
        ...c,
        detail: { ...c.detail, invoice: { ...c.detail.invoice, language: 'de' } },
      };
      const lines = await text(de, { reverseCharge: true });
      expect(lines).toContain(INVOICE_LABELS.de.reverseChargeNote);
    });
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
    // The kWh of the session lines follow the format too.
    const fleet = await text(goldenCase('fleet-by-driver'), {
      document: doc({ numberFormat: 'dotComma' }),
    });
    expect(fleet.some((l) => /\(\d+,\d{2} kWh\)/.test(l))).toBe(true);
    expect(fleet.some((l) => /\d\.\d{2} kWh/.test(l))).toBe(false);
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
      const dinStarted = performance.now();
      await renderTestInvoice(c.detail, {
        settings: GOLDEN_SETTINGS,
        letterhead: sanitized.pdf,
        payment: BANK,
        document: doc({ addressPreset: 'din5008B', printFoldMarks: true }),
      });
      const dinElapsed = performance.now() - dinStarted;
      expect(dinElapsed, 'DIN 5008 render budget 500 ms').toBeLessThan(500);
    },
    30_000,
  );
});

describe('line table columns', () => {
  const MARGIN = 50;
  const weights = goldenCase('table-weights');
  const custom = goldenCase('custom-column');

  async function render(
    c: GoldenCase,
    change: (d: InvoiceTemplateDocument) => InvoiceTemplateDocument,
  ): Promise<Buffer> {
    return renderTestInvoice(c.detail, {
      settings: GOLDEN_SETTINGS,
      billTo: c.billTo,
      servicePeriod: c.servicePeriod,
      document: change(doc()),
    });
  }

  const withColumns =
    (columns: InvoiceTableColumn[]) =>
    (d: InvoiceTemplateDocument): InvoiceTemplateDocument => ({ ...d, columns });

  const weightBoxes = (document: InvoiceTemplateDocument) =>
    layoutInvoiceColumns(
      document.columns,
      measureInvoiceTableColumns({
        detail: weights.detail,
        snapshot: testSnapshot(weights.detail, { settings: GOLDEN_SETTINGS, document }),
        document,
        logo: null,
        hasLetterhead: false,
      }),
      INVOICE_TABLE_WIDTH,
      INVOICE_TABLE_LAYOUT,
    );

  it('splits the width by weight and keeps each column inside its box', async () => {
    const document = weights.document?.(doc()) ?? doc();
    const pdf = await render(weights, () => document);
    const boxes = weightBoxes(document);
    const runs = pdfTextRuns(pdf)[0] ?? [];
    const header = (text: string) => runs.find((r) => r.text === text);
    const gross = boxes[6];
    // Gross is left aligned: its header starts at its box.
    expect(header('GROSS')?.x).toBeCloseTo(MARGIN + (gross?.x ?? 0), 1);
    // Weights 6 and 3: the description box is twice the amount box.
    expect((boxes[0]?.width ?? 0) / (boxes[5]?.width ?? 1)).toBeCloseTo(2, 5);
  });

  it('centers a centered column and right-aligns by default', async () => {
    const document = weights.document?.(doc()) ?? doc();
    const pdf = await render(weights, () => document);
    const box = weightBoxes(document)[1];
    const runs = (pdfTextRuns(pdf)[0] ?? []).filter((r) => r.text === '1');
    expect(runs.length).toBe(3);
    const center = MARGIN + (box?.x ?? 0) + (box?.width ?? 0) / 2;
    // '1' is 5.56 pt wide at 10 pt Helvetica.
    for (const run of runs) expect(run.x + 2.78).toBeCloseTo(center, 0);
    const right = await render(weights, (d) => {
      const changed = weights.document?.(d) ?? d;
      return {
        ...changed,
        columns: changed.columns.map((c) => (c.key === 'quantity' ? { ...c, align: 'right' } : c)),
      };
    });
    const rightRun = (pdfTextRuns(right)[0] ?? []).find((r) => r.text === '1');
    expect((rightRun?.x ?? 0) + 5.56).toBeCloseTo(MARGIN + (box?.x ?? 0) + (box?.width ?? 0), 0);
  });

  it('draws a bold column in the bold font and a small column at 9 pt', async () => {
    const pdf = await render(weights, (d) => weights.document?.(d) ?? d);
    const styles = pdfTextStyles(pdf)[0] ?? [];
    const amount = styles.find((s) => s.text === '\u008012.3400');
    expect(amount?.font).toMatch(/Bold/);
    expect(amount?.size).toBe(10);
    const kwh = styles.find((s) => s.text.startsWith('11.345'));
    expect(kwh?.size).toBe(9);
    expect(kwh?.font).not.toMatch(/Bold/);
    const description = styles.find((s) => s.text.startsWith('Charging session May 4'));
    expect(description?.font).not.toMatch(/Bold/);
    expect(description?.size).toBe(10);
  });

  it('prints amounts with the chosen decimals, never fewer than the minor unit, with or without the symbol', async () => {
    const pdf = await render(
      weights,
      withColumns([
        defaultInvoiceColumn('description'),
        {
          ...defaultInvoiceColumn('quantity'),
          format: {
            weight: 'regular',
            size: 'normal',
            decimals: 2,
            showUnit: false,
            italic: false,
            underline: false,
          },
        },
        defaultInvoiceColumn('taxRate'),
        {
          ...defaultInvoiceColumn('tax'),
          format: {
            weight: 'regular',
            size: 'normal',
            decimals: 0,
            showUnit: true,
            italic: false,
            underline: false,
          },
        },
        {
          ...defaultInvoiceColumn('net'),
          format: {
            weight: 'regular',
            size: 'normal',
            decimals: 3,
            showUnit: false,
            italic: false,
            underline: false,
          },
        },
      ]),
    );
    const text = pdfContent(pdf).pages[0] ?? [];
    expect(text).toContain('1.00');
    expect(text).toContain('\u00802.34');
    expect(text).toContain('12.340');
    expect(text).not.toContain('\u00802');
  });

  it('prints energy with its unit and the tax rate without its percent sign when chosen', async () => {
    const pdf = await render(
      weights,
      withColumns([
        defaultInvoiceColumn('description'),
        defaultInvoiceColumn('quantity'),
        {
          ...defaultInvoiceColumn('energyKwh'),
          format: {
            weight: 'regular',
            size: 'normal',
            decimals: null,
            showUnit: true,
            italic: false,
            underline: false,
          },
        },
        {
          ...defaultInvoiceColumn('taxRate'),
          format: {
            weight: 'regular',
            size: 'normal',
            decimals: null,
            showUnit: false,
            italic: false,
            underline: false,
          },
        },
        defaultInvoiceColumn('net'),
      ]),
    );
    const text = pdfContent(pdf).text;
    expect(text).toContain('11.35 kWh');
    const ops = pdfContent(pdf).pages[0] ?? [];
    // Two lines at 19 % print the bare rate; the tax summary keeps its percent sign.
    expect(ops.filter((t) => t === '19')).toHaveLength(2);
    expect(ops.filter((t) => t === '19%')).toHaveLength(1);
  });

  it('prints the custom column caption of the invoice language and its text with the line facts', async () => {
    const pdf = await renderTestInvoice(custom.detail, {
      settings: GOLDEN_SETTINGS,
      billTo: custom.billTo,
      servicePeriod: custom.servicePeriod,
      document: custom.document?.(doc()) ?? doc(),
    });
    const text = pdfContent(pdf).text;
    expect(text).toContain('VORGANG');
    expect(text).toContain('TX-20002 an DEPOT-02 (Bay B), 09:10 bis 10:07');
    const english = await render(weights, (d) => custom.document?.(d) ?? d);
    expect(pdfContent(english).text).toContain('REFERENCE');
  });

  it('prints a custom text that does not compile as written, with a warn', async () => {
    warn.mockClear();
    const pdf = await render(
      custom,
      withColumns([
        defaultInvoiceColumn('description'),
        { ...newCustomInvoiceColumn(), text: 'Ref {{#if station}}open' },
        defaultInvoiceColumn('quantity'),
        defaultInvoiceColumn('taxRate'),
        defaultInvoiceColumn('net'),
      ]),
    );
    expect(pdfContent(pdf).text).toContain('Ref {{#if station}}open');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceId: custom.detail.invoice.id }),
      'Invoice custom column text not allowed, printed as written',
    );
  });

  it('prints each custom column with its own caption and text', async () => {
    warn.mockClear();
    const second = newCustomInvoiceColumn('custom2');
    const fifth = newCustomInvoiceColumn('custom5');
    const pdf = await render(
      custom,
      withColumns([
        defaultInvoiceColumn('description'),
        { ...newCustomInvoiceColumn(), text: 'A-{{transactionId}}' },
        { ...second, label: { ...second.label, de: 'ZWEITE' }, text: 'B-{{station}}' },
        { ...fifth, label: { ...fifth.label, de: 'FUENFTE' }, text: 'C {{#if station}}open' },
        defaultInvoiceColumn('net'),
      ]),
    );
    const text = pdfContent(pdf).text;
    expect(text).toContain('REFERENZ');
    expect(text).toContain('ZWEITE');
    expect(text).toContain('FUENFTE');
    expect(text).toContain('A-TX-20002');
    expect(text).toContain('B-DEPOT-02');
    expect(text).toContain('C {{#if station}}open');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ column: 'custom5' }),
      'Invoice custom column text not allowed, printed as written',
    );
  });

  it('builds the description from the parts and the separator', async () => {
    const pdf = await render(weights, (d) => ({
      ...d,
      description: { parts: ['transactionId', 'tariff', 'driver'], separator: ' / ' },
    }));
    expect(pdfContent(pdf).text).toContain('TX-20001 / Standard AC / Jana Weber');
  });
});

/** The content stream of each page. */
function pageStreams(pdf: Buffer): string[] {
  const objects = pdfObjects(pdf);
  const kids = [...objects.values()]
    .map((o) => /\/Type \/Pages[\s\S]*?\/Kids \[([^\]]*)\]/.exec(o.dict)?.[1])
    .find((k) => k != null);
  return [...(kids ?? '').matchAll(/(\d+) 0 R/g)].map((ref) => {
    const page = objects.get(Number(ref[1]));
    const contents = /\/Contents (\d+) 0 R/.exec(page?.dict ?? '')?.[1];
    return objects.get(Number(contents))?.stream?.toString('latin1') ?? '';
  });
}

/** Stroked paths on each page: pdfkit draws an underline as one stroked line. */
function strokesPerPage(pdf: Buffer): number[] {
  return pageStreams(pdf).map((stream) => [...stream.matchAll(/(^|\n)S\n/g)].length);
}

interface PdfBox {
  x: number;
  top: number;
  width: number;
  height: number;
}

/** Images drawn on a page, in points from the top left corner. */
function imageBoxes(stream: string): PdfBox[] {
  return [...stream.matchAll(/([\d.]+) 0 0 -([\d.]+) (-?[\d.]+) (-?[\d.]+) cm\n\/\w+ Do/g)].map(
    (m) => {
      const height = Number(m[2]);
      return { x: Number(m[3]), top: Number(m[4]) - height, width: Number(m[1]), height };
    },
  );
}

/** Straight horizontal lines drawn on a page: x from, x to and y from the top. */
function horizontalLines(stream: string): Array<{ x1: number; x2: number; y: number }> {
  return [...stream.matchAll(/(-?[\d.]+) (-?[\d.]+) m\n(-?[\d.]+) (-?[\d.]+) l\n/g)]
    .filter((m) => m[2] === m[4])
    .map((m) => ({ x1: Number(m[1]), x2: Number(m[3]), y: Number(m[2]) }));
}

const A4_HEIGHT = 841.89;

/** A text run's baseline in points from the top of the page. */
function fromTop(run: PdfTextRun): number {
  return A4_HEIGHT - run.y;
}

describe('DIN 5008 first page', () => {
  // A logo four times as tall as wide: unscaled it would fill the 60 pt logo height.
  const TALL_LOGO = `data:image/svg+xml;base64,${Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="400" viewBox="0 0 100 400"><rect width="100" height="400" fill="#123456"/></svg>',
  ).toString('base64')}`;
  const c = goldenCase('driver-aggregated-en');

  async function renderDin(
    document: InvoiceTemplateDocument,
    detail: GoldenCase['detail'] = c.detail,
  ): Promise<Buffer> {
    return renderTestInvoice(detail, {
      settings: { ...GOLDEN_SETTINGS, 'pdf.logo': TALL_LOGO },
      billTo: c.billTo,
      servicePeriod: c.servicePeriod,
      document,
    });
  }

  function run(runs: PdfTextRun[], text: string): PdfTextRun {
    const found = runs.find((r) => r.text === text);
    if (found == null) throw new Error(`no text ${text}`);
    return found;
  }

  for (const [preset, style] of [
    ['din5008A', 'classic'],
    ['din5008B', 'classic'],
    ['din5008A', 'modern'],
    ['din5008B', 'modern'],
  ] as const) {
    it(`lays out the ${preset} first page in the ${style} style`, async () => {
      const din = DIN5008_PRESETS[preset];
      const document = {
        ...structuredClone(DEFAULT_INVOICE_DOCUMENTS[style]),
        addressPreset: preset,
      };
      const pdf = await renderDin(document);
      const [first] = pageStreams(pdf);
      const runs = pdfTextRuns(pdf)[0] ?? [];
      const fieldLeft = mmToPt(din.addressLeftMm);
      const fieldTop = mmToPt(din.addressTopMm);
      const fieldBottom = fieldTop + mmToPt(din.addressHeightMm);
      const fieldRight = fieldLeft + mmToPt(din.addressWidthMm);

      // The logo is scaled down to fit the letterhead, 8 mm from the top, above the field.
      const [logo, ...others] = imageBoxes(first ?? '');
      expect(others).toEqual([]);
      expect(logo?.top).toBeCloseTo(mmToPt(8), 1);
      expect((logo?.top ?? 0) + (logo?.height ?? 0)).toBeLessThanOrEqual(
        mmToPt(din.letterheadHeightMm - 3) + 0.01,
      );
      expect(logo?.width).toBeCloseTo((logo?.height ?? 0) / 4, 1);

      // The return address line in the top zone of the field, the recipient in the address zone.
      const sender = run(runs, 'Acme Charging GmbH · Hauptstrasse 1 · 10115 Berlin · DE');
      expect(sender.x).toBeCloseTo(fieldLeft, 1);
      expect(fromTop(sender)).toBeGreaterThan(fieldTop);
      expect(fromTop(sender)).toBeLessThan(fieldTop + mmToPt(5));
      const recipient = ['Jana Weber', 'Lindenweg 4', '14467 Potsdam'].map((t) => run(runs, t));
      for (const line of recipient) {
        expect(line.x).toBeCloseTo(fieldLeft, 1);
        expect(fromTop(line)).toBeGreaterThan(fieldTop + mmToPt(din.addressZoneOffsetMm));
        expect(fromTop(line)).toBeLessThan(fieldBottom);
      }

      // The invoice details in the information block right of the field, from its top.
      const numberLabel = run(runs, 'Number');
      const numberValue = run(runs, 'INV-202606-0001');
      expect(numberLabel.x).toBeCloseTo(mmToPt(din.infoLeftMm), 1);
      expect(numberValue.x).toBeGreaterThan(fieldRight);
      expect(fromTop(numberValue)).toBeCloseTo(fromTop(numberLabel), 1);
      const sellerName = runs.find((r) => r.text === 'Acme Charging GmbH' && r.x > fieldRight);
      expect(fromTop(sellerName ?? sender)).toBeGreaterThan(mmToPt(din.infoTopMm));
      expect(fromTop(sellerName ?? sender)).toBeLessThan(mmToPt(din.infoTopMm) + 12);
      for (const label of ['Status', 'Issued', 'Service period', 'Due']) {
        const infoLeft = mmToPt(din.infoLeftMm);
        expect(runs.some((r) => r.text === label && Math.abs(r.x - infoLeft) < 0.05)).toBe(true);
      }
      // The header no longer prints the number at the top right.
      expect(runs.filter((r) => r.text === 'INV-202606-0001')).toHaveLength(1);

      // The body, title first, starts below the address field.
      const title = run(runs, 'INVOICE');
      expect(title.x).toBeCloseTo(50, 1);
      expect(fromTop(title)).toBeGreaterThan(fieldBottom);
      expect(fromTop(title)).toBeGreaterThan(fromTop(run(runs, 'Jun 18, 2026')));
      expect(fromTop(run(runs, 'DESCRIPTION'))).toBeGreaterThan(fromTop(title));

      // No fold marks unless the template asks for them.
      expect(horizontalLines(first ?? '').filter((l) => l.x1 < 20)).toEqual([]);
    });
  }

  it('prints the fold marks and the hole mark of each form on the left edge', async () => {
    for (const preset of ['din5008A', 'din5008B'] as const) {
      const din = DIN5008_PRESETS[preset];
      const pdf = await renderDin(doc({ addressPreset: preset, printFoldMarks: true }));
      const marks = horizontalLines(pageStreams(pdf)[0] ?? '').filter((l) => l.x1 < 20);
      expect(marks.map((l) => Math.round(((l.y * 25.4) / 72) * 10) / 10)).toEqual([
        ...din.foldMarksMm,
        din.holeMarkMm,
      ]);
      for (const mark of marks) expect(mark.x1).toBeCloseTo(mmToPt(3), 1);
      expect(marks.map((l) => Math.round(((l.x2 * 25.4) / 72) * 10) / 10)).toEqual([7, 7, 10]);
    }
    expect(DIN5008_PRESETS.din5008A.foldMarksMm).toEqual([87, 192]);
    expect(DIN5008_PRESETS.din5008B.foldMarksMm).toEqual([105, 210]);
    expect(DIN5008_PRESETS.din5008A.holeMarkMm).toBe(148.5);
    expect(DIN5008_PRESETS.din5008A.verified).toBe(true);
    expect(DIN5008_PRESETS.din5008B.verified).toBe(true);
  });

  it('keeps the normal layout on later pages', async () => {
    const long = goldenCase('long-40-lines');
    const render = (document: InvoiceTemplateDocument): Promise<Buffer> =>
      renderTestInvoice(long.detail, {
        settings: GOLDEN_SETTINGS,
        billTo: long.billTo,
        servicePeriod: long.servicePeriod,
        document,
      });
    const standard = await render(doc());
    const din = await render(doc({ addressPreset: 'din5008B', printFoldMarks: true }));
    const standardPages = pdfTextRuns(standard);
    const dinPages = pdfTextRuns(din);
    const dinStreams = pageStreams(din);
    expect(dinPages.length).toBeGreaterThan(1);
    for (let i = 1; i < dinPages.length; i++) {
      const runs = dinPages[i] ?? [];
      expect(runs.some((r) => r.text.startsWith('Acme Charging GmbH ·'))).toBe(false);
      expect(runs.some((r) => r.text === 'Number')).toBe(false);
      expect(imageBoxes(dinStreams[i] ?? '')).toEqual([]);
      expect(horizontalLines(dinStreams[i] ?? '').filter((l) => l.x1 < 20)).toEqual([]);
      // The table header starts where it does on a later page of the standard layout.
      const header = runs.find((r) => r.text === 'DESCRIPTION');
      const standardHeader = standardPages[1]?.find((r) => r.text === 'DESCRIPTION');
      expect(header?.y).toBeCloseTo(standardHeader?.y ?? 0, 3);
    }
  });

  it('keeps the standard layout without a DIN form, the fold marks option ignored', async () => {
    const pdf = await renderDin(doc({ printFoldMarks: true }));
    const [first] = pageStreams(pdf);
    const runs = pdfTextRuns(pdf)[0] ?? [];
    const [logo] = imageBoxes(first ?? '');
    expect(logo?.top).toBeCloseTo(50, 1);
    expect(logo?.height).toBeCloseTo(60, 1);
    expect(horizontalLines(first ?? '').filter((l) => l.x1 < 20)).toEqual([]);
    expect(runs.some((r) => r.text === 'Number')).toBe(false);
    const title = run(runs, 'INVOICE');
    expect(fromTop(title)).toBeLessThan(80);
    expect(fromTop(run(runs, 'INV-202606-0001'))).toBeLessThan(100);
  });
});

describe('column style', () => {
  const weights = goldenCase('table-weights');
  const ITALIC = /Italic|Oblique|-It$/;
  const BOLD_ITALIC = /BoldItalic|BoldOblique|BoldIt$/;

  function styled(
    font: InvoiceTemplateDocument['font'],
    italic: boolean,
    underline: boolean,
  ): InvoiceTemplateDocument {
    const base = weights.document?.(doc()) ?? doc();
    return {
      ...base,
      font,
      columns: base.columns.map((c) =>
        c.key === 'quantity'
          ? { ...c, format: { ...c.format, italic, underline } }
          : c.key === 'net'
            ? { ...c, format: { ...c.format, weight: 'bold', italic } }
            : c,
      ),
    };
  }

  async function renderStyled(document: InvoiceTemplateDocument): Promise<Buffer> {
    return renderTestInvoice(weights.detail, {
      settings: GOLDEN_SETTINGS,
      billTo: weights.billTo,
      servicePeriod: weights.servicePeriod,
      document,
    });
  }

  it.each(INVOICE_FONTS)('prints italic and underlined cells in %s', async (font) => {
    const plain = await renderStyled(styled(font, false, false));
    const pdf = await renderStyled(styled(font, true, true));
    const styles = pdfTextStyles(pdf)[0] ?? [];
    const quantity = styles.filter((s) => s.text === '1');
    expect(quantity).toHaveLength(3);
    for (const cell of quantity) {
      expect(cell.font).toMatch(ITALIC);
      expect(cell.font).not.toMatch(BOLD_ITALIC);
    }
    // The bold net column.
    const net = styles.find((s) => s.text.endsWith('12.3400'));
    expect(net?.font).toMatch(BOLD_ITALIC);
    const description = styles.find((s) => s.text.startsWith('Charging session May 4'));
    expect(description?.font).not.toMatch(ITALIC);
    // The header keeps its own style.
    const header = styles.find((s) => s.text === 'QTY' || s.text === 'QUANTITY');
    expect(header?.font).not.toMatch(ITALIC);
    // One underline per quantity cell, nothing else changes.
    expect((strokesPerPage(pdf)[0] ?? 0) - (strokesPerPage(plain)[0] ?? 0)).toBe(3);
    expect(pdfContent(pdf).missingGlyphs).toEqual([]);
    const plainStyles = pdfTextStyles(plain)[0] ?? [];
    expect(plainStyles.filter((s) => s.text === '1').every((s) => !ITALIC.test(s.font))).toBe(true);
  });
});

describe('auto column widths', () => {
  const MARGIN = 50;
  const LONG_TARIFF = 'Premium Night Fleet Tariff 2026';

  function longDetail(lastTariff: string): GoldenCase['detail'] {
    const c = goldenCase('long-40-lines');
    const lines = c.detail.lineItems.map((line, i) => ({
      ...line,
      metadata: {
        ...(line.metadata as Record<string, unknown>),
        session: { tariffName: i === c.detail.lineItems.length - 1 ? lastTariff : 'AC' },
      },
    }));
    return { ...c.detail, lineItems: lines };
  }

  const columns = (): InvoiceTableColumn[] => [
    defaultInvoiceColumn('description'),
    defaultInvoiceColumn('connector'),
    defaultInvoiceColumn('tariff'),
    defaultInvoiceColumn('net'),
  ];

  async function renderLong(lastTariff: string): Promise<Buffer> {
    return renderTestInvoice(longDetail(lastTariff), {
      settings: GOLDEN_SETTINGS,
      document: doc({ columns: columns() }),
    });
  }

  it('measures every line on every page before the first one is drawn', async () => {
    const pdf = await renderLong(LONG_TARIFF);
    const pages = pdfTextRuns(pdf);
    expect(pages.length).toBeGreaterThan(1);
    const last = pages[pages.length - 1] ?? [];
    // The widest value prints on the last page, on one line.
    expect(last.some((r) => r.text === LONG_TARIFF)).toBe(true);
    // Every page has the same columns: the tariff header starts at the same place.
    const headerX = pages.map((runs) => runs.find((r) => r.text === 'TARIFF')?.x);
    expect(new Set(headerX).size).toBe(1);
    // A short value there gives the tariff column less room on the first page too.
    const short = pdfTextRuns(await renderLong('AC'));
    const shortX = short[0]?.find((r) => r.text === 'TARIFF')?.x ?? 0;
    expect(shortX).toBeGreaterThan(headerX[0] ?? 0);
  });

  it('shares the room without a description, and leaves an earlier invoice as it was issued', async () => {
    const c = goldenCase('custom-column');
    const document = doc({
      columns: [
        defaultInvoiceColumn('quantity'),
        defaultInvoiceColumn('net'),
        { ...newCustomInvoiceColumn(), text: 'A1' },
      ],
    });
    const customX = async (tableLayout: number | null): Promise<number> => {
      const pdf = await renderTestInvoice(c.detail, { document, tableLayout });
      return (pdfTextRuns(pdf)[0] ?? []).find((r) => r.text === 'A1')?.x ?? 0;
    };
    // The first layout left the last column beside the narrow number columns.
    expect(await customX(null)).toBeGreaterThan(MARGIN);
    expect(await customX(null)).toBeLessThan(MARGIN + 150);
    expect(await customX(INVOICE_TABLE_LAYOUT)).toBeGreaterThan(MARGIN + 250);
  });

  it('never wraps a header while the table fits', async () => {
    const pdf = await renderLong('AC');
    const caption = INVOICE_LABELS.en.columns.connector;
    expect((pdfTextRuns(pdf)[0] ?? []).some((r) => r.text === caption)).toBe(true);
  });

  it('gives the description the room the other columns leave', async () => {
    const pdf = await renderLong('AC');
    const runs = pdfTextRuns(pdf)[0] ?? [];
    const net = runs.find((r) => r.text === INVOICE_LABELS.en.columns.net);
    // The net column is right aligned and ends at the right margin.
    expect(net).toBeDefined();
    const description = runs.find((r) => r.text === INVOICE_LABELS.en.columns.description);
    expect(description?.x).toBeCloseTo(MARGIN, 1);
  });
});

describe('page number position', () => {
  async function pageNumberRun(
    position: InvoiceTemplateDocument['pageNumber']['position'] | null,
  ): Promise<PdfTextRun> {
    const c = goldenCase('driver-aggregated-en');
    const pdf = await renderTestInvoice(c.detail, {
      settings: GOLDEN_SETTINGS,
      billTo: c.billTo,
      servicePeriod: c.servicePeriod,
      ...(position != null ? { document: doc({ pageNumber: { position } }) } : {}),
    });
    const run = pdfTextRuns(pdf)[0]?.find((r) => r.text === 'Page 1 of 1');
    if (run == null) throw new Error('no page number');
    return run;
  }

  it('prints the page number top right by default and in each corner when chosen', async () => {
    const byDefault = await pageNumberRun(null);
    const topRight = await pageNumberRun('topRight');
    const topLeft = await pageNumberRun('topLeft');
    const bottomLeft = await pageNumberRun('bottomLeft');
    const bottomRight = await pageNumberRun('bottomRight');
    expect(topRight).toEqual(byDefault);
    // A4 is 841.89 pt high: the top band sits above the 50 pt margin, the bottom band below it.
    for (const top of [topRight, topLeft]) expect(top.y).toBeGreaterThan(800);
    for (const bottom of [bottomLeft, bottomRight]) expect(bottom.y).toBeLessThan(30);
    for (const left of [topLeft, bottomLeft]) expect(left.x).toBeCloseTo(50, 0);
    for (const right of [topRight, bottomRight]) expect(right.x).toBeGreaterThan(450);
  });

  it('keeps a bottom page number below the footer on every page', async () => {
    const c = goldenCase('long-40-lines');
    const pdf = await renderTestInvoice(c.detail, {
      settings: GOLDEN_SETTINGS,
      document: doc({ pageNumber: { position: 'bottomRight' } }),
    });
    const pages = pdfTextRuns(pdf);
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((runs, i) => {
      const number = runs.find(
        (r) => r.text === `Page ${String(i + 1)} of ${String(pages.length)}`,
      );
      const footer = runs.find((r) => r.text === 'www.acme.example');
      expect(number?.y).toBeLessThan(footer?.y ?? 0);
    });
  });
});

describe('seller and recipient fields', () => {
  type SellerFields = InvoiceTemplateDocument['sellerFields'];
  type RecipientFields = InvoiceTemplateDocument['recipientFields'];
  const sellerFields = (change: (fields: SellerFields) => SellerFields = (f) => f): SellerFields =>
    change(structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic.sellerFields));
  const recipientFields = (
    change: (fields: RecipientFields) => RecipientFields = (f) => f,
  ): RecipientFields => change(structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic.recipientFields));
  const toFooter =
    (...names: string[]) =>
    (fields: SellerFields): SellerFields =>
      fields.map((f) => (names.includes(f.field) ? { ...f, placement: 'footer' as const } : f));
  const hide =
    <T extends { field: string; visible: boolean }>(...names: string[]) =>
    (fields: T[]): T[] =>
      fields.map((f) => (names.includes(f.field) ? { ...f, visible: false } : f));

  async function runs(c: GoldenCase, document: InvoiceTemplateDocument): Promise<PdfTextRun[]> {
    const pdf = await renderTestInvoice(c.detail, {
      settings: GOLDEN_SETTINGS,
      billTo: c.billTo,
      servicePeriod: c.servicePeriod,
      document,
    });
    return pdfTextRuns(pdf).flat();
  }

  it('moves seller fields to the footer line in list order, beside the footer text', async () => {
    const c = goldenCase('driver-aggregated-en');
    const before = await runs(c, doc());
    expect(before.find((r) => r.text === '+49 30 1234567')?.y).toBeGreaterThan(400);
    const fields = sellerFields(toFooter('phone', 'registrationNumber'));
    const after = await runs(c, doc({ sellerFields: fields }));
    const texts = after.map((r) => r.text);
    expect(texts).not.toContain('+49 30 1234567');
    const footerLine = after.find((r) => r.text.includes('+49 30 1234567'));
    expect(footerLine?.text).toBe('Registration no.: HRB 12345 · +49 30 1234567');
    expect(footerLine?.y).toBeLessThan(60);
    const footerText = after.find((r) => r.text === 'www.acme.example');
    expect(footerText?.y).toBeGreaterThan(footerLine?.y ?? 0);
    expect(texts).toContain('VAT ID: DE123456789');
  });

  it('hides and reorders seller fields', async () => {
    const c = goldenCase('driver-aggregated-en');
    const fields = sellerFields((f) => {
      const hidden = hide<SellerFields[number]>('vatId', 'taxNumber')(f);
      const email = hidden.find((x) => x.field === 'email');
      return email == null ? hidden : [email, ...hidden.filter((x) => x !== email)];
    });
    const texts = (await runs(c, doc({ sellerFields: fields }))).map((r) => r.text);
    expect(texts).not.toContain('VAT ID: DE123456789');
    expect(texts.join('\n')).not.toContain('12/345/67890');
    expect(texts.indexOf('billing@acme.example')).toBeLessThan(texts.indexOf('Hauptstrasse 1'));
    expect(texts).toContain('Registration no.: HRB 12345');
  });

  it('never prints the seller tax lines of a small invoice in the footer', async () => {
    const c = goldenCase('single-session-components');
    const fields = sellerFields(toFooter('vatId', 'phone'));
    const texts = (await runs(c, doc({ smallInvoiceProfile: true, sellerFields: fields }))).map(
      (r) => r.text,
    );
    expect(texts.join('\n')).not.toContain('DE123456789');
    expect(texts).toContain('+49 30 1234567');
  });

  it('prints no seller field in the footer while the letterhead carries the seller details', async () => {
    const c = goldenCase('driver-aggregated-en');
    const fields = sellerFields(toFooter('phone'));
    const texts = (
      await runs(c, doc({ letterheadCarriesSellerDetails: true, sellerFields: fields }))
    ).map((r) => r.text);
    expect(texts.join('\n')).not.toContain('+49 30 1234567');
  });

  it('hides and reorders recipient fields', async () => {
    const c = goldenCase('driver-aggregated-en');
    const before = (await runs(c, doc())).map((r) => r.text);
    expect(before.indexOf('Lindenweg 4')).toBeLessThan(before.indexOf('DE'));
    const fields = recipientFields((f) => {
      const hidden = hide<RecipientFields[number]>('email')(f);
      const country = hidden.find((x) => x.field === 'country');
      return country == null ? hidden : [country, ...hidden.filter((x) => x !== country)];
    });
    const texts = (await runs(c, doc({ recipientFields: fields }))).map((r) => r.text);
    expect(texts).not.toContain('jana@example.com');
    expect(texts.indexOf('DE')).toBeLessThan(texts.indexOf('Lindenweg 4'));
    expect(texts).toContain('14467 Potsdam');
  });

  it('hides the recipient VAT ID and the fleet line', async () => {
    const fleet = goldenCase('fleet-by-driver');
    expect((await runs(fleet, doc())).map((r) => r.text)).toContain('VAT ID: DE987654321');
    const noTaxId = await runs(fleet, doc({ recipientFields: recipientFields(hide('taxId')) }));
    expect(noTaxId.map((r) => r.text)).not.toContain('VAT ID: DE987654321');
    const member = goldenCase('member-invoice');
    const via = 'Charged on account of Northwind';
    expect((await runs(member, doc())).map((r) => r.text)).toContain(via);
    const noVia = await runs(member, doc({ recipientFields: recipientFields(hide('viaFleet')) }));
    expect(noVia.map((r) => r.text)).not.toContain(via);
  });

  it('builds the recipient lines in the country order, the state line optional', () => {
    const us = {
      name: 'Pat Doe',
      street: '1 Main St',
      city: 'Austin',
      state: 'TX',
      zip: '78701',
      country: 'US',
      email: 'pat@example.com',
      taxId: 'US-1',
    };
    const fields = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic.recipientFields);
    expect(billToDetailLines(us, fields, INVOICE_LABELS.en, null)).toEqual([
      '1 Main St',
      'Austin, TX 78701',
      'US',
      'pat@example.com',
      'VAT ID: US-1',
    ]);
    expect(
      billToDetailLines(
        us,
        hide<RecipientFields[number]>('state')(fields),
        INVOICE_LABELS.en,
        'Fleet',
      ),
    ).toEqual([
      '1 Main St',
      'Austin, 78701',
      'US',
      'pat@example.com',
      'VAT ID: US-1',
      'Charged on account of Fleet',
    ]);
    const de = { ...us, city: 'Berlin', zip: '10115', state: 'Berlin', country: 'DE' };
    expect(billToDetailLines(de, fields, INVOICE_LABELS.en, null).slice(0, 4)).toEqual([
      '1 Main St',
      '10115 Berlin',
      'Berlin',
      'DE',
    ]);
    expect(
      billToDetailLines(
        de,
        hide<RecipientFields[number]>('state')(fields),
        INVOICE_LABELS.en,
        null,
      ),
    ).not.toContain('Berlin');
  });
});

describe('operator text fonts', () => {
  it('draws the rupee sign of an INR invoice in Open Sans with a real glyph', async () => {
    // Open Sans has no U+20B9: every amount falls back to Noto Sans, never to .notdef.
    const c = goldenCase('driver-aggregated-en');
    const pdf = await renderTestInvoice(
      { ...c.detail, invoice: { ...c.detail.invoice, currency: 'INR' } },
      {
        settings: GOLDEN_SETTINGS,
        billTo: c.billTo,
        servicePeriod: c.servicePeriod,
        document: doc({ font: 'openSans' }),
      },
    );
    const content = pdfContent(pdf);
    expect(content.text).toContain('₹');
    expect(content.missingGlyphs).toEqual([]);
    expect(content.fonts.some((f) => /\+OpenSans/.test(f))).toBe(true);
    expect(content.fonts.some((f) => /\+NotoSans/.test(f))).toBe(true);
  });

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
