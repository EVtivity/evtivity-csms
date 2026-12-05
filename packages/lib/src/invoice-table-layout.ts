// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SessionTableColumn } from './invoice-labels.js';

/**
 * Column widths and alignment of the invoice line table. While every column
 * is `auto` the table lays out as version 1 did (fixed widths per column, the
 * description takes the rest). Once a column has a weight (1 to 10) the
 * printable width is split by weight and an `auto` column counts with its
 * standard weight. Browser-safe (`@evtivity/lib/invoice-table-layout`).
 */

/** The custom text column: an operator text with the line's facts. */
export const INVOICE_CUSTOM_COLUMN = 'custom';
export type InvoiceTableColumnKey = SessionTableColumn | typeof INVOICE_CUSTOM_COLUMN;

export const INVOICE_COLUMN_ALIGNS = ['left', 'center', 'right'] as const;
export type InvoiceColumnAlign = (typeof INVOICE_COLUMN_ALIGNS)[number];
export const INVOICE_COLUMN_MAX_WEIGHT = 10;
export type InvoiceColumnWidth = 'auto' | number;

/** The A4 width between the 50 pt page margins. */
export const INVOICE_TABLE_WIDTH = 595.28 - 50 * 2;
export const INVOICE_COLUMN_GAP = 5;
/** The narrowest number or short text column of a weighted table, in pt. */
export const MIN_COLUMN_WIDTH = 24;
/** The narrowest description or custom text column, in pt. */
export const MIN_TEXT_COLUMN_WIDTH = 90;

/** Version 1 widths in pt; the description takes the rest. */
const AUTO_COLUMN_WIDTHS: Record<Exclude<InvoiceTableColumnKey, 'description'>, number> = {
  date: 55,
  startTime: 38,
  endTime: 38,
  duration: 45,
  site: 70,
  station: 70,
  unit: 45,
  evse: 30,
  connector: 35,
  token: 55,
  driver: 70,
  energyKwh: 45,
  pricePerKwh: 55,
  quantity: 35,
  unitPrice: 80,
  energyFee: 55,
  timeFee: 55,
  sessionFee: 55,
  idleFee: 55,
  net: INVOICE_TABLE_WIDTH - 400,
  taxRate: 60,
  tax: 55,
  gross: 60,
  transactionId: 60,
  tariff: 60,
  custom: 90,
};

/** The weight an `auto` column counts with in a weighted table, close to its version 1 share. */
export const AUTO_COLUMN_WEIGHTS: Record<InvoiceTableColumnKey, number> = {
  description: 10,
  ...(Object.fromEntries(
    Object.entries(AUTO_COLUMN_WIDTHS).map(([key, width]) => [
      key,
      Math.min(INVOICE_COLUMN_MAX_WEIGHT, Math.max(1, Math.round(width / 20))),
    ]),
  ) as Record<Exclude<InvoiceTableColumnKey, 'description'>, number>),
};

const RIGHT_ALIGNED = new Set<InvoiceTableColumnKey>([
  'duration',
  'evse',
  'connector',
  'energyKwh',
  'pricePerKwh',
  'quantity',
  'unitPrice',
  'energyFee',
  'timeFee',
  'sessionFee',
  'idleFee',
  'net',
  'taxRate',
  'tax',
  'gross',
]);

/** Version 1 alignment: numbers right, text left. */
export function defaultColumnAlign(key: InvoiceTableColumnKey): InvoiceColumnAlign {
  return RIGHT_ALIGNED.has(key) ? 'right' : 'left';
}

export interface InvoiceTableColumnBox {
  /** Offset from the left margin, in pt. */
  x: number;
  width: number;
  align: InvoiceColumnAlign;
}

interface ColumnInput {
  key: InvoiceTableColumnKey;
  width: InvoiceColumnWidth;
  align: InvoiceColumnAlign;
}

function minimumWidth(key: InvoiceTableColumnKey): number {
  return key === 'description' || key === INVOICE_CUSTOM_COLUMN
    ? MIN_TEXT_COLUMN_WIDTH
    : MIN_COLUMN_WIDTH;
}

function isWeighted(columns: readonly ColumnInput[]): boolean {
  return columns.some((c) => c.width !== 'auto');
}

/** Version 1: fixed widths, the description takes the rest and shrinks the others below 90 pt. */
function autoWidths(columns: readonly ColumnInput[], tableWidth: number): number[] {
  const keys = columns.map((c) => c.key);
  const fixed = keys.filter((k) => k !== 'description');
  const gaps = INVOICE_COLUMN_GAP * (keys.length - 1);
  let fixedTotal = fixed.reduce((sum, k) => sum + AUTO_COLUMN_WIDTHS[k], 0);
  const hasDescription = keys.includes('description');
  const room = tableWidth - gaps - (hasDescription ? MIN_TEXT_COLUMN_WIDTH : 0);
  const scale = fixedTotal > room ? room / fixedTotal : 1;
  fixedTotal *= scale;
  const descriptionWidth = hasDescription ? tableWidth - gaps - fixedTotal : 0;
  return keys.map((k) => (k === 'description' ? descriptionWidth : AUTO_COLUMN_WIDTHS[k] * scale));
}

function weightedWidths(columns: readonly ColumnInput[], tableWidth: number): number[] {
  const weights = columns.map((c) => (c.width === 'auto' ? AUTO_COLUMN_WEIGHTS[c.key] : c.width));
  const total = weights.reduce((sum, w) => sum + w, 0);
  const unit = (tableWidth - INVOICE_COLUMN_GAP * (columns.length - 1)) / total;
  return weights.map((w) => w * unit);
}

function columnWidths(columns: readonly ColumnInput[], tableWidth: number): number[] {
  return isWeighted(columns)
    ? weightedWidths(columns, tableWidth)
    : autoWidths(columns, tableWidth);
}

/** Position, width and alignment of each column, in document order. */
export function layoutInvoiceColumns(
  columns: readonly ColumnInput[],
  tableWidth = INVOICE_TABLE_WIDTH,
): InvoiceTableColumnBox[] {
  const widths = columnWidths(columns, tableWidth);
  let x = 0;
  return columns.map((column, i) => {
    const width = widths[i] ?? 0;
    const box: InvoiceTableColumnBox = { x, width, align: column.align };
    x += width + INVOICE_COLUMN_GAP;
    return box;
  });
}

/** `column_too_narrow:<key>` for each weighted column below its minimum width. */
export function invoiceColumnWidthProblems(columns: readonly ColumnInput[]): string[] {
  if (!isWeighted(columns)) return [];
  const widths = weightedWidths(columns, INVOICE_TABLE_WIDTH);
  return columns
    .filter((column, i) => (widths[i] ?? 0) < minimumWidth(column.key))
    .map((column) => `column_too_narrow:${column.key}`);
}
