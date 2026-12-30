// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  COMPACT_CHART_HEIGHT,
  PHONE_TWO_AXES_MAX_LABELS,
  blueLineColor,
  formatChartDateLabel,
  getGridColor,
  categoryChartResponsive,
  axisTitle,
  categoryAxis,
  lineMarkers,
  valueAxis,
} from '@/lib/chart-theme';
import { formatNumber } from '@/lib/formatting';
import { ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from '@/components/charts/ChartCard';

export interface SessionActivityData {
  days: Array<{ date: string; sessionCount: number; energyWh: number }>;
  totals: { sessionCount: number; energyWh: number };
}

/**
 * Sessions per day (bars) and their energy (line, kWh) of one kind of
 * session, with a summary line under the title. The Plug and Charge and free
 * vend charts render through it.
 */
export function SessionActivityChart({
  title,
  summary,
  data,
  actions,
  info,
  emptyText,
  state,
}: {
  title: string;
  /** Lines under the title (totals, counts). */
  summary: string[];
  data: SessionActivityData | undefined;
  actions?: React.ReactNode | undefined;
  info?: string | undefined;
  emptyText: string;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const days = useMemo(() => data?.days ?? [], [data]);

  const sessionAxis = useMemo(() => valueAxis(days.map((d) => d.sessionCount)), [days]);
  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'line',
        toolbar: { show: false },
        zoom: { enabled: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      stroke: { width: [0, 2], curve: 'smooth' },
      markers: lineMarkers(days.length),
      plotOptions: { bar: { borderRadius: 4, columnWidth: '60%' } },
      xaxis: {
        ...categoryAxis(days.map((d) => d.date)),
        labels: { formatter: formatChartDateLabel },
      },
      yaxis: [
        {
          ...sessionAxis,
          ...axisTitle(t('charts.sessions'), (val) => formatNumber(val, 0)),
        },
        {
          opposite: true,
          // The same number of steps as the sessions, whose grid lines it shares.
          ...valueAxis(
            days.map((d) => d.energyWh / 1000),
            { smallestStep: 0.1, ticks: sessionAxis.tickAmount },
          ),
          ...axisTitle(t('charts.kWh'), (val) => formatNumber(val, 1)),
        },
      ],
      tooltip: {
        shared: true,
        y: [
          { formatter: (val: number) => formatNumber(val, 0) },
          { formatter: (val: number) => t('charts.energyValue', { value: formatNumber(val, 2) }) },
        ],
      },
      dataLabels: { enabled: false },
      colors: [blueLineColor(isDark), CHART_COLORS.success],
      responsive: categoryChartResponsive(
        days.length,
        COMPACT_CHART_HEIGHT,
        PHONE_TWO_AXES_MAX_LABELS,
      ),
    }),
    [isDark, days, sessionAxis, t, i18n.language],
  );

  const series = useMemo(
    () => [
      { name: t('charts.sessions'), type: 'column', data: days.map((d) => d.sessionCount) },
      { name: t('charts.energy'), type: 'line', data: days.map((d) => d.energyWh / 1000) },
    ],
    [t, days],
  );

  const isEmpty = data == null || data.totals.sessionCount === 0;

  return (
    <ChartCard
      title={title}
      info={info}
      description={summary.map((line) => (
        <p key={line} className="text-xs text-muted-foreground">
          {line}
        </p>
      ))}
      actions={actions}
    >
      <ChartBody state={state} isEmpty={isEmpty} emptyText={emptyText}>
        <ApexChart label={title} options={options} series={series} type="line" height={300} />
      </ChartBody>
    </ChartCard>
  );
}
