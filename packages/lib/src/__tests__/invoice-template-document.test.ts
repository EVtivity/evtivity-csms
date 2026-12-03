// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  INVOICE_BLOCKS,
  INVOICE_TEMPLATE_DOCUMENT_MAX_BYTES,
  INVOICE_TEMPLATE_LABEL_KEYS,
  applyInvoiceLabels,
  flattenInvoiceLabels,
  parseInvoiceTemplateDocument,
} from '../invoice-template-document.js';
import type { InvoiceTemplateDocument } from '../invoice-template-document.js';
import { INVOICE_LABELS, INVOICE_LANGUAGES } from '../invoice-labels.js';

function copy(): InvoiceTemplateDocument {
  return structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic);
}

describe('invoice template document', () => {
  it('accepts both default documents', () => {
    expect(parseInvoiceTemplateDocument(DEFAULT_INVOICE_DOCUMENTS.classic).ok).toBe(true);
    expect(parseInvoiceTemplateDocument(DEFAULT_INVOICE_DOCUMENTS.modern).ok).toBe(true);
  });

  it('the classic default keeps the order and five columns of the invoice before templates', () => {
    const doc = DEFAULT_INVOICE_DOCUMENTS.classic;
    expect(doc.style).toBe('classic');
    expect(doc.columns).toEqual(['description', 'quantity', 'unitPrice', 'taxRate', 'net']);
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

  it('refuses fewer than 4 or more than 10 columns and a duplicate column', () => {
    expect(parseInvoiceTemplateDocument({ ...copy(), columns: ['description', 'net'] }).ok).toBe(
      false,
    );
    expect(
      parseInvoiceTemplateDocument({
        ...copy(),
        columns: ['description', 'quantity', 'net', 'taxRate', 'net'],
      }).ok,
    ).toBe(false);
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
