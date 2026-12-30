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
  stackedTotals,
} from '@/lib/chart-theme';
import { formatNumber } from '@/lib/formatting';
import { ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from './ChartCard';
import type { LocalControllerDashboardData } from './local-controller-dashboard-data';

/**
 * Controllers online and offline, and their member stations online, offline
 * through an offline controller and offline beside an online one: one stacked
 * bar each.
 */
export function LocalControllerStatusChart({
  data,
  info,
  state,
}: {
  data: LocalControllerDashboardData | undefined;
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const totals = data?.totals;
  const categories = useMemo(
    () => [
      escapeChartText(t('dashboard.localControllers.controllers')),
      escapeChartText(t('dashboard.localControllers.memberStations')),
    ],
    [t],
  );

  const series = useMemo(
    () => [
      {
        name: t('dashboard.localControllers.online'),
        data: [totals?.controllersOnline ?? 0, totals?.membersOnline ?? 0],
      },
      {
        name: t('dashboard.localControllers.offlineViaController'),
        data: [0, totals?.membersOfflineViaController ?? 0],
      },
      {
        name: t('dashboard.localControllers.offline'),
        data: [
          (totals?.controllers ?? 0) - (totals?.controllersOnline ?? 0),
          totals?.membersOffline ?? 0,
        ],
      },
    ],
    [t, totals],
  );

  const options = useMemo<ApexOptions>(
    () => ({
      chart: {
        type: 'bar',
        stacked: true,
        toolbar: { show: false },
        fontFamily: 'inherit',
        background: 'transparent',
      },
      theme: { mode: isDark ? 'dark' : 'light' },
      grid: { borderColor: getGridColor(isDark) },
      plotOptions: { bar: { horizontal: true, borderRadius: 4, barHeight: '50%' } },
      xaxis: {
        type: 'category',
        ...valueAxis(stackedTotals(series)),
        categories,
        labels: { formatter: (val: string) => formatNumber(Number(val), 0) },
      },
      yaxis: { labels: { maxWidth: 200 } },
      dataLabels: { enabled: false },
      legend: { show: true, position: 'top', horizontalAlign: 'left' },
      tooltip: { y: { formatter: (val: number) => formatNumber(val, 0) } },
      colors: [CHART_COLORS.success, CHART_COLORS.warning, CHART_COLORS.muted],
      responsive: barRowsResponsive(categories.length, stackedTotals(series)),
    }),
    [isDark, categories, series, i18n.language],
  );

  return (
    <ChartCard
      title={t('dashboard.localControllers.statusTitle')}
      info={info}
      testId="local-controller-status-chart"
    >
      <ChartBody
        state={state}
        isEmpty={(totals?.controllers ?? 0) === 0}
        emptyText={t('dashboard.localControllers.noControllers')}
      >
        <ApexChart
          label={t('dashboard.localControllers.statusTitle')}
          options={options}
          series={series}
          type="bar"
          height={barRowsHeight(categories.length)}
        />
      </ChartBody>
    </ChartCard>
  );
}
