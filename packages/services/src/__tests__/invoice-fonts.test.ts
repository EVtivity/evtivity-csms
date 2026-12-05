// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

const { warn, missing } = vi.hoisted(() => ({ warn: vi.fn(), missing: new Set<string>() }));
vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  createLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../invoice-font-bytes.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../invoice-font-bytes.js')>();
  return {
    readInvoiceFontFile: (path: string) => {
      if (missing.has(path.split('/')[0] ?? '')) throw new Error(`ENOENT ${path}`);
      return actual.readInvoiceFontFile(path);
    },
  };
});
vi.mock('../pdf-fonts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pdf-fonts.js')>()),
  CJK_FONT_FILES: {
    regular: fileURLToPath(
      new URL('./fixtures/noto-sans-cjk/NotoSansCJK-Regular-subset.ttc', import.meta.url),
    ),
    bold: fileURLToPath(
      new URL('./fixtures/noto-sans-cjk/NotoSansCJK-Bold-subset.ttc', import.meta.url),
    ),
  },
}));

import PDFDocument from 'pdfkit';
import { INVOICE_FONTS, INVOICE_NUMBER_FORMATS } from '@evtivity/lib/invoice-template-document';
import { SUPPORTED_CURRENCIES } from '@evtivity/lib/currency';
import { formatInvoiceAmount, formatInvoiceMoney } from '@evtivity/lib/invoice-number-format';
import { INVOICE_LABELS } from '@evtivity/lib/invoice-labels';
import {
  HELVETICA_FONTS,
  INVOICE_FONT_FACES,
  INVOICE_FONT_FAMILIES,
  invoiceFamilyCovers,
  invoiceFontFace,
  registerInvoiceFonts,
  registerInvoiceTextFonts,
} from '../invoice-fonts.js';
import type { InvoiceFontFamily } from '../invoice-fonts.js';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import { pdfContent, pdfTextStyles } from './helpers/pdf-text.js';
import { renderTestInvoice } from './helpers/render-invoice.js';
import { GOLDEN_SETTINGS, goldenCases } from './fixtures/invoice-golden/cases.js';

const FAMILIES = INVOICE_FONTS.filter((f): f is InvoiceFontFamily => f !== 'helvetica');

function doc(): PDFKit.PDFDocument {
  return new PDFDocument({ size: 'A4' });
}

async function pdfOf(draw: (d: PDFKit.PDFDocument) => void): Promise<Buffer> {
  const d = doc();
  const chunks: Buffer[] = [];
  d.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve) => {
    d.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
  });
  draw(d);
  d.end();
  return done;
}

/** Every label text of a language, nested groups included. */
function labelTexts(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (value != null && typeof value === 'object') return Object.values(value).flatMap(labelTexts);
  return [];
}

async function freshRegistry(): Promise<typeof import('../invoice-fonts.js')> {
  vi.resetModules();
  return import('../invoice-fonts.js');
}

describe('invoice font registry', () => {
  it('lists every template font but Helvetica, each with four files', () => {
    expect(Object.keys(INVOICE_FONT_FAMILIES).sort()).toEqual([...FAMILIES].sort());
    for (const family of FAMILIES) {
      expect(Object.keys(INVOICE_FONT_FAMILIES[family].files)).toEqual([...INVOICE_FONT_FACES]);
    }
  });

  it.each(FAMILIES)('registers the four faces of %s, embedded', (family) => {
    const fonts = registerInvoiceFonts(doc(), family, 'de', false);
    expect(fonts).toMatchObject({
      regular: `Invoice-${family}-regular`,
      bold: `Invoice-${family}-bold`,
      italic: `Invoice-${family}-italic`,
      boldItalic: `Invoice-${family}-boldItalic`,
      embedded: true,
    });
  });

  it('keeps Helvetica with its oblique faces, and embeds Noto Sans in its place for PDF/A', () => {
    expect(registerInvoiceFonts(doc(), 'helvetica', 'en', false)).toBe(HELVETICA_FONTS);
    expect(HELVETICA_FONTS.italic).toBe('Helvetica-Oblique');
    expect(HELVETICA_FONTS.boldItalic).toBe('Helvetica-BoldOblique');
    expect(registerInvoiceFonts(doc(), 'helvetica', 'en', true).regular).toBe(
      'Invoice-notoSans-regular',
    );
  });

  it('prints Chinese in Noto Sans CJK whatever the family, italic upright', () => {
    const fonts = registerInvoiceFonts(doc(), 'merriweather', 'zh-TW', false);
    expect(fonts.regular).toBe('Cjk');
    expect(fonts.italic).toBe(fonts.regular);
    expect(fonts.boldItalic).toBe(fonts.bold);
    expect(fonts.bold).toBe('Cjk-Bold');
  });

  it('picks the face from weight and italic', () => {
    expect(invoiceFontFace(false, false)).toBe('regular');
    expect(invoiceFontFace(true, false)).toBe('bold');
    expect(invoiceFontFace(false, true)).toBe('italic');
    expect(invoiceFontFace(true, true)).toBe('boldItalic');
  });
});

describe('invoice font fallback', () => {
  it('falls back to Noto Sans with one warning when a family file is missing', async () => {
    missing.add('inter');
    try {
      const registry = await freshRegistry();
      const first = registry.registerInvoiceFonts(doc(), 'inter', 'en', false);
      const second = registry.registerInvoiceFonts(doc(), 'inter', 'en', true);
      expect(first.regular).toBe('Invoice-notoSans-regular');
      expect(second.embedded).toBe(true);
      expect(
        warn.mock.calls.filter((c) => (c[0] as { font?: string }).font === 'inter'),
      ).toHaveLength(1);
    } finally {
      missing.clear();
    }
  });

  it('falls back to Helvetica without Noto Sans, which PDF/A cannot embed', async () => {
    missing.add('roboto');
    missing.add('noto-sans');
    try {
      const registry = await freshRegistry();
      const fonts = registry.registerInvoiceFonts(doc(), 'roboto', 'en', true);
      expect(fonts.regular).toBe('Helvetica');
      expect(fonts.embedded).toBe(false);
    } finally {
      missing.clear();
    }
  });
});

describe('operator text fonts', () => {
  it('keeps the family for text it draws and falls back per string otherwise', () => {
    const d = doc();
    const inter = registerInvoiceFonts(d, 'inter', 'en', false);
    expect(registerInvoiceTextFonts(d, inter, 'Łódź Αθήνα Київ')).toBe(inter);
    expect(registerInvoiceTextFonts(d, inter, '東京駅').regular).toBe('Cjk-Text');
    const merriweather = registerInvoiceFonts(d, 'merriweather', 'en', false);
    expect(registerInvoiceTextFonts(d, merriweather, 'Łódź')).toBe(merriweather);
    expect(registerInvoiceTextFonts(d, merriweather, 'Αθήνα').regular).toBe(
      'Invoice-notoSans-regular',
    );
    expect(registerInvoiceTextFonts(d, HELVETICA_FONTS, 'Müller')).toBe(HELVETICA_FONTS);
    expect(registerInvoiceTextFonts(d, HELVETICA_FONTS, 'Łódź').italic).toBe(
      'Invoice-notoSans-italic',
    );
  });
});

describe('glyph coverage from the font files', () => {
  it('finds the currency signs a family lacks in its cmap', () => {
    expect(invoiceFamilyCovers('openSans', '₹')).toBe(false);
    expect(invoiceFamilyCovers('openSans', '\u202F')).toBe(false);
    expect(invoiceFamilyCovers('sourceSerif4', '₪')).toBe(false);
    expect(invoiceFamilyCovers('notoSans', '฿')).toBe(false);
    expect(invoiceFamilyCovers('openSans', '€ 1.234,56\n$')).toBe(true);
    expect(invoiceFamilyCovers('inter', '₹ ₪ ₩ ₱ ฿')).toBe(true);
    const d = doc();
    expect(registerInvoiceFonts(d, 'openSans', 'en', false).covers('₹')).toBe(false);
    expect(registerInvoiceFonts(d, 'sourceSerif4', 'en', false).covers('₪')).toBe(false);
  });

  it('falls back per string: Noto Sans, then Inter for the baht sign', () => {
    const d = doc();
    const openSans = registerInvoiceFonts(d, 'openSans', 'en', false);
    expect(registerInvoiceTextFonts(d, openSans, '-₹1,234.50')).toMatchObject({
      regular: 'Invoice-notoSans-regular',
    });
    expect(registerInvoiceTextFonts(d, openSans, '-1.234,50 ฿')).toMatchObject({
      regular: 'Invoice-inter-regular',
    });
    expect(registerInvoiceTextFonts(d, openSans, '-€1,234.50')).toBe(openSans);
  });

  // Every amount of every supported currency in every Latin invoice language and number
  // format, plus the signs and spaces the number formatting can print.
  const amounts = [
    ...new Set(
      (['en', 'de', 'es'] as const).flatMap((language) =>
        INVOICE_NUMBER_FORMATS.flatMap((format) =>
          [...SUPPORTED_CURRENCIES, 'KRW'].flatMap((currency) => [
            formatInvoiceAmount(-123456, currency, language, format),
            formatInvoiceMoney(0.125, currency, language, format, {
              fractionDigits: null,
              maxFractionDigits: 4,
              symbol: true,
            }),
          ]),
        ),
      ),
    ),
    '₹ ₪ ₩ ₱ ฿ € £ ¥',
    '1\u202F234',
    '1\u00A0234',
  ];

  it.each([...FAMILIES, 'helvetica' as const])(
    'draws every currency amount with a real glyph in %s, each face',
    async (family) => {
      const pdf = await pdfOf((d) => {
        const fonts = registerInvoiceFonts(d, family, 'en', false);
        for (const face of INVOICE_FONT_FACES) {
          for (const text of amounts) {
            d.font(registerInvoiceTextFonts(d, fonts, text)[face])
              .fontSize(8)
              .text(text);
          }
        }
      });
      const content = pdfContent(pdf);
      expect(content.missingGlyphs).toEqual([]);
      for (const sign of ['₹', '₪', '₩', '₱', '฿']) expect(content.text).toContain(sign);
    },
    30_000,
  );
});

describe('glyph coverage', () => {
  const texts = (['en', 'de', 'es'] as const).flatMap((language) => [
    ...labelTexts(INVOICE_LABELS[language]),
    '€ 1.234,56 · 12,5 % · ¿Factura? ¡Gracias! Straße Größe Übersicht Ñandú',
  ]);

  it.each(FAMILIES)(
    '%s draws every en, de and es label and the euro sign in each face',
    async (family) => {
      const pdf = await pdfOf((d) => {
        const fonts = registerInvoiceFonts(d, family, 'en', false);
        for (const face of INVOICE_FONT_FACES) {
          d.font(fonts[face]).fontSize(8);
          for (const text of texts) d.text(text);
        }
      });
      const content = pdfContent(pdf);
      expect(content.missingGlyphs).toEqual([]);
      expect(content.text).toContain('€');
      expect(content.fonts.filter((f) => !f.includes('Helvetica'))).toHaveLength(4);
    },
    30_000,
  );
});

describe('Chinese invoices', () => {
  it('print italic cells upright in Noto Sans CJK', async () => {
    const c = goldenCases().find((x) => x.name === 'zh-tw');
    if (c == null) throw new Error('missing zh-TW case');
    const base = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
    const pdf = await renderTestInvoice(c.detail, {
      settings: GOLDEN_SETTINGS,
      billTo: c.billTo,
      servicePeriod: c.servicePeriod,
      document: {
        ...base,
        font: 'inter',
        columns: base.columns.map((col) => ({
          ...col,
          format: { ...col.format, italic: true, weight: col.key === 'net' ? 'bold' : 'regular' },
        })),
      },
    });
    const fonts = new Set((pdfTextStyles(pdf)[0] ?? []).map((s) => s.font));
    expect([...fonts].some((f) => f.includes('NotoSansCJKtc-Regular'))).toBe(true);
    expect([...fonts].some((f) => /Italic|Oblique|Inter/.test(f))).toBe(false);
    expect(pdfContent(pdf).missingGlyphs).toEqual([]);
  });
});
