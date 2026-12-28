// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { CHART_HEIGHT, ChartBody, type QueryState } from './ChartBody';
import { EmptyDonut } from './EmptyDonut';
import { formatNumber } from '@/lib/formatting';
import { useAuth } from '@/lib/auth';
import { STATUS_SLICE_COLORS } from '@evtivity/lib/charger-status';
import { ChartCard } from '@/components/charts/ChartCard';

interface StationStatusChartProps {
  data: { status: string; count: number }[];
  info?: string;
  /** The state of the query behind the chart; omitted, the chart shows as given. */
  state?: QueryState;
}

export function StationStatusChart({
  data,
  info,
  state,
}: StationStatusChartProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const labels: string[] = useMemo(
    () => data.map((d) => t(`status.${d.status}`, d.status)),
    [data, t],
  );
  const values = useMemo(() => data.map((d) => d.count), [data]);
  const colors = useMemo(() => data.map((d) => STATUS_SLICE_COLORS[d.status] ?? '#6b7280'), [data]);

  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'donut',
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      labels,
      colors,
      legend: { position: 'bottom' },
      dataLabels: { formatter: (val: number) => `${formatNumber(val, 1)}%` },
      responsive: [
        {
          breakpoint: 768,
          options: {
            chart: { height: 250 },
          },
        },
      ],
    }),
    [isDark, labels, colors, i18n.language],
  );

  return (
    <ChartCard title={t('charts.stationStatus')} info={info}>
      <ChartBody
        state={state}
        isEmpty={values.length === 0}
        emptyText={t('charts.noConnectors')}
        emptyChart={<EmptyDonut text={t('charts.noConnectors')} />}
      >
        <ApexChart
          label={t('charts.stationStatus')}
          options={options}
          series={values}
          type="donut"
          height={CHART_HEIGHT}
        />
      </ChartBody>
    </ChartCard>
  );
}
