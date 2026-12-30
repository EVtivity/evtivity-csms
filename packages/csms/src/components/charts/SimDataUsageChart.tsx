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
  formatChartDateLabel,
  getGridColor,
  categoryAxis,
  valueAxis,
} from '@/lib/chart-theme';
import { formatSimData } from '@/components/sim/sim-connectivity';
import { CHART_HEIGHT, ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from './ChartCard';
import type { SimDashboardData } from './sim-dashboard-data';

/**
 * The cellular data of the stored SIM sessions per day of the chosen period,
 * by the day each session ended. The sums can hold several providers, so they are in
 * decimal units.
 */
export function SimDataUsageChart({
  data,
  actions,
  info,
  state,
}: {
  data: SimDashboardData | undefined;
  actions?: React.ReactNode;
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const usage = data?.usage;
  const days = useMemo(() => usage?.days ?? [], [usage]);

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
      xaxis: {
        ...categoryAxis(days.map((d) => d.date)),
        labels: { formatter: formatChartDateLabel },
      },
      yaxis: {
        // Round steps of the decimal MB the labels show.
        ...valueAxis(
          days.map((d) => d.bytes),
          { smallestStep: 1000 },
        ),
        labels: { formatter: (val: number) => formatSimData(Math.round(val), null) },
      },
      tooltip: { y: { formatter: (val: number) => formatSimData(Math.round(val), null) } },
      colors: [CHART_COLORS.primary],
      responsive: categoryChartResponsive(days.length),
    }),
    [isDark, days, i18n.language],
  );

  const series = useMemo(
    () => [{ name: t('dashboard.sims.dataUsed'), data: days.map((d) => d.bytes) }],
    [t, days],
  );

  return (
    <ChartCard
      title={t('dashboard.sims.dataUsageTitle')}
      info={info}
      actions={actions}
      description={
        usage == null
          ? undefined
          : t('dashboard.sims.usageSummary', {
              amount: formatSimData(usage.totalBytes, null),
              count: usage.sessions,
            })
      }
      testId="sim-data-usage-chart"
    >
      <ChartBody
        state={state}
        isEmpty={(usage?.sessions ?? 0) === 0}
        emptyText={t('dashboard.sims.noSessions')}
      >
        <ApexChart
          label={t('dashboard.sims.dataUsageTitle')}
          options={options}
          series={series}
          type="bar"
          height={CHART_HEIGHT}
        />
      </ChartBody>
    </ChartCard>
  );
}
