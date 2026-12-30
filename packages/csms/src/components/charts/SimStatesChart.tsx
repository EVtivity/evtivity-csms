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
import type { SimDashboardData } from './sim-dashboard-data';

/** The bars of the chart, in order, with their color. */
const STATE_BARS = [
  { key: 'active', label: 'stations.sim.state.active', color: CHART_COLORS.success },
  { key: 'suspended', label: 'stations.sim.state.suspended', color: CHART_COLORS.warning },
  { key: 'pending', label: 'stations.sim.state.pending', color: CHART_COLORS.accent },
  { key: 'inactive', label: 'stations.sim.state.inactive', color: CHART_COLORS.destructive },
  { key: 'other', label: 'dashboard.sims.stateOther', color: CHART_COLORS.violet },
  { key: 'notFetched', label: 'dashboard.sims.notFetched', color: CHART_COLORS.muted },
  { key: 'deactivated', label: 'dashboard.sims.deactivated', color: CHART_COLORS.secondary },
] as const;

/**
 * The SIMs the user sees by the provider state of their last Refresh, SIMs
 * without a stored status and SIMs deactivated in the CSMS: one bar each.
 */
export function SimStatesChart({
  data,
  info,
  state,
}: {
  data: SimDashboardData | undefined;
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const states = data?.states;
  const categories = useMemo(() => STATE_BARS.map((b) => escapeChartText(t(b.label))), [t]);

  const counts = useMemo(() => STATE_BARS.map((b) => states?.[b.key] ?? 0), [states]);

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
        bar: { horizontal: true, borderRadius: 4, barHeight: '60%', distributed: true },
      },
      xaxis: {
        type: 'category',
        ...valueAxis(counts),
        categories,
        labels: { formatter: (val: string) => formatNumber(Number(val), 0) },
      },
      yaxis: { labels: { maxWidth: 200 } },
      dataLabels: { enabled: false },
      legend: { show: false },
      tooltip: { y: { formatter: (val: number) => formatNumber(val, 0) } },
      colors: STATE_BARS.map((b) => b.color),
      responsive: barRowsResponsive(counts.length, counts),
    }),
    [isDark, categories, counts, i18n.language],
  );

  const series = useMemo(
    () => [
      {
        name: escapeChartText(t('dashboard.sims.sims')),
        data: counts,
      },
    ],
    [t, counts],
  );

  return (
    <ChartCard
      title={t('dashboard.sims.statesTitle')}
      info={info}
      description={states == null ? undefined : t('dashboard.sims.total', { count: states.total })}
      testId="sim-states-chart"
    >
      <ChartBody
        state={state}
        isEmpty={(states?.total ?? 0) === 0}
        emptyText={t('dashboard.sims.noSims')}
      >
        <ApexChart
          label={t('dashboard.sims.statesTitle')}
          options={options}
          series={series}
          type="bar"
          height={barRowsHeight(counts.length)}
        />
      </ChartBody>
    </ChartCard>
  );
}
