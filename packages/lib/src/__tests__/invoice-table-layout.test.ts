// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  INVOICE_COLUMN_GAP,
  INVOICE_CUSTOM_COLUMNS,
  INVOICE_TABLE_WIDTH,
  MIN_COLUMN_WIDTH,
  MIN_TEXT_COLUMN_WIDTH,
  defaultColumnAlign,
  invoiceColumnWidthProblems,
  isCustomColumnKey,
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

const total = (laid: { width: number }[]): number =>
  round(laid.reduce((sum, c) => sum + c.width, 0) + INVOICE_COLUMN_GAP * (laid.length - 1));

describe('layoutInvoiceColumns', () => {
  it('gives each auto column its natural width and the room to the description', () => {
    const keys: InvoiceTableColumnKey[] = [
      'description',
      'quantity',
      'unitPrice',
      'taxRate',
      'net',
    ];
    const laid = layoutInvoiceColumns(cols(keys), [120, 30, 50, 40, 60]);
    const room = INVOICE_TABLE_WIDTH - 4 * INVOICE_COLUMN_GAP - (30 + 50 + 40 + 60);
    expect(laid.map((c) => round(c.width))).toEqual([round(room), 30, 50, 40, 60]);
    expect(round(laid[1]?.x ?? 0)).toBe(round(room + INVOICE_COLUMN_GAP));
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
    expect(laid.map((c) => c.align)).toEqual(['left', 'right', 'right', 'right', 'right']);
  });

  it('gives the room to the custom column without a description', () => {
    const laid = layoutInvoiceColumns(cols(['quantity', 'custom', 'net']), [30, 100, 60]);
    expect(round(laid[0]?.width ?? 0)).toBe(30);
    expect(round(laid[2]?.width ?? 0)).toBe(60);
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
  });

  it('gives the room to the first custom column of several without a description', () => {
    const laid = layoutInvoiceColumns(
      cols(['custom3', 'quantity', 'custom', 'net']),
      [100, 30, 100, 60],
    );
    expect(laid.map((c) => round(c.width)).slice(1)).toEqual([30, 100, 60]);
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
  });

  it('spreads the room over every column by its natural width without a text column', () => {
    const laid = layoutInvoiceColumns(cols(['quantity', 'net']), [40, 120]);
    expect(round((laid[1]?.width ?? 0) / (laid[0]?.width ?? 1))).toBe(3);
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
  });

  it('shrinks the text columns first, down to their minimum, when the natural widths do not fit', () => {
    const keys: InvoiceTableColumnKey[] = ['description', 'custom', 'quantity', 'net'];
    // 400 + 200 + 40 + 60 plus gaps is too wide; the numbers keep their width.
    const laid = layoutInvoiceColumns(cols(keys), [400, 200, 40, 60]);
    expect(round(laid[2]?.width ?? 0)).toBe(40);
    expect(round(laid[3]?.width ?? 0)).toBe(60);
    // Both text columns give up room in proportion to what they have above 90 pt.
    const description = laid[0]?.width ?? 0;
    const custom = laid[1]?.width ?? 0;
    expect(round((description - MIN_TEXT_COLUMN_WIDTH) / (custom - MIN_TEXT_COLUMN_WIDTH))).toBe(
      round(310 / 110),
    );
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
  });

  it('then shrinks every auto column in proportion, never below its minimum', () => {
    const keys: InvoiceTableColumnKey[] = [
      'description',
      'date',
      'site',
      'station',
      'driver',
      'token',
      'unitPrice',
      'taxRate',
      'net',
    ];
    const natural = [300, 60, 120, 120, 80, 20, 70, 50, 70];
    const laid = layoutInvoiceColumns(cols(keys), natural);
    expect(round(laid[0]?.width ?? 0)).toBe(MIN_TEXT_COLUMN_WIDTH);
    // The token column is narrower than the minimum already and keeps its width.
    expect(round(laid[5]?.width ?? 0)).toBe(20);
    // The others keep their proportions.
    expect(round((laid[2]?.width ?? 0) / (laid[1]?.width ?? 1))).toBe(2);
    expect(round((laid[6]?.width ?? 0) / (laid[8]?.width ?? 1))).toBe(1);
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
    for (const box of laid.slice(1)) expect(box.width).toBeGreaterThanOrEqual(20);
  });

  it('holds a shrinking column at the minimum and takes the rest from the others', () => {
    const keys: InvoiceTableColumnKey[] = ['description', 'evse', 'site', 'station', 'net'];
    const laid = layoutInvoiceColumns(cols(keys), [90, 30, 200, 200, 100]);
    expect(round(laid[1]?.width ?? 0)).toBe(MIN_COLUMN_WIDTH);
    expect(round(laid[0]?.width ?? 0)).toBe(MIN_TEXT_COLUMN_WIDTH);
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
  });

  it('splits what the auto columns leave by weight', () => {
    const laid = layoutInvoiceColumns(
      cols(['description', 'quantity', 'net'], (k) =>
        k === 'description' ? 6 : k === 'net' ? 2 : 'auto',
      ),
      [0, 30, 0],
    );
    expect(round(laid[1]?.width ?? 0)).toBe(30);
    const unit = (INVOICE_TABLE_WIDTH - 2 * INVOICE_COLUMN_GAP - 30) / 8;
    expect(round(laid[0]?.width ?? 0)).toBe(round(6 * unit));
    expect(round(laid[2]?.width ?? 0)).toBe(round(2 * unit));
  });

  it('keeps the minimum of the weighted columns free when the auto columns are too wide', () => {
    const laid = layoutInvoiceColumns(
      cols(['description', 'site', 'net'], (k) => (k === 'net' ? 1 : 'auto')),
      [600, 300, 0],
    );
    expect(round(laid[2]?.width ?? 0)).toBe(MIN_COLUMN_WIDTH);
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
  });

  it('gives each weighted column its minimum before splitting the rest by weight', () => {
    // Weights 10 and 1 beside wide auto columns: a split by weight alone leaves net about 9 pt.
    const keys: InvoiceTableColumnKey[] = ['description', 'site', 'station', 'driver', 'net'];
    const columns = cols(keys, (k) => (k === 'description' ? 10 : k === 'net' ? 1 : 'auto'));
    const laid = layoutInvoiceColumns(columns, [0, 400, 400, 400, 0]);
    expect(round(laid[4]?.width ?? 0)).toBe(MIN_COLUMN_WIDTH);
    expect(laid[0]?.width ?? 0).toBeGreaterThanOrEqual(MIN_TEXT_COLUMN_WIDTH);
    for (const box of laid.slice(1, 4)) {
      expect(box.width).toBeGreaterThanOrEqual(MIN_COLUMN_WIDTH - 1e-9);
    }
    expect(total(laid)).toBe(round(INVOICE_TABLE_WIDTH));
    // The weight 1 description beside weight 10 numbers keeps its text minimum.
    const light = layoutInvoiceColumns(
      cols(['description', 'quantity', 'net'], (k) => (k === 'description' ? 1 : 10)),
      [0, 0, 0],
    );
    expect(round(light[0]?.width ?? 0)).toBe(MIN_TEXT_COLUMN_WIDTH);
    expect(round(light[1]?.width ?? 0)).toBe(round(light[2]?.width ?? 0));
    expect(total(light)).toBe(round(INVOICE_TABLE_WIDTH));
  });

  it('keeps the chosen alignment', () => {
    const laid = layoutInvoiceColumns(
      [
        { key: 'description', width: 'auto', align: 'center' },
        { key: 'net', width: 'auto', align: 'left' },
      ],
      [100, 50],
    );
    expect(laid.map((c) => c.align)).toEqual(['center', 'left']);
  });
});

describe('invoiceColumnWidthProblems', () => {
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
  const natural = keys.map(() => 30);

  it('checks nothing while every column is auto', () => {
    expect(
      invoiceColumnWidthProblems(
        cols(keys),
        keys.map(() => 500),
      ),
    ).toEqual([]);
  });

  it('refuses a weighted column below its minimum width', () => {
    expect(
      invoiceColumnWidthProblems(
        cols(keys, () => 1),
        natural,
      ),
    ).toEqual(['column_too_narrow:description']);
    expect(
      invoiceColumnWidthProblems(
        cols(keys, (k) => (k === 'description' ? 10 : 2)),
        natural,
      ),
    ).toEqual([]);
    expect(
      invoiceColumnWidthProblems(
        cols(keys, (k) => (k === 'description' ? 10 : k === 'net' ? 1 : 3)),
        natural,
      ),
    ).toEqual(['column_too_narrow:net']);
  });

  it('counts the measured auto columns against the weighted ones', () => {
    const mixed = cols(keys, (k) => (k === 'net' ? 1 : k === 'description' ? 10 : 'auto'));
    const wide = keys.map((k) => (k === 'description' || k === 'net' ? 0 : 40));
    // Narrow auto values leave the net column enough room.
    expect(
      invoiceColumnWidthProblems(
        mixed,
        keys.map(() => 10),
      ),
    ).toEqual([]);
    expect(invoiceColumnWidthProblems(mixed, wide)).toEqual(['column_too_narrow:net']);
  });

  it('holds the custom column to the text minimum', () => {
    expect(
      invoiceColumnWidthProblems(
        cols(['description', 'custom', 'net'], (k) => (k === 'custom' ? 1 : 5)),
        [0, 0, 0],
      ),
    ).toEqual(['column_too_narrow:custom']);
  });

  it('holds every custom column to the text minimum, named by its key', () => {
    expect(
      invoiceColumnWidthProblems(
        cols(['description', 'custom2', 'custom5', 'net'], (k) => (k === 'custom5' ? 1 : 5)),
        [0, 0, 0, 0],
      ),
    ).toEqual(['column_too_narrow:custom5']);
  });

  it('knows the five custom column keys and nothing else', () => {
    expect(INVOICE_CUSTOM_COLUMNS).toEqual(['custom', 'custom2', 'custom3', 'custom4', 'custom5']);
    expect(INVOICE_CUSTOM_COLUMNS.every(isCustomColumnKey)).toBe(true);
    expect(['custom6', 'description', 'Custom', 'custom1'].some(isCustomColumnKey)).toBe(false);
  });
});
