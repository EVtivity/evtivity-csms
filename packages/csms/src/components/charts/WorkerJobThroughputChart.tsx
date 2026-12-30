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
  categoryAxis,
  phoneAxisResponsive,
  valueAxis,
} from '@/lib/chart-theme';
import { hourCycleOf } from '@evtivity/lib/calendar-date';
import { formatNumber } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { CHART_HEIGHT, ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from './ChartCard';
import type { WorkerDashboardData } from './worker-dashboard-data';

/** The worker jobs started in each hour of the last 24 hours, completed and failed stacked. */
export function WorkerJobThroughputChart({
  data,
  info,
  state,
}: {
  data: WorkerDashboardData | undefined;
  info?: string | undefined;
  state?: QueryState | undefined;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const timezone = useUserTimezone();
  const hours = useMemo(() => data?.hours ?? [], [data]);
  const categories = useMemo(
    () =>
      hours.map((h) =>
        escapeChartText(
          formatDateTime(h.start, timezone, {
            year: undefined,
            month: undefined,
            day: undefined,
            second: undefined,
            hour: 'numeric',
            hourCycle: hourCycleOf(i18n.language),
            minute: '2-digit',
          }),
        ),
      ),
    [hours, timezone, i18n.language],
  );
  const jobs = hours.reduce((sum, h) => sum + h.completed + h.failed, 0);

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
      plotOptions: { bar: { borderRadius: 2, columnWidth: '70%' } },
      xaxis: categoryAxis(categories),
      yaxis: {
        ...valueAxis(hours.map((h) => h.completed + h.failed)),
        labels: { formatter: (val: number) => formatNumber(val, 0) },
      },
      dataLabels: { enabled: false },
      legend: { show: true, position: 'top', horizontalAlign: 'left' },
      tooltip: { y: { formatter: (val: number) => formatNumber(val, 0) } },
      colors: [CHART_COLORS.success, CHART_COLORS.destructive],
      responsive: [phoneAxisResponsive(categories.length)],
    }),
    [isDark, categories, hours, i18n.language],
  );

  const series = useMemo(
    () => [
      {
        name: escapeChartText(t('dashboard.worker.completed')),
        data: hours.map((h) => h.completed),
      },
      { name: escapeChartText(t('dashboard.worker.failed')), data: hours.map((h) => h.failed) },
    ],
    [t, hours],
  );

  return (
    <ChartCard
      title={t('dashboard.worker.throughputTitle')}
      info={info}
      testId="worker-job-throughput-chart"
    >
      <ChartBody state={state} isEmpty={jobs === 0} emptyText={t('dashboard.worker.noJobs')}>
        <ApexChart
          label={t('dashboard.worker.throughputTitle')}
          options={options}
          series={series}
          type="bar"
          height={CHART_HEIGHT}
        />
      </ChartBody>
    </ChartCard>
  );
}
