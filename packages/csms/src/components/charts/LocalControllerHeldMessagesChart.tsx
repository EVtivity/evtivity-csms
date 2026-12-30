// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  escapeChartText,
  getGridColor,
  valueAxis,
  barRowsResponsive,
  barRowsHeight,
} from '@/lib/chart-theme';
import { formatNumber } from '@/lib/formatting';
import { ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from './ChartCard';
import type { LocalControllerDashboardData } from './local-controller-dashboard-data';

/**
 * Per controller: the transaction messages it holds now after repeated CSMS
 * refusals, and its link drops in the chosen period.
 */
export function LocalControllerHeldMessagesChart({
  data,
  actions,
  info,
  state,
}: {
  data: LocalControllerDashboardData | undefined;
  actions?: React.ReactNode;
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const controllers = useMemo(() => data?.controllers ?? [], [data]);
  const labels = useMemo(() => controllers.map((c) => escapeChartText(c.stationId)), [controllers]);

  const series = useMemo(
    () => [
      {
        name: t('dashboard.localControllers.heldMessages'),
        data: controllers.map((c) => c.heldMessages),
      },
      {
        name: t('dashboard.localControllers.linkDrops'),
        data: controllers.map((c) => c.linkDrops),
      },
    ],
    [t, controllers],
  );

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
      // The names stand beside their bars: under them long names were cut off.
      plotOptions: { bar: { horizontal: true, borderRadius: 4, barHeight: '70%' } },
      dataLabels: { enabled: false },
      legend: { show: true, position: 'top', horizontalAlign: 'left' },
      xaxis: {
        type: 'category',
        ...valueAxis(series.flatMap((s) => s.data)),
        categories: labels,
        labels: { formatter: (val: string) => formatNumber(Number(val), 0) },
      },
      yaxis: { labels: { maxWidth: 200 } },
      tooltip: { y: { formatter: (val: number) => formatNumber(val, 0) } },
      colors: [CHART_COLORS.warning, CHART_COLORS.destructive],
      responsive: barRowsResponsive(
        labels.length,
        series.flatMap((s) => s.data),
        { rowHeight: 40 },
      ),
    }),
    [isDark, labels, series, i18n.language],
  );

  return (
    <ChartCard
      title={t('dashboard.localControllers.heldMessagesTitle')}
      info={info}
      actions={actions}
      testId="local-controller-held-messages-chart"
    >
      <ChartBody
        state={state}
        isEmpty={controllers.length === 0}
        emptyText={t('dashboard.localControllers.noControllers')}
      >
        <ApexChart
          label={t('dashboard.localControllers.heldMessagesTitle')}
          options={options}
          series={series}
          type="bar"
          height={barRowsHeight(labels.length, 40)}
        />
      </ChartBody>
    </ChartCard>
  );
}
