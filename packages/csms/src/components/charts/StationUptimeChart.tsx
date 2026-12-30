// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  categoryAxis,
  categoryChartResponsive,
  formatChartDateLabel,
  getGridColor,
  lineMarkers,
} from '@/lib/chart-theme';
import { formatPercentFixed } from '@/lib/formatting';
import { EmptyState } from '@/components/ui/content-state';

interface StationUptimeChartProps {
  data: { date: string; uptimePercent: number }[];
}

export function StationUptimeChart({ data }: StationUptimeChartProps): React.JSX.Element {
  const { t } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';

  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'area',
        toolbar: { show: false },
        zoom: { enabled: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      dataLabels: { enabled: false },
      stroke: { curve: 'smooth', width: 2 },
      markers: lineMarkers(data.length),
      fill: {
        type: 'gradient',
        gradient: { opacityFrom: 0.4, opacityTo: 0.05 },
      },
      xaxis: {
        ...categoryAxis(data.map((d) => d.date)),
        labels: {
          formatter: formatChartDateLabel,
        },
      },
      yaxis: {
        title: { text: '%' },
        min: 0,
        max: 100,
        labels: {
          formatter: (val: number) => formatPercentFixed(val, 0),
        },
      },
      tooltip: {
        y: {
          formatter: (val: number) => formatPercentFixed(val, 1),
        },
      },
      colors: [CHART_COLORS.success],
      responsive: categoryChartResponsive(data.length),
    }),
    [isDark, data],
  );

  const series = useMemo(
    () => [{ name: t('charts.uptime'), data: data.map((d) => d.uptimePercent) }],
    [t, data],
  );

  if (data.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('charts.uptimePerDay')}</CardTitle>
        </CardHeader>
        <CardContent>
          <EmptyState>{t('charts.noUptimeData')}</EmptyState>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t('charts.uptimePerDay')}</CardTitle>
      </CardHeader>
      <CardContent>
        <ApexChart
          label={t('charts.uptimePerDay')}
          options={options}
          series={series}
          type="area"
          height={300}
        />
      </CardContent>
    </Card>
  );
}
