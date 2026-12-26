// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The values of a chart as a table, for screen readers. Read from the options and series the
 * chart is drawn from, with the same formatters, so both show the same texts.
 * Browser-safe (`@evtivity/lib/chart-table`).
 */

type XFormatter = (value: never, second?: never) => unknown;
type YFormatter = (value: never, opts?: never) => unknown;

/** The part of the chart library's options the table reads. */
export interface ChartTableOptions {
  labels?: readonly unknown[];
  plotOptions?: { bar?: { horizontal?: boolean } };
  xaxis?: { categories?: unknown; labels?: { formatter?: unknown } };
  yaxis?: unknown;
  tooltip?: { x?: { formatter?: unknown }; y?: unknown };
}

export interface ChartTable {
  /** One name for each value column; null for a chart with one unnamed value per label. */
  columns: string[] | null;
  rows: { label: string; values: (string | null)[] }[];
  hiddenRows: number;
  hiddenColumns: number;
}

export const CHART_TABLE_MAX_ROWS = 50;
export const CHART_TABLE_MAX_COLUMNS = 10;

const ENTITIES: Readonly<Record<string, string>> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

/** The chart library writes names as HTML, so they arrive escaped; the table holds plain text. */
function plain(value: unknown): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value).replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity);
}

function formatterOf(axis: unknown, index: number, nested: 'labels' | null): YFormatter | null {
  const one: unknown = Array.isArray(axis) ? (axis[index] ?? axis[0]) : axis;
  if (typeof one !== 'object' || one === null) return null;
  const holder: unknown = nested === null ? one : (one as Record<string, unknown>)[nested];
  const formatter = (holder as { formatter?: unknown } | null | undefined)?.formatter;
  return typeof formatter === 'function' ? (formatter as YFormatter) : null;
}

interface Point {
  x: unknown;
  y: number | null;
}

function pointOf(raw: unknown, index: number, categories: readonly unknown[]): Point {
  const number = (y: unknown): number | null => (typeof y === 'number' ? y : null);
  if (Array.isArray(raw)) return { x: raw[0], y: number(raw[1]) };
  if (typeof raw === 'object' && raw !== null) {
    const { x, y } = raw as { x?: unknown; y?: unknown };
    return { x: categories[index] ?? x, y: number(y) };
  }
  return { x: categories[index] ?? index + 1, y: number(raw) };
}

export function chartTable(
  options: ChartTableOptions,
  series: readonly unknown[],
  formatNumber: (value: number) => string,
): ChartTable {
  const cell = (y: number | null, seriesIndex: number, dataPointIndex: number): string | null => {
    if (y === null) return null;
    const formatter =
      formatterOf(options.tooltip?.y, seriesIndex, null) ??
      (options.plotOptions?.bar?.horizontal === true
        ? null
        : formatterOf(options.yaxis, seriesIndex, 'labels'));
    if (formatter === null) return formatNumber(y);
    return plain(formatter(y as never, { seriesIndex, dataPointIndex } as never));
  };

  // A donut: one number for each label.
  if (series.every((value) => typeof value === 'number')) {
    const rows = series.slice(0, CHART_TABLE_MAX_ROWS).map((value, index) => ({
      label: plain(options.labels?.[index]),
      values: [cell(value, index, index)],
    }));
    return { columns: null, rows, hiddenRows: series.length - rows.length, hiddenColumns: 0 };
  }

  const named = series.map((one) => one as { name?: string; data?: readonly unknown[] });
  const shown = named.slice(0, CHART_TABLE_MAX_COLUMNS);
  const categories = Array.isArray(options.xaxis?.categories)
    ? (options.xaxis.categories as unknown[])
    : [];
  const horizontal = options.plotOptions?.bar?.horizontal === true;
  const xFormatter =
    options.tooltip?.x?.formatter ?? (horizontal ? undefined : options.xaxis?.labels?.formatter);
  const label = (x: unknown): string =>
    plain(
      typeof xFormatter === 'function' ? (xFormatter as XFormatter)(x as never, x as never) : x,
    );

  // Curves with times of their own share a row where the time is the same.
  const rows = new Map<unknown, { index: number; values: (string | null)[] }>();
  const all = new Set<unknown>();
  named.forEach((one, seriesIndex) => {
    (one.data ?? []).forEach((raw, index) => {
      const point = pointOf(raw, index, categories);
      const key = categories.length > 0 ? index : point.x;
      all.add(key);
      if (seriesIndex >= shown.length) return;
      let row = rows.get(key);
      if (row === undefined) {
        if (rows.size >= CHART_TABLE_MAX_ROWS) return;
        row = { index, values: shown.map(() => null) };
        rows.set(key, row);
      }
      row.values[seriesIndex] = cell(point.y, seriesIndex, index);
    });
  });
  return {
    columns: shown.map((one) => plain(one.name)),
    rows: [...rows].map(([key, row]) => ({
      label: label(categories.length > 0 ? (categories[row.index] ?? row.index + 1) : key),
      values: row.values,
    })),
    hiddenRows: all.size - rows.size,
    hiddenColumns: named.length - shown.length,
  };
}
