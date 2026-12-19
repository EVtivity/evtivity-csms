// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard Cron Jobs card: the rows of each cron, the load error with
// Retry, the empty text, and paging at the list page size (server-side
// cronPage and cronLimit, the shared Pagination hidden for one page, a step
// back when the list shrinks, the rows kept while the next page loads).

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, screen, fireEvent, within, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  WorkerDashboardCron,
  WorkerDashboardData,
} from '@/components/charts/worker-dashboard-data';

const state = vi.hoisted(() => ({
  crons: [] as WorkerDashboardCron[],
  requested: [] as string[],
  fail: false,
  /** When set, each request waits for this promise before it answers. */
  hold: null as Promise<void> | null,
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

vi.mock('@/lib/api', () => ({
  api: {
    get: async (path: string): Promise<WorkerDashboardData> => {
      state.requested.push(path);
      if (state.hold != null) await state.hold;
      if (state.fail) throw new Error('down');
      const params = new URL(path, 'http://x').searchParams;
      const page = Number(params.get('cronPage'));
      const limit = Number(params.get('cronLimit'));
      return {
        since: '2026-12-16T12:00:00.000Z',
        until: '2026-12-17T12:00:00.000Z',
        crons: {
          total: state.crons.length,
          failed: state.crons.filter((c) => c.status === 'failed').length,
          overdue: state.crons.filter((c) => c.overdue).length,
          jobs: state.crons.slice((page - 1) * limit, page * limit),
        },
      };
    },
  },
}));

import { CronJobsCard, cronJobsPath } from '../CronJobsCard';

function cron(name: string, over: Partial<WorkerDashboardCron> = {}): WorkerDashboardCron {
  return {
    name,
    schedule: '*/5 * * * *',
    status: 'completed',
    lastRunAt: '2026-12-17T11:55:00.000Z',
    durationMs: 100,
    error: null,
    overdue: false,
    ...over,
  };
}

/** Crons named cron-01 to cron-<count>, already in the server order. */
function crons(count: number): WorkerDashboardCron[] {
  return Array.from({ length: count }, (_, i) => cron(`cron-${String(i + 1).padStart(2, '0')}`));
}

/** Renders the card at a list page size (a test DOM reads the mobile size). */
function renderCard(pageSize = 10): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['settings', 'features'], {
    listPageSize: { desktop: pageSize, tablet: pageSize, mobile: pageSize },
  });
  render(
    <QueryClientProvider client={client}>
      <CronJobsCard />
    </QueryClientProvider>,
  );
  return client;
}

function rowNames(): string[] {
  return within(screen.getByTestId('cron-jobs-table'))
    .getAllByRole('row')
    .slice(1)
    .map(
      (row) =>
        within(row).getAllByRole('cell')[0]?.querySelector('.font-medium')?.textContent ?? '',
    );
}

beforeEach(() => {
  state.crons = [];
  state.requested = [];
  state.fail = false;
  state.hold = null;
});

afterEach(() => {
  cleanup();
});

describe('CronJobsCard', () => {
  it('lists each cron with its status, overdue mark, last run, duration and error', async () => {
    state.crons = [
      cron('payment-reconcile', {
        schedule: '*/15 * * * *',
        status: 'failed',
        lastRunAt: '2026-12-17T11:45:00.000Z',
        durationMs: 2300,
        error: 'Provider timed out',
      }),
      cron('dashboard-snapshot', {
        schedule: '0 11 * * *',
        lastRunAt: '2026-12-15T11:00:01.000Z',
        durationMs: 1500,
        overdue: true,
      }),
      cron('new-cron', { status: 'pending', lastRunAt: null, durationMs: null }),
    ];
    renderCard();
    await screen.findByTestId('cron-jobs-table');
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

  it('shows the empty text without cron jobs', async () => {
    renderCard();
    expect(await screen.findByText('dashboard.worker.noCronJobs')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'common.next' })).toBeNull();
  });

  it('shows the load error with Retry, which reads again', async () => {
    state.fail = true;
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'common.retry' }));
    await waitFor(() => {
      expect(state.requested).toHaveLength(2);
    });
    expect(screen.queryByTestId('cron-jobs-table')).toBeNull();
  });

  it('builds the request of one page', () => {
    expect(cronJobsPath(3, 25)).toBe(
      '/v1/worker-logs/dashboard?parts=crons&cronPage=3&cronLimit=25',
    );
  });

  it.each([5, 10, 25])('pages 23 crons at a list page size of %i', async (size) => {
    state.crons = crons(23);
    renderCard(size);
    await screen.findByTestId('cron-jobs-table');
    expect(state.requested).toEqual([cronJobsPath(1, size)]);
    expect(rowNames()).toEqual(state.crons.slice(0, size).map((c) => c.name));
    const pages = Math.ceil(23 / size);
    if (pages === 1) {
      expect(screen.queryByRole('button', { name: 'common.next' })).toBeNull();
      return;
    }
    fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
    await waitFor(() => {
      expect(rowNames()).toEqual(state.crons.slice(size, 2 * size).map((c) => c.name));
    });
    expect(state.requested).toContain(cronJobsPath(2, size));
  });

  it('hides the Pagination when every cron fits on one page', async () => {
    state.crons = crons(10);
    renderCard(10);
    await screen.findByTestId('cron-jobs-table');
    expect(rowNames()).toHaveLength(10);
    expect(screen.queryByRole('button', { name: 'common.next' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'common.prev' })).toBeNull();
  });

  it('keeps the rows on screen while the next page loads', async () => {
    state.crons = crons(12);
    renderCard(5);
    await screen.findByTestId('cron-jobs-table');
    let release = (): void => undefined;
    state.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
    await waitFor(() => {
      expect(state.requested).toContain(cronJobsPath(2, 5));
    });
    expect(rowNames()).toEqual(['cron-01', 'cron-02', 'cron-03', 'cron-04', 'cron-05']);
    act(() => {
      release();
    });
    await waitFor(() => {
      expect(rowNames()).toEqual(['cron-06', 'cron-07', 'cron-08', 'cron-09', 'cron-10']);
    });
  });

  it('steps back to the last page when the list shrinks past the current page', async () => {
    state.crons = crons(12);
    const client = renderCard(5);
    await screen.findByTestId('cron-jobs-table');
    fireEvent.click(screen.getByRole('button', { name: 'common.next' }));
    fireEvent.click(await screen.findByRole('button', { name: 'common.next' }));
    await waitFor(() => {
      expect(rowNames()).toEqual(['cron-11', 'cron-12']);
    });
    state.crons = crons(7);
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() => {
      expect(rowNames()).toEqual(['cron-06', 'cron-07']);
    });
    expect(state.requested.at(-1)).toBe(cronJobsPath(2, 5));
  });
});
