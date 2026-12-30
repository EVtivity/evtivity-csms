// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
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
import { formatNumber } from '@/lib/formatting';
import { ChartCard } from '@/components/charts/ChartCard';
import { CHART_HEIGHT, ChartBody, type QueryState } from '@/components/charts/ChartBody';

interface StationEnergyChartProps {
  data: { date: string; energyWh: number }[];
  actions?: React.ReactNode;
  /** The state of the query behind the chart; omitted, the chart shows as given. */
  state?: QueryState;
}

export function StationEnergyChart({
  data,
  actions,
  state,
}: StationEnergyChartProps): React.JSX.Element {
  const { t } = useTranslation();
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
        data.map((d) => d.energyWh),
        (val) => formatNumber(val / 1000, 1),
      ),
      xaxis: {
        ...categoryAxis(data.map((d) => d.date)),
        labels: { formatter: formatChartDateLabel },
      },
      yaxis: {
        ...barValuesAxis(
          data.map((d) => d.energyWh),
          { smallestStep: 100 },
        ),
        ...axisTitle(t('charts.kWh'), (val) => formatNumber(val / 1000, 1)),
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
    [isDark, data, t],
  );

  const series = useMemo(
    () => [{ name: t('charts.energy'), data: data.map((d) => d.energyWh) }],
    [t, data],
  );

  return (
    <ChartCard title={t('charts.energyKwhPerDay')} actions={actions}>
      <ChartBody state={state} isEmpty={data.length === 0} emptyText={t('charts.noEnergyData')}>
        <ApexChart
          label={t('charts.energyKwhPerDay')}
          options={options}
          series={series}
          type="bar"
          height={CHART_HEIGHT}
        />
      </ChartBody>
    </ChartCard>
  );
}
