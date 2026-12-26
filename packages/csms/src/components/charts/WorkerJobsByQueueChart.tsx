// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { ApexChart } from '@/components/ui/apex-chart';
import type { ApexOptions } from 'apexcharts';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/lib/auth';
import { CHART_COLORS, escapeChartText, getGridColor } from '@/lib/chart-theme';
import { formatNumber } from '@/lib/formatting';
import { CHART_HEIGHT, ChartBody, type QueryState } from './ChartBody';
import { ChartCard } from './ChartCard';
import type { WorkerDashboardData } from './worker-dashboard-data';

const ROW_HEIGHT_PX = 32;
const AXIS_HEIGHT_PX = 90;

/** Grows with the number of queues so every bar keeps a readable row. */
export function workerQueueChartHeight(queueCount: number): number {
  return Math.max(CHART_HEIGHT, queueCount * ROW_HEIGHT_PX + AXIS_HEIGHT_PX);
}

/** The parts of each bar, in order, with their color. */
const STATUS_PARTS = [
  { key: 'completed', label: 'dashboard.worker.completed', color: CHART_COLORS.success },
  { key: 'failed', label: 'dashboard.worker.failed', color: CHART_COLORS.destructive },
  { key: 'running', label: 'dashboard.worker.running', color: CHART_COLORS.accent },
  { key: 'unfinished', label: 'dashboard.worker.unfinished', color: CHART_COLORS.warning },
] as const;

/** The worker jobs of the last 24 hours, one stacked bar per queue by outcome. */
export function WorkerJobsByQueueChart({
  data,
  info,
  state,
  footer,
}: {
  data: WorkerDashboardData | undefined;
  info?: string | undefined;
  state?: QueryState | undefined;
  footer?: React.ReactNode;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const isDark = useAuth((s) => s.theme) === 'dark';
  const queues = useMemo(() => data?.queues ?? [], [data]);
  const totals = data?.totals;
  const categories = useMemo(() => queues.map((q) => escapeChartText(q.queue)), [queues]);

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
      plotOptions: { bar: { horizontal: true, borderRadius: 4, barHeight: '60%' } },
      xaxis: {
        type: 'category',
        categories,
        labels: { formatter: (val: string) => formatNumber(Number(val), 0) },
      },
      yaxis: { labels: { maxWidth: 200 } },
      dataLabels: { enabled: false },
      legend: { show: true, position: 'top', horizontalAlign: 'left' },
      tooltip: { y: { formatter: (val: number) => formatNumber(val, 0) } },
      colors: STATUS_PARTS.map((p) => p.color),
    }),
    [isDark, categories, i18n.language],
  );

  const series = useMemo(
    () =>
      STATUS_PARTS.map((p) => ({
        name: escapeChartText(t(p.label)),
        data: queues.map((q) => q[p.key]),
      })),
    [t, queues],
  );

  const height = workerQueueChartHeight(queues.length);
  return (
    <ChartCard
      title={t('dashboard.worker.jobsByQueueTitle')}
      info={info}
      description={
        totals == null
          ? undefined
          : t('dashboard.worker.jobsSummary', {
              count: totals.jobs,
              formatted: formatNumber(totals.jobs, 0),
              failed: formatNumber(totals.failed, 0),
              unfinished: formatNumber(totals.unfinished, 0),
            })
      }
      footer={footer}
      testId="worker-jobs-by-queue-chart"
    >
      <ChartBody
        state={state}
        isEmpty={queues.length === 0}
        emptyText={t('dashboard.worker.noJobs')}
        height={height}
      >
        <ApexChart
          label={t('dashboard.worker.jobsByQueueTitle')}
          options={options}
          series={series}
          type="bar"
          height={height}
        />
      </ChartBody>
    </ChartCard>
  );
}
