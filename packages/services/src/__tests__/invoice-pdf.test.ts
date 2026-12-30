// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

const { warn, settingsRows, paymentSettings } = vi.hoisted(() => ({
  warn: vi.fn(),
  settingsRows: { rows: [] as Array<{ key: string; value: unknown }> },
  paymentSettings: {
    value: {
      accountHolder: null as string | null,
      iban: null as string | null,
      bic: null as string | null,
      bankName: null as string | null,
      epcQrEnabled: true,
    },
  },
}));

vi.mock('@evtivity/database', () => ({
  client: vi.fn(() => Promise.resolve(settingsRows.rows)),
  getInvoicePaymentSettings: vi.fn(() => Promise.resolve(paymentSettings.value)),
}));

vi.mock('@evtivity/lib', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/lib')>()),
  createLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

// Noto Sans CJK subsets (OFL, fixtures/noto-sans-cjk/OFL.txt) with the same
// collection layout and PostScript names as the fonts-noto-cjk files.
vi.mock('../pdf-fonts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@evtivity/services/pdf-fonts')>()),
  CJK_FONT_FILES: {
    regular: fileURLToPath(
      new URL('./fixtures/noto-sans-cjk/NotoSansCJK-Regular-subset.ttc', import.meta.url),
    ),
    bold: fileURLToPath(
      new URL('./fixtures/noto-sans-cjk/NotoSansCJK-Bold-subset.ttc', import.meta.url),
    ),
  },
}));

import {
  INVOICE_ROW_BAND_COLOR,
  readInvoiceSeller,
  resolveInvoicePdfLanguage,
  sellerDetailLines,
} from '../invoice-pdf.service.js';
import { INVOICE_LABELS, INVOICE_LANGUAGES, describeLineItem } from '../invoice-labels.js';
import type { InvoiceDetail } from '../invoice.service.js';
import { pdfContent, pdfObjects } from './helpers/pdf-text.js';
import { renderTestInvoice } from './helpers/render-invoice.js';
import { sellerFromSnapshot } from '../invoice-layout-renderer.js';

const LINE_DEFAULTS = {
  listNetCents: null,
  listTaxCents: null,
  discountCents: 0,
  discountKind: null,
  discountPercent: null,
  discountFixedCents: null,
  discountLabel: null,
};

/** Renders the invoice as issued with the mocked settings rows and bank details. */
async function generateInvoicePdf(d: InvoiceDetail): Promise<Buffer> {
  return renderTestInvoice(d, {
    settings: Object.fromEntries(settingsRows.rows.map((row) => [row.key, row.value])),
    payment: paymentSettings.value,
  });
}

function detail(language: string): InvoiceDetail {
  const now = new Date('2026-06-04T12:00:00Z');
  return {
    invoice: {
      id: 'inv_1',
      invoiceNumber: 'INV-202606-0042',
      driverId: 'drv_1',
      status: 'issued',
      kind: 'invoice',
      memberBilled: false,
      creditedInvoiceId: null,
      creditReason: null,
      paidAt: null,
      paymentReference: null,
      amountPaidCents: 0,
      fleetId: null,
      periodStart: null,
      periodEnd: null,
      billTo: null,
      language: null,
      sentAt: null,
      emailClaimedAt: null,
      overdueNoticeSentAt: null,
      overdueNoticeClaimedAt: null,
      fleetManagersNotifiedAt: null,
      issuedAt: now,
      dueAt: now,
      currency: 'EUR',
      subtotalCents: 450,
      taxCents: 68,
      totalCents: 518,
      metadata: null,
      createdAt: now,
      updatedAt: now,
    },
    lineItems: [
      {
        id: 1,
        invoiceId: 'inv_1',
        sessionId: 'ses_1',
        paymentRecordId: null,
        description: 'Segment 1 energy charge',
        quantity: '1',
        unitPriceCents: 300,
        totalCents: 300,
        taxCents: 57,
        taxRate: '0.19',
        metadata: { kind: 'energy', segment: 1 },
        ...LINE_DEFAULTS,
        createdAt: now,
      },
      {
        id: 2,
        invoiceId: 'inv_1',
        sessionId: 'ses_1',
        paymentRecordId: null,
        description: 'Segment 2 energy charge',
        quantity: '1',
        unitPriceCents: 150,
        totalCents: 150,
        taxCents: 11,
        taxRate: '0.07',
        metadata: { kind: 'energy', segment: 2 },
        ...LINE_DEFAULTS,
        createdAt: now,
      },
    ],
    driver: { id: 'drv_1', firstName: 'Jana', lastName: 'Weber', email: null, language },
    fleet: null,
    creditedInvoice: null,
    creditNote: null,
    snapshot: null,
    taxBreakdown: [
      { taxRate: 0.07, netCents: 150, taxCents: 11, grossCents: 161 },
      { taxRate: 0.19, netCents: 300, taxCents: 57, grossCents: 357 },
    ],
  };
}

const COMPANY_NAME_ROW = { key: 'company.name', value: 'Acme Charging' };

/** Every seller field set: name, address, VAT ID, tax number, registration number, contact. */
const FULL_SELLER_ROWS = [
  COMPANY_NAME_ROW,
  { key: 'company.street', value: 'Hauptstrasse 1' },
  { key: 'company.zip', value: '10115' },
  { key: 'company.city', value: 'Berlin' },
  { key: 'company.state', value: '' },
  { key: 'company.country', value: 'DE' },
  { key: 'company.vatId', value: 'DE123456789' },
  { key: 'company.taxNumber', value: '12/345/67890' },
  { key: 'company.registrationNumber', value: 'HRB 12345' },
  { key: 'company.invoiceEmail', value: 'billing@acme.example' },
  { key: 'company.invoicePhone', value: '+49 30 1234567' },
];

beforeEach(() => {
  warn.mockClear();
  settingsRows.rows = [COMPANY_NAME_ROW];
});

function settingsOf(rows: Array<{ key: string; value: unknown }>): Record<string, unknown> {
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

describe('invoice seller', () => {
  it('reads every seller field and prints them under the name', () => {
    const seller = readInvoiceSeller(settingsOf(FULL_SELLER_ROWS));
    expect(seller.name).toBe('Acme Charging');
    expect(sellerDetailLines(seller, INVOICE_LABELS.en)).toEqual([
      'Hauptstrasse 1',
      '10115 Berlin',
      'DE',
      'VAT ID: DE123456789',
      'Tax ID: 12/345/67890',
      'Registration no.: HRB 12345',
      'billing@acme.example',
      '+49 30 1234567',
    ]);
  });

  it('prints a company tax label exactly as typed in every language, else the template label', () => {
    const seller = readInvoiceSeller({
      'company.vatId': 'DE123456789',
      'company.vatIdLabel': '',
      'company.taxNumber': '12-3456789',
      'company.taxNumberLabel': ' EIN ',
    });
    expect(seller.vatIdLabel).toBeNull();
    expect(seller.taxNumberLabel).toBe('EIN');
    for (const language of INVOICE_LANGUAGES) {
      const labels = INVOICE_LABELS[language];
      expect(sellerDetailLines(seller, labels)).toEqual([
        labels.sellerVatId.replace('{id}', 'DE123456789'),
        'EIN: 12-3456789',
      ]);
    }
    const both = readInvoiceSeller({
      'company.vatId': 'DE123456789',
      'company.vatIdLabel': 'USt-IdNr.',
      'company.taxNumber': '12/345/67890',
      'company.taxNumberLabel': 'St.-Nr.',
    });
    expect(sellerDetailLines(both, INVOICE_LABELS.zh)).toEqual([
      'USt-IdNr.: DE123456789',
      'St.-Nr.: 12/345/67890',
    ]);
    // A small invoice leaves out both lines, labelled or not.
    expect(sellerDetailLines(both, INVOICE_LABELS.en, false)).toEqual([]);
  });

  it('prints the template label of a snapshot issued before the label settings', () => {
    const seller = sellerFromSnapshot({
      name: 'Acme',
      street: null,
      zip: null,
      city: null,
      state: null,
      country: null,
      vatId: null,
      taxNumber: '12/345/67890',
      registrationNumber: null,
      email: null,
      phone: null,
    });
    expect(seller.taxNumberLabel).toBeNull();
    expect(sellerDetailLines(seller, INVOICE_LABELS.de)).toEqual(['Steuernummer: 12/345/67890']);
  });

  it('prints the VAT ID and the tax number on separate lines in the invoice language', () => {
    const seller = readInvoiceSeller(settingsOf(FULL_SELLER_ROWS));
    const lines = sellerDetailLines(seller, INVOICE_LABELS.de);
    expect(lines).toContain('USt-IdNr.: DE123456789');
    expect(lines).toContain('Steuernummer: 12/345/67890');
    expect(lines.indexOf('Steuernummer: 12/345/67890')).toBe(
      lines.indexOf('USt-IdNr.: DE123456789') + 1,
    );
  });

  it('prints only the field that is set', () => {
    const vatOnly = readInvoiceSeller({ 'company.vatId': 'DE123456789' });
    expect(sellerDetailLines(vatOnly, INVOICE_LABELS.en)).toEqual(['VAT ID: DE123456789']);
    const numberOnly = readInvoiceSeller({ 'company.taxNumber': '12/345/67890' });
    expect(sellerDetailLines(numberOnly, INVOICE_LABELS.en)).toEqual(['Tax ID: 12/345/67890']);
  });

  it('leaves out fields that are not set and falls back to EVtivity without a name', () => {
    const seller = readInvoiceSeller({
      'company.city': 'Berlin',
      'company.vatId': '  ',
      'company.taxNumber': '',
    });
    expect(seller.name).toBe('EVtivity');
    expect(sellerDetailLines(seller, INVOICE_LABELS.en)).toEqual(['Berlin']);
    expect(sellerDetailLines(readInvoiceSeller({}), INVOICE_LABELS.en)).toEqual([]);
  });

  it('draws the full seller block in the From area', async () => {
    settingsRows.rows = FULL_SELLER_ROWS;
    const { text } = pdfContent(await generateInvoicePdf(detail('en')));
    for (const line of [
      'FROM',
      'Acme Charging',
      'Hauptstrasse 1',
      '10115 Berlin',
      'VAT ID: DE123456789',
      'Tax ID: 12/345/67890',
      'Registration no.: HRB 12345',
      'billing@acme.example',
      '+49 30 1234567',
    ]) {
      expect(text).toContain(line);
    }
  });

  it('draws only the name when no other seller field is set', async () => {
    const { text } = pdfContent(await generateInvoicePdf(detail('en')));
    expect(text).toContain('FROMAcme Charging');
    expect(text).not.toContain('Tax ID');
    expect(text).not.toContain('Registration no.');
  });

  it('draws a CJK seller name in a Latin invoice with the Noto Sans CJK face', async () => {
    settingsRows.rows = [{ key: 'company.name', value: '杭州充电' }];
    const { text, fonts, missingGlyphs } = pdfContent(await generateInvoicePdf(detail('en')));
    expect(missingGlyphs).toEqual([]);
    expect(text).toContain('杭州充电');
    expect(fonts.some((font) => /NotoSansCJKsc-Regular$/.test(font))).toBe(true);
  });
});

describe('resolveInvoicePdfLanguage', () => {
  it("uses the driver's language when the PDF fonts cover it", () => {
    expect(resolveInvoicePdfLanguage('de')).toBe('de');
    expect(resolveInvoicePdfLanguage('es')).toBe('es');
    expect(resolveInvoicePdfLanguage('zh')).toBe('zh');
    expect(resolveInvoicePdfLanguage('zh')).toBe('zh');
    expect(resolveInvoicePdfLanguage('zh-TW')).toBe('zh-TW');
  });

  it('falls back to English for unknown and missing languages', () => {
    expect(resolveInvoicePdfLanguage('fr')).toBe('en');
    expect(resolveInvoicePdfLanguage(null)).toBe('en');
    expect(resolveInvoicePdfLanguage(undefined)).toBe('en');
  });
});

describe('INVOICE_LABELS', () => {
  it('has every label in all five languages', () => {
    const keys = Object.keys(INVOICE_LABELS.en).sort();
    for (const lang of INVOICE_LANGUAGES) {
      expect(Object.keys(INVOICE_LABELS[lang]).sort()).toEqual(keys);
      for (const value of Object.values(INVOICE_LABELS[lang])) {
        expect(value).not.toBe('');
      }
    }
  });
});

describe('describeLineItem', () => {
  it('labels a fleet idle fee line with its minutes in every language', () => {
    const meta = { kind: 'idleFee', idleMinutes: 25 };
    expect(describeLineItem(INVOICE_LABELS.en, 'x', meta)).toBe('Idle fee, 25 min');
    expect(describeLineItem(INVOICE_LABELS.de, 'x', meta)).toBe('Standgebühr, 25 Min.');
    for (const lang of INVOICE_LANGUAGES) {
      expect(describeLineItem(INVOICE_LABELS[lang], 'x', meta)).toContain('25');
    }
  });

  it('localizes component lines with their segment', () => {
    expect(describeLineItem(INVOICE_LABELS.de, 'x', { kind: 'idleFee' })).toBe('Standgebühr');
    expect(describeLineItem(INVOICE_LABELS.de, 'x', { kind: 'energy', segment: 2 })).toBe(
      'Abschnitt 2: Energie',
    );
  });

  it('localizes session lines with date and energy', () => {
    expect(
      describeLineItem(INVOICE_LABELS.de, 'x', {
        kind: 'session',
        sessionDate: '2026-06-04',
        energyWh: 12345,
      }),
    ).toBe('Ladevorgang 04.06.2026 (12,35 kWh)');
  });

  it('keeps the stored description without a known kind', () => {
    expect(describeLineItem(INVOICE_LABELS.de, 'Charging session', null)).toBe('Charging session');
    expect(describeLineItem(INVOICE_LABELS.de, 'Legacy', { kind: 'other' })).toBe('Legacy');
  });
});

describe('generateInvoicePdf', () => {
  it('renders German labels with Helvetica, the tax rate per line, and the per-rate tax summary', async () => {
    const { text, fonts } = pdfContent(await generateInvoicePdf(detail('de')));
    expect(fonts).toEqual(['Helvetica', 'Helvetica-Bold']);
    expect(text).toContain('RECHNUNG');
    expect(text).toContain('STEUERAUFSTELLUNG');
    expect(text).toContain('Abschnitt 1: Energie');
    expect(text).toContain('19\u00a0%');
    expect(text).toContain('7\u00a0%');
    expect(text).toContain('Nettobetrag');
    expect(text).toContain('Gesamtbetrag');
    expect(text).toContain('Gesamtbetrag5,18 \u0080'); // pdfkit writes € as WinAnsi 0x80
  });

  it('renders a credit note with its title, the credited invoice, the reason and no due date', async () => {
    const base = detail('de');
    const credited = {
      id: 'inv_1',
      invoiceNumber: 'INV-202606-0042',
      issuedAt: new Date('2026-06-04T12:00:00Z'),
      paidAt: new Date('2026-06-05T12:00:00Z'),
    };
    const creditNote: InvoiceDetail = {
      ...base,
      invoice: {
        ...base.invoice,
        id: 'cn_1',
        invoiceNumber: 'CN-202606-0001',
        kind: 'credit_note',
        creditedInvoiceId: 'inv_1',
        creditReason: 'Falscher Tarif',
        dueAt: null,
        subtotalCents: -450,
        taxCents: -68,
        totalCents: -518,
      },
      lineItems: base.lineItems.map((line) => ({
        ...line,
        unitPriceCents: -line.unitPriceCents,
        totalCents: -line.totalCents,
        taxCents: -line.taxCents,
      })),
      taxBreakdown: base.taxBreakdown.map((line) => ({
        taxRate: line.taxRate,
        netCents: -line.netCents,
        taxCents: -line.taxCents,
        grossCents: -line.grossCents,
      })),
      creditedInvoice: credited,
    };

    const { text } = pdfContent(await generateInvoicePdf(creditNote));

    const labels = INVOICE_LABELS.de;
    expect(text.startsWith(labels.creditNoteTitle)).toBe(true);
    expect(text).toContain('CN-202606-0001');
    expect(text).toContain(`${labels.creditsInvoice}INV-202606-0042`);
    expect(text).toContain(`${labels.reason}Falscher Tarif`);
    expect(text).not.toContain(labels.due);
    expect(text).toContain(labels.creditNotePaidNote);
    expect(text).toContain('Gesamtbetrag-5,18');
  });

  it('bands every second line item with the row band color', async () => {
    const hex = INVOICE_ROW_BAND_COLOR.slice(1);
    const rgb = [0, 2, 4].map((i) => String(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');
    const bands = (pdf: Buffer): number =>
      [...pdfObjects(pdf).values()].reduce(
        (sum, { stream }) => sum + (stream?.toString('latin1').split(`${rgb} scn`).length ?? 1) - 1,
        0,
      );
    const base = detail('en');
    const first = base.lineItems[0];
    if (first == null) throw new Error('fixture has no line items');
    const fiveLines: InvoiceDetail = {
      ...base,
      lineItems: [0, 1, 2, 3, 4].map((i) => ({ ...first, id: i + 1 })),
    };
    expect(bands(await generateInvoicePdf(base))).toBe(1);
    expect(bands(await generateInvoicePdf(fiveLines))).toBe(2);
  });

  it('keeps the document as issued on a credited invoice: no credit note row', async () => {
    const base = detail('en');
    const credited: InvoiceDetail = {
      ...base,
      invoice: { ...base.invoice, status: 'credited' },
      creditNote: {
        id: 'cn_1',
        invoiceNumber: 'CN-202606-0001',
        issuedAt: new Date('2026-06-06T12:00:00Z'),
        paidAt: null,
      },
    };

    const { text } = pdfContent(await generateInvoicePdf(credited));

    expect(text).toContain('INVOICE');
    expect(text).toContain('StatusIssued');
    expect(text).not.toContain('CN-202606-0001');
    expect(text).not.toContain(INVOICE_LABELS.en.creditNotePaidNote);
  });

  it.each([
    ['zh', 'sc'],
    ['zh-TW', 'tc'],
  ] as const)(
    'renders %s labels with the regional Noto Sans CJK face',
    async (language, region) => {
      const labels = INVOICE_LABELS[language];
      settingsRows.rows = FULL_SELLER_ROWS;
      const { text, fonts, missingGlyphs } = pdfContent(await generateInvoicePdf(detail(language)));

      // A character outside the fixture subset draws .notdef: regenerate the
      // subset fixtures to include the new label characters.
      expect(missingGlyphs).toEqual([]);
      // No pdf.footer row: the default footer (www.evtivity.com) is drawn in
      // Helvetica, since the footer font follows the footer text only.
      expect(fonts).toContain('Helvetica');
      expect(text).toContain('www.evtivity.com');
      const cjkFonts = fonts.filter((font) => font !== 'Helvetica');
      expect(cjkFonts).toHaveLength(2);
      expect(cjkFonts[0]).toMatch(new RegExp(`^[A-Z]{6}\\+NotoSansCJK${region}-Bold$`));
      expect(cjkFonts[1]).toMatch(new RegExp(`^[A-Z]{6}\\+NotoSansCJK${region}-Regular$`));
      expect(text).not.toContain('�');
      expect(text).not.toContain('INVOICE');
      for (const label of [
        labels.title,
        labels.billedTo,
        labels.from,
        labels.sellerVatId.replace('{id}', 'DE123456789'),
        labels.sellerTaxNumber.replace('{id}', '12/345/67890'),
        labels.registrationNumber.replace('{id}', 'HRB 12345'),
        labels.statuses.issued,
        labels.taxSummary,
        labels.netAmount,
        labels.subtotal,
        labels.total,
        labels.amountsNote,
        describeLineItem(labels, 'x', { kind: 'energy', segment: 1 }),
        describeLineItem(labels, 'x', { kind: 'energy', segment: 2 }),
      ]) {
        expect(text).toContain(label);
      }
      expect(text).toContain('Jana Weber');
      expect(text).toContain('INV-202606-0042');
      expect(text).toContain('€5.18');
      expect(warn).not.toHaveBeenCalled();
    },
  );
});

describe('generateInvoicePdf payment information', () => {
  const bank = {
    accountHolder: 'Acme Charging GmbH',
    iban: 'DE89370400440532013000',
    bic: 'COBADEFFXXX',
    bankName: 'Commerzbank',
    epcQrEnabled: true,
  };
  const noBank = { ...bank, accountHolder: null, iban: null, bic: null, bankName: null };

  afterEach(() => {
    paymentSettings.value = noBank;
  });

  it('prints the bank details and the transfer request on an open invoice', async () => {
    paymentSettings.value = bank;
    const { text } = pdfContent(await generateInvoicePdf(detail('en')));
    const labels = INVOICE_LABELS.en;
    expect(text).toContain(labels.paymentInformation);
    expect(text).toContain('IBANDE89 3704 0044 0532 0130 00');
    expect(text).toContain('BICCOBADEFFXXX');
    expect(text).toContain('Payment referenceINV-202606-0042');
    expect(text).toContain('quoting the payment reference INV-202606-0042.');
    expect(text).toContain(labels.paymentQrHint);
  });

  it('prints Paid and no bank details on a paid invoice', async () => {
    paymentSettings.value = bank;
    const base = detail('de');
    const paid: InvoiceDetail = {
      ...base,
      invoice: { ...base.invoice, status: 'paid', paidAt: base.invoice.issuedAt },
    };
    const { text } = pdfContent(await generateInvoicePdf(paid));
    expect(text).toContain(INVOICE_LABELS.de.paymentInformation);
    expect(text).toContain('per Karte bezahlt');
    expect(text).not.toContain('DE89 3704');
    expect(text).not.toContain(INVOICE_LABELS.de.paymentQrHint);
  });

  it('prints no payment block without an IBAN', async () => {
    const { text } = pdfContent(await generateInvoicePdf(detail('en')));
    expect(text).not.toContain(INVOICE_LABELS.en.paymentInformation);
  });
});

describe('generateInvoicePdf without the CJK fonts', () => {
  it('renders Chinese invoices in English and warns once', async () => {
    vi.resetModules();
    vi.doMock('@evtivity/services/pdf-fonts', async (importOriginal) => ({
      ...(await importOriginal<typeof import('@evtivity/services/pdf-fonts')>()),
      CJK_FONT_FILES: {
        regular: '/nonexistent/NotoSansCJK-Regular.ttc',
        bold: '/nonexistent/NotoSansCJK-Bold.ttc',
      },
    }));
    const service = await import('../invoice-pdf.service.js');
    const render = await import('./helpers/render-invoice.js');

    // Latin languages never read the CJK fonts.
    const german = pdfContent(await render.renderTestInvoice(detail('de')));
    expect(german.text).toContain('RECHNUNG');
    expect(warn).not.toHaveBeenCalled();

    expect(service.resolveInvoicePdfLanguage('zh')).toBe('en');
    for (const language of ['zh', 'zh-TW']) {
      const { text, fonts } = pdfContent(await render.renderTestInvoice(detail(language)));
      expect(fonts).toEqual(['Helvetica', 'Helvetica-Bold']);
      expect(text).toContain('INVOICE');
      expect(text).toContain('TAX SUMMARY');
      expect(text).toContain('Segment 2: Energy');
      expect(text).toContain('Total\u00805.18');
    }

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ files: expect.anything() as unknown }),
      'CJK fonts not found, Chinese PDFs render in English',
    );
    vi.doUnmock('@evtivity/services/pdf-fonts');
  });
});
