// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import {
  CHART_COLORS,
  categoryChartResponsive,
  escapeChartText,
  getGridColor,
} from '@/lib/chart-theme';
import { formatNumber } from '@/lib/formatting';
import { CHART_HEIGHT, ChartBody, type QueryState } from './ChartBody';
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
      plotOptions: { bar: { borderRadius: 4, columnWidth: '60%' } },
      dataLabels: { enabled: false },
      legend: { show: true, position: 'top', horizontalAlign: 'left' },
      xaxis: { type: 'category', categories: labels },
      yaxis: { labels: { formatter: (val: number) => formatNumber(val, 0) } },
      tooltip: { y: { formatter: (val: number) => formatNumber(val, 0) } },
      colors: [CHART_COLORS.warning, CHART_COLORS.destructive],
      responsive: categoryChartResponsive(labels.length),
    }),
    [isDark, labels, i18n.language],
  );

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
          height={CHART_HEIGHT}
        />
      </ChartBody>
    </ChartCard>
  );
}
