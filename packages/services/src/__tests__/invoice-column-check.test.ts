// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_DOCUMENTS,
  defaultInvoiceColumn,
} from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceTableColumn,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { templateColumnWidthProblems } from '../invoice-column-check.js';

function withColumns(columns: InvoiceTableColumn[]): InvoiceTemplateDocument {
  return { ...structuredClone(DEFAULT_INVOICE_DOCUMENTS.classic), columns };
}

// Wide auto columns on the sample invoice: site, station, driver, card and tariff names.
const WIDE_AUTO = (['date', 'site', 'station', 'driver', 'token', 'tariff', 'gross'] as const).map(
  defaultInvoiceColumn,
);

describe('templateColumnWidthProblems', () => {
  it('checks nothing while every column is auto', () => {
    expect(
      templateColumnWidthProblems(
        withColumns([defaultInvoiceColumn('description'), ...WIDE_AUTO]),
        'EUR',
      ),
    ).toEqual([]);
  });

  it('accepts weights that leave every weighted column its minimum', () => {
    const document = withColumns([
      { ...defaultInvoiceColumn('description'), width: 5 },
      { ...defaultInvoiceColumn('quantity'), width: 1 },
      defaultInvoiceColumn('net'),
    ]);
    expect(templateColumnWidthProblems(document, 'EUR')).toEqual([]);
  });

  it('refuses a weighted column the measured auto columns leave too narrow', () => {
    const narrow = withColumns([
      { ...defaultInvoiceColumn('description'), width: 10 },
      ...WIDE_AUTO,
      { ...defaultInvoiceColumn('net'), width: 1 },
    ]);
    expect(templateColumnWidthProblems(narrow, 'EUR')).toEqual(['column_too_narrow:net']);
    // The same weights without the wide auto columns fit.
    const fits = withColumns([
      { ...defaultInvoiceColumn('description'), width: 10 },
      defaultInvoiceColumn('quantity'),
      { ...defaultInvoiceColumn('net'), width: 1 },
    ]);
    expect(templateColumnWidthProblems(fits, 'EUR')).toEqual([]);
  });

  it('refuses a weighted number column narrower than its widest value', () => {
    // A share between the narrowest column (24 pt) and the amounts of the sample.
    const weighted = (net: number) =>
      withColumns([
        { ...defaultInvoiceColumn('description'), width: 10 },
        { ...defaultInvoiceColumn('gross'), width: 9 },
        { ...defaultInvoiceColumn('tax'), width: 8 },
        { ...defaultInvoiceColumn('taxRate'), width: 8 },
        { ...defaultInvoiceColumn('unitPrice'), width: 8 },
        { ...defaultInvoiceColumn('net'), width: net },
      ]);
    expect(templateColumnWidthProblems(weighted(3), 'EUR')).toEqual(['column_too_narrow:net']);
    expect(templateColumnWidthProblems(weighted(6), 'EUR')).toEqual([]);
  });

  it('measures a Helvetica template in the wider Noto Sans of its PDF/A copy too', () => {
    // Weights 5 and 4 fit the description in Helvetica, not in the Noto Sans of an e-invoice.
    const helvetica: InvoiceTemplateDocument = {
      ...withColumns([
        { ...defaultInvoiceColumn('description'), width: 5 },
        ...(['date', 'site', 'station', 'driver', 'token'] as const).map(defaultInvoiceColumn),
        { ...defaultInvoiceColumn('net'), width: 4 },
      ]),
      font: 'helvetica',
    };
    expect(templateColumnWidthProblems(helvetica, 'EUR')).toEqual([
      'column_too_narrow:description',
    ]);
  });
});
