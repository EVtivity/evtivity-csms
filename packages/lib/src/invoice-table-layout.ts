// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { SessionTableColumn } from './invoice-labels.js';

/**
 * Column widths and alignment of the invoice line table. An `auto` column is
 * as wide as the widest of its header and its values, measured by the
 * renderer; a column with a weight (1 to 10) shares what the `auto` columns
 * leave by weight, never below its minimum width while the room allows it.
 *
 * An issued invoice is drawn again as it was issued, so its snapshot names the
 * table layout it was issued with. A change of the widths is a new layout
 * beside the old one, never a change of the old one.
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

/**
 * 1: every column gets narrower down to one fixed minimum, and without a weight
 * and a description the first custom column takes the room that is left.
 * 2: a number stays on one line and a caption is not split inside a word while
 * the page has room for it, and without a weight and a description every column
 * shares the room.
 */
export type InvoiceTableLayout = 1 | 2;
/** The layout of an invoice issued now. */
export const INVOICE_TABLE_LAYOUT: InvoiceTableLayout = 2;

/** The layout a snapshot names; one written before v0.1.57 names none and has the first. */
export function invoiceTableLayout(stored: number | null): InvoiceTableLayout {
  return stored === 2 ? 2 : 1;
}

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

/** The measured widths of a column's texts in pt, each with the cell padding. */
export interface InvoiceColumnMeasure {
  /** The widest text on one line, the caption included. */
  natural: number;
  /** The widest value on one line, without the caption. */
  value: number;
  /** The widest word of the values. */
  valueWord: number;
  /** The widest word of the caption and the values. */
  word: number;
}

const NO_MEASURE: InvoiceColumnMeasure = { natural: 0, value: 0, valueWord: 0, word: 0 };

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

/** A number column: its values never wrap (layout 2). */
function isNumberColumn(key: InvoiceTableColumnKey): boolean {
  return RIGHT_ALIGNED.has(key);
}

const sum = (values: readonly number[]): number => values.reduce((total, v) => total + v, 0);

/**
 * Raises the floors toward their targets with the room that is left, the
 * lowest ones first when it does not hold them all. Returns the room after it.
 */
function raiseFloors(floors: number[], targets: readonly number[], room: number): number {
  const missing = sum(floors.map((floor, i) => Math.max(0, (targets[i] ?? 0) - floor)));
  if (missing <= room) {
    floors.forEach((floor, i) => (floors[i] = Math.max(floor, targets[i] ?? 0)));
    return room - missing;
  }
  const raisedTo = (level: number): number[] =>
    floors.map((floor, i) => Math.max(floor, Math.min(targets[i] ?? 0, level)));
  let low = 0;
  let high = Math.max(...targets);
  for (let step = 0; step < 50; step++) {
    const level = (low + high) / 2;
    if (sum(raisedTo(level)) - sum(floors) > room) high = level;
    else low = level;
  }
  raisedTo(low).forEach((floor, i) => (floors[i] = floor));
  return 0;
}

/**
 * The narrowest width of each column in layout 2. Every column has
 * `MIN_COLUMN_WIDTH`; the rest of the page goes first to the numbers, so none
 * of them wraps, then to the minimum of the text columns, then to the longest
 * words of the short texts (a name, a tariff) and last to those of the captions. An `auto` column never needs more than its widest text.
 */
function columnFloors(
  columns: readonly ColumnInput[],
  measures: readonly InvoiceColumnMeasure[],
  available: number,
): number[] {
  const floors = columns.map((c, i) =>
    c.width === 'auto' ? Math.min(MIN_COLUMN_WIDTH, measures[i]?.natural ?? 0) : MIN_COLUMN_WIDTH,
  );
  const target = (
    wanted: (key: InvoiceTableColumnKey, measure: InvoiceColumnMeasure) => number,
  ): number[] =>
    columns.map((c, i) => {
      const measure = measures[i] ?? NO_MEASURE;
      const width = wanted(c.key, measure);
      return c.width === 'auto' ? Math.min(width, measure.natural) : width;
    });
  let room = available - sum(floors);
  for (const targets of [
    target((key, m) => (isNumberColumn(key) ? m.value : 0)),
    target((key) => (isTextColumn(key) ? MIN_TEXT_COLUMN_WIDTH : 0)),
    target((key, m) => (isTextColumn(key) || isNumberColumn(key) ? 0 : m.valueWord)),
    target((key, m) => (isTextColumn(key) ? 0 : m.word)),
  ]) {
    room = raiseFloors(floors, targets, room);
  }
  return floors;
}

/**
 * Shrinks the `auto` columns until they fit in `limit`: the text columns
 * first, down to their floor, then every `auto` column in proportion, down
 * to its floor. A column already below its floor keeps its width.
 */
function shrinkAutoColumns(
  columns: readonly ColumnInput[],
  widths: number[],
  autoIndexes: readonly number[],
  limit: number,
  floors: readonly number[],
): void {
  const floor = (i: number): number => floors[i] ?? 0;
  const total = (): number => sum(autoIndexes.map((i) => widths[i] ?? 0));
  let excess = total() - limit;
  if (excess <= 0) return;
  const text = autoIndexes.filter(
    (i) => isTextColumn(columns[i]?.key ?? 'description') && (widths[i] ?? 0) > floor(i),
  );
  const spare = sum(text.map((i) => (widths[i] ?? 0) - floor(i)));
  if (spare > 0) {
    const take = Math.min(excess, spare);
    for (const i of text) {
      const width = widths[i] ?? 0;
      widths[i] = width - (take * (width - floor(i))) / spare;
    }
    excess -= take;
  }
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
  floors: readonly number[],
): void {
  const floor = (i: number): number => floors[i] ?? 0;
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
  floors: number[];
}

function layoutAutoColumns(
  columns: readonly ColumnInput[],
  measures: readonly InvoiceColumnMeasure[],
  tableWidth: number,
  layout: InvoiceTableLayout,
): AutoLayout {
  const available = tableWidth - INVOICE_COLUMN_GAP * (columns.length - 1);
  const autoIndexes = columns.flatMap((c, i) => (c.width === 'auto' ? [i] : []));
  const weighted = columns.flatMap((c, i) => (c.width === 'auto' ? [] : [i]));
  const widths = columns.map((c, i) =>
    c.width === 'auto' ? Math.max(0, measures[i]?.natural ?? 0) : 0,
  );
  const floors =
    layout === 1
      ? columns.map((c) => minimumWidth(c.key))
      : columnFloors(columns, measures, available);
  // Auto columns leave each weighted column at least its minimum width.
  const reserved = sum(weighted.map((i) => floors[i] ?? 0));
  shrinkAutoColumns(columns, widths, autoIndexes, available - reserved, floors);
  const room = available - sum(autoIndexes.map((i) => widths[i] ?? 0));
  return { widths, weighted, room, floors };
}

/**
 * The width of each column.
 */
function columnWidths(
  columns: readonly ColumnInput[],
  measures: readonly InvoiceColumnMeasure[],
  tableWidth: number,
  layout: InvoiceTableLayout,
): number[] {
  const { widths, weighted, room, floors } = layoutAutoColumns(
    columns,
    measures,
    tableWidth,
    layout,
  );
  if (weighted.length > 0) {
    weightedWidths(columns, weighted, widths, room, floors);
    return widths;
  }
  if (room <= 0) return widths;
  // Nothing weighted: the room goes to the description, else to every column by its width.
  // Layout 1 gave it to the first custom column before that.
  const keys = columns.map((c) => c.key);
  const target = keys.includes('description')
    ? keys.indexOf('description')
    : layout === 1
      ? keys.findIndex(isCustomColumnKey)
      : -1;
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
  measures: readonly InvoiceColumnMeasure[],
  tableWidth: number,
  layout: InvoiceTableLayout,
): InvoiceTableColumnBox[] {
  const widths = columnWidths(columns, measures, tableWidth, layout);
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
 * width, for a number column at least its widest value. The layout still gives
 * such a column its minimum; the check keeps the weights a template saves true
 * to the widths it prints.
 */
export function invoiceColumnWidthProblems(
  columns: readonly ColumnInput[],
  measures: readonly InvoiceColumnMeasure[],
  tableWidth: number,
): string[] {
  const { weighted, room } = layoutAutoColumns(columns, measures, tableWidth, INVOICE_TABLE_LAYOUT);
  const totalWeight = sum(weighted.map((i) => Number(columns[i]?.width)));
  return weighted
    .filter((i) => {
      const column = columns[i];
      if (column == null) return false;
      const share = (Math.max(0, room) * Number(column.width)) / totalWeight;
      const value = isNumberColumn(column.key) ? (measures[i]?.value ?? 0) : 0;
      return share < Math.max(minimumWidth(column.key), value) - 1e-9;
    })
    .map((i) => `column_too_narrow:${columns[i]?.key ?? ''}`);
}
