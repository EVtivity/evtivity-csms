// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { DEFAULT_INVOICE_DOCUMENTS } from '../invoice-template-document.js';
import type { InvoiceTemplateDocument } from '../invoice-template-document.js';
import { plainRichText } from '../invoice-rich-text.js';
import {
  accentHidesText,
  contrastOnWhite,
  invoiceTextRunProblem,
  templateSaveProblems,
  templateSaveWarnings,
} from '../invoice-template-rules.js';

function copy(): InvoiceTemplateDocument {
  return structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
}

describe('invoice template save rules', () => {
  it('accepts the defaults', () => {
    expect(templateSaveProblems(DEFAULT_INVOICE_DOCUMENTS.classic, false)).toEqual([]);
    expect(templateSaveProblems(DEFAULT_INVOICE_DOCUMENTS.modern, false)).toEqual([]);
  });

  it.each(['sessionTable', 'taxSummary', 'totals', 'paymentDetails', 'creditNoteReference'])(
    'refuses hiding the locked block %s',
    (type) => {
      const doc = copy();
      doc.blocks = doc.blocks.map((b) => (b.type === type ? { ...b, visible: false } : b));
      expect(templateSaveProblems(doc, false)).toEqual([`locked_block_hidden:${type}`]);
    },
  );

  it('lets the texts and the QR code hide', () => {
    const doc = copy();
    doc.blocks = doc.blocks.map((b) =>
      ['introText', 'closingText', 'paymentQr'].includes(b.type) ? { ...b, visible: false } : b,
    );
    expect(templateSaveProblems(doc, false)).toEqual([]);
  });

  it.each(['description', 'quantity', 'net', 'taxRate'] as const)(
    'refuses removing the locked column %s',
    (column) => {
      const doc = copy();
      doc.columns = ['description', 'quantity', 'unitPrice', 'taxRate', 'net', 'tax'].filter(
        (c) => c !== column,
      ) as InvoiceTemplateDocument['columns'];
      expect(templateSaveProblems(doc, false)).toEqual([`locked_column_missing:${column}`]);
    },
  );

  it('refuses seller details on the letterhead without a letterhead', () => {
    const doc = { ...copy(), letterheadCarriesSellerDetails: true };
    expect(templateSaveProblems(doc, false)).toEqual(['seller_details_need_letterhead']);
    expect(templateSaveProblems(doc, true)).toEqual([]);
    expect(templateSaveWarnings(doc, true)).toContain('seller_details_on_letterhead');
  });

  it('allows the listed variables and refuses others, helpers and raw output', () => {
    expect(invoiceTextRunProblem('Dear {{customerName}}, invoice {{invoiceNumber}}')).toBeNull();
    expect(invoiceTextRunProblem('{{#if fleetName}}via {{fleetName}}{{/if}}')).toBeNull();
    expect(invoiceTextRunProblem('{{password}}')).toBe('unknown_variable');
    expect(invoiceTextRunProblem('{{{customerName}}}')).toBe('raw_variable');
    expect(invoiceTextRunProblem('{{lookup this "x"}}')).toBe('template_not_allowed');
    expect(invoiceTextRunProblem('{{> partial}}')).toBe('template_not_allowed');
    expect(invoiceTextRunProblem('{{constructor.name}}')).toBe('template_not_allowed');
    expect(invoiceTextRunProblem('{{unclosed')).toBe('template_not_allowed');
    const doc = copy();
    doc.texts.de.intro = plainRichText('Hallo {{secret}}');
    expect(templateSaveProblems(doc, false)).toEqual(['unknown_variable:de.intro']);
  });

  it('refuses a blank label of a locked block or column', () => {
    for (const blank of ['', '   ']) {
      const doc = copy();
      doc.labels.en.total = blank;
      doc.labels.de['columns.net'] = blank;
      doc.labels['zh-TW']['columns.taxRate'] = blank;
      expect(templateSaveProblems(doc, false)).toEqual([
        'label_empty:en.total',
        'label_empty:de.columns.net',
        'label_empty:zh-TW.columns.taxRate',
      ]);
    }
  });

  it('refuses a blank caption', () => {
    for (const blank of ['', '\t \n']) {
      const doc = copy();
      doc.labels.en.taxSummary = blank;
      doc.labels.es.creditNoteTitle = blank;
      expect(templateSaveProblems(doc, false)).toEqual([
        'label_empty:en.taxSummary',
        'label_empty:es.creditNoteTitle',
      ]);
    }
  });

  it('refuses an accent that hides header text', () => {
    for (const accentColor of ['#ffffff', '#cbd5e1']) {
      const modern = { ...structuredClone(DEFAULT_INVOICE_DOCUMENTS.modern), accentColor };
      expect(templateSaveProblems(modern, false)).toEqual(['accent_low_contrast']);
      expect(templateSaveWarnings(modern, true)).not.toContain('accent_low_contrast');
      // Classic prints no text in the accent, so any accent is allowed there.
      expect(templateSaveProblems({ ...copy(), accentColor }, false)).toEqual([]);
    }
    expect(accentHidesText({ ...DEFAULT_INVOICE_DOCUMENTS.modern, accentColor: '#767676' })).toBe(
      false,
    );
    expect(accentHidesText({ ...DEFAULT_INVOICE_DOCUMENTS.modern, accentColor: '#777777' })).toBe(
      true,
    );
  });

  it('accepts the default accents', () => {
    for (const doc of Object.values(DEFAULT_INVOICE_DOCUMENTS)) {
      expect(accentHidesText(doc)).toBe(false);
      expect(templateSaveProblems(doc, false)).toEqual([]);
    }
  });

  it('warns on an empty zero rate note and a DIN preset', () => {
    expect(contrastOnWhite('#000000')).toBeCloseTo(21, 0);
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1, 5);
    const doc = { ...copy(), accentColor: '#ffff00', addressPreset: 'din5008A' as const };
    const warnings = templateSaveWarnings(doc, true);
    expect(warnings).toContain('din_preset_unverified');
    expect(warnings).toContain('zero_rate_note_empty:en,de,es,zh,zh-TW');
    const fine = copy();
    for (const language of ['en', 'de', 'es', 'zh', 'zh-TW'] as const) {
      fine.texts[language].zeroRateNote = 'Exempt';
    }
    expect(templateSaveWarnings(fine, true)).toEqual([]);
  });

  it('names only the empty languages, in one warning', () => {
    const doc = copy();
    for (const language of ['en', 'es', 'zh'] as const) doc.texts[language].zeroRateNote = 'Exempt';
    expect(templateSaveWarnings(doc, true).filter((w) => w.startsWith('zero_rate'))).toEqual([
      'zero_rate_note_empty:de,zh-TW',
    ]);
  });

  it('does not ask for an exemption note while no tariff bills at 0 % tax', () => {
    expect(templateSaveWarnings(copy(), false)).toEqual([]);
  });
});
