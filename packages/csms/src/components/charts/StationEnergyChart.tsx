// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  getGridColor,
  formatChartDateLabel,
  categoryChartResponsive,
} from '@/lib/chart-theme';
import { formatNumber } from '@/lib/formatting';
import { EmptyState } from '@/components/ui/content-state';

interface StationEnergyChartProps {
  data: { date: string; energyWh: number }[];
  actions?: React.ReactNode;
}

export function StationEnergyChart({ data, actions }: StationEnergyChartProps): React.JSX.Element {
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
      plotOptions: {
        bar: { borderRadius: 4, columnWidth: '60%' },
      },
      dataLabels: {
        formatter: (val: number) => formatNumber(val / 1000, 1),
      },
      xaxis: {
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
    [isDark, data, t],
  );

  const series = useMemo(
    () => [{ name: t('charts.energy'), data: data.map((d) => d.energyWh) }],
    [t, data],
  );

  return (
    <Card>
      <CardHeader
        variant="actions"
        actionsPosition="wrap"
        title={t('charts.energyKwhPerDay')}
        titleClassName="text-base"
        actions={actions}
      />
      <CardContent>
        {data.length === 0 ? (
          <EmptyState>{t('charts.noEnergyData')}</EmptyState>
        ) : (
          <ApexChart
            label={t('charts.energyKwhPerDay')}
            options={options}
            series={series}
            type="bar"
            height={300}
          />
        )}
      </CardContent>
    </Card>
  );
}
