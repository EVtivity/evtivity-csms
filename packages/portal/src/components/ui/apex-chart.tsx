// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import ApexCharts, { type ApexOptions } from 'apexcharts';
import { chartTable } from '@evtivity/lib/chart-table';
import {
  chartStops,
  hideTooltip,
  keepTooltipsOnScreen,
  showTooltipAt,
  tooltipText,
  type ChartWithState,
} from './apex-chart-stops';

type ChartType = NonNullable<NonNullable<ApexOptions['chart']>['type']>;

interface ApexChartProps {
  /** What the chart shows, for screen readers: the title above it. */
  label: string;
  type: ChartType;
  series: NonNullable<ApexOptions['series']>;
  options: ApexOptions;
  height?: string | number;
  width?: string | number;
}

type DrawnProps = Required<Omit<ApexChartProps, 'label'>>;

/** The chart draws its tooltip up to 20 ms after an event that follows another one closely. */
const TOOLTIP_DELAY_MS = 40;

/** Equal by content; two functions are equal only when they are the same one. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}

/**
 * An ApexCharts chart. Draws once, then hands the chart only what changed: new series alone
 * move the chart, changed options redraw it.
 *
 * Without a mouse: Tab reaches the chart, the arrow keys, Page Up, Page Down, Home and End walk
 * its values with the tooltip, Escape closes it. Screen readers hear each value and find all of
 * them in a table beside the chart.
 */
export function ApexChart({
  label,
  type,
  series,
  options,
  height = 'auto',
  width = '100%',
}: ApexChartProps): React.JSX.Element {
  const { t } = useTranslation();
  const [spoken, setSpoken] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ApexCharts | null>(null);
  const drawn = useRef<DrawnProps | null>(null);
  const stop = useRef(-1);
  const speak = useRef(0);

  // Before the effect that draws or updates, so its cleanup ends the chart of this mount.
  useEffect(
    () => () => {
      window.clearTimeout(speak.current);
      chart.current?.destroy();
      chart.current = null;
      drawn.current = null;
    },
    [],
  );

  useEffect(() => {
    const before = drawn.current;
    drawn.current = { type, series, options, height, width };
    const all = {
      // A clicked bar or slice keeps the color of its legend; the library would leave it darker.
      states: { active: { filter: { type: 'none' } } },
      ...options,
      chart: { ...options.chart, type, height, width },
      series,
    };
    if (chart.current === null || before === null) {
      chart.current = new ApexCharts(host.current, all);
      void chart.current.render();
      return;
    }
    const sameOptions =
      type === before.type &&
      height === before.height &&
      width === before.width &&
      sameValue(options, before.options);
    if (!sameOptions) void chart.current.updateOptions(all);
    else if (!sameValue(series, before.series)) void chart.current.updateSeries(series);
  }, [type, series, options, height, width]);

  useEffect(() => (host.current === null ? undefined : keepTooltipsOnScreen(host.current)), []);

  function leave(): void {
    stop.current = -1;
    window.clearTimeout(speak.current);
    setSpoken('');
    if (host.current !== null) hideTooltip(host.current);
  }

  /**
   * The library drops all but the last of the events a tap sends at once, and a ring or pie shows
   * nothing for that last one. The click comes after them.
   */
  function handleClick(event: React.MouseEvent): void {
    if (!(event.target instanceof SVGElement)) return;
    const { target: element, clientX, clientY } = event;
    showTooltipAt({ element, clientX, clientY });
  }

  function handleKeyDown(event: React.KeyboardEvent): void {
    if (host.current === null || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape') {
      if (stop.current === -1) return;
      // Closes the tooltip only, not the dialog the chart may stand in.
      event.stopPropagation();
      leave();
      return;
    }
    const stops = chartStops(host.current, chart.current as ChartWithState | null);
    const last = stops.length - 1;
    const at = stop.current;
    const page = Math.max(1, Math.round(stops.length / 10));
    const targets: Record<string, number> = {
      ArrowRight: at + 1,
      ArrowDown: at + 1,
      ArrowLeft: at === -1 ? last : at - 1,
      ArrowUp: at === -1 ? last : at - 1,
      PageDown: at + page,
      PageUp: at - page,
      Home: 0,
      End: last,
    };
    const target = targets[event.key];
    if (target === undefined || last < 0) return;
    event.preventDefault();
    stop.current = Math.min(last, Math.max(0, target));
    const next = stops[stop.current];
    if (next !== undefined) showTooltipAt(next);
    window.clearTimeout(speak.current);
    speak.current = window.setTimeout(() => {
      if (host.current !== null) setSpoken(tooltipText(host.current));
    }, TOOLTIP_DELAY_MS);
  }

  return (
    <div className="relative">
      <div
        ref={host}
        role="application"
        aria-label={t('common.twoSentences', { first: label, second: t('charts.keysHint') })}
        tabIndex={0}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onBlur={leave}
        // A tooltip wider than the screen wraps.
        className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&_.apexcharts-tooltip]:w-max! [&_.apexcharts-tooltip]:whitespace-normal! [&_.apexcharts-tooltip]:wrap-break-word"
      />
      <p aria-live="polite" className="sr-only">
        {spoken}
      </p>
      <ChartTableForScreenReaders label={label} options={options} series={series} host={host} />
    </div>
  );
}

/** The values of the chart, built once the chart comes into view and never for more than a page. */
function ChartTableForScreenReaders({
  label,
  options,
  series,
  host,
}: Pick<ApexChartProps, 'label' | 'options' | 'series'> & {
  host: React.RefObject<HTMLDivElement | null>;
}): React.JSX.Element | null {
  const { t, i18n } = useTranslation();
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    if (seen || host.current === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(host.current);
    return () => {
      observer.disconnect();
    };
  }, [seen, host]);

  const table = useMemo(() => {
    if (!seen) return null;
    const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 });
    return chartTable(options, series, (value) => number.format(value));
  }, [seen, options, series, i18n.language]);

  if (table === null || table.rows.length === 0) return null;
  return (
    <div className="sr-only">
      <table>
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">{t('charts.tableLabel')}</th>
            {(table.columns ?? [t('charts.tableValue')]).map((name, index) => (
              <th key={index} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => (
            <tr key={index}>
              <th scope="row">{row.label}</th>
              {row.values.map((value, column) => (
                <td key={column}>{value ?? '-'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {table.hiddenRows > 0 && <p>{t('charts.tableMoreRows', { number: table.hiddenRows })}</p>}
      {table.hiddenColumns > 0 && (
        <p>{t('charts.tableMoreColumns', { number: table.hiddenColumns })}</p>
      )}
    </div>
  );
}
