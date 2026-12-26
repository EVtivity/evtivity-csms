// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { ChartBody, type QueryState } from './ChartBody';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  getGridColor,
  formatChartDateLabel,
  categoryChartResponsive,
} from '@/lib/chart-theme';
import { formatNumber } from '@/lib/formatting';
import { ChartCard } from '@/components/charts/ChartCard';

interface EnergyChartProps {
  data: { date: string; energyWh: number }[];
  title?: string;
  actions?: React.ReactNode;
  info?: string;
  /** The state of the query behind the chart; omitted, the chart shows as given. */
  state?: QueryState;
}

export function EnergyChart({
  data,
  title,
  actions,
  info,
  state,
}: EnergyChartProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const resolvedTitle = title ?? t('charts.energyDelivered');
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
      stroke: { curve: 'smooth', width: 2 },
      xaxis: {
        // Pin the axis type: line charts otherwise convert date-like string
        // categories to a numeric axis, which blanks the chart when the
        // label formatter receives numbers.
        type: 'category',
        categories: data.map((d) => d.date),
        labels: {
          formatter: formatChartDateLabel,
        },
      },
      yaxis: {
        title: { text: t('charts.kWh') },
        labels: {
          formatter: (val: number) => formatNumber(val / 1000, 1),
        },
      },
      tooltip: {
        y: {
          formatter: (val: number) =>
            t('charts.energyValue', { value: formatNumber(val / 1000, 2) }),
        },
      },
      colors: [CHART_COLORS.primary],
      responsive: categoryChartResponsive(data.length),
    }),
    [isDark, data, t, i18n.language],
  );

  const series = useMemo(
    () => [{ name: t('charts.energy'), data: data.map((d) => d.energyWh) }],
    [t, data],
  );

  return (
    <ChartCard title={resolvedTitle} info={info} actions={actions}>
      <ChartBody state={state} isEmpty={data.length === 0} emptyText={t('charts.noEnergyData')}>
        <ApexChart
          label={resolvedTitle}
          options={options}
          series={series}
          type="line"
          height={300}
        />
      </ChartBody>
    </ChartCard>
  );
}
