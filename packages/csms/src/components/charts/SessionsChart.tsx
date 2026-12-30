// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { ChartBody, type QueryState } from './ChartBody';
import { formatNumber } from '@/lib/formatting';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  getGridColor,
  formatChartDateLabel,
  categoryChartResponsive,
  axisTitle,
  categoryAxis,
  barValuesAxis,
  valuesAboveBars,
} from '@/lib/chart-theme';
import { ChartCard } from '@/components/charts/ChartCard';

interface SessionsChartProps {
  data: { date: string; count: number }[];
  /** Defaults to Sessions per Day. */
  title?: string;
  actions?: React.ReactNode;
  info?: string;
  /** The state of the query behind the chart; omitted, the chart shows as given. */
  state?: QueryState;
}

export function SessionsChart({
  data,
  title,
  actions,
  info,
  state,
}: SessionsChartProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'bar',
        toolbar: { show: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      ...valuesAboveBars(
        isDark,
        data.map((d) => d.count),
        (val) => formatNumber(val, 0),
      ),
      xaxis: {
        ...categoryAxis(data.map((d) => d.date)),
        labels: { formatter: formatChartDateLabel },
      },
      yaxis: {
        ...barValuesAxis(data.map((d) => d.count)),
        ...axisTitle(t('charts.sessions'), (val) => formatNumber(val, 0)),
      },
      colors: [CHART_COLORS.primary],
      responsive: categoryChartResponsive(data.length),
    }),
    [isDark, data, t, i18n.language],
  );

  const series = useMemo(
    () => [{ name: t('charts.sessions'), data: data.map((d) => d.count) }],
    [t, data],
  );

  return (
    <ChartCard title={title ?? t('charts.sessionsPerDay')} info={info} actions={actions}>
      <ChartBody state={state} isEmpty={data.length === 0} emptyText={t('charts.noData')}>
        <ApexChart
          label={title ?? t('charts.sessionsPerDay')}
          options={options}
          series={series}
          type="bar"
          height={300}
        />
      </ChartBody>
    </ChartCard>
  );
}
