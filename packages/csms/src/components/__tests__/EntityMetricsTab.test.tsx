// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Revenue, tax, cost and profit need payments:read, as the API (which answers
// them null without it): the tiles and the revenue chart are hidden.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { perms, getMock } = vi.hoisted(() => ({
  perms: new Set<string>(),
  getMock: vi.fn<(url: string) => Promise<unknown>>(),
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/auth', () => ({
  useHasPermission: (p: string) => perms.has(p),
  useAuth: <T,>(select: (s: { permissions: string[] }) => T): T =>
    select({ permissions: [...perms] }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock } };
});
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'America/New_York' }));
vi.mock('@/components/ui/tabs', () => ({
  TabsContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('@/components/charts/StationPowerChart', () => ({ StationPowerChart: () => null }));
vi.mock('@/components/charts/StationEnergyChart', () => ({
  StationEnergyChart: ({
    actions,
    state,
  }: {
    actions: React.ReactNode;
    state: { isError: boolean };
  }) => (
    <div data-testid="energy-chart" data-error={state.isError}>
      {actions}
    </div>
  ),
}));
vi.mock('@/components/charts/PopularTimesChart', () => ({
  PopularTimesChart: ({ timezone }: { timezone: string }) => <p>popular in {timezone}</p>,
}));
vi.mock('@/components/charts/StationUptimeChart', () => ({
  StationUptimeChart: () => <div>uptime-chart</div>,
}));
vi.mock('@/components/charts/RevenueChart', () => ({
  RevenueChart: () => <div>revenue-chart</div>,
}));

import { ApiError } from '@/lib/api';
import { EntityMetricsTab } from '../EntityMetricsTab';
import { SiteTimeZone } from '@/lib/site-timezone';

const METRICS = {
  uptimePercent: 100,
  portCount: 2,
  utilizationPercent: 10,
  totalSessions: 3,
  completedSessions: 3,
  endedSessions: 3,
  faultedSessions: 0,
  sessionSuccessPercent: 100,
  totalEnergyWh: 1000,
  avgSessionDurationMinutes: 30,
  disconnectCount: 0,
  avgDowntimeMinutes: 0,
  maxDowntimeMinutes: 0,
  totalRevenueCents: null,
  avgRevenueCentsPerSession: null,
  totalTransactions: 3,
  totalElectricityCostCents: null,
  totalNetRevenueCents: null,
  totalTaxCents: null,
  totalProfitCents: null,
  costMissingSessionCount: 0,
  costMissingRevenueCents: null,
  periodMonths: 12,
  currency: 'USD',
};

beforeEach(() => {
  perms.clear();
  getMock.mockImplementation((url: string) =>
    Promise.resolve(url.endsWith('/metrics') ? METRICS : []),
  );
});

afterEach(() => {
  cleanup();
});

function renderTab(kind: 'station' | 'site' = 'site'): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EntityMetricsTab kind={kind} id={kind === 'site' ? 'sit_1' : 'sta_1'} />
    </QueryClientProvider>,
  );
}

describe('EntityMetricsTab', () => {
  it('shows each stat in a stat tile card', async () => {
    renderTab();
    const label = await screen.findByText('metrics.uptime');
    expect(label.closest('.bg-card')).not.toBeNull();
    expect(screen.getAllByText('100%')[0]?.className).toContain('text-success');
    expect(screen.getByText('3/3').className).toContain('text-xs');
  });

  it('shows Popular Times in the zone of the site, and in the one the API uses without a site', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/metrics')
          ? METRICS
          : url.includes('popular-times')
            ? [{ dow: 1, hour: 9, avgSessions: 1 }]
            : [],
      ),
    );
    const inZone = (timezone: string | null): void => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <SiteTimeZone timezone={timezone}>
            <EntityMetricsTab kind="station" id="sta_1" />
          </SiteTimeZone>
        </QueryClientProvider>,
      );
    };
    inZone('Europe/Berlin');
    expect(await screen.findByText('popular in Europe/Berlin')).toBeTruthy();
    cleanup();
    inZone(null);
    expect(await screen.findByText('popular in America/New_York')).toBeTruthy();
  });

  it('says which months the tiles cover', async () => {
    renderTab();
    expect(await screen.findByText('metrics.periodNote')).toBeDefined();
  });

  it('gives a failed energy history to the chart as an error, not as no data', async () => {
    getMock.mockImplementation((url: string) =>
      url.includes('energy-history')
        ? Promise.reject(new Error('down'))
        : Promise.resolve(url.endsWith('/metrics') ? METRICS : []),
    );
    renderTab();
    await waitFor(() => {
      expect(screen.getByTestId('energy-chart').getAttribute('data-error')).toBe('true');
    });
  });

  it('says that the site is gone, with no numbers and no charts', async () => {
    getMock.mockRejectedValue(
      new ApiError(404, { code: 'SITE_NOT_FOUND', error: 'Site not found' }),
    );
    renderTab();
    expect((await screen.findByRole('alert')).textContent).toBe('Site not found');
    expect(screen.queryByText('metrics.uptime')).toBeNull();
    expect(screen.queryByTestId('energy-chart')).toBeNull();
  });

  it('shows the error at every card that could not be read', async () => {
    getMock.mockRejectedValue(new Error('down'));
    renderTab('station');
    expect(await screen.findByText('charts.powerKw')).toBeDefined();
    expect(screen.getByText('charts.uptimePerDay')).toBeDefined();
    expect(screen.getByText('charts.popularTimes')).toBeDefined();
    // The tiles, power, uptime and popular times; the energy chart is a stub here.
    expect(screen.getAllByTestId('error-state')).toHaveLength(4);
  });

  it('shows no uptime for a station without a recorded status', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/metrics') ? { ...METRICS, uptimePercent: null } : []),
    );
    renderTab();
    const tile = (await screen.findByText('metrics.uptime')).closest('.bg-card');
    expect(tile?.textContent).toContain('common.na');
    expect(tile?.textContent).not.toContain('%');
  });

  it('reads the site routes with the chosen energy range and no uptime history', async () => {
    renderTab('site');
    await screen.findByText('metrics.uptime');
    const urls = getMock.mock.calls.map(([url]) => url);
    expect(urls).toContain('/v1/sites/sit_1/energy-history?days=7');
    expect(urls).toContain('/v1/sites/sit_1/meter-values?hours=24&measurand=Power.Active.Import');
    expect(urls.some((u) => u.includes('uptime-history'))).toBe(false);

    fireEvent.change(screen.getAllByLabelText('common.dateRange')[0] as HTMLElement, {
      target: { value: '30' },
    });
    await waitFor(() => {
      expect(getMock.mock.calls.map(([url]) => url)).toContain(
        '/v1/sites/sit_1/energy-history?days=30',
      );
    });
  });

  it('reads the station routes and the uptime history', async () => {
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/metrics')
          ? METRICS
          : url.includes('uptime-history')
            ? [{ date: '2026-12-01', uptimePercent: 99 }]
            : [],
      ),
    );
    renderTab('station');
    expect(await screen.findByText('uptime-chart')).toBeDefined();
    const urls = getMock.mock.calls.map(([url]) => url);
    expect(urls).toContain('/v1/stations/sta_1/metrics');
    expect(urls).toContain(
      '/v1/stations/sta_1/meter-values?hours=24&measurand=Power.Active.Import',
    );
  });

  it('hides revenue, cost and profit and the revenue chart without payments:read', async () => {
    renderTab();
    expect(await screen.findByText('metrics.maxDowntime')).toBeDefined();
    expect(screen.queryByText('metrics.totalRevenue')).toBeNull();
    expect(screen.queryByText('metrics.profit')).toBeNull();
    expect(screen.queryByText('revenue-chart')).toBeNull();
  });

  it('shows them with payments:read', async () => {
    perms.add('payments:read');
    getMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith('/metrics')
          ? { ...METRICS, totalRevenueCents: 500, totalProfitCents: 100 }
          : [],
      ),
    );
    renderTab();
    expect(await screen.findByText('metrics.totalRevenue')).toBeDefined();
    expect(screen.getByText('revenue-chart')).toBeDefined();
  });
});
