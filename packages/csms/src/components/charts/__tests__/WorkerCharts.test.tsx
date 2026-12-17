// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard worker items: loading, load error with Retry, empty, the
// series each chart draws and the cron table rows from the worker reply.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react';
import type { ApexOptions } from 'apexcharts';

const captured = vi.hoisted((): { options: ApexOptions | null; series: unknown } => ({
  options: null,
  series: null,
}));

vi.mock('react-apexcharts', () => ({
  default: (props: { options: ApexOptions; series: unknown }) => {
    captured.options = props.options;
    captured.series = props.series;
    return <div data-testid="apex" />;
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { value?: string }) =>
      opts?.value != null ? `${key}:${opts.value}` : key,
    i18n: { language: 'en' },
  }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: { theme: string; user: { timezone: string } }) => unknown) =>
    selector({ theme: 'light', user: { timezone: 'UTC' } }),
}));

import { CHART_COLORS } from '@/lib/chart-theme';
import { WorkerJobsByQueueChart, workerQueueChartHeight } from '../WorkerJobsByQueueChart';
import { WorkerJobThroughputChart } from '../WorkerJobThroughputChart';
import { WorkerJobDurationChart, durationSeconds } from '../WorkerJobDurationChart';
import { CronJobsCard } from '../../dashboard/CronJobsCard';
import type { WorkerDashboardData } from '../worker-dashboard-data';

afterEach(() => {
  cleanup();
  captured.options = null;
  captured.series = null;
});

const idle = { isLoading: false, isError: false, onRetry: () => undefined };

const reply = (over: Partial<WorkerDashboardData> = {}): WorkerDashboardData => ({
  since: '2026-12-16T12:00:00.000Z',
  until: '2026-12-17T12:00:00.000Z',
  ...over,
});

type Series = Array<{ name: string; data: number[] }>;

describe('worker charts', () => {
  it('shows the loading mark and the load error with Retry', () => {
    const { unmount } = render(
      <WorkerJobsByQueueChart
        data={undefined}
        state={{ isLoading: true, isError: false, onRetry: () => undefined }}
      />,
    );
    expect(screen.queryByTestId('apex')).toBeNull();
    unmount();
    const onRetry = vi.fn();
    render(<CronJobsCard data={undefined} state={{ isLoading: false, isError: true, onRetry }} />);
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('cron-jobs-table')).toBeNull();
  });

  it('shows the empty text without jobs', () => {
    render(<WorkerJobsByQueueChart data={reply({ queues: [] })} state={idle} />);
    expect(screen.getByText('dashboard.worker.noJobs')).toBeTruthy();
    expect(screen.queryByTestId('apex')).toBeNull();
  });

  it('stacks completed, failed, running and unfinished per queue', () => {
    render(
      <WorkerJobsByQueueChart
        data={reply({
          totals: { jobs: 12, completed: 8, failed: 2, running: 1, unfinished: 1 },
          queues: [
            {
              queue: 'load-management',
              completed: 7,
              failed: 2,
              running: 1,
              unfinished: 0,
              avgMs: 40,
              maxMs: 90,
            },
            {
              queue: 'reports',
              completed: 1,
              failed: 0,
              running: 0,
              unfinished: 1,
              avgMs: 1500,
              maxMs: 1500,
            },
          ],
        })}
        state={idle}
      />,
    );
    expect(captured.options?.chart?.stacked).toBe(true);
    expect(captured.options?.xaxis?.categories).toEqual(['load-management', 'reports']);
    expect(captured.options?.colors).toEqual([
      CHART_COLORS.success,
      CHART_COLORS.destructive,
      CHART_COLORS.accent,
      CHART_COLORS.warning,
    ]);
    expect((captured.series as Series).map((s) => [s.name, s.data])).toEqual([
      ['dashboard.worker.completed', [7, 1]],
      ['dashboard.worker.failed', [2, 0]],
      ['dashboard.worker.running', [1, 0]],
      ['dashboard.worker.unfinished', [0, 1]],
    ]);
    expect(screen.getByText('dashboard.worker.jobsSummary')).toBeTruthy();
  });

  it('grows the queue charts with the number of queues', () => {
    expect(workerQueueChartHeight(2)).toBe(300);
    expect(workerQueueChartHeight(20)).toBe(20 * 32 + 90);
  });

  it('draws completed and failed jobs for each of the hours', () => {
    const hours = Array.from({ length: 24 }, (_, i) => ({
      start: new Date(Date.parse('2026-12-16T12:00:00.000Z') + i * 3_600_000).toISOString(),
      completed: i === 23 ? 5 : 0,
      failed: i === 23 ? 2 : 0,
    }));
    render(<WorkerJobThroughputChart data={reply({ hours })} state={idle} />);
    const series = captured.series as Series;
    expect(series.map((s) => s.name)).toEqual([
      'dashboard.worker.completed',
      'dashboard.worker.failed',
    ]);
    expect(series[0]?.data).toHaveLength(24);
    expect(series[0]?.data[23]).toBe(5);
    expect(series[1]?.data[23]).toBe(2);
    expect((captured.options?.xaxis?.categories as string[])[0]).toMatch(/12/);
  });

  it('shows the empty text when no hour has a job', () => {
    const hours = Array.from({ length: 24 }, (_, i) => ({
      start: new Date(Date.parse('2026-12-16T12:00:00.000Z') + i * 3_600_000).toISOString(),
      completed: 0,
      failed: 0,
    }));
    render(<WorkerJobThroughputChart data={reply({ hours })} state={idle} />);
    expect(screen.getByText('dashboard.worker.noJobs')).toBeTruthy();
  });

  it('draws the average and longest duration in seconds, queues with a finished job only', () => {
    render(
      <WorkerJobDurationChart
        data={reply({
          queues: [
            {
              queue: 'reports',
              completed: 1,
              failed: 0,
              running: 0,
              unfinished: 0,
              avgMs: 1234,
              maxMs: 2500,
            },
            {
              queue: 'ai-workers',
              completed: 0,
              failed: 0,
              running: 1,
              unfinished: 0,
              avgMs: 0,
              maxMs: 0,
            },
          ],
        })}
        state={idle}
      />,
    );
    expect(captured.options?.xaxis?.categories).toEqual(['reports']);
    expect((captured.series as Series).map((s) => s.data)).toEqual([[1.23], [2.5]]);
    expect(durationSeconds(999)).toBe(1);
  });
});

describe('CronJobsCard', () => {
  it('lists each cron with its status, overdue mark, last run, duration and error', () => {
    render(
      <CronJobsCard
        data={reply({
          crons: {
            total: 3,
            failed: 1,
            overdue: 1,
            jobs: [
              {
                name: 'payment-reconcile',
                schedule: '*/15 * * * *',
                status: 'failed',
                lastRunAt: '2026-12-17T11:45:00.000Z',
                durationMs: 2300,
                error: 'Provider timed out',
                overdue: false,
              },
              {
                name: 'dashboard-snapshot',
                schedule: '0 11 * * *',
                status: 'completed',
                lastRunAt: '2026-12-15T11:00:01.000Z',
                durationMs: 1500,
                error: null,
                overdue: true,
              },
              {
                name: 'new-cron',
                schedule: '0 3 * * *',
                status: 'pending',
                lastRunAt: null,
                durationMs: null,
                error: null,
                overdue: false,
              },
            ],
          },
        })}
        state={idle}
      />,
    );
    const rows = within(screen.getByTestId('cron-jobs-table')).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const [failed, overdue, pending] = rows as [HTMLElement, HTMLElement, HTMLElement];
    expect(within(failed).getByText('payment-reconcile')).toBeTruthy();
    expect(within(failed).getByText('dashboard.worker.cronStatus.failed')).toBeTruthy();
    expect(within(failed).getByText('Provider timed out')).toBeTruthy();
    // A failed run shows no duration: the stored one is the last completed run's.
    expect(within(failed).queryByText('dashboard.worker.seconds:2.3')).toBeNull();
    expect(within(failed).getByText('common.na')).toBeTruthy();
    expect(within(overdue).getByText('dashboard.worker.seconds:1.5')).toBeTruthy();
    expect(within(overdue).getByText('dashboard.worker.overdue')).toBeTruthy();
    expect(within(failed).queryByText('dashboard.worker.overdue')).toBeNull();
    // One label for a cron that never ran: the badge and the Last Run cell.
    expect(within(pending).getAllByText('dashboard.worker.cronStatus.pending')).toHaveLength(2);
    expect(screen.getByText('dashboard.worker.cronSummary')).toBeTruthy();
  });

  it('shows the empty text without cron jobs', () => {
    render(
      <CronJobsCard
        data={reply({ crons: { total: 0, failed: 0, overdue: 0, jobs: [] } })}
        state={idle}
      />,
    );
    expect(screen.getByText('dashboard.worker.noCronJobs')).toBeTruthy();
  });
});
