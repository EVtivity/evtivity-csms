// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard Local Controller charts: loading, load error with Retry,
// empty, and the series each draws from the controller reply.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import type { ApexOptions } from 'apexcharts';

const captured = vi.hoisted((): { options: ApexOptions | null; series: unknown } => ({
  options: null,
  series: null,
}));

vi.mock('@/components/ui/apex-chart', () => ({
  ApexChart: (props: { options: ApexOptions; series: unknown }) => {
    captured.options = props.options;
    captured.series = props.series;
    return <div data-testid="apex" />;
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: (selector: (s: { theme: string }) => unknown) => selector({ theme: 'light' }),
}));

import { LocalControllerStatusChart } from '../LocalControllerStatusChart';
import { LocalControllerBudgetChart } from '../LocalControllerBudgetChart';
import { LocalControllerHeldMessagesChart } from '../LocalControllerHeldMessagesChart';
import type {
  LocalControllerDashboardController,
  LocalControllerDashboardData,
} from '../local-controller-dashboard-data';

afterEach(() => {
  cleanup();
  captured.options = null;
  captured.series = null;
});

const controller = (
  over: Partial<LocalControllerDashboardController> = {},
): LocalControllerDashboardController => ({
  id: 'sta_lc1',
  stationId: 'LC-1',
  siteName: 'Site A',
  isOnline: true,
  memberCount: 4,
  membersOnline: 3,
  membersOfflineViaController: 0,
  membersOffline: 1,
  delegatedPanel: true,
  budgetKw: 27.7,
  budgetConfirmed: true,
  budgetAt: '2026-12-16T12:00:00.000Z',
  drawKw: 12.3,
  heldMessages: 5,
  heldOldestAt: '2026-12-16T09:00:00.000Z',
  heldMessagesAt: '2026-12-16T12:00:00.000Z',
  linkDrops: 2,
  ...over,
});

const reply = (
  controllers: LocalControllerDashboardController[],
): LocalControllerDashboardData => ({
  totals: {
    controllers: controllers.length,
    controllersOnline: controllers.filter((c) => c.isOnline).length,
    members: controllers.reduce((s, c) => s + c.memberCount, 0),
    membersOnline: controllers.reduce((s, c) => s + c.membersOnline, 0),
    membersOfflineViaController: controllers.reduce((s, c) => s + c.membersOfflineViaController, 0),
    membersOffline: controllers.reduce((s, c) => s + c.membersOffline, 0),
    heldMessages: controllers.reduce((s, c) => s + c.heldMessages, 0),
    linkDrops: controllers.reduce((s, c) => s + c.linkDrops, 0),
  },
  controllers,
  truncated: false,
  since: '2026-12-09T00:00:00.000Z',
  until: '2026-12-17T00:00:00.000Z',
});

type Series = Array<{ name: string; data: Array<number | null> }>;

describe('Local Controller charts', () => {
  it('shows the loading mark and the load error with Retry', () => {
    const { unmount } = render(
      <LocalControllerStatusChart
        data={undefined}
        state={{ isLoading: true, isError: false, onRetry: () => undefined }}
      />,
    );
    expect(screen.getByRole('status')).toBeTruthy();
    unmount();
    const onRetry = vi.fn();
    render(
      <LocalControllerBudgetChart
        data={undefined}
        state={{ isLoading: false, isError: true, onRetry }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('says when there is no controller, or no controller runs a zone', () => {
    render(<LocalControllerStatusChart data={reply([])} />);
    expect(screen.getByText('dashboard.localControllers.noControllers')).toBeTruthy();
    cleanup();
    render(<LocalControllerHeldMessagesChart data={reply([])} />);
    expect(screen.getByText('dashboard.localControllers.noControllers')).toBeTruthy();
    cleanup();
    render(<LocalControllerBudgetChart data={reply([controller({ delegatedPanel: false })])} />);
    expect(screen.getByText('dashboard.localControllers.noZones')).toBeTruthy();
  });

  it('stacks controllers and members by online state', () => {
    render(
      <LocalControllerStatusChart
        data={reply([
          controller(),
          controller({
            id: 'sta_lc2',
            isOnline: false,
            memberCount: 2,
            membersOnline: 0,
            membersOfflineViaController: 2,
            membersOffline: 0,
          }),
        ])}
      />,
    );
    expect(captured.series).toEqual([
      { name: 'dashboard.localControllers.online', data: [1, 3] },
      { name: 'dashboard.localControllers.offlineViaController', data: [0, 2] },
      { name: 'dashboard.localControllers.offline', data: [1, 1] },
    ]);
  });

  it('draws the budget beside the draw per zone and marks an unconfirmed budget', () => {
    render(
      <LocalControllerBudgetChart
        data={reply([
          controller(),
          controller({ id: 'sta_lc2', stationId: 'LC-2', budgetConfirmed: false, budgetKw: 10 }),
          controller({ id: 'sta_lc3', stationId: 'LC-3', delegatedPanel: false }),
        ])}
      />,
    );
    expect(captured.series).toEqual([
      { name: 'dashboard.localControllers.budget', data: [27.7, 10] },
      { name: 'dashboard.localControllers.draw', data: [12.3, 12.3] },
    ]);
    expect((captured.options?.xaxis as { categories: string[] }).categories).toEqual([
      'LC-1',
      'LC-2',
    ]);
    const format = (
      captured.options?.tooltip?.y as {
        formatter: (v: number | null, o: { seriesIndex: number; dataPointIndex: number }) => string;
      }
    ).formatter;
    expect(format(10, { seriesIndex: 0, dataPointIndex: 1 })).toContain(
      'dashboard.localControllers.budgetUnconfirmed',
    );
    expect(format(27.7, { seriesIndex: 0, dataPointIndex: 0 })).not.toContain('budgetUnconfirmed');
    expect(format(null, { seriesIndex: 0, dataPointIndex: 0 })).toBe(
      'dashboard.localControllers.noBudget',
    );
  });

  it('draws held messages and link drops per controller, with the period control', () => {
    render(
      <LocalControllerHeldMessagesChart
        data={reply([controller(), controller({ id: 'sta_lc2', heldMessages: 0, linkDrops: 4 })])}
        actions={<button type="button">period</button>}
      />,
    );
    expect(captured.series as Series).toEqual([
      { name: 'dashboard.localControllers.heldMessages', data: [5, 0] },
      { name: 'dashboard.localControllers.linkDrops', data: [2, 4] },
    ]);
    expect(screen.getByRole('button', { name: 'period' })).toBeTruthy();
  });
});
