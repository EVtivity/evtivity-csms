// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { DEFAULT_INVOICE_DOCUMENTS } from '@evtivity/lib/invoice-template-document';
import { readStoredDocument } from '../invoice-template.service.js';

/** A stored version 1 revision: the classic defaults without the version 2 fields. */
function storedVersionOne(): Record<string, unknown> {
  const stored = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic) as unknown as Record<
    string,
    unknown
  >;
  delete stored['pageNumber'];
  delete stored['sellerFields'];
  delete stored['recipientFields'];
  return { ...stored, version: 1 };
}

describe('readStoredDocument', () => {
  it('reads a version 1 revision as version 2 with the defaults', () => {
    const stored = { ...storedVersionOne(), accentColor: '#123456' };
    expect(readStoredDocument(stored)).toEqual({
      ...DEFAULT_INVOICE_DOCUMENTS.classic,
      accentColor: '#123456',
    });
  });

  it('keeps the own values of a version 1 revision that predates a label', () => {
    const stored = storedVersionOne() as {
      accentColor: string;
      labels: { en: Record<string, string> };
    };
    stored.accentColor = '#123456';
    stored.labels.en['title'] = 'BILL';
    delete stored.labels.en['pageNumber'];
    const read = readStoredDocument(stored);
    expect(read.version).toBe(2);
    expect(read.accentColor).toBe('#123456');
    expect(read.labels.en.title).toBe('BILL');
    expect(read.labels.en.pageNumber).toBe(DEFAULT_INVOICE_DOCUMENTS.classic.labels.en.pageNumber);
    expect(read.sellerFields).toEqual(DEFAULT_INVOICE_DOCUMENTS.classic.sellerFields);
  });

  it('keeps the own columns of a version 1 revision written before the number label', () => {
    const classic = DEFAULT_INVOICE_DOCUMENTS.classic;
    const labels = structuredClone(classic.labels) as Record<string, Record<string, string>>;
    for (const language of Object.keys(labels)) delete labels[language]?.['documentNumber'];
    const stored = {
      version: 1,
      style: 'classic',
      accentColor: classic.accentColor,
      font: classic.font,
      numberFormat: classic.numberFormat,
      logoPosition: classic.logoPosition,
      addressPreset: 'din5008A',
      blocks: classic.blocks,
      columns: ['description', 'energyKwh', 'net', 'gross'],
      labels,
      texts: classic.texts,
      smallInvoiceProfile: false,
      letterheadCarriesSellerDetails: false,
      letterheadTopMm: 0,
      letterheadBottomMm: 0,
    };
    const read = readStoredDocument(stored);
    expect(read.columns.map((c) => c.key)).toEqual(['description', 'energyKwh', 'net', 'gross']);
    expect(read.addressPreset).toBe('din5008A');
    expect(read.printFoldMarks).toBe(false);
    expect(read.labels.de.documentNumber).toBe(classic.labels.de.documentNumber);
  });

  it('reads a version 2 revision saved before the fold marks option and the number label', () => {
    const stored = structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic) as unknown as Record<
      string,
      unknown
    >;
    delete stored['printFoldMarks'];
    stored['addressPreset'] = 'din5008B';
    stored['columns'] = [
      {
        key: 'description',
        width: 3,
        align: 'left',
        format: { weight: 'bold', size: 'normal', decimals: null, showUnit: false },
      },
      {
        key: 'net',
        width: 'auto',
        align: 'right',
        format: { weight: 'regular', size: 'normal', decimals: null, showUnit: true },
      },
    ];
    delete (stored['labels'] as Record<string, Record<string, string>>)['en']?.['documentNumber'];
    const read = readStoredDocument(stored);
    expect(read.addressPreset).toBe('din5008B');
    expect(read.printFoldMarks).toBe(false);
    expect(read.columns[0]?.width).toBe(3);
    expect(read.labels.en.documentNumber).toBe('Number');
  });
});
