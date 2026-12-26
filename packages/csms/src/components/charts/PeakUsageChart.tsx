// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { ChartBody, type QueryState } from './ChartBody';
import { useAuth } from '@/lib/auth';
import { CHART_COLORS, getGridColor } from '@/lib/chart-theme';
import { ChartCard } from '@/components/charts/ChartCard';

interface PeakUsageChartProps {
  data: { hour: number; dayOfWeek: number; count: number }[];
  actions?: React.ReactNode;
  info?: string;
  /** The state of the query behind the chart; omitted, the chart shows as given. */
  state?: QueryState;
}

export function PeakUsageChart({
  data,
  actions,
  info,
  state,
}: PeakUsageChartProps): React.JSX.Element {
  const { t } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const dayNames = useMemo(
    () => [
      t('charts.mon'),
      t('charts.tue'),
      t('charts.wed'),
      t('charts.thu'),
      t('charts.fri'),
      t('charts.sat'),
      t('charts.sun'),
    ],
    [t],
  );
  const seriesData = useMemo(
    () =>
      dayNames.map((day, dayIdx) => ({
        name: day,
        data: Array.from({ length: 24 }, (_, hour) => {
          const match = data.find((d) => d.dayOfWeek === dayIdx + 1 && d.hour === hour);
          return { x: `${String(hour).padStart(2, '0')}:00`, y: match?.count ?? 0 };
        }),
      })),
    [dayNames, data],
  );

  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'heatmap',
        toolbar: { show: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      stroke: { show: true, colors: [isDark ? '#0f172a' : '#ffffff'], width: 1 },
      dataLabels: { enabled: false },
      colors: [CHART_COLORS.primary],
      xaxis: {
        labels: {
          rotate: -45,
          hideOverlappingLabels: true,
        },
      },
      responsive: [
        {
          breakpoint: 768,
          options: {
            chart: { height: 250 },
            xaxis: {
              labels: { show: false },
            },
          },
        },
      ],
    }),
    [isDark],
  );

  return (
    <ChartCard title={t('charts.peakUsage')} info={info} actions={actions}>
      <ChartBody state={state} isEmpty={data.length === 0} emptyText={t('charts.noData')}>
        <ApexChart
          label={t('charts.peakUsage')}
          options={options}
          series={seriesData}
          type="heatmap"
          height={300}
        />
      </ChartBody>
    </ChartCard>
  );
}
