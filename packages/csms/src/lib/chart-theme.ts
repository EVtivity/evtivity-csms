// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Centralized color constants for ApexCharts and SVG elements.
 * ApexCharts requires hex strings, not CSS variables.
 */

import type { ApexOptions } from 'apexcharts';
import type { SecuritySeverity } from '@evtivity/lib/security-severity';
import { formatCalendarDate, formatNumber, formatPercentFixed } from './formatting';

export function getGridColor(isDark: boolean): string {
  return isDark ? '#1e293b' : '#e2e8f0';
}

/** Format a YYYY-MM-DD calendar-date label for chart x-axes as a short day
 * and month in the UI language ("10/13" in English, "13.10." in German),
 * without a time zone shift (formatCalendarDate).
 *
 * ApexCharts' types promise a string but line charts convert date-like
 * categories to a numeric axis and call this with numbers or undefined;
 * a throw inside the formatter blanks the entire chart, so coerce. */
export function formatChartDateLabel(val: unknown): string {
  if (typeof val === 'number') return String(val);
  if (typeof val !== 'string') return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(val)) return val;
  return formatCalendarDate(val, { year: undefined, month: 'numeric', day: 'numeric' });
}

/** Window width below which a chart takes its phone layout (Tailwind `sm`). */
export const PHONE_CHART_BREAKPOINT = 640;

/** Window width below which a chart takes its smaller height (Tailwind `md`). */
export const COMPACT_CHART_BREAKPOINT = 768;

/** Height of a chart below `COMPACT_CHART_BREAKPOINT`. */
export const COMPACT_CHART_HEIGHT = 250;

/**
 * Most x-axis labels a category chart shows at phone width. A 375 px phone
 * leaves about 250 px of plot; labels rotated by 45 degrees need about 17 px
 * each (an 11 px line over sin 45), so 10 labels keep a clear gap.
 */
export const PHONE_AXIS_MAX_LABELS = 10;

/** The same for a chart with a value axis on both sides, which leaves the days half the width. */
export const PHONE_TWO_AXES_MAX_LABELS = 5;

/** The same at every width above: labels are rotated once they do not fit side by side. */
export const AXIS_MAX_LABELS = 15;

type ApexXAxis = NonNullable<ApexOptions['xaxis']>;
type ApexYAxis = Exclude<NonNullable<ApexOptions['yaxis']>, unknown[]>;
type ApexResponsiveEntry = NonNullable<ApexOptions['responsive']>[number];

/**
 * The x-axis of a category chart at phone width: labels always rotated by 45
 * degrees, and only every n-th label shown once there are more than
 * `PHONE_AXIS_MAX_LABELS`, so no two labels overlap. ApexCharts shows label i
 * when i is a multiple of round(count / (tickAmount + 1)); the tick amount is
 * picked so that multiple is ceil(count / max).
 */
export function phoneCategoryAxis(
  labelCount: number,
  maxLabels: number = PHONE_AXIS_MAX_LABELS,
): ApexXAxis {
  return {
    ...thinnedLabels(labelCount, maxLabels),
    labels: { rotate: -45, rotateAlways: true, hideOverlappingLabels: true },
  };
}

/** The tick amount that shows every n-th label once there are more than `maxLabels`. */
function thinnedLabels(labelCount: number, maxLabels: number): { tickAmount?: number } {
  if (labelCount <= maxLabels) return {};
  const step = Math.ceil(labelCount / maxLabels);
  return { tickAmount: Math.max(1, Math.floor(labelCount / step) - 1) };
}

/**
 * The x-axis of a category chart (days, hours) above phone width: the type is pinned (a line
 * chart otherwise turns date-like categories into numbers, which blanks it) and no more than
 * `AXIS_MAX_LABELS` labels show, so the labels of 30 days never lie over each other.
 */
export function categoryAxis(categories: string[]): ApexXAxis {
  return {
    type: 'category',
    categories,
    ...thinnedLabels(categories.length, AXIS_MAX_LABELS),
  };
}

/** The smallest of 1, 2 or 5 times a power of ten that is at least `value`. */
function niceStep(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  const factor = [1, 2, 5, 10].find((f) => f * power >= value * (1 - 1e-9)) ?? 10;
  return Number((factor * power).toPrecision(12));
}

/**
 * The scale of a value axis: it starts at 0 (or below for negative values) and has steps of 1, 2
 * or 5 times a power of ten, never smaller than `smallestStep`, the smallest difference its labels
 * can show (1 for a count, 100 Wh for kWh with one decimal). Without it ApexCharts draws the axis
 * of small numbers with repeated labels, or 0 in the middle.
 *
 * `ticks` fixes the number of steps: the second axis of a chart then shares the grid lines.
 */
export function valueAxis(
  values: ReadonlyArray<number | null | undefined>,
  {
    smallestStep = 1,
    maxTicks = 5,
    ticks,
  }: { smallestStep?: number; maxTicks?: number; ticks?: number } = {},
): { min: number; max: number; tickAmount: number } {
  const known = values.filter((v): v is number => v != null && Number.isFinite(v));
  const high = Math.max(0, ...known);
  const low = Math.min(0, ...known);
  const step = Math.max(
    smallestStep,
    high > low ? niceStep((high - low) / (ticks ?? maxTicks)) : 0,
  );
  const below = Math.ceil(-low / step - 1e-9);
  const above = Math.max(Math.ceil(high / step - 1e-9), below === 0 ? 1 : 0);
  const tickAmount = Math.max(ticks ?? 0, below + above);
  return {
    // Adding 0 turns -0 into 0.
    min: Number((-below * step).toPrecision(12)) + 0,
    max: Number(((tickAmount - below) * step).toPrecision(12)),
    tickAmount,
  };
}

/** The sums of stacked series, one per category: what the value axis of a stacked chart holds. */
export function stackedTotals(series: ReadonlyArray<{ data: readonly number[] }>): number[] {
  const length = Math.max(0, ...series.map((s) => s.data.length));
  return Array.from({ length }, (_, i) => series.reduce((sum, s) => sum + (s.data[i] ?? 0), 0));
}

/**
 * The title of a vertical value axis. The labels keep a least width: beside one-digit labels
 * ApexCharts otherwise cuts the title off at the edge of the chart.
 */
export function axisTitle(
  text: string,
  formatter: (val: number) => string,
): Pick<ApexYAxis, 'title' | 'labels'> {
  return { title: { text }, labels: { minWidth: 40, formatter } };
}

/** The dot of a line chart with one value, which has no line to draw; none otherwise. */
export function lineMarkers(pointCount: number): NonNullable<ApexOptions['markers']> {
  return { size: pointCount === 1 ? 5 : 0 };
}

/**
 * The tooltip of horizontal bars at phone width: in the corner of the chart. Beside a long bar it
 * ran off the screen.
 */
export const PHONE_BAR_TOOLTIP = { fixed: { enabled: true, position: 'topLeft' } } as const;

/** The plot height of a chart with horizontal bars: every row stays readable. */
export function barRowsHeight(rows: number, rowHeight = 26): number {
  return Math.max(300, rows * rowHeight + 90);
}

/** The room of one character of a chart label (12 px), with a little to spare. */
const LABEL_CHAR_WIDTH = 7;

/** The least width that long names leave for the bars beside them on a phone. */
const PHONE_BARS_WIDTH = 130;

/**
 * The labels under horizontal bars that carry a unit or a currency: 0 stands alone. ApexCharts
 * drops the first label once it is wider than 40 px, so "0.0 kW" and "US$0.00" were missing.
 */
export function unitAxisLabel(format: (value: number) => string): (value: string) => string {
  return (value) => (Number(value) === 0 ? '0' : format(Number(value)));
}

/** The value axis of horizontal bars on a phone: as many steps, up to 3, as its labels fit. */
export function phoneValueAxis(
  values: ReadonlyArray<number | null | undefined>,
  smallestStep: number,
  label: (value: number) => string,
): ReturnType<typeof valueAxis> {
  const fits = ({ min, max, tickAmount }: ReturnType<typeof valueAxis>): boolean => {
    const step = (max - min) / tickAmount;
    const longest = Math.max(
      ...Array.from({ length: tickAmount + 1 }, (_, i) => label(min + i * step).length),
    );
    return longest * LABEL_CHAR_WIDTH <= PHONE_BARS_WIDTH / tickAmount;
  };
  const axes = [3, 2, 1].map((maxTicks) => valueAxis(values, { smallestStep, maxTicks }));
  return axes.find(fits) ?? valueAxis(values, { smallestStep, maxTicks: 1 });
}

/**
 * Responsive options of a chart with horizontal bars: the smaller height only while every row
 * fits it, and at phone width few enough steps that the labels under the axis stay apart.
 * `label` writes a value of the axis, when it is more than a whole number.
 */
export function barRowsResponsive(
  rows: number,
  values: ReadonlyArray<number | null | undefined>,
  {
    rowHeight = 26,
    smallestStep = 1,
    label = (value) => formatNumber(value, 0),
  }: { rowHeight?: number; smallestStep?: number; label?: (value: number) => string } = {},
): ApexResponsiveEntry[] {
  const chart = { height: Math.max(COMPACT_CHART_HEIGHT, rows * rowHeight + 90) };
  return [
    { breakpoint: COMPACT_CHART_BREAKPOINT, options: { chart } },
    {
      breakpoint: PHONE_CHART_BREAKPOINT,
      options: {
        chart,
        xaxis: phoneValueAxis(values, smallestStep, label),
        tooltip: PHONE_BAR_TOOLTIP,
      },
    },
  ];
}

/**
 * The responsive entry that gives a category chart the phone x-axis of
 * `phoneCategoryAxis` below 640 px, with the chart height when one is given
 * and any other phone options of the chart.
 */
export function phoneAxisResponsive(
  labelCount: number,
  {
    height,
    options,
    maxLabels,
  }: { height?: number; options?: Omit<ApexOptions, 'xaxis'>; maxLabels?: number } = {},
): ApexResponsiveEntry {
  return {
    breakpoint: PHONE_CHART_BREAKPOINT,
    options: {
      ...options,
      ...(height == null ? {} : { chart: { ...options?.chart, height } }),
      xaxis: phoneCategoryAxis(labelCount, maxLabels),
    },
  };
}

/**
 * Responsive options of a category chart: the smaller height below 768 px,
 * and below 640 px also the phone x-axis. The phone entry repeats the height,
 * so it does not depend on how ApexCharts combines two matching breakpoints.
 */
export function categoryChartResponsive(
  labelCount: number,
  height: number = COMPACT_CHART_HEIGHT,
  maxLabels: number = PHONE_AXIS_MAX_LABELS,
): ApexResponsiveEntry[] {
  return [
    { breakpoint: COMPACT_CHART_BREAKPOINT, options: { chart: { height } } },
    phoneAxisResponsive(labelCount, { height, maxLabels }),
  ];
}

export const CHART_COLORS = {
  primary: '#2563eb',
  secondary: '#6366f1',
  accent: '#06b6d4',
  success: '#10b981',
  warning: '#f59e0b',
  destructive: '#ef4444',
  violet: '#8b5cf6',
  muted: '#6b7280',
} as const;

/** The blue of a line. On dark the darker blue of the bars is too close to the card for a thin line. */
export function blueLineColor(isDark: boolean): string {
  return isDark ? '#60a5fa' : CHART_COLORS.primary;
}

/** The steps of a heat map, few to many, after the color of 0. */
const HEATMAP_STEPS = {
  light: ['#bfdbfe', '#60a5fa', '#2563eb', '#1e3a8a'],
  dark: ['#1d4ed8', '#3b82f6', '#93c5fd', '#dbeafe'],
} as const;
const HEATMAP_ZERO = { light: '#f1f5f9', dark: '#1e293b' } as const;

/**
 * The color ranges of a heat map of counts up to `max`: 0 has a color of its own, so a square with
 * a few never looks as empty as one with none.
 */
export function heatmapRanges(
  max: number,
  isDark: boolean,
): { from: number; to: number; color: string }[] {
  const mode = isDark ? 'dark' : 'light';
  const steps = HEATMAP_STEPS[mode];
  const ranges = steps.map((color, i) => ({
    from: Math.floor((max * i) / steps.length) + 1,
    to: Math.floor((max * (i + 1)) / steps.length),
    color,
  }));
  return [{ from: 0, to: 0, color: HEATMAP_ZERO[mode] }, ...ranges.filter((r) => r.from <= r.to)];
}

/**
 * Security event severity colors for the dashboard donut, worst first: critical red, high orange,
 * medium yellow, low blue, info gray, in darker shades on light and lighter ones on dark. Red stays
 * critical alone.
 */
export function securitySeverityColors(isDark: boolean): Record<SecuritySeverity, string> {
  return isDark
    ? { critical: '#ef4444', high: '#fb923c', medium: '#fde047', low: '#60a5fa', info: '#9ca3af' }
    : { critical: '#b91c1c', high: '#f97316', medium: '#ca8a04', low: '#2563eb', info: '#4b5563' };
}

/**
 * The shared options of a donut chart. The gap between the slices has the color of the card, and
 * the legend gives each slice its count and percent, so a slice is known by more than its color
 * and one too thin for its percent still has it.
 */
export function donutOptions(
  isDark: boolean,
  labels: string[],
  colors: string[],
  { height, digits = 1 }: { height?: number; digits?: number } = {},
): ApexOptions {
  return {
    chart: { type: 'donut', fontFamily: 'inherit', background: 'transparent' },
    theme: { mode: isDark ? 'dark' : 'light' },
    labels,
    colors,
    stroke: { colors: [CHART_SURFACE_COLOR[isDark ? 'dark' : 'light']], width: 2 },
    legend: {
      position: 'bottom',
      formatter: (name: string, opts?: { seriesIndex: number; w: DonutState }) => {
        const series = opts?.w.globals.series ?? [];
        const count = series[opts?.seriesIndex ?? -1];
        if (count == null) return name;
        const total = series.reduce((sum, n) => sum + n, 0);
        const share = total === 0 ? '' : ` (${formatPercentFixed((count / total) * 100, digits)})`;
        return `${name}: ${formatNumber(count, 0)}${share}`;
      },
    },
    // The ring is thinner than a percent is wide: the legend has it, beside the count.
    dataLabels: { enabled: false },
    // By default the tooltip takes the color of its slice, on which its text is hard to read.
    tooltip: {
      fillSeriesColor: false,
      y: { formatter: (count: number) => formatNumber(count, 0) },
    },
    ...(height == null
      ? {}
      : { responsive: [{ breakpoint: COMPACT_CHART_BREAKPOINT, options: { chart: { height } } }] }),
  };
}

/**
 * The formatter of the values drawn on a chart: none for a value that reads as zero. A bar of zero
 * has no height, so its "0.0" lay over the dates of the axis.
 */
export function valueLabel(format: (value: number) => string): (value: number) => string {
  return (value) => {
    const text = format(value);
    return text === format(0) ? '' : text;
  };
}

/** The room a value above its bar takes, as a share of a plot at its smallest height. */
const VALUE_ABOVE_BAR = 0.15;

/** What `valuesAboveBars` reads of the chart it is drawn on. */
interface DrawnBars {
  globals: { gridWidth: number; dataPoints: number };
}

/**
 * The options of upright bars with their values above them: inside, a low bar cut its value in
 * half. Every bar has its value or none has: they all go once the longest is wider than the place
 * of a day (a phone); the tooltip has them anyway. `barValuesAxis` leaves room above the highest bar.
 */
export function valuesAboveBars(
  isDark: boolean,
  values: readonly number[],
  format: (value: number) => string,
): Pick<ApexOptions, 'plotOptions' | 'dataLabels'> {
  const longest = Math.max(0, ...values.map((value) => format(value).length));
  const label = valueLabel(format);
  return {
    plotOptions: {
      bar: { borderRadius: 4, columnWidth: '60%', dataLabels: { position: 'top' } },
    },
    dataLabels: {
      formatter: (value: number, opts?: { w?: DrawnBars }) => {
        const chart = opts?.w?.globals;
        if (chart == null) return label(value);
        const place = chart.gridWidth / Math.max(1, chart.dataPoints);
        return longest * LABEL_CHAR_WIDTH <= place ? label(value) : '';
      },
      offsetY: -20,
      style: { colors: [REFERENCE_LINE_COLOR[isDark ? 'dark' : 'light']] },
    },
  };
}

/** The `valueAxis` of `valuesAboveBars`: the highest value has its room below the top. */
export function barValuesAxis(
  values: readonly number[],
  options: { smallestStep?: number } = {},
): ReturnType<typeof valueAxis> {
  return valueAxis([Math.max(0, ...values) / (1 - VALUE_ABOVE_BAR)], options);
}

/** What the legend reads of a drawn donut. */
interface DonutState {
  globals: { series: number[] };
}

export const PAYMENT_STATUS_COLORS: Record<string, string> = {
  pending: '#f59e0b',
  pre_authorized: '#3b82f6',
  captured: '#22c55e',
  partially_refunded: '#8b5cf6',
  refunded: '#6b7280',
  failed: '#dc2626',
  cancelled: '#9ca3af',
};

/**
 * Escapes text for ApexCharts, which writes series names (legend, tooltip)
 * and the tooltip title as HTML. Every user-entered text that reaches a
 * series name or a tooltip formatter goes through it; axis labels are SVG text
 * and take the raw value.
 */
export function escapeChartText(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Categorical series colors in fixed order (one per vehicle of a depot plan),
 * light and dark steps checked for color-vision separation and contrast
 * against the card surface. A series past the last slot folds into "Other"
 * (`SERIES_OTHER_COLOR`); never generate a color.
 */
export const SERIES_COLORS = {
  light: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6'],
  dark: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9'],
} as const;

export const SERIES_OTHER_COLOR = { light: '#94a3b8', dark: '#64748b' } as const;

/** The card surface behind a chart: the 2px gap between stacked or adjacent fills. */
export const CHART_SURFACE_COLOR = { light: '#ffffff', dark: '#131a25' } as const;

/** A reference line in a chart (a limit, a capacity): text-like ink, not a series color. */
export const REFERENCE_LINE_COLOR = { light: '#334155', dark: '#cbd5e1' } as const;

/** A shaded band behind a chart (a period worth noting, such as a higher price). */
export const BAND_COLOR = { light: '#94a3b8', dark: '#64748b' } as const;

export const SVG_COLORS = {
  stationBody: '#1e293b',
  stationStroke: '#334155',
  stationPort: '#475569',
  connectorAmber: '#f59e0b',
} as const;
