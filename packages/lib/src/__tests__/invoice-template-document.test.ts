// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  DEFAULT_RECIPIENT_FIELDS,
  DEFAULT_SELLER_FIELDS,
  INVOICE_BLOCKS,
  INVOICE_CUSTOM_COLUMNS,
  defaultInvoiceColumn,
  newCustomInvoiceColumn,
  INVOICE_TEMPLATE_DOCUMENT_VERSION,
  INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES,
  INVOICE_TEMPLATE_LABEL_KEYS,
  applyInvoiceLabels,
  flattenInvoiceLabels,
  invoiceTextMaxLength,
  parseInvoiceTemplateDocument,
} from '../invoice-template-document.js';
import type { InvoiceTemplateDocument } from '../invoice-template-document.js';
import { INVOICE_LABELS, INVOICE_LANGUAGES } from '../invoice-labels.js';

function copy(): InvoiceTemplateDocument {
  return structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
}

/** A stored version 1 document: today's defaults without the version 2 fields. */
function versionOne(): Record<string, unknown> {
  const stored = copy() as unknown as Record<string, unknown>;
  delete stored['pageNumber'];
  delete stored['sellerFields'];
  delete stored['recipientFields'];
  delete stored['numbering'];
  delete stored['description'];
  delete stored['rulesProfile'];
  delete stored['printFoldMarks'];
  return {
    ...stored,
    columns: (stored['columns'] as { key: string }[]).map((c) => c.key),
    version: 1,
  };
}

describe('invoice template document', () => {
  it('accepts both default documents', () => {
    expect(parseInvoiceTemplateDocument(DEFAULT_INVOICE_DOCUMENTS.classic).ok).toBe(true);
    expect(parseInvoiceTemplateDocument(DEFAULT_INVOICE_DOCUMENTS.modern).ok).toBe(true);
  });

  it('the classic default keeps the order and five columns of the invoice before templates', () => {
    const doc = DEFAULT_INVOICE_DOCUMENTS.classic;
    expect(doc.style).toBe('classic');
    expect(doc.columns.map((c) => c.key)).toEqual([
      'description',
      'quantity',
      'unitPrice',
      'taxRate',
      'net',
    ]);
    expect(doc.blocks.map((b) => b.type)).toEqual([
      'introText',
      'sessionTable',
      'taxSummary',
      'totals',
      'creditNoteReference',
      'paymentDetails',
      'paymentQr',
      'closingText',
    ]);
    expect(doc.numberFormat).toBe('language');
    expect(DEFAULT_INVOICE_DOCUMENTS.modern.style).toBe('modern');
  });

  it('copies every code label of every language into the defaults', () => {
    for (const language of INVOICE_LANGUAGES) {
      expect(DEFAULT_INVOICE_DOCUMENTS.classic.labels[language]).toEqual(
        flattenInvoiceLabels(INVOICE_LABELS[language]),
      );
    }
    expect(INVOICE_TEMPLATE_LABEL_KEYS).toContain('statuses.issued');
    expect(INVOICE_TEMPLATE_LABEL_KEYS).toContain('columns.energyKwh');
    expect(INVOICE_TEMPLATE_LABEL_KEYS).not.toContain('locale');
  });

  it('refuses an unknown key', () => {
    const parsed = parseInvoiceTemplateDocument({ ...copy(), html: '<p>x</p>' });
    expect(parsed.ok).toBe(false);
  });

  it('refuses an unknown block and a duplicate block', () => {
    const unknown = copy() as unknown as { blocks: Array<{ type: string; visible: boolean }> };
    unknown.blocks[0] = { type: 'script', visible: true };
    expect(parseInvoiceTemplateDocument(unknown).ok).toBe(false);
    const duplicate = copy();
    duplicate.blocks[0] = { type: 'sessionTable', visible: true };
    expect(parseInvoiceTemplateDocument(duplicate).ok).toBe(false);
    expect(INVOICE_BLOCKS).toHaveLength(8);
  });

  it('refuses a color that is not #rrggbb in lower case', () => {
    for (const color of ['#FFF', 'red', '#12345G', '#AABBCC', 'url(x)']) {
      expect(parseInvoiceTemplateDocument({ ...copy(), accentColor: color }).ok).toBe(false);
    }
  });

  it('refuses a missing language, an unknown label and a label over 300 characters', () => {
    const missing = copy() as unknown as { labels: Record<string, unknown> };
    delete missing.labels['de'];
    expect(parseInvoiceTemplateDocument(missing).ok).toBe(false);
    const unknown = copy() as unknown as { labels: { en: Record<string, string> } };
    unknown.labels.en['evil'] = 'x';
    expect(parseInvoiceTemplateDocument(unknown).ok).toBe(false);
    const long = copy();
    long.labels.en.title = 'x'.repeat(301);
    expect(parseInvoiceTemplateDocument(long).ok).toBe(false);
  });

  it('names every text over its limit, and accepts each at its limit', () => {
    const filled = (extra: number): InvoiceTemplateDocument => {
      const doc = copy();
      const custom = newCustomInvoiceColumn('custom2');
      const text = (subject: string): string => 'x'.repeat(invoiceTextMaxLength(subject) + extra);
      custom.text = text('custom2.text');
      custom.label.zh = text('zh.custom2');
      doc.columns = [defaultInvoiceColumn('description'), custom];
      doc.description.separator = text('description.separator');
      doc.labels.de['columns.net'] = text('de.columns.net');
      doc.texts.es.zeroRateNote = text('es.zeroRateNote');
      // Two runs that are each within the limit: it counts the whole text.
      doc.texts.en.closing = [
        {
          type: 'paragraph',
          children: [{ text: text('en.closing').slice(1) }, { text: 'y', bold: true }],
        },
      ];
      return doc;
    };
    expect(parseInvoiceTemplateDocument(filled(0)).ok).toBe(true);
    const long = parseInvoiceTemplateDocument(filled(1));
    expect(long.ok ? [] : [...long.problems].sort()).toEqual([
      'text_too_long:custom2.text',
      'text_too_long:de.columns.net',
      'text_too_long:description.separator',
      'text_too_long:en.closing',
      'text_too_long:es.zeroRateNote',
      'text_too_long:zh.custom2',
    ]);
  });

  it('names a text once when one run alone is over the limit', () => {
    const doc = copy();
    doc.texts.en.intro = [{ type: 'paragraph', children: [{ text: 'x'.repeat(2001) }] }];
    expect(parseInvoiceTemplateDocument(doc)).toEqual({
      ok: false,
      problems: ['text_too_long:en.intro'],
    });
  });

  it('refuses a document over 64 KiB', () => {
    const big = copy();
    big.texts.en.intro = Array.from({ length: 60 }, () => ({
      type: 'paragraph' as const,
      children: [{ text: 'x'.repeat(30) }],
    }));
    for (const language of INVOICE_LANGUAGES) {
      big.texts[language].zeroRateNote = 'y'.repeat(500);
      big.labels[language].amountsNote = 'z'.repeat(300);
    }
    // Inflate past the limit with labels of every language.
    for (const language of INVOICE_LANGUAGES) {
      for (const key of INVOICE_TEMPLATE_LABEL_KEYS.slice(0, 50)) {
        big.labels[language][key] = 'w'.repeat(300);
      }
    }
    expect(JSON.stringify(big).length).toBeGreaterThan(INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES);
    expect(parseInvoiceTemplateDocument(big)).toEqual({
      ok: false,
      problems: ['document_too_large'],
    });
  });

  it('refuses fewer than 2 or more than 10 columns and a duplicate column', () => {
    const keys = (...k: Parameters<typeof defaultInvoiceColumn>[0][]) =>
      k.map(defaultInvoiceColumn);
    expect(parseInvoiceTemplateDocument({ ...copy(), columns: keys('net') }).ok).toBe(false);
    expect(
      parseInvoiceTemplateDocument({ ...copy(), columns: keys('description', 'net') }).ok,
    ).toBe(true);
    expect(
      parseInvoiceTemplateDocument({
        ...copy(),
        columns: keys(
          'description',
          'date',
          'site',
          'station',
          'quantity',
          'unitPrice',
          'taxRate',
          'tax',
          'net',
          'gross',
          'tariff',
        ),
      }).ok,
    ).toBe(false);
    expect(
      parseInvoiceTemplateDocument({ ...copy(), columns: keys('description', 'net', 'net') }).ok,
    ).toBe(false);
  });

  it('refuses a version 1 column list in a version 2 document', () => {
    expect(
      parseInvoiceTemplateDocument({ ...copy(), columns: ['description', 'quantity', 'net'] }).ok,
    ).toBe(false);
  });

  it.each([
    ['a weight of 0', { width: 0 }],
    ['a weight of 11', { width: 11 }],
    ['a weight that is not whole', { width: 2.5 }],
    ['an unknown alignment', { align: 'justify' }],
    [
      '5 decimals',
      {
        format: {
          weight: 'regular',
          size: 'normal',
          decimals: 5,
          showUnit: true,
          italic: false,
          underline: false,
        },
      },
    ],
    [
      'an unknown weight',
      {
        format: {
          weight: 'black',
          size: 'normal',
          decimals: null,
          showUnit: true,
          italic: false,
          underline: false,
        },
      },
    ],
    [
      'an unknown size',
      {
        format: {
          weight: 'bold',
          size: 'huge',
          decimals: null,
          showUnit: true,
          italic: false,
          underline: false,
        },
      },
    ],
    [
      'an italic switch that is not a boolean',
      {
        format: {
          weight: 'bold',
          size: 'normal',
          decimals: null,
          showUnit: true,
          italic: 'yes',
          underline: false,
        },
      },
    ],
    [
      'an unknown format field',
      {
        format: {
          weight: 'bold',
          size: 'normal',
          decimals: null,
          showUnit: true,
          strike: true,
        },
      },
    ],
    ['a custom text on a standard column', { text: '{{station}}' }],
    ['an unknown column key', { key: 'iban' }],
  ])('refuses a column with %s', (_name, change) => {
    const doc = copy() as unknown as { columns: Record<string, unknown>[] };
    doc.columns[1] = { ...doc.columns[1], ...change };
    expect(parseInvoiceTemplateDocument(doc).ok).toBe(false);
  });

  it('reads a column format saved before italic and underline as upright and not underlined', () => {
    const doc = JSON.parse(JSON.stringify(copy())) as {
      columns: { format: Record<string, unknown> }[];
    };
    for (const column of doc.columns) {
      delete column.format['italic'];
      delete column.format['underline'];
    }
    const parsed = parseInvoiceTemplateDocument(doc);
    if (!parsed.ok) throw new Error(parsed.problems.join());
    expect(parsed.document.columns.map((c) => [c.format.italic, c.format.underline])).toEqual(
      doc.columns.map(() => [false, false]),
    );
    expect(parsed.document).toEqual(copy());
  });

  it('round-trips column widths, alignment, formats and the custom column', () => {
    const doc = copy();
    const custom = { ...newCustomInvoiceColumn(), text: 'Ref {{transactionId}}', width: 3 };
    doc.columns = [
      { ...defaultInvoiceColumn('description'), width: 6, align: 'center' },
      {
        ...defaultInvoiceColumn('quantity'),
        format: {
          weight: 'bold',
          size: 'small',
          decimals: 2,
          showUnit: false,
          italic: true,
          underline: true,
        },
      },
      custom,
      defaultInvoiceColumn('taxRate'),
      defaultInvoiceColumn('net'),
    ];
    doc.description = { parts: ['transactionId', 'station', 'energy'], separator: ' | ' };
    const parsed = parseInvoiceTemplateDocument(JSON.parse(JSON.stringify(doc)));
    expect(parsed).toEqual({ ok: true, document: doc });
  });

  it('round-trips five custom columns, each with its own caption, text and format', () => {
    const doc = copy();
    const customs = INVOICE_CUSTOM_COLUMNS.map((key, i) => {
      const column = newCustomInvoiceColumn(key);
      return {
        ...column,
        label: { ...column.label, en: `REF ${String(i + 1)}` },
        text: `{{transactionId}} ${String(i + 1)}`,
        width: i === 0 ? ('auto' as const) : i + 1,
        format: {
          ...column.format,
          weight: i % 2 === 0 ? ('bold' as const) : ('regular' as const),
        },
      };
    });
    doc.columns = [defaultInvoiceColumn('description'), ...customs, defaultInvoiceColumn('net')];
    const parsed = parseInvoiceTemplateDocument(JSON.parse(JSON.stringify(doc)));
    expect(parsed).toEqual({ ok: true, document: doc });
    expect(customs.map((c) => c.key)).toEqual([
      'custom',
      'custom2',
      'custom3',
      'custom4',
      'custom5',
    ]);
  });

  it('refuses a custom column key twice, an unknown custom key and more than 10 columns', () => {
    const twice = copy();
    twice.columns.push(newCustomInvoiceColumn('custom2'), newCustomInvoiceColumn('custom2'));
    expect(parseInvoiceTemplateDocument(twice).ok).toBe(false);
    const unknown = copy() as unknown as { columns: Record<string, unknown>[] };
    unknown.columns.push({ ...newCustomInvoiceColumn(), key: 'custom6' });
    expect(parseInvoiceTemplateDocument(unknown).ok).toBe(false);
    const eleven = copy();
    eleven.columns = [
      ...(['description', 'quantity', 'unitPrice', 'taxRate', 'net', 'tax'] as const).map(
        defaultInvoiceColumn,
      ),
      ...INVOICE_CUSTOM_COLUMNS.map((key) => newCustomInvoiceColumn(key)),
    ];
    expect(parseInvoiceTemplateDocument(eleven).ok).toBe(false);
    eleven.columns.splice(5, 1);
    expect(parseInvoiceTemplateDocument(eleven).ok).toBe(true);
  });

  it('reads a document saved with the one custom column unchanged', () => {
    const stored = JSON.stringify({
      ...copy(),
      columns: [
        defaultInvoiceColumn('description'),
        { ...newCustomInvoiceColumn(), text: 'Ref {{transactionId}}' },
        defaultInvoiceColumn('net'),
      ],
    });
    const parsed = parseInvoiceTemplateDocument(JSON.parse(stored));
    if (!parsed.ok) throw new Error(parsed.problems.join());
    expect(parsed.document).toEqual(JSON.parse(stored));
  });

  it('refuses a custom column without a label in every language or with a text over 500 characters', () => {
    const doc = copy() as unknown as { columns: Record<string, unknown>[] };
    const custom = newCustomInvoiceColumn() as unknown as Record<string, unknown>;
    const label = { ...(custom['label'] as Record<string, string>) };
    delete label['zh-TW'];
    doc.columns.push({ ...custom, label });
    expect(parseInvoiceTemplateDocument(doc).ok).toBe(false);
    doc.columns[doc.columns.length - 1] = { ...custom, text: 'x'.repeat(501) };
    expect(parseInvoiceTemplateDocument(doc).ok).toBe(false);
    doc.columns[doc.columns.length - 1] = { ...custom, text: 'x'.repeat(500) };
    expect(parseInvoiceTemplateDocument(doc).ok).toBe(true);
  });

  it.each([
    ['no part', { parts: [], separator: ' · ' }],
    ['a part twice', { parts: ['date', 'date'], separator: ' · ' }],
    ['an unknown part', { parts: ['iban'], separator: ' · ' }],
    ['a separator over 10 characters', { parts: ['date'], separator: ' -------- ' + '-' }],
    ['an unknown key', { parts: ['date'], separator: ' · ', bold: true }],
  ])('refuses a description with %s', (_name, description) => {
    expect(parseInvoiceTemplateDocument({ ...copy(), description }).ok).toBe(false);
  });

  it('lays template labels over the code labels', () => {
    const labels = applyInvoiceLabels(INVOICE_LABELS.en, {
      title: 'BILL',
      'statuses.issued': 'Open',
      'columns.net': 'NET',
    });
    expect(labels.title).toBe('BILL');
    expect(labels.statuses.issued).toBe('Open');
    expect(labels.columns.net).toBe('NET');
    expect(labels.locale).toBe('en-US');
    expect(INVOICE_LABELS.en.title).toBe('INVOICE');
  });
});

describe('invoice template document version 2', () => {
  it('prints no fold marks by default and reads a document saved before the option', () => {
    expect(DEFAULT_INVOICE_DOCUMENTS.classic.printFoldMarks).toBe(false);
    expect(DEFAULT_INVOICE_DOCUMENTS.modern.printFoldMarks).toBe(false);
    const stored = copy() as unknown as Record<string, unknown>;
    delete stored['printFoldMarks'];
    const parsed = parseInvoiceTemplateDocument(stored);
    expect(parsed.ok && parsed.document.printFoldMarks).toBe(false);
    const on = parseInvoiceTemplateDocument({ ...copy(), printFoldMarks: true });
    expect(on.ok && on.document.printFoldMarks).toBe(true);
    expect(parseInvoiceTemplateDocument({ ...copy(), printFoldMarks: 'yes' }).ok).toBe(false);
    const v1 = parseInvoiceTemplateDocument(versionOne());
    expect(v1.ok && v1.document.printFoldMarks).toBe(false);
    expect(parseInvoiceTemplateDocument({ ...versionOne(), printFoldMarks: true }).ok).toBe(false);
  });

  it('has a number label in every invoice language', () => {
    expect(INVOICE_TEMPLATE_LABEL_KEYS).toContain('documentNumber');
    for (const language of INVOICE_LANGUAGES) {
      expect(INVOICE_LABELS[language].documentNumber.trim()).not.toBe('');
    }
    expect(INVOICE_LABELS.de.documentNumber).toBe('Nummer');
  });

  it("the defaults are version 2 with page numbers top right and today's field order", () => {
    expect(INVOICE_TEMPLATE_DOCUMENT_VERSION).toBe(2);
    const doc = DEFAULT_INVOICE_DOCUMENTS.classic;
    expect(doc.version).toBe(2);
    expect(doc.pageNumber).toEqual({ position: 'topRight' });
    expect(doc.sellerFields).toEqual([
      { field: 'address', visible: true, placement: 'seller' },
      { field: 'vatId', visible: true, placement: 'seller' },
      { field: 'taxNumber', visible: true, placement: 'seller' },
      { field: 'registrationNumber', visible: true, placement: 'seller' },
      { field: 'email', visible: true, placement: 'seller' },
      { field: 'phone', visible: true, placement: 'seller' },
    ]);
    expect(doc.recipientFields).toEqual([
      { field: 'street', visible: true },
      { field: 'postalCodeCity', visible: true },
      { field: 'state', visible: true },
      { field: 'country', visible: true },
      { field: 'email', visible: true },
      { field: 'taxId', visible: true },
      { field: 'viaFleet', visible: true },
    ]);
    expect(DEFAULT_SELLER_FIELDS).toEqual(doc.sellerFields);
    expect(DEFAULT_RECIPIENT_FIELDS).toEqual(doc.recipientFields);
    expect(DEFAULT_INVOICE_DOCUMENTS.modern.sellerFields).toEqual(doc.sellerFields);
  });

  it("numbers with today's format by default", () => {
    expect(DEFAULT_INVOICE_DOCUMENTS.classic.numbering).toEqual({
      invoicePattern: 'INV-{YYYY}{MM}-{SEQ:4}',
      creditNotePattern: 'CN-{YYYY}{MM}-{SEQ:4}',
      reset: 'never',
      startAt: 1,
    });
    expect(DEFAULT_INVOICE_DOCUMENTS.modern.numbering).toEqual(
      DEFAULT_INVOICE_DOCUMENTS.classic.numbering,
    );
  });

  it('checks the invoice rules of the company country by default', () => {
    expect(DEFAULT_INVOICE_DOCUMENTS.classic.rulesProfile).toBe('auto');
    expect(DEFAULT_INVOICE_DOCUMENTS.modern.rulesProfile).toBe('auto');
    const parsed = parseInvoiceTemplateDocument(versionOne());
    expect(parsed.ok && parsed.document.rulesProfile).toBe('auto');
  });

  it('round-trips a chosen rules profile and refuses an unknown one or none', () => {
    const chosen = { ...copy(), rulesProfile: 'de' as const };
    expect(parseInvoiceTemplateDocument(chosen)).toEqual({ ok: true, document: chosen });
    expect(parseInvoiceTemplateDocument({ ...copy(), rulesProfile: 'fr' }).ok).toBe(false);
    const missing = copy() as unknown as Record<string, unknown>;
    delete missing['rulesProfile'];
    expect(parseInvoiceTemplateDocument(missing).ok).toBe(false);
    expect(parseInvoiceTemplateDocument({ ...versionOne(), rulesProfile: 'de' }).ok).toBe(false);
  });

  it('round-trips a changed numbering and refuses an unknown numbering key', () => {
    const changed = copy();
    changed.numbering = {
      invoicePattern: 'RE-{YYYY}-{SEQ:5}',
      creditNotePattern: 'GS-{YYYY}-{SEQ:5}',
      reset: 'yearly',
      startAt: 100,
    };
    expect(parseInvoiceTemplateDocument(changed)).toEqual({ ok: true, document: changed });
    const extra = { ...copy(), numbering: { ...changed.numbering, prefix: 'X' } };
    expect(parseInvoiceTemplateDocument(extra).ok).toBe(false);
    const missing = copy() as unknown as Record<string, unknown>;
    delete missing['numbering'];
    expect(parseInvoiceTemplateDocument(missing).ok).toBe(false);
  });

  it('reads version 1 columns as column objects with the version 1 widths, alignment and format', () => {
    const parsed = parseInvoiceTemplateDocument({
      ...versionOne(),
      columns: ['net', 'description', 'quantity', 'taxRate', 'tariff'],
    });
    if (!parsed.ok) throw new Error(parsed.problems.join());
    expect(parsed.document.columns).toEqual([
      {
        key: 'net',
        width: 'auto',
        align: 'right',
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
        key: 'description',
        width: 'auto',
        align: 'left',
        format: {
          weight: 'regular',
          size: 'normal',
          decimals: null,
          showUnit: false,
          italic: false,
          underline: false,
        },
      },
      {
        key: 'quantity',
        width: 'auto',
        align: 'right',
        format: {
          weight: 'regular',
          size: 'normal',
          decimals: null,
          showUnit: false,
          italic: false,
          underline: false,
        },
      },
      {
        key: 'taxRate',
        width: 'auto',
        align: 'right',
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
        key: 'tariff',
        width: 'auto',
        align: 'left',
        format: {
          weight: 'regular',
          size: 'normal',
          decimals: null,
          showUnit: false,
          italic: false,
          underline: false,
        },
      },
    ]);
    expect(parsed.document.description).toEqual({ parts: ['summary', 'place'], separator: ' · ' });
  });

  it('reads a version 1 document as version 2 with the defaults', () => {
    const parsed = parseInvoiceTemplateDocument(versionOne());
    expect(parsed).toEqual({ ok: true, document: DEFAULT_INVOICE_DOCUMENTS.classic });
  });

  it('refuses a version 1 document that carries a version 2 field', () => {
    const parsed = parseInvoiceTemplateDocument({
      ...versionOne(),
      pageNumber: { position: 'bottomLeft' },
    });
    expect(parsed.ok).toBe(false);
  });

  it('refuses a version 2 document without its fields', () => {
    const missing = copy() as unknown as Record<string, unknown>;
    delete missing['pageNumber'];
    expect(parseInvoiceTemplateDocument(missing).ok).toBe(false);
  });

  it('round-trips a changed version 2 document', () => {
    const changed = copy();
    changed.pageNumber = { position: 'bottomLeft' };
    changed.sellerFields = [
      { field: 'phone', visible: true, placement: 'footer' },
      { field: 'address', visible: true, placement: 'seller' },
      { field: 'vatId', visible: false, placement: 'seller' },
      { field: 'taxNumber', visible: true, placement: 'seller' },
      { field: 'registrationNumber', visible: true, placement: 'footer' },
      { field: 'email', visible: true, placement: 'seller' },
    ];
    changed.recipientFields = [...changed.recipientFields].reverse();
    const parsed = parseInvoiceTemplateDocument(JSON.parse(JSON.stringify(changed)));
    expect(parsed).toEqual({ ok: true, document: changed });
  });

  it('refuses an unknown page number position, field or placement, and unknown keys', () => {
    const position = copy() as unknown as { pageNumber: { position: string } };
    position.pageNumber.position = 'middle';
    expect(parseInvoiceTemplateDocument(position).ok).toBe(false);
    const extraKey = copy() as unknown as { pageNumber: Record<string, unknown> };
    extraKey.pageNumber['size'] = 9;
    expect(parseInvoiceTemplateDocument(extraKey).ok).toBe(false);
    const field = copy() as unknown as { sellerFields: Array<Record<string, unknown>> };
    field.sellerFields[0] = { field: 'website', visible: true, placement: 'seller' };
    expect(parseInvoiceTemplateDocument(field).ok).toBe(false);
    const placement = copy() as unknown as { sellerFields: Array<Record<string, unknown>> };
    placement.sellerFields[0] = { field: 'address', visible: true, placement: 'header' };
    expect(parseInvoiceTemplateDocument(placement).ok).toBe(false);
    const recipientExtra = copy() as unknown as {
      recipientFields: Array<Record<string, unknown>>;
    };
    recipientExtra.recipientFields[0] = { field: 'street', visible: true, placement: 'footer' };
    expect(parseInvoiceTemplateDocument(recipientExtra).ok).toBe(false);
    expect(parseInvoiceTemplateDocument({ ...copy(), version: 3 }).ok).toBe(false);
  });

  it('refuses a missing or duplicate seller or recipient field', () => {
    const duplicate = copy();
    duplicate.sellerFields[1] = { field: 'address', visible: true, placement: 'seller' };
    expect(parseInvoiceTemplateDocument(duplicate).ok).toBe(false);
    const missing = copy();
    missing.sellerFields = missing.sellerFields.slice(1);
    expect(parseInvoiceTemplateDocument(missing).ok).toBe(false);
    const recipientDuplicate = copy();
    recipientDuplicate.recipientFields[1] = { field: 'street', visible: true };
    expect(parseInvoiceTemplateDocument(recipientDuplicate).ok).toBe(false);
    const recipientMissing = copy();
    recipientMissing.recipientFields = recipientMissing.recipientFields.slice(1);
    expect(parseInvoiceTemplateDocument(recipientMissing).ok).toBe(false);
  });
});
