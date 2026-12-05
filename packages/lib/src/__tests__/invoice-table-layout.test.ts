// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  AUTO_COLUMN_WEIGHTS,
  INVOICE_COLUMN_GAP,
  INVOICE_TABLE_WIDTH,
  defaultColumnAlign,
  invoiceColumnWidthProblems,
  layoutInvoiceColumns,
} from '../invoice-table-layout.js';
import type { InvoiceTableColumnKey, InvoiceColumnWidth } from '../invoice-table-layout.js';

function cols(
  keys: InvoiceTableColumnKey[],
  width: (key: InvoiceTableColumnKey) => InvoiceColumnWidth = () => 'auto',
): { key: InvoiceTableColumnKey; width: InvoiceColumnWidth; align: 'left' | 'center' | 'right' }[] {
  return keys.map((key) => ({ key, width: width(key), align: defaultColumnAlign(key) }));
}

const round = (n: number): number => Math.round(n * 100) / 100;

describe('layoutInvoiceColumns', () => {
  it('lays out the default columns with the version 1 widths', () => {
    const laid = layoutInvoiceColumns(
      cols(['description', 'quantity', 'unitPrice', 'taxRate', 'net']),
    );
    expect(laid.map((c) => round(c.width))).toEqual([205, 35, 80, 60, 95.28]);
    expect(laid.map((c) => round(c.x))).toEqual([0, 210, 250, 335, 400]);
    expect(laid.map((c) => c.align)).toEqual(['left', 'right', 'right', 'right', 'right']);
  });

  it('shrinks fixed columns in proportion when they leave the description less than 90 pt', () => {
    const keys: InvoiceTableColumnKey[] = [
      'description',
      'site',
      'station',
      'driver',
      'token',
      'unitPrice',
      'transactionId',
      'tariff',
      'taxRate',
      'net',
    ];
    const laid = layoutInvoiceColumns(cols(keys));
    const gaps = INVOICE_COLUMN_GAP * (keys.length - 1);
    expect(round(laid[0]?.width ?? 0)).toBe(90);
    expect(round(laid.reduce((sum, c) => sum + c.width, 0) + gaps)).toBe(
      round(INVOICE_TABLE_WIDTH),
    );
    expect(round((laid[1]?.width ?? 0) / (laid[4]?.width ?? 1))).toBe(round(70 / 55));
  });

  it('leaves the rest of the row empty without a description', () => {
    const laid = layoutInvoiceColumns(cols(['quantity', 'net']));
    expect(laid.map((c) => round(c.width))).toEqual([35, 95.28]);
  });

  it('splits the width by weight once a column has one', () => {
    const laid = layoutInvoiceColumns(
      cols(['description', 'quantity', 'net'], (k) => (k === 'description' ? 6 : 2)),
    );
    const unit = (INVOICE_TABLE_WIDTH - 2 * INVOICE_COLUMN_GAP) / 10;
    expect(laid.map((c) => round(c.width))).toEqual([
      round(6 * unit),
      round(2 * unit),
      round(2 * unit),
    ]);
    expect(round(laid[2]?.x ?? 0)).toBe(round(8 * unit + 2 * INVOICE_COLUMN_GAP));
  });

  it('counts an auto column with its standard weight in a weighted table', () => {
    const laid = layoutInvoiceColumns(
      cols(['description', 'net'], (k) => (k === 'net' ? 5 : 'auto')),
    );
    const total = AUTO_COLUMN_WEIGHTS.description + 5;
    const unit = (INVOICE_TABLE_WIDTH - INVOICE_COLUMN_GAP) / total;
    expect(round(laid[0]?.width ?? 0)).toBe(round(AUTO_COLUMN_WEIGHTS.description * unit));
  });

  it('keeps the chosen alignment', () => {
    const laid = layoutInvoiceColumns([
      { key: 'description', width: 'auto', align: 'center' },
      { key: 'net', width: 'auto', align: 'left' },
    ]);
    expect(laid.map((c) => c.align)).toEqual(['center', 'left']);
  });

  it('gives the custom column a fixed width in an auto table', () => {
    const laid = layoutInvoiceColumns(cols(['description', 'custom', 'net']));
    expect(round(laid[1]?.width ?? 0)).toBe(90);
  });
});

describe('invoiceColumnWidthProblems', () => {
  it('checks nothing while every column is auto', () => {
    const keys = [...Object.keys(AUTO_COLUMN_WEIGHTS)].slice(0, 10) as InvoiceTableColumnKey[];
    expect(invoiceColumnWidthProblems(cols(keys))).toEqual([]);
  });

  it('refuses a weighted column below its minimum width', () => {
    const keys: InvoiceTableColumnKey[] = [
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
    ];
    expect(invoiceColumnWidthProblems(cols(keys, () => 1))).toEqual([
      'column_too_narrow:description',
    ]);
    expect(invoiceColumnWidthProblems(cols(keys, (k) => (k === 'description' ? 10 : 2)))).toEqual(
      [],
    );
    expect(
      invoiceColumnWidthProblems(
        cols(keys, (k) => (k === 'description' ? 10 : k === 'net' ? 1 : 3)),
      ),
    ).toEqual(['column_too_narrow:net']);
  });

  it('holds the custom column to the text minimum', () => {
    expect(
      invoiceColumnWidthProblems(
        cols(['description', 'custom', 'net'], (k) => (k === 'custom' ? 1 : 5)),
      ),
    ).toEqual(['column_too_narrow:custom']);
  });
});
