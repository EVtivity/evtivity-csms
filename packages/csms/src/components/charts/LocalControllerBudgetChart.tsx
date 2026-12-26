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
 * Per controller with a delegated panel: the zone budget it last reported
 * (kW) beside what its members draw now. A budget the CSMS does not count as
 * confirmed (stale, unbound or for an older zone configuration) says so in the
 * tooltip.
 */
export function LocalControllerBudgetChart({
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
  const zones = useMemo(() => (data?.controllers ?? []).filter((c) => c.delegatedPanel), [data]);
  const labels = useMemo(() => zones.map((c) => escapeChartText(c.stationId)), [zones]);

  const options = useMemo<ApexOptions>(() => {
    const kw = (val: number): string => `${formatNumber(val, 1)} kW`;
    return {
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
      yaxis: { labels: { formatter: kw } },
      tooltip: {
        y: {
          formatter: (
            val: number | null,
            opts?: { seriesIndex?: number; dataPointIndex?: number },
          ) => {
            if (val == null) return t('dashboard.localControllers.noBudget');
            const zone = zones[opts?.dataPointIndex ?? -1];
            if (opts?.seriesIndex === 0 && zone != null && !zone.budgetConfirmed) {
              return `${kw(val)} (${t('dashboard.localControllers.budgetUnconfirmed')})`;
            }
            return kw(val);
          },
        },
      },
      colors: [CHART_COLORS.primary, CHART_COLORS.accent],
      responsive: categoryChartResponsive(labels.length),
    };
  }, [isDark, labels, zones, t, i18n.language]);

  const series = useMemo(
    () => [
      { name: t('dashboard.localControllers.budget'), data: zones.map((c) => c.budgetKw) },
      { name: t('dashboard.localControllers.draw'), data: zones.map((c) => c.drawKw) },
    ],
    [t, zones],
  );

  return (
    <ChartCard
      title={t('dashboard.localControllers.budgetTitle')}
      info={info}
      testId="local-controller-budget-chart"
    >
      <ChartBody
        state={state}
        isEmpty={zones.length === 0}
        emptyText={t('dashboard.localControllers.noZones')}
      >
        <ApexChart
          label={t('dashboard.localControllers.budgetTitle')}
          options={options}
          series={series}
          type="bar"
          height={CHART_HEIGHT}
        />
      </ChartBody>
    </ChartCard>
  );
}
