// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  defaultInvoiceColumn,
  newCustomInvoiceColumn,
} from '../invoice-template-document.js';
import type { InvoiceTemplateDocument } from '../invoice-template-document.js';
import { plainRichText } from '../invoice-rich-text.js';
import {
  accentHidesText,
  contrastOnWhite,
  invoiceTextRunProblem,
  splitTemplateCodesByLanguage,
  templateSaveProblems,
  templateSaveWarnings,
} from '../invoice-template-rules.js';
import type { InvoiceTemplateFacts } from '../invoice-rules/index.js';

const NONE: InvoiceTemplateFacts = { zeroRateTariffActive: false, currency: 'EUR' };
const ZERO: InvoiceTemplateFacts = { zeroRateTariffActive: true, currency: 'EUR' };

function copy(): InvoiceTemplateDocument {
  return structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
}

describe('invoice template save rules', () => {
  it('accepts the defaults', () => {
    expect(templateSaveProblems(DEFAULT_INVOICE_DOCUMENTS.classic, false, 'DE', NONE)).toEqual([]);
    expect(templateSaveProblems(DEFAULT_INVOICE_DOCUMENTS.modern, false, 'DE', NONE)).toEqual([]);
  });

  it.each([
    ['sessionTable', ['rules_missing:serviceType', 'rules_missing:quantity']],
    ['taxSummary', ['rules_missing:netPerRate']],
    ['creditNoteReference', ['rules_missing:creditNoteReference']],
    ['totals', []],
    ['paymentDetails', []],
  ] as const)('checks hiding the block %s against the German rules', (type, problems) => {
    const doc = copy();
    doc.blocks = doc.blocks.map((b) => (b.type === type ? { ...b, visible: false } : b));
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual(problems);
  });

  it('refuses a text over its limit and files a language text under its language', () => {
    const doc = copy();
    doc.description.separator = ' '.repeat(11);
    doc.texts.de.zeroRateNote = 'x'.repeat(501);
    const problems = templateSaveProblems(doc, false, 'DE', NONE);
    expect([...problems].sort()).toEqual([
      'text_too_long:de.zeroRateNote',
      'text_too_long:description.separator',
    ]);
    const split = splitTemplateCodesByLanguage(problems, doc);
    expect(split.general).toEqual(['text_too_long:description.separator']);
    expect(split.byLanguage.de).toEqual(['text_too_long:de.zeroRateNote']);
  });

  it('leaves the other schema problems to the parse of the save', () => {
    const doc = copy();
    doc.numbering.startAt = Number.NaN;
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([
      'numbering_start_invalid:startAt',
    ]);
  });

  it('only warns about the rules of the General profile', () => {
    const doc = copy();
    doc.blocks = doc.blocks.map((b) => (b.type === 'sessionTable' ? { ...b, visible: false } : b));
    expect(templateSaveProblems(doc, false, 'US', NONE)).toEqual([]);
    expect(templateSaveWarnings(doc, 'US', NONE)).toEqual([
      'rules_warning:businessLocation',
      'rules_warning:quantity',
      'rules_warning:unitPrice',
      'rules_warning:evseId',
    ]);
    expect(templateSaveWarnings(copy(), null, NONE)).toEqual(['rules_warning:evseId']);
  });

  it("takes the template's rules profile over the company country", () => {
    const doc = { ...copy(), rulesProfile: 'eu' as const };
    doc.blocks = doc.blocks.map((b) => (b.type === 'taxSummary' ? { ...b, visible: false } : b));
    expect(templateSaveProblems(doc, false, 'US', NONE)).toEqual(['rules_missing:netPerRate']);
    expect(templateSaveProblems({ ...doc, rulesProfile: 'general' }, false, 'DE', NONE)).toEqual(
      [],
    );
  });

  it('warns about a warn item of the profile', () => {
    const doc = copy();
    doc.columns = (['description', 'quantity', 'taxRate', 'net'] as const).map(
      defaultInvoiceColumn,
    );
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([]);
    expect(templateSaveWarnings(doc, 'DE', NONE)).toEqual(['rules_warning:unitPrice']);
  });

  it('refuses a numbering with a problem, naming the pattern field', () => {
    const doc = copy();
    doc.numbering = {
      ...doc.numbering,
      invoicePattern: 'RE {SEQ}',
      creditNotePattern: 'GS-{YYYY}-{SEQ}',
      reset: 'monthly',
    };
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([
      'numbering_invalid_character:invoicePattern',
      'numbering_reset_needs_month:creditNotePattern',
    ]);
    doc.numbering = {
      ...doc.numbering,
      invoicePattern: 'CN-{YYYY}{MM}-{SEQ:5}',
      creditNotePattern: 'CN-{YYYY}{MM}-{SEQ:4}',
      reset: 'never',
    };
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual(['numbering_patterns_overlap']);
  });

  it('lets the texts and the QR code hide', () => {
    const doc = copy();
    doc.blocks = doc.blocks.map((b) =>
      ['introText', 'closingText', 'paymentQr'].includes(b.type) ? { ...b, visible: false } : b,
    );
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([]);
  });

  it('accepts any columns that keep the rules items', () => {
    const doc = copy();
    doc.columns = (['energyKwh', 'description', 'pricePerKwh', 'gross'] as const).map(
      defaultInvoiceColumn,
    );
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([]);
    doc.columns = (['quantity', 'net'] as const).map(defaultInvoiceColumn);
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual(['rules_missing:serviceType']);
  });

  it('leaves the column width check to the measured save check', () => {
    const doc = copy();
    doc.columns = doc.columns.map((c) => ({ ...c, width: c.key === 'description' ? 1 : 10 }));
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([]);
  });

  it('accepts a custom column with the line variables', () => {
    const doc = copy();
    doc.columns.push({
      ...newCustomInvoiceColumn(),
      text: '{{transactionId}} at {{station}} {{#if unit}}({{unit}}){{/if}}, {{startDate}} {{startTime}}',
    });
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([]);
  });

  it.each([
    ['', 'custom_text_empty:custom'],
    ['   ', 'custom_text_empty:custom'],
    ['{{customerName}}', 'unknown_variable:custom.text'],
    ['{{{station}}}', 'raw_variable:custom.text'],
    ['{{> partial}}', 'template_not_allowed:custom.text'],
    ['{{lookup this "station"}}', 'template_not_allowed:custom.text'],
  ])('refuses the custom text %j', (text, problem) => {
    const doc = copy();
    doc.columns.push({ ...newCustomInvoiceColumn(), text });
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([problem]);
  });

  it('names the problems of each custom column by its key', () => {
    const doc = copy();
    const second = newCustomInvoiceColumn('custom2');
    doc.columns.push(
      { ...newCustomInvoiceColumn(), text: '{{transactionId}}' },
      { ...second, label: { ...second.label, es: '' }, text: '{{iban}}' },
      { ...newCustomInvoiceColumn('custom4'), text: ' ' },
      { ...newCustomInvoiceColumn('custom5'), text: '{{{station}}}' },
    );
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([
      'label_empty:es.custom2',
      'unknown_variable:custom2.text',
      'custom_text_empty:custom4',
      'raw_variable:custom5.text',
    ]);
  });

  it('refuses a blank custom column caption', () => {
    const doc = copy();
    const custom = newCustomInvoiceColumn();
    doc.columns.push({ ...custom, label: { ...custom.label, de: ' ', zh: '' } });
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([
      'label_empty:de.custom',
      'label_empty:zh.custom',
    ]);
  });

  it('refuses seller details on the letterhead without a letterhead', () => {
    const doc = { ...copy(), letterheadCarriesSellerDetails: true };
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([
      'seller_details_need_letterhead',
    ]);
    expect(templateSaveProblems(doc, true, 'DE', NONE)).toEqual([]);
    expect(templateSaveWarnings(doc, 'DE', ZERO)).toContain('seller_details_on_letterhead');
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
    expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual(['unknown_variable:de.intro']);
  });

  it('refuses a blank label of a block or column', () => {
    for (const blank of ['', '   ']) {
      const doc = copy();
      doc.labels.en.total = blank;
      doc.labels.de['columns.net'] = blank;
      doc.labels['zh-TW']['columns.taxRate'] = blank;
      expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([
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
      expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([
        'label_empty:en.taxSummary',
        'label_empty:es.creditNoteTitle',
      ]);
    }
  });

  it('refuses an accent that hides header text', () => {
    for (const accentColor of ['#ffffff', '#cbd5e1']) {
      const modern = { ...structuredClone(DEFAULT_INVOICE_DOCUMENTS.modern), accentColor };
      expect(templateSaveProblems(modern, false, 'DE', NONE)).toEqual(['accent_low_contrast']);
      expect(templateSaveWarnings(modern, 'DE', ZERO)).not.toContain('accent_low_contrast');
      // Classic prints no text in the accent, so any accent is allowed there.
      expect(templateSaveProblems({ ...copy(), accentColor }, false, 'DE', NONE)).toEqual([]);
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
      expect(templateSaveProblems(doc, false, 'DE', NONE)).toEqual([]);
    }
  });

  it('warns on an empty zero rate note, never on a DIN preset', () => {
    expect(contrastOnWhite('#000000')).toBeCloseTo(21, 0);
    expect(contrastOnWhite('#ffffff')).toBeCloseTo(1, 5);
    const doc = { ...copy(), accentColor: '#ffff00', addressPreset: 'din5008A' as const };
    const warnings = templateSaveWarnings(doc, 'DE', ZERO);
    expect(warnings.some((w) => w.startsWith('din_'))).toBe(false);
    expect(warnings).toContain('zero_rate_note_empty:en,de,es,zh,zh-TW');
    const fine = copy();
    for (const language of ['en', 'de', 'es', 'zh', 'zh-TW'] as const) {
      fine.texts[language].zeroRateNote = 'Exempt';
    }
    expect(templateSaveWarnings(fine, 'DE', ZERO)).toEqual([]);
  });

  it('names only the empty languages, in one warning', () => {
    const doc = copy();
    for (const language of ['en', 'es', 'zh'] as const) doc.texts[language].zeroRateNote = 'Exempt';
    expect(templateSaveWarnings(doc, 'DE', ZERO).filter((w) => w.startsWith('zero_rate'))).toEqual([
      'zero_rate_note_empty:de,zh-TW',
    ]);
  });

  it('does not ask for an exemption note while no tariff bills at 0 % tax', () => {
    expect(templateSaveWarnings(copy(), 'DE', NONE)).toEqual([]);
  });

  it('refuses an empty exemption note under DE only while a 0 % tariff is active', () => {
    expect(templateSaveProblems(copy(), false, 'DE', ZERO)).toEqual([
      'rules_missing:exemptionNote',
    ]);
    expect(templateSaveProblems(copy(), false, 'DE', NONE)).toEqual([]);
    expect(templateSaveProblems(copy(), false, 'US', ZERO)).toEqual([]);
  });

  it('warns at save when an EU or UK company bills in another currency', () => {
    const usd = { ...NONE, currency: 'USD' };
    expect(templateSaveProblems(copy(), false, 'FR', usd)).toEqual([]);
    expect(templateSaveWarnings(copy(), 'FR', usd)).toEqual(['rules_warning:currency']);
    expect(templateSaveWarnings(copy(), 'GB', NONE)).toEqual(['rules_warning:currency']);
    expect(templateSaveWarnings(copy(), 'GB', { ...NONE, currency: 'GBP' })).toEqual([]);
  });
});

describe('splitTemplateCodesByLanguage', () => {
  function withNotes(empty: readonly string[]): InvoiceTemplateDocument {
    const document = copy();
    for (const language of ['en', 'de', 'es', 'zh', 'zh-TW'] as const) {
      document.texts[language].zeroRateNote = empty.includes(language) ? ' ' : 'Exempt';
    }
    return document;
  }

  it('files labels, captions and text problems under their language', () => {
    const split = splitTemplateCodesByLanguage(
      [
        'label_empty:de.title',
        'label_empty:zh-TW.custom',
        'unknown_variable:es.intro',
        'unknown_variable:custom.text',
        'accent_low_contrast',
        'column_too_narrow:net',
        'numbering_empty:invoicePattern',
      ],
      withNotes([]),
    );
    expect(split.general).toEqual([
      'unknown_variable:custom.text',
      'accent_low_contrast',
      'column_too_narrow:net',
      'numbering_empty:invoicePattern',
    ]);
    expect(split.byLanguage).toEqual({
      en: [],
      de: ['label_empty:de.title'],
      es: ['unknown_variable:es.intro'],
      zh: [],
      'zh-TW': ['label_empty:zh-TW.custom'],
    });
  });

  it('gives every language of an empty exemption note warning its own code', () => {
    const split = splitTemplateCodesByLanguage(['zero_rate_note_empty:en,zh'], withNotes([]));
    expect(split.general).toEqual([]);
    expect(split.byLanguage.en).toEqual(['zero_rate_note_empty:en']);
    expect(split.byLanguage.zh).toEqual(['zero_rate_note_empty:zh']);
    expect(split.byLanguage.de).toEqual([]);
  });

  it('files the exemption note rules items under each language whose note is empty', () => {
    const split = splitTemplateCodesByLanguage(
      ['rules_missing:exemptionNote', 'rules_warning:taxStatusPerLine', 'rules_missing:quantity'],
      withNotes(['de', 'es']),
    );
    expect(split.general).toEqual(['rules_missing:quantity']);
    expect(split.byLanguage.de).toEqual([
      'rules_missing:exemptionNote',
      'rules_warning:taxStatusPerLine',
    ]);
    expect(split.byLanguage.es).toEqual(split.byLanguage.de);
    expect(split.byLanguage.en).toEqual([]);
  });

  it('files the tax invoice title under English and keeps unknown subjects general', () => {
    const split = splitTemplateCodesByLanguage(
      ['rules_missing:taxInvoiceTitle', 'label_empty:fr.title', 'rules_missing:exemptionNote'],
      withNotes([]),
    );
    expect(split.byLanguage.en).toEqual(['rules_missing:taxInvoiceTitle']);
    expect(split.general).toEqual(['label_empty:fr.title', 'rules_missing:exemptionNote']);
  });
});
