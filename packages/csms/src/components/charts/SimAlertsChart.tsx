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
import {
  SIM_DASHBOARD_ALERT_KINDS,
  type SimDashboardAlertKind,
  type SimDashboardData,
} from './sim-dashboard-data';

/** The timeline labels of the SIM alert kinds, shared with the Connectivity tab. */
const KIND_LABEL = {
  data_limit: 'stations.sim.kind.dataLimit',
  data_warning: 'stations.sim.kind.dataWarning',
  device_changed: 'stations.sim.kind.deviceChanged',
  device_model_changed: 'stations.sim.kind.deviceModelChanged',
  first_device: 'stations.sim.kind.firstDevice',
} as const satisfies Record<SimDashboardAlertKind, string>;

/** The tone of each kind: the limit red, the warning amber, the device changes blue. */
const KIND_COLOR: Record<SimDashboardAlertKind, string> = {
  data_limit: CHART_COLORS.destructive,
  data_warning: CHART_COLORS.warning,
  device_changed: CHART_COLORS.primary,
  device_model_changed: CHART_COLORS.secondary,
  first_device: CHART_COLORS.muted,
};

/** The SIM alerts a Refresh stored for the chosen period, by kind. */
export function SimAlertsChart({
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
  const alerts = data?.alerts;
  const categories = useMemo(
    () => SIM_DASHBOARD_ALERT_KINDS.map((k) => escapeChartText(t(KIND_LABEL[k]))),
    [t],
  );

  const counts = useMemo(
    () => SIM_DASHBOARD_ALERT_KINDS.map((k) => alerts?.byKind[k] ?? 0),
    [alerts],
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
      colors: SIM_DASHBOARD_ALERT_KINDS.map((k) => KIND_COLOR[k]),
      responsive: barRowsResponsive(counts.length, counts),
    }),
    [isDark, categories, counts, i18n.language],
  );

  const series = useMemo(
    () => [
      {
        name: escapeChartText(t('dashboard.sims.alerts')),
        data: counts,
      },
    ],
    [t, counts],
  );

  return (
    <ChartCard
      title={t('dashboard.sims.alertsTitle')}
      info={info}
      actions={actions}
      testId="sim-alerts-chart"
    >
      <ChartBody
        state={state}
        isEmpty={(alerts?.total ?? 0) === 0}
        emptyText={t('dashboard.sims.noAlerts')}
      >
        <ApexChart
          label={t('dashboard.sims.alertsTitle')}
          options={options}
          series={series}
          type="bar"
          height={barRowsHeight(counts.length)}
        />
      </ChartBody>
    </ChartCard>
  );
}
