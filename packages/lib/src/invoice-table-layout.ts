// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SessionTableColumn } from './invoice-labels.js';

/**
 * Column widths and alignment of the invoice line table. An `auto` column is
 * as wide as the widest of its header and its values, measured by the
 * renderer; a column with a weight (1 to 10) shares what the `auto` columns
 * leave by weight, never below its minimum width while the room allows it.
 * Browser-safe (`@evtivity/lib/invoice-table-layout`).
 */

/** The first custom text column: an operator text with the line's facts. */
export const INVOICE_CUSTOM_COLUMN = 'custom';
/**
 * The keys of the custom text columns, at most one column each, so a table
 * holds up to five. The first key is the one documents saved before more
 * custom columns existed hold.
 */
export const INVOICE_CUSTOM_COLUMNS = [
  INVOICE_CUSTOM_COLUMN,
  'custom2',
  'custom3',
  'custom4',
  'custom5',
] as const;
export type InvoiceCustomColumnKey = (typeof INVOICE_CUSTOM_COLUMNS)[number];
export type InvoiceTableColumnKey = SessionTableColumn | InvoiceCustomColumnKey;

/** Whether a column key names a custom text column. */
export function isCustomColumnKey(key: string): key is InvoiceCustomColumnKey {
  return (INVOICE_CUSTOM_COLUMNS as readonly string[]).includes(key);
}

export const INVOICE_COLUMN_ALIGNS = ['left', 'center', 'right'] as const;
export type InvoiceColumnAlign = (typeof INVOICE_COLUMN_ALIGNS)[number];
export const INVOICE_COLUMN_MAX_WEIGHT = 10;
export type InvoiceColumnWidth = 'auto' | number;

/** The A4 width between the 50 pt page margins. */
export const INVOICE_TABLE_WIDTH = 595.28 - 50 * 2;
export const INVOICE_COLUMN_GAP = 5;
/** The narrowest number or short text column, in pt. */
export const MIN_COLUMN_WIDTH = 24;
/** The narrowest description or custom text column, in pt. */
export const MIN_TEXT_COLUMN_WIDTH = 90;

/** Space added to the measured text of an `auto` column, so its widest value never wraps. */
export const INVOICE_CELL_PADDING = 2;
/** The weight a column starts at when the editor moves it off `auto`. */
export const INVOICE_COLUMN_START_WEIGHT = 5;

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

function isTextColumn(key: InvoiceTableColumnKey): boolean {
  return key === 'description' || isCustomColumnKey(key);
}

function minimumWidth(key: InvoiceTableColumnKey): number {
  return isTextColumn(key) ? MIN_TEXT_COLUMN_WIDTH : MIN_COLUMN_WIDTH;
}

const sum = (values: readonly number[]): number => values.reduce((total, v) => total + v, 0);

/**
 * Shrinks the `auto` columns until they fit in `limit`: the text columns
 * first, down to their minimum, then every `auto` column in proportion, down
 * to its minimum. A column already below its minimum keeps its width.
 */
function shrinkAutoColumns(
  columns: readonly ColumnInput[],
  widths: number[],
  autoIndexes: readonly number[],
  limit: number,
): void {
  const total = (): number => sum(autoIndexes.map((i) => widths[i] ?? 0));
  let excess = total() - limit;
  if (excess <= 0) return;
  const text = autoIndexes.filter(
    (i) =>
      isTextColumn(columns[i]?.key ?? 'description') && (widths[i] ?? 0) > MIN_TEXT_COLUMN_WIDTH,
  );
  const spare = sum(text.map((i) => (widths[i] ?? 0) - MIN_TEXT_COLUMN_WIDTH));
  if (spare > 0) {
    const take = Math.min(excess, spare);
    for (const i of text) {
      const width = widths[i] ?? 0;
      widths[i] = width - (take * (width - MIN_TEXT_COLUMN_WIDTH)) / spare;
    }
    excess -= take;
  }
  const floor = (i: number): number => minimumWidth(columns[i]?.key ?? 'description');
  while (excess > 1e-9) {
    const free = autoIndexes.filter((i) => (widths[i] ?? 0) > floor(i) + 1e-9);
    const freeTotal = sum(free.map((i) => widths[i] ?? 0));
    if (free.length === 0 || freeTotal <= 0) return;
    const scale = Math.max(0, (freeTotal - excess) / freeTotal);
    for (const i of free) widths[i] = Math.max(floor(i), (widths[i] ?? 0) * scale);
    excess = total() - limit;
  }
}

/**
 * Splits `room` over the weighted columns by weight. A column whose share is
 * below its minimum gets the minimum and the others split the rest, so every
 * weighted column keeps its minimum whenever the room holds all minimums.
 * With less room, the room is split by weight alone.
 */
function weightedWidths(
  columns: readonly ColumnInput[],
  weighted: readonly number[],
  widths: number[],
  room: number,
): void {
  const floor = (i: number): number => minimumWidth(columns[i]?.key ?? 'description');
  const weight = (i: number): number => Number(columns[i]?.width);
  const share = (indexes: readonly number[], space: number): void => {
    const totalWeight = sum(indexes.map(weight));
    for (const i of indexes) widths[i] = (Math.max(0, space) * weight(i)) / totalWeight;
  };
  if (room < sum(weighted.map(floor)) - 1e-9) {
    share(weighted, room);
    return;
  }
  const held = new Set<number>();
  for (;;) {
    const free = weighted.filter((i) => !held.has(i));
    const space = room - sum([...held].map(floor));
    const freeWeight = sum(free.map(weight));
    const below = free.filter((i) => (space * weight(i)) / freeWeight < floor(i) - 1e-9);
    if (below.length === 0) {
      for (const i of held) widths[i] = floor(i);
      share(free, space);
      return;
    }
    for (const i of below) held.add(i);
  }
}

interface AutoLayout {
  /** Final widths of the `auto` columns; 0 for the weighted ones. */
  widths: number[];
  weighted: number[];
  /** What the `auto` columns leave for the weighted ones. */
  room: number;
}

function layoutAutoColumns(
  columns: readonly ColumnInput[],
  natural: readonly number[],
  tableWidth: number,
): AutoLayout {
  const available = tableWidth - INVOICE_COLUMN_GAP * (columns.length - 1);
  const autoIndexes = columns.flatMap((c, i) => (c.width === 'auto' ? [i] : []));
  const weighted = columns.flatMap((c, i) => (c.width === 'auto' ? [] : [i]));
  const widths = columns.map((c, i) => (c.width === 'auto' ? Math.max(0, natural[i] ?? 0) : 0));
  // Auto columns leave each weighted column at least its minimum width.
  const reserved = sum(weighted.map((i) => minimumWidth(columns[i]?.key ?? 'description')));
  shrinkAutoColumns(columns, widths, autoIndexes, available - reserved);
  const room = available - sum(autoIndexes.map((i) => widths[i] ?? 0));
  return { widths, weighted, room };
}

/**
 * The width of each column. `natural` holds, per column, the measured width of
 * its header and widest value with the cell padding; weighted columns ignore it.
 */
function columnWidths(
  columns: readonly ColumnInput[],
  natural: readonly number[],
  tableWidth: number,
): number[] {
  const { widths, weighted, room } = layoutAutoColumns(columns, natural, tableWidth);
  if (weighted.length > 0) {
    weightedWidths(columns, weighted, widths, room);
    return widths;
  }
  if (room <= 0) return widths;
  // Nothing weighted: the room goes to the description, else the first custom column, else to every column.
  const keys = columns.map((c) => c.key);
  const target = keys.includes('description')
    ? keys.indexOf('description')
    : keys.findIndex(isCustomColumnKey);
  if (target >= 0) {
    widths[target] = (widths[target] ?? 0) + room;
    return widths;
  }
  const total = sum(widths);
  return widths.map((w) => w + (total > 0 ? (room * w) / total : room / widths.length));
}

/** Position, width and alignment of each column, in document order. */
export function layoutInvoiceColumns(
  columns: readonly ColumnInput[],
  natural: readonly number[],
  tableWidth = INVOICE_TABLE_WIDTH,
): InvoiceTableColumnBox[] {
  const widths = columnWidths(columns, natural, tableWidth);
  let x = 0;
  return columns.map((column, i) => {
    const width = widths[i] ?? 0;
    const box: InvoiceTableColumnBox = { x, width, align: column.align };
    x += width + INVOICE_COLUMN_GAP;
    return box;
  });
}

/**
 * `column_too_narrow:<key>` for each weighted column whose share by weight of
 * what the `auto` columns of a measured invoice leave is below its minimum
 * width. The layout still gives such a column its minimum; the check keeps
 * the weights a template saves true to the widths it prints.
 */
export function invoiceColumnWidthProblems(
  columns: readonly ColumnInput[],
  natural: readonly number[],
  tableWidth = INVOICE_TABLE_WIDTH,
): string[] {
  const { weighted, room } = layoutAutoColumns(columns, natural, tableWidth);
  const totalWeight = sum(weighted.map((i) => Number(columns[i]?.width)));
  return weighted
    .filter((i) => {
      const column = columns[i];
      if (column == null) return false;
      const share = (Math.max(0, room) * Number(column.width)) / totalWeight;
      return share < minimumWidth(column.key) - 1e-9;
    })
    .map((i) => `column_too_narrow:${columns[i]?.key ?? ''}`);
}
