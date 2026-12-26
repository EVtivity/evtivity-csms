// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import { CHART_COLORS, escapeChartText, getGridColor } from '@/lib/chart-theme';
import { formatNumberUpTo } from '@/lib/formatting';
import { ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from './ChartCard';
import { workerQueueChartHeight } from './WorkerJobsByQueueChart';
import type { WorkerDashboardData } from './worker-dashboard-data';

/** Seconds from milliseconds, to two decimals. */
export function durationSeconds(ms: number): number {
  return Math.round(ms / 10) / 100;
}

/** The average and the longest finished job of each queue in the last 24 hours, in seconds. */
export function WorkerJobDurationChart({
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
  // Queues with a finished job only: a queue whose jobs all still run has no duration.
  const queues = useMemo(
    () => (data?.queues ?? []).filter((q) => q.completed + q.failed > 0),
    [data],
  );
  const categories = useMemo(() => queues.map((q) => escapeChartText(q.queue)), [queues]);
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
      plotOptions: { bar: { horizontal: true, borderRadius: 4, barHeight: '70%' } },
      xaxis: {
        type: 'category',
        categories,
        labels: { formatter: (val: string) => formatNumberUpTo(Number(val), 2) },
      },
      yaxis: { labels: { maxWidth: 200 } },
      dataLabels: { enabled: false },
      legend: { show: true, position: 'top', horizontalAlign: 'left' },
      tooltip: {
        y: {
          formatter: (val: number) =>
            t('dashboard.worker.seconds', { value: formatNumberUpTo(val, 2) }),
        },
      },
      colors: [CHART_COLORS.primary, CHART_COLORS.violet],
    }),
    [isDark, categories, i18n.language, t],
  );

  const series = useMemo(
    () => [
      {
        name: escapeChartText(t('dashboard.worker.average')),
        data: queues.map((q) => durationSeconds(q.avgMs)),
      },
      {
        name: escapeChartText(t('dashboard.worker.longest')),
        data: queues.map((q) => durationSeconds(q.maxMs)),
      },
    ],
    [t, queues],
  );

  const height = workerQueueChartHeight(queues.length);
  return (
    <ChartCard
      title={t('dashboard.worker.durationTitle')}
      info={info}
      testId="worker-job-duration-chart"
    >
      <ChartBody
        state={state}
        isEmpty={queues.length === 0}
        emptyText={t('dashboard.worker.noJobs')}
        height={height}
      >
        <ApexChart
          label={t('dashboard.worker.durationTitle')}
          options={options}
          series={series}
          type="bar"
          height={height}
        />
      </ChartBody>
    </ChartCard>
  );
}
