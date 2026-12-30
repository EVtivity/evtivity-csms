// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';

// The theme store reads the color scheme on import; jsdom has no matchMedia.
vi.hoisted(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
    }),
  });
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));
// By default the financial stats answer with account sessions waiting for
// their fleet invoice; every other query stays pending (loading). A test sets
// `answers` to make a path answer or fail.
// The saved dashboard layout answers the default unless a test sets one.
const { answers, requested, writes } = vi.hoisted(() => ({
  answers: new Map<string, () => Promise<unknown>>(),
  requested: [] as string[],
  writes: [] as Array<{ method: string; path: string; body?: unknown }>,
}));
const LAYOUT_PATH = '/v1/users/me/dashboard-layout';
const defaultLayoutReply = () =>
  import('@evtivity/lib/dashboard-layout').then((m) => ({
    layout: m.defaultDashboardLayout(),
    customized: false,
  }));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: {
      get: (path: string) => {
        requested.push(path);
        const answer = answers.get(path.split('?')[0] ?? path);
        if (answer != null) return answer();
        if (path === LAYOUT_PATH) return defaultLayoutReply();
        return path === '/v1/dashboard/financial-stats'
          ? Promise.resolve({ billedOnAccountCents: 20550, billedOnAccountCount: 9 })
          : new Promise(() => {});
      },
      put: (path: string, body: unknown) => {
        writes.push({ method: 'PUT', path, body });
        return Promise.resolve({ layout: body, customized: true });
      },
      delete: (path: string) => {
        writes.push({ method: 'DELETE', path });
        return defaultLayoutReply();
      },
    },
  };
});
const featureFlagsState = vi.hoisted(() => ({
  isLoading: false,
  fleetEnabled: false,
  localControllerEnabled: false,
  simProviderEnabled: false,
}));
vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: {
      aiInsightsEnabled: true,
      fleetEnabled: featureFlagsState.fleetEnabled,
      localControllerEnabled: featureFlagsState.localControllerEnabled,
      simProviderEnabled: featureFlagsState.simProviderEnabled,
    },
    isLoading: featureFlagsState.isLoading,
    isLoaded: !featureFlagsState.isLoading,
  }),
}));
vi.mock('@/components/charts/LocationsByCityChart', () => ({
  LocationsByCityChart: () => <div data-testid="chart-locations-by-city" />,
}));
vi.mock('@/components/charts/EvsesByConnectorTypeChart', () => ({
  EvsesByConnectorTypeChart: () => <div data-testid="chart-evses-by-connector-type" />,
}));
vi.mock('@/components/charts/PlugAndChargeChart', () => ({
  PlugAndChargeChart: () => <div data-testid="chart-plug-and-charge" />,
}));
vi.mock('@/components/charts/FreeVendChart', () => ({
  FreeVendChart: () => <div data-testid="chart-free-vend" />,
}));
// The Local Controller charts have their own tests (LocalControllerCharts.test.tsx).
vi.mock('@/components/charts/LocalControllerStatusChart', () => ({
  LocalControllerStatusChart: () => <div data-testid="chart-lc-status" />,
}));
vi.mock('@/components/charts/LocalControllerHeldMessagesChart', () => ({
  LocalControllerHeldMessagesChart: () => <div data-testid="chart-lc-held" />,
}));
vi.mock('@/components/charts/LocalControllerBudgetChart', () => ({
  LocalControllerBudgetChart: () => <div data-testid="chart-lc-budget" />,
}));
// The SIM charts have their own tests (SimCharts.test.tsx).
vi.mock('@/components/charts/SimStatesChart', () => ({
  SimStatesChart: () => <div data-testid="chart-sim-states" />,
}));
vi.mock('@/components/charts/SimDataLimitChart', () => ({
  SimDataLimitChart: () => <div data-testid="chart-sim-limit" />,
}));
vi.mock('@/components/charts/SimDataUsageChart', () => ({
  SimDataUsageChart: () => <div data-testid="chart-sim-usage" />,
}));
vi.mock('@/components/charts/SimAlertsChart', () => ({
  SimAlertsChart: () => <div data-testid="chart-sim-alerts" />,
}));
vi.mock('@/components/charts/WorkerJobsByQueueChart', () => ({
  WorkerJobsByQueueChart: () => <div data-testid="chart-worker-queues" />,
}));
vi.mock('@/components/charts/WorkerJobThroughputChart', () => ({
  WorkerJobThroughputChart: () => <div data-testid="chart-worker-throughput" />,
}));
vi.mock('@/components/charts/WorkerJobDurationChart', () => ({
  WorkerJobDurationChart: () => <div data-testid="chart-worker-duration" />,
}));
vi.mock('@/components/dashboard/CronJobsCard', () => ({
  CronJobsCard: () => <div data-testid="chart-cron-jobs" />,
}));
vi.mock('@/hooks/use-update-check', () => ({ useUpdateCheck: () => undefined }));
vi.mock('@/components/ai/insights/ActiveInsightsWidget', () => ({
  ActiveInsightsWidget: () => <div data-testid="active-insights" />,
}));
vi.mock('@/components/charts/StationStatusChart', () => ({
  StationStatusChart: () => <div data-testid="chart" />,
}));
vi.mock('@/components/charts/SecurityEventsCard', () => ({
  SecurityEventsCard: () => <div data-testid="security-events-card" />,
}));
vi.mock('@/components/charts/EnergyChart', () => ({
  EnergyChart: () => <div data-testid="chart" />,
}));
vi.mock('@/components/charts/SessionsChart', () => ({ SessionsChart: () => null }));
vi.mock('@/components/charts/UtilizationChart', () => ({ UtilizationChart: () => null }));
vi.mock('@/components/charts/PeakUsageChart', () => ({ PeakUsageChart: () => null }));
vi.mock('@/components/charts/StationMapChart', () => ({
  StationMapChart: () => <div data-testid="station-map" />,
}));
// The 3D widget has its own tests (SiteLayoutWidget.test.tsx): a stub with its props.
vi.mock('@/components/dashboard/SiteLayoutWidget', () => ({
  SiteLayoutWidget: (props: {
    siteId: string | null;
    siteUnavailable: boolean;
    onSiteChange: (siteId: string) => void;
  }) => (
    <button
      type="button"
      data-testid="site-layout-widget"
      data-site={String(props.siteId)}
      data-unavailable={String(props.siteUnavailable)}
      onClick={() => {
        props.onSiteChange('sit_picked');
      }}
    />
  ),
}));
vi.mock('@/components/charts/RevenueChart', () => ({
  RevenueChart: ({ seriesName }: { seriesName?: string }) => (
    <div data-testid="revenue-chart" data-series={seriesName} />
  ),
}));
// The load management chart has its own tests (LoadManagementWidget.test.tsx).
vi.mock('@/components/dashboard/LoadManagementWidget', () => ({
  LoadManagementWidget: () => <div data-testid="load-management-widget" />,
}));
vi.mock('@/components/charts/PaymentBreakdownChart', () => ({
  PaymentBreakdownChart: () => null,
}));
vi.mock('@/components/charts/Sparkline', () => ({ Sparkline: () => null }));
vi.mock('@/components/SessionsTable', () => ({
  ALL_SESSIONS_SORT_KEYS: ['station'],
  SessionsTable: (props: {
    isLoading?: boolean;
    compact?: boolean;
    visibility?: Record<string, boolean>;
    sessions?: unknown[];
    emptyMessage?: string;
    page: number;
    totalPages: number;
    onPageChange: (page: number) => void;
  }) => (
    <div
      data-testid="sessions-table"
      data-loading={String(props.isLoading === true)}
      data-hidden-columns={Object.values(props.visibility ?? {}).filter((v) => !v).length}
      data-compact={String(props.compact === true)}
      data-rows={String(props.sessions?.length ?? -1)}
      data-empty={props.emptyMessage}
      data-total-pages={String(props.totalPages)}
    >
      <button
        type="button"
        data-testid="sessions-table-next"
        onClick={() => {
          props.onPageChange(props.page + 1);
        }}
      />
    </div>
  ),
}));

// The tabs and stat cards measure themselves; jsdom has no ResizeObserver.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

import { Dashboard } from '../Dashboard';
import {
  statCardCount,
  statGridClass,
  statGridColumns,
  statGridLastSpans,
} from '@/components/dashboard/StatCard';
import { STAT_TILE_ROW_CLASS } from '@/components/ui/stat-tile';
import { CHART_CARD_CLASS } from '@/components/charts/ChartCard';
import { useAuth } from '@/lib/auth';
import { formatDate } from '@/lib/timezone';
import { FINANCE_DEFAULTS, createPermissionCatalog } from '@evtivity/lib/permissions';
import {
  defaultDashboardLayout,
  resolveDashboardLayout,
  type DashboardLayout,
} from '@evtivity/lib/dashboard-layout';

/** Renders the dashboard and waits for the saved layout (the Live charts wait for it). */
async function renderDashboard(
  role: string,
  permissions: string[] = ['dashboard:read', 'payments:read'],
  hasAllSiteAccess = true,
  accessScope: 'sites' | 'fleets' = 'sites',
  waitForCharts = true,
): Promise<void> {
  useAuth.setState({ role, permissions, hasAllSiteAccess, accessScope });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Dashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  // A user without charging content or finance items has no panel grid to wait for.
  await screen.findByTestId(
    waitForCharts ? 'dashboard-charts' : /^(list-page-header|access-refused)$/,
  );
}

/** True when `a` comes before `b` in the document. */
function before(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

afterEach(() => {
  cleanup();
  featureFlagsState.isLoading = false;
  featureFlagsState.fleetEnabled = false;
  featureFlagsState.localControllerEnabled = false;
  featureFlagsState.simProviderEnabled = false;
  useAuth.setState({ accessScope: 'sites', fleetIds: [] });
  answers.clear();
  requested.length = 0;
  writes.length = 0;
});

describe('Dashboard layout (plan v0.1.45, section 6)', () => {
  it('TC-UI-LY-01 the admin dashboard shows Active insights after the stat cards, before the charts', async () => {
    await renderDashboard('admin', ['dashboard:read', 'payments:read', 'aiInsights:read']);
    const insights = screen.getAllByTestId('active-insights');
    expect(insights).toHaveLength(1);
    const widget = insights[0] as HTMLElement;
    const stat = screen.getAllByText('dashboard.totalRevenue')[0] as HTMLElement;
    const chart = screen.getAllByTestId('chart')[0] as HTMLElement;
    expect(before(stat, widget)).toBe(true);
    expect(before(widget, chart)).toBe(true);
    expect(before(screen.getByText('dashboard.title'), widget)).toBe(true);
  });

  it('TC-UI-LY-02 every role gets the same dashboard in the same order', async () => {
    await renderDashboard('operator', ['dashboard:read', 'payments:read', 'aiInsights:read']);
    const insights = screen.getAllByTestId('active-insights');
    expect(insights).toHaveLength(1);
    const widget = insights[0] as HTMLElement;
    const stat = screen.getAllByText('dashboard.totalStations')[0] as HTMLElement;
    const chart = screen.getAllByTestId('chart')[0] as HTMLElement;
    expect(before(stat, widget)).toBe(true);
    expect(before(widget, chart)).toBe(true);
    // The role name no longer picks a smaller dashboard: the money row shows by permission.
    expect(screen.getAllByText('dashboard.totalRevenue').length).toBeGreaterThan(0);
  });

  it('shows uncollected sessions with a link to them, and only while there are some', async () => {
    await renderDashboard('admin');
    await screen.findByText('dashboard.billedOnAccount');
    expect(screen.queryByText('dashboard.uncollected')).toBeNull();
    expect(screen.queryByTestId('dashboard-other-currencies')).toBeNull();
    cleanup();

    answers.set('/v1/dashboard/financial-stats', () =>
      Promise.resolve({
        currency: 'USD',
        uncollectedCents: 220,
        uncollectedCount: 1,
        otherCurrencies: [{ currency: 'EUR', sessionCount: 12 }],
      }),
    );
    await renderDashboard('admin', ['dashboard:read', 'payments:read', 'sessions:read']);
    const card = await screen.findByText('dashboard.uncollected');
    expect(card.closest('a')?.getAttribute('href')).toBe('/sessions?status=uncollected');
    // Amounts in another currency are left out, and the page says so.
    expect(screen.getByTestId('dashboard-other-currencies').textContent).toBe(
      'dashboard.otherCurrencies',
    );
  });

  it('renders the account cards through the shared stat card, in a row that fits them', async () => {
    await renderDashboard('admin');
    const billed = await screen.findByText('dashboard.billedOnAccount');
    const unpaid = screen.getByText('dashboard.billedOnAccountSessions');
    const revenue = screen.getByText('dashboard.totalRevenue');
    const stations = screen.getAllByText('dashboard.totalStations')[0] as HTMLElement;
    // The same title, header and card classes as Total Revenue and Total Stations.
    for (const reference of [revenue, stations]) {
      for (const title of [billed, unpaid]) {
        expect(title.className).toBe(reference.className);
        expect(title.parentElement?.className).toBe(reference.parentElement?.className);
        expect(title.parentElement?.parentElement?.className).toBe(
          reference.parentElement?.parentElement?.className,
        );
      }
    }
    // The row fits its two cards: stacked on phones, two equal columns from md,
    // with the gap of every stat row. The four-card rows keep their columns.
    const grid = (el: HTMLElement): HTMLElement =>
      el.parentElement?.parentElement?.parentElement as HTMLElement;
    expect(grid(billed)).toBe(grid(unpaid));
    expect(grid(billed).className).toBe('grid gap-4 grid-cols-2');
    expect(grid(revenue).className).toBe('grid gap-4 grid-cols-2 lg:grid-cols-4');
    expect(statGridClass(4)).toBe(grid(revenue).className);
    // The sliding row keeps the stat gap between its pages, so the account page
    // never sits flush against the cost page on a phone.
    const row = grid(revenue).parentElement?.parentElement as HTMLElement;
    expect(row.className).toContain('snap-x');
    expect(row.className).toContain('gap-4');
    expect(grid(billed).parentElement?.parentElement).toBe(row);
    expect(statGridClass(8)).toBe('grid gap-4 grid-cols-2 lg:grid-cols-4');
    expect(statGridClass(3)).toBe(
      'grid gap-4 grid-cols-2 md:grid-cols-3 [&>*:last-child]:col-span-2 md:[&>*:last-child]:col-span-1',
    );
    expect(statGridClass(1)).toBe('grid gap-4 grid-cols-1');
    for (const title of [billed, unpaid]) {
      const card = title.parentElement?.parentElement as HTMLElement;
      expect(card.className).not.toMatch(/(^|\s)-?m[xytrbl]?-/);
    }
  });
});

describe('Dashboard states and permissions', () => {
  it('renders the charts only after the feature flags answered, so Active insights never shifts them', async () => {
    featureFlagsState.isLoading = true;
    useAuth.setState({
      role: 'operator',
      permissions: ['dashboard:read', 'aiInsights:read'],
      hasAllSiteAccess: true,
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    // The saved layout answered: only the flags still hold the charts back.
    await waitFor(() => {
      expect(requested).toContain('/v1/users/me/dashboard-layout');
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId('dashboard-charts')).toBeNull();
    featureFlagsState.isLoading = false;
    view.rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const charts = await screen.findByTestId('dashboard-charts');
    const [insights] = screen.getAllByTestId('active-insights');
    const status = charts.querySelector('[data-widget="chart.stationStatus"]');
    expect(insights).toBeDefined();
    expect(status).not.toBeNull();
    if (insights == null || status == null) return;
    expect(before(insights, status)).toBe(true);
  });

  it('shows the loading mark on a card while its query loads, never a zero', async () => {
    await renderDashboard('admin');
    const card = screen.getAllByText('dashboard.totalStations')[0]?.closest('div.rounded-lg');
    expect(card).not.toBeNull();
    expect(within(card as HTMLElement).getByRole('status')).toBeTruthy();
    expect(within(card as HTMLElement).queryByText('0')).toBeNull();
  });

  it('shows the load error with a Retry button that loads again', async () => {
    let calls = 0;
    answers.set('/v1/dashboard/stats', () => {
      calls += 1;
      return Promise.reject(new Error('down'));
    });
    await renderDashboard('admin');
    const errors = await screen.findAllByText('common.loadError');
    expect(errors.length).toBeGreaterThan(0);
    const card = screen.getAllByText('dashboard.totalStations')[0]?.closest('div.rounded-lg');
    const retry = within(card as HTMLElement).getByRole('button', { name: 'common.retry' });
    const before = calls;
    fireEvent.click(retry);
    await waitFor(() => {
      expect(calls).toBeGreaterThan(before);
    });
  });

  it('shows the Charging Units count from the stats', async () => {
    answers.set('/v1/dashboard/stats', () =>
      Promise.resolve({
        totalStations: 1,
        onlineStations: 1,
        onlinePercent: 100,
        activeSessions: 0,
        totalSessions: 0,
        totalEnergyWh: 0,
        faultedStations: 0,
        chargingUnits: 8,
        hasStationUnits: true,
        statusCounts: {},
        onboardingStatusCounts: { accepted: 1 },
      }),
    );
    await renderDashboard('admin');
    const card = (await screen.findByText('dashboard.chargingUnits')).closest('div.rounded-lg');
    await waitFor(
      () => {
        expect(within(card as HTMLElement).getByText('8')).toBeTruthy();
      },
      { timeout: 5000 },
    ); // the value animates in; a loaded run takes longer
  });

  it('shows the stations count with the pending and blocked note', async () => {
    answers.set('/v1/dashboard/stats', () =>
      Promise.resolve({
        totalStations: 4,
        onlineStations: 2,
        onlinePercent: 50,
        activeSessions: 1,
        totalSessions: 10,
        totalEnergyWh: 1000,
        faultedStations: 0,
        statusCounts: {},
        onboardingStatusCounts: { accepted: 4, pending: 2, blocked: 1 },
      }),
    );
    await renderDashboard('admin');
    expect(await screen.findByText('dashboard.stationsNotAccepted')).toBeTruthy();
  });

  it('asks for the uptime of the last 30 days', async () => {
    await renderDashboard('admin');
    expect(requested).toContain('/v1/dashboard/uptime?days=30');
  });

  it('hides the money row and asks for no money without payments:read', async () => {
    await renderDashboard('viewer', ['dashboard:read', 'stations:read']);
    expect(screen.queryByText('dashboard.totalRevenue')).toBeNull();
    expect(screen.queryByText('dashboard.profit')).toBeNull();
    expect(screen.getAllByText('dashboard.totalStations').length).toBeGreaterThan(0);
    for (const path of [
      '/v1/dashboard/financial-stats',
      '/v1/dashboard/revenue-history',
      '/v1/dashboard/payment-breakdown',
    ]) {
      expect(requested.some((r) => r.startsWith(path))).toBe(false);
    }
  });

  it('shows the Active Sessions card with sessions:read, loading then its rows', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    answers.set(
      '/v1/sessions',
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    await renderDashboard('admin', ['dashboard:read', 'sessions:read']);
    expect(screen.getByText('charts.activeSessions')).toBeTruthy();
    const table = screen.getByTestId('sessions-table');
    expect(table.getAttribute('data-loading')).toBe('true');
    // Every column in narrow cells: Vehicle, Guest Session and CO2 Avoided included.
    expect(table.getAttribute('data-compact')).toBe('true');
    expect(table.getAttribute('data-hidden-columns')).toBe('0');
    expect(table.getAttribute('data-empty')).toBe('charts.noActiveSessions');
    expect(requested).toContain('/v1/sessions?page=1&limit=10&status=active');
    resolve({ data: [{ id: 'ses_1' }], total: 1 });
    await waitFor(() => {
      expect(screen.getByTestId('sessions-table').getAttribute('data-rows')).toBe('1');
    });
  });

  it('pages the Active Sessions card at the list page size', async () => {
    answers.set('/v1/sessions', () =>
      Promise.resolve({
        data: Array.from({ length: 20 }, (_, i) => ({ id: `ses_${String(i)}` })),
        total: 45,
      }),
    );
    await renderDashboard('admin', ['dashboard:read', 'sessions:read']);
    // The page controls the card renders itself (SessionsTable has none).
    const next = await screen.findByRole('button', { name: /common\.next/ });
    expect(screen.getByText('common.pageOf')).toBeTruthy();
    fireEvent.click(next);
    await waitFor(() => {
      expect(requested).toContain('/v1/sessions?page=2&limit=10&status=active');
    });
  });

  it('shows the load error with Retry on the Active Sessions card', async () => {
    let calls = 0;
    answers.set('/v1/sessions', () => {
      calls += 1;
      return Promise.reject(new Error('down'));
    });
    await renderDashboard('admin', ['dashboard:read', 'sessions:read']);
    const title = screen.getByText('charts.activeSessions');
    const card = title.closest('div.rounded-lg') as HTMLElement;
    const retry = await within(card).findByRole('button', { name: 'common.retry' });
    const before = calls;
    fireEvent.click(retry);
    await waitFor(() => {
      expect(calls).toBeGreaterThan(before);
    });
  });

  it('hides the Active Sessions card without sessions:read', async () => {
    await renderDashboard('viewer', ['dashboard:read']);
    expect(screen.queryByText('charts.activeSessions')).toBeNull();
    expect(requested.some((r) => r.startsWith('/v1/sessions'))).toBe(false);
  });
});

describe('Dashboard layout customizing', () => {
  /** Answers the saved layout: the given charts first, the rest in the default order. */
  function savedLayout(stored: Record<string, unknown>): void {
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: resolveDashboardLayout(stored), customized: true }),
    );
  }

  const NEW_CHART_PATHS = [
    '/v1/dashboard/locations-by-city',
    '/v1/dashboard/evses-by-connector-type',
    '/v1/dashboard/plug-and-charge',
    '/v1/dashboard/free-vend',
  ];

  it('hides the Security Events card by default, also with securityEvents:read', async () => {
    await renderDashboard('operator', ['dashboard:read', 'securityEvents:read']);
    expect(screen.queryByTestId('security-events-card')).toBeNull();
  });

  it('shows the Security Events card right after the station status chart once the layout shows it', async () => {
    savedLayout({
      version: 1,
      charts: defaultDashboardLayout().charts.map((c) =>
        c.id === 'chart.securityEvents' ? { ...c, hidden: false } : c,
      ),
    });
    await renderDashboard('operator', ['dashboard:read', 'securityEvents:read']);
    const card = await screen.findByTestId('security-events-card');
    const status = screen.getAllByTestId('chart')[0] as HTMLElement;
    expect(before(status, card)).toBe(true);
    const energy = screen.getAllByTestId('chart')[1] as HTMLElement;
    expect(before(card, energy)).toBe(true);
  });

  it('hides the Security Events card without securityEvents:read, also when the layout shows it', async () => {
    savedLayout({
      version: 1,
      charts: defaultDashboardLayout().charts.map((c) =>
        c.id === 'chart.securityEvents' ? { ...c, hidden: false } : c,
      ),
    });
    await renderDashboard('viewer', ['dashboard:read']);
    expect(screen.queryByTestId('security-events-card')).toBeNull();
  });

  it('hides Active insights without aiInsights:read', async () => {
    await renderDashboard('admin');
    expect(screen.queryByTestId('active-insights')).toBeNull();
  });

  it('hides the four new charts by default and never fetches them', async () => {
    await renderDashboard('admin');
    for (const id of [
      'locations-by-city',
      'evses-by-connector-type',
      'plug-and-charge',
      'free-vend',
    ]) {
      expect(screen.queryByTestId(`chart-${id}`)).toBeNull();
    }
    for (const path of NEW_CHART_PATHS) {
      expect(requested.some((r) => r.startsWith(path))).toBe(false);
    }
  });

  it('renders the saved chart order, hides hidden charts and fetches a shown new chart', async () => {
    savedLayout({
      version: 1,
      charts: [
        { id: 'chart.freeVend', hidden: false },
        { id: 'chart.stationStatus', hidden: true },
      ],
    });
    await renderDashboard('admin');
    const freeVend = screen.getByTestId('chart-free-vend');
    // Energy is the only mocked chart left with the "chart" test id.
    const charts = screen.getAllByTestId('chart');
    expect(charts).toHaveLength(1);
    expect(before(freeVend, charts[0] as HTMLElement)).toBe(true);
    expect(requested.some((r) => r.startsWith('/v1/dashboard/free-vend'))).toBe(true);
    expect(requested.some((r) => r.startsWith('/v1/dashboard/plug-and-charge'))).toBe(false);
  });

  it('keeps the stat cards fixed whatever a layout stored before says', async () => {
    savedLayout({
      version: 1,
      cards: [
        { id: 'card.totalPorts', hidden: false },
        { id: 'card.uptime', hidden: true },
      ],
      charts: [],
    });
    await renderDashboard('admin');
    const ports = screen.getByText('dashboard.totalPorts');
    const stations = screen.getAllByText('dashboard.totalStations')[0] as HTMLElement;
    expect(before(stations, ports)).toBe(true);
    expect(screen.getByText('dashboard.uptime')).toBeTruthy();
  });

  it('gives the stat cards no drag handle or hide button and never lists them as hidden', async () => {
    await renderDashboard('admin');
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    expect(document.querySelector('[data-widget^="card."]')).toBeNull();
    const uptime = screen.getByText('dashboard.uptime').closest('div.rounded-lg') as HTMLElement;
    expect(within(uptime).queryByRole('button', { name: 'dashboard.hideWidget' })).toBeNull();
    const show = screen.getAllByRole('button', { name: 'dashboard.showWidget' });
    expect(show.map((b) => b.textContent)).not.toContain('dashboard.uptime');
  });

  it('keeps a money chart hidden without payments:read whatever the layout', async () => {
    savedLayout({ version: 1, charts: [{ id: 'chart.revenue', hidden: false }] });
    await renderDashboard('viewer', ['dashboard:read']);
    expect(screen.queryByText('dashboard.totalRevenue')).toBeNull();
    expect(document.querySelector('[data-widget="chart.revenue"]')).toBeNull();
  });

  it('hides a chart, offers it back, and resets the layout', async () => {
    savedLayout({ version: 1, charts: [{ id: 'chart.freeVend', hidden: false }] });
    await renderDashboard('admin');
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    const freeVend = screen
      .getByTestId('chart-free-vend')
      .closest('[data-widget="chart.freeVend"]') as HTMLElement;
    fireEvent.click(within(freeVend).getByRole('button', { name: 'dashboard.hideWidget' }));
    const charts = screen.getByTestId('dashboard-charts');
    await waitFor(() => {
      expect(within(charts).queryByTestId('chart-free-vend')).toBeNull();
    });
    const hidePut = writes.find((w) => w.method === 'PUT');
    expect(hidePut?.path).toBe(LAYOUT_PATH);
    const body = hidePut?.body as DashboardLayout & { cards?: unknown };
    expect(body.cards).toBeUndefined();
    expect(body.charts.find((c) => c.id === 'chart.freeVend')?.hidden).toBe(true);
    // The hidden list offers it back, with the other new charts hidden by default.
    const show = screen.getAllByRole('button', { name: 'dashboard.showWidget' });
    expect(show.map((b) => b.textContent)).toEqual(
      expect.arrayContaining(['dashboard.freeVend', 'dashboard.plugAndCharge']),
    );
    fireEvent.click(show.find((b) => b.textContent === 'dashboard.freeVend') as HTMLElement);
    expect(await within(charts).findByTestId('chart-free-vend')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'dashboard.resetLayout' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'dashboard.resetLayout' }));
    await waitFor(() => {
      expect(writes.some((w) => w.method === 'DELETE' && w.path === LAYOUT_PATH)).toBe(true);
    });
    expect(defaultDashboardLayout().charts[0]?.id).toBe('chart.aiInsights');
  });

  it('shows a hidden chart first, under the Customize bar, not at the end of the page', async () => {
    await renderDashboard('admin');
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    const show = screen.getAllByRole('button', { name: 'dashboard.showWidget' });
    fireEvent.click(show.find((b) => b.textContent === 'dashboard.plugAndCharge') as HTMLElement);
    const charts = screen.getByTestId('dashboard-charts');
    await within(charts).findByTestId('chart-plug-and-charge');
    expect(charts.querySelector('[data-widget]')?.getAttribute('data-widget')).toBe(
      'chart.plugAndCharge',
    );
    const body = writes.at(-1)?.body as DashboardLayout;
    expect(body.charts[0]).toEqual({ id: 'chart.plugAndCharge', hidden: false });
    // Every other chart keeps its place and visibility.
    expect(body.charts.slice(1)).toEqual(
      defaultDashboardLayout().charts.filter((c) => c.id !== 'chart.plugAndCharge'),
    );
  });

  it('renders no chart hidden by default and no chart the user hid', async () => {
    savedLayout({
      version: 1,
      charts: [
        { id: 'chart.stationStatus', hidden: false },
        { id: 'chart.energy', hidden: true },
      ],
    });
    await renderDashboard('admin', [
      'dashboard:read',
      'payments:read',
      'invoices:read',
      'securityEvents:read',
      'sites:read',
    ]);
    const charts = screen.getByTestId('dashboard-charts');
    const shown = Array.from(charts.querySelectorAll('[data-widget]')).map((w) =>
      w.getAttribute('data-widget'),
    );
    for (const id of [
      'chart.energy',
      'chart.securityEvents',
      'chart.locationsByCity',
      'chart.evsesByConnectorType',
      'chart.plugAndCharge',
      'chart.freeVend',
    ]) {
      expect(shown).not.toContain(id);
    }
    expect(shown[0]).toBe('chart.stationStatus');
    // The finance panels are the Finance Manager's only (owner 2026-12-13), also with invoices:read.
    expect(shown.filter((id) => id?.startsWith('chart.finance') === true)).toEqual([]);
    expect(screen.queryByTestId('dashboard-finance')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/finance'))).toEqual([]);
  });

  it('shows the load management chart where the layout shows it, only with loadManagement:read', async () => {
    const lmLayout = (audience: { loadManagementSites?: boolean }): Record<string, unknown> =>
      resolveDashboardLayout(null, audience) as unknown as Record<string, unknown>;
    savedLayout(lmLayout({ loadManagementSites: true }));
    await renderDashboard('admin', ['dashboard:read', 'sites:read', 'loadManagement:read']);
    const chart = screen.getByTestId('load-management-widget');
    expect(before(chart, screen.getByTestId('site-layout-widget'))).toBe(true);
    cleanup();

    savedLayout(lmLayout({ loadManagementSites: true }));
    await renderDashboard('viewer', ['dashboard:read', 'sites:read']);
    expect(screen.queryByTestId('load-management-widget')).toBeNull();
    cleanup();

    // Hidden by default without a site that has load management on.
    savedLayout(lmLayout({}));
    await renderDashboard('admin', ['dashboard:read', 'loadManagement:read']);
    expect(screen.queryByTestId('load-management-widget')).toBeNull();
  });

  it('shows the 3D site layout above the map with sites:read, and never without it', async () => {
    await renderDashboard('admin', ['dashboard:read', 'sites:read']);
    const widget = screen.getByTestId('site-layout-widget');
    expect(before(widget, screen.getByTestId('station-map'))).toBe(true);
    expect(widget.getAttribute('data-site')).toBe('null');
    cleanup();

    await renderDashboard('viewer', ['dashboard:read']);
    expect(screen.queryByTestId('site-layout-widget')).toBeNull();
    expect(screen.getByTestId('station-map')).toBeTruthy();
  });

  it('enters a layout saved before it above the map, and saves the picked site', async () => {
    // Saved before the widget existed, with the map moved first.
    savedLayout({
      version: 1,
      charts: [
        { id: 'chart.stationMap', hidden: false },
        { id: 'chart.energy', hidden: false },
      ],
    });
    await renderDashboard('admin', ['dashboard:read', 'sites:read']);
    const widget = screen.getByTestId('site-layout-widget');
    expect(before(widget, screen.getByTestId('station-map'))).toBe(true);
    expect(
      before(screen.getByTestId('station-map'), screen.getAllByTestId('chart')[0] as HTMLElement),
    ).toBe(true);

    fireEvent.click(widget);
    await waitFor(() => {
      expect(writes.some((w) => w.method === 'PUT')).toBe(true);
    });
    const body = writes.find((w) => w.method === 'PUT')?.body as DashboardLayout;
    expect(body.charts.find((c) => c.id === 'chart.siteLayout3d')).toEqual({
      id: 'chart.siteLayout3d',
      hidden: false,
      siteId: 'sit_picked',
    });
    expect(await screen.findByTestId('site-layout-widget')).toHaveProperty(
      'dataset.site',
      'sit_picked',
    );
  });

  it('passes a site the user lost to the widget as unavailable', async () => {
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: {
          version: 1,
          charts: [
            { id: 'chart.siteLayout3d', hidden: false, siteId: null, siteUnavailable: true },
          ],
        },
        customized: true,
      }),
    );
    await renderDashboard('admin', ['dashboard:read', 'sites:read']);
    const widget = screen.getByTestId('site-layout-widget');
    expect(widget.getAttribute('data-site')).toBe('null');
    expect(widget.getAttribute('data-unavailable')).toBe('true');
  });

  it('offers Customize in the Live view only', async () => {
    await renderDashboard('admin');
    expect(screen.getByRole('button', { name: 'dashboard.customize' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'dashboard.trend' }));
    expect(screen.queryByRole('button', { name: 'dashboard.customize' })).toBeNull();
  });

  it('puts Customize on the title row and the mode toggle in the actions row under it', async () => {
    await renderDashboard('admin');
    const iconActions = screen.getByTestId('list-page-icon-actions');
    expect(within(iconActions).getByRole('button', { name: 'dashboard.customize' })).toBeTruthy();
    expect(within(iconActions).queryByRole('radiogroup')).toBeNull();
    const actions = screen.getByTestId('list-page-actions');
    expect(within(actions).getByRole('radiogroup', { name: 'dashboard.title' })).toBeTruthy();
    expect(within(actions).queryByRole('button', { name: 'dashboard.customize' })).toBeNull();
    // DOM order: title, Customize, mode toggle.
    expect(
      iconActions.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe('dashboard stat row column count', () => {
  it('counts each card inside a fragment, so a four-card row gets four columns', () => {
    // The Historical money cards sit in a fragment; counting it as one card gave
    // a row of four cards three columns, which wrapped onto the charts below.
    const row = (
      <>
        <p>Day Energy</p>
        <p>Day Sessions</p>
        <>
          <p>Day Revenue</p>
          <p>Day Transactions</p>
        </>
      </>
    );
    expect(statCardCount(row)).toBe(4);
    expect(statGridClass(statCardCount(row))).toBe('grid gap-4 grid-cols-2 lg:grid-cols-4');
    expect(statCardCount([<p key="a">A</p>, false, null, <p key="b">B</p>])).toBe(2);
  });
});

describe('live health row for a site-restricted user', () => {
  const rowOf = (title: string): HTMLElement =>
    screen.getByText(title).parentElement?.parentElement?.parentElement as HTMLElement;
  const withUnits = (): void => {
    answers.set('/v1/dashboard/stats', () =>
      Promise.resolve({
        totalStations: 1,
        onlineStations: 1,
        onlinePercent: 100,
        activeSessions: 0,
        totalSessions: 0,
        totalEnergyWh: 0,
        faultedStations: 0,
        chargingUnits: 8,
        hasStationUnits: true,
        statusCounts: {},
        onboardingStatusCounts: { accepted: 1 },
      }),
    );
  };

  const titlesOf = (row: HTMLElement): string[] =>
    Array.from(row.children).map((c) => c.querySelector('h3')?.textContent ?? '');
  const stationRow = [
    'dashboard.totalStations',
    'dashboard.totalPorts',
    'dashboard.online',
    'dashboard.uptime',
    'dashboard.faults',
    'dashboard.activeSessions',
  ];
  const activityRow = [
    'dashboard.totalSessions',
    'dashboard.energyDelivered',
    'dashboard.co2Avoided',
    'dashboard.ocppConnections',
  ];
  const pingCards = ['dashboard.pingLatency', 'dashboard.pingSuccessRate'];

  it('lays the twelve cards of an all-site user without units in two rows of six', async () => {
    await renderDashboard('admin', ['dashboard:read'], true);
    expect(screen.getByText('dashboard.pingLatency')).toBeTruthy();
    expect(screen.queryByText('dashboard.chargingUnits')).toBeNull();
    const stations = rowOf('dashboard.totalStations');
    expect(titlesOf(stations)).toEqual(stationRow);
    expect(stations.className).toBe('grid gap-4 grid-cols-2 md:grid-cols-3 xl:grid-cols-6');
    const activity = rowOf('dashboard.totalSessions');
    expect(titlesOf(activity)).toEqual([...activityRow, ...pingCards]);
    expect(activity.className).toBe(statGridClass(6));
  });

  it('lays the four activity cards left without the ping cards four across, without units', async () => {
    await renderDashboard('operator', ['dashboard:read'], false);
    expect(screen.queryByText('dashboard.pingLatency')).toBeNull();
    expect(screen.queryByText('dashboard.chargingUnits')).toBeNull();
    expect(titlesOf(rowOf('dashboard.totalStations'))).toEqual(stationRow);
    const row = rowOf('dashboard.ocppConnections');
    expect(titlesOf(row)).toEqual(activityRow);
    expect(row.className).toBe(statGridClass(4));
  });

  it('puts the station, charging unit and port counts first in one row of seven, with units', async () => {
    withUnits();
    await renderDashboard('admin', ['dashboard:read'], true);
    await screen.findByText('dashboard.chargingUnits');
    const stations = rowOf('dashboard.chargingUnits');
    expect(titlesOf(stations)).toEqual([
      'dashboard.totalStations',
      'dashboard.chargingUnits',
      ...stationRow.slice(1),
    ]);
    // Seven across from xl, so the health cards take two rows, the money row the third.
    expect(stations.className).toBe(
      'grid gap-4 grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 [&>*:last-child]:col-span-2 md:[&>*:last-child]:col-span-3 lg:[&>*:last-child]:col-span-2 xl:[&>*:last-child]:col-span-1',
    );
    const activity = rowOf('dashboard.pingLatency');
    expect(titlesOf(activity)).toEqual([...activityRow, ...pingCards]);
    expect(activity.className).toBe(statGridClass(6));
  });

  it('lays the ten cards without the ping cards in rows of seven and four, with units', async () => {
    withUnits();
    await renderDashboard('operator', ['dashboard:read'], false);
    await screen.findByText('dashboard.chargingUnits');
    expect(screen.queryByText('dashboard.pingLatency')).toBeNull();
    expect(rowOf('dashboard.chargingUnits').children).toHaveLength(7);
    const activity = rowOf('dashboard.totalSessions');
    expect(titlesOf(activity)).toEqual(activityRow);
    expect(activity.className).toBe(statGridClass(4));
  });
});

describe('Trend stat row', () => {
  it('orders the Trend cards as the Live rows: the stations, charging activity, then money', async () => {
    const day = (date: string) => ({ date, hasData: true, totalStations: 2, totalSessions: 5 });
    answers.set('/v1/dashboard/snapshots/trend', () =>
      Promise.resolve({ days: [day('2026-12-16'), day('2026-12-15')] }),
    );
    await renderDashboard('admin');
    fireEvent.click(screen.getByRole('radio', { name: 'dashboard.trend' }));
    const title = await screen.findByText('dashboard.daySessions');
    const row = title.parentElement?.parentElement?.parentElement as HTMLElement;
    expect(Array.from(row.children).map((c) => c.querySelector('h3')?.textContent)).toEqual([
      'dashboard.totalStations',
      'dashboard.online',
      'dashboard.uptime',
      'dashboard.totalSessions',
      'dashboard.daySessions',
      'dashboard.dayEnergy',
      'dashboard.dayRevenue',
      'dashboard.revenuePerSession',
    ]);
    // The rows grow to the height of the Live cards: no empty band above the charts.
    const rows = row.closest('[data-testid="stat-grid"]')?.parentElement;
    expect(rows?.className.split(' ')).toContain('grid');
  });
});

describe('stat rows fill every viewport', () => {
  // Every card count a dashboard row can hold: Live 7, 6, 4 (no all-site access)
  // and the money grids 4 and 2; Historical 5, 4 and 3; Trend 8 and 6.
  it.each([1, 2, 3, 4, 6, 8])('puts %i cards in whole rows on md, lg and xl', (count) => {
    for (const cols of statGridColumns(count).slice(1)) {
      expect(count % cols).toBe(0);
    }
  });

  it.each([2, 3, 4, 6, 7, 8])(
    'puts %i cards two across on phones, an odd last card full width',
    (count) => {
      expect(statGridColumns(count)[0]).toBe(2);
      const spans = statGridClass(count).includes('[&>*:last-child]:col-span-2');
      expect(spans).toBe(count % 2 === 1);
    },
  );

  it.each([5, 7])('fills every row of %i cards with the last card spanning the rest', (count) => {
    const columns = statGridColumns(count);
    const spans = statGridLastSpans(count);
    columns.forEach((cols, i) => {
      // More than one column from md up, and the last row adds up to the full width.
      if (i > 0) expect(cols).toBeGreaterThan(1);
      const rest = count % cols;
      const lastRow = rest === 0 ? cols : rest - 1 + (spans[i] ?? 1);
      expect(lastRow, `breakpoint ${String(i)}`).toBe(cols);
    });
    expect(statGridClass(5)).toBe(
      'grid gap-4 grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-4 xl:[&>*:last-child]:col-span-1',
    );
  });

  it('puts seven cards in one row from xl, the only count that uses seven columns', () => {
    expect(statGridColumns(7)).toEqual([2, 3, 4, 7]);
    for (const count of [1, 2, 3, 4, 5, 6, 8]) {
      expect(statGridColumns(count)[3]).toBeLessThanOrEqual(6);
    }
  });

  it('keeps the layouts that already filled their rows from md up', () => {
    expect(statGridClass(1)).toBe('grid gap-4 grid-cols-1');
    expect(statGridClass(2)).toBe('grid gap-4 grid-cols-2');
    expect(statGridClass(3)).toBe(
      'grid gap-4 grid-cols-2 md:grid-cols-3 [&>*:last-child]:col-span-2 md:[&>*:last-child]:col-span-1',
    );
    expect(statGridClass(4)).toBe('grid gap-4 grid-cols-2 lg:grid-cols-4');
    expect(statGridClass(6)).toBe('grid gap-4 grid-cols-2 md:grid-cols-3 xl:grid-cols-6');
    expect(statGridClass(8)).toBe('grid gap-4 grid-cols-2 lg:grid-cols-4');
  });
});

describe('Dashboard fleet items', () => {
  const SUMMARY_PATH = '/v1/fleets/metrics-summary';
  const summary = {
    fleetId: null,
    sessionCount: 12,
    energyWh: 45_000,
    costCents: 2500,
    currency: 'USD',
    creditLimit: {
      fleetId: 'flt_1',
      fleetName: 'Acme Vans',
      limitCents: 10_000,
      exposureCents: 2500,
      usedPercent: 25,
      fleetCount: 2,
    },
    history: [{ date: '2026-11-17', sessions: 12, energyWh: 45_000, costCents: 2500 }],
    invoices: [
      {
        id: 'inv_1',
        invoiceNumber: 'INV-202610-0001',
        fleetId: 'flt_1',
        fleetName: 'Acme Vans',
        kind: 'invoice',
        status: 'issued',
        totalCents: 2500,
        currency: 'USD',
        issuedAt: '2026-11-01T12:00:00.000Z',
        createdAt: '2026-11-01T12:00:00.000Z',
      },
    ],
  };

  it('shows a fleet user only its fleet cards and charts, and reads no site or company data', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve(summary));
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: defaultDashboardLayout({ fleetUser: true }), customized: false }),
    );
    await renderDashboard(
      'fleet_manager',
      ['fleets:read', 'sessions:read', 'payments:read', 'invoices:read', 'fleetCards:read'],
      false,
      'fleets',
    );
    const cards = await screen.findByTestId('dashboard-fleet-cards');
    expect(within(cards).getByText('dashboard.fleet.sessions')).toBeTruthy();
    expect(within(cards).getByText('dashboard.fleet.creditUsed')).toBeTruthy();
    // Every fleet: the card names the fleet closest to its limit.
    expect(within(cards).getByText('dashboard.fleet.creditUsedFleet')).toBeTruthy();
    // Every card carries one line, so the row ends level: the range on sessions and energy.
    expect(within(cards).getAllByText('dashboard.fleet.period')).toHaveLength(2);
    expect(within(cards).getByText('dashboard.fleet.costPerKwh')).toBeTruthy();
    expect(await screen.findByText('INV-202610-0001')).toBeTruthy();
    expect(requested.some((p) => p.startsWith('/v1/dashboard/'))).toBe(false);
    expect(requested.some((p) => p.startsWith('/v1/sessions'))).toBe(false);
    expect(requested.some((p) => p.startsWith(SUMMARY_PATH))).toBe(true);
    // The site snapshot modes are for operators.
    expect(screen.queryByText('dashboard.historical')).toBeNull();
    expect(screen.queryByText('dashboard.totalStations')).toBeNull();
  });

  it('dates the fleet invoices by the day of the company', async () => {
    featureFlagsState.fleetEnabled = true;
    // Noon UTC is the next day on Kiritimati.
    answers.set('/v1/portal/branding', () => Promise.resolve({ timezone: 'Pacific/Kiritimati' }));
    answers.set(SUMMARY_PATH, () => Promise.resolve(summary));
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: defaultDashboardLayout({ fleetUser: true }), customized: false }),
    );
    await renderDashboard(
      'fleet_manager',
      ['fleets:read', 'sessions:read', 'payments:read', 'invoices:read'],
      false,
      'fleets',
    );
    const day = formatDate('2026-11-01T12:00:00.000Z', 'Pacific/Kiritimati');
    expect(day).not.toBe(formatDate('2026-11-01T12:00:00.000Z', 'UTC'));
    expect(await screen.findByText(`Acme Vans · ${day}`)).toBeTruthy();
  });

  it('heads the fleet cards with the shared section header, its controls in one row', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve(summary));
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: defaultDashboardLayout({ fleetUser: true }), customized: false }),
    );
    await renderDashboard('fleet_manager', ['fleets:read', 'payments:read'], false, 'fleets');
    const cards = await screen.findByTestId('dashboard-fleet-cards');
    const header = within(cards).getByTestId('dashboard-section-header');
    // Title and controls share the bottom line from md, stack on phones.
    expect(header.className).toContain('flex-col');
    expect(header.className).toContain('md:flex-row');
    expect(header.className).toContain('md:items-end');
    expect(within(header).getByRole('heading', { name: 'dashboard.fleet.title' }).id).toBe(
      'fleet-heading',
    );
    expect(cards.getAttribute('aria-labelledby')).toBe('fleet-heading');
    const controls = within(header).getByTestId('dashboard-section-controls');
    expect(controls.className).toContain('sm:flex-row');
    expect(controls.className).toContain('sm:items-center');
    expect(within(controls).getByTestId('date-range-control')).toBeTruthy();
    // No visible labels: the picker keeps its name for screen readers, like the Finance header.
    expect(within(controls).getByText('dashboard.fleet.picker').className).toContain('sr-only');
    expect(within(controls).queryByText('dashboard.dateRange')).toBeNull();
  });

  it('links a fleet user with one fleet from Fleet Invoices to that fleet Billing tab', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve(summary));
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: defaultDashboardLayout({ fleetUser: true }), customized: false }),
    );
    await renderDashboard(
      'fleet_manager',
      ['fleets:read', 'sessions:read', 'payments:read', 'invoices:read'],
      false,
      'fleets',
    );
    useAuth.setState({ fleetIds: ['flt-1'] });
    const link = await screen.findByTestId('fleet-invoices-view-all');
    expect(link.getAttribute('href')).toBe('/fleets/flt-1?tab=billing&sub=invoices');
  });

  it('shows no Fleet Invoices without invoices:read, never that there are none', async () => {
    featureFlagsState.fleetEnabled = true;
    // The API leaves the invoices out without the permission.
    answers.set(SUMMARY_PATH, () => Promise.resolve({ ...summary, invoices: undefined }));
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: defaultDashboardLayout({ fleetUser: true }), customized: false }),
    );
    await renderDashboard(
      'fleet_manager',
      ['fleets:read', 'sessions:read', 'payments:read'],
      false,
      'fleets',
    );
    await waitFor(() => {
      expect(document.querySelector('[data-widget="chart.fleetCost"]')).not.toBeNull();
      // Its amounts are named a cost, never a revenue.
      expect(
        document
          .querySelector('[data-widget="chart.fleetCost"] [data-testid="revenue-chart"]')
          ?.getAttribute('data-series'),
      ).toBe('dashboard.fleet.cost');
    });
    expect(document.querySelector('[data-widget="chart.fleetInvoices"]')).toBeNull();
    expect(screen.queryByText('dashboard.fleet.noInvoices')).toBeNull();
  });

  it('says no energy was delivered on the fleet cost card instead of a price per kWh', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () =>
      Promise.resolve({ ...summary, sessionCount: 0, energyWh: 0, costCents: 0 }),
    );
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: defaultDashboardLayout({ fleetUser: true }), customized: false }),
    );
    await renderDashboard(
      'fleet_manager',
      ['fleets:read', 'sessions:read', 'payments:read', 'fleetCards:read'],
      false,
      'fleets',
    );
    const cards = await screen.findByTestId('dashboard-fleet-cards');
    expect(within(cards).getByText('dashboard.fleet.costPerKwhNone')).toBeTruthy();
    expect(within(cards).queryByText('dashboard.fleet.costPerKwh')).toBeNull();
  });

  it('gives an operator no fleet cards and no fleet picker, the fleet charts hidden', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve(summary));
    await renderDashboard('admin', ['dashboard:read', 'payments:read', 'fleets:read']);
    expect(await screen.findByText('dashboard.totalStations')).toBeTruthy();
    expect(screen.queryByTestId('dashboard-fleet-cards')).toBeNull();
    expect(screen.queryByText('dashboard.fleet.picker')).toBeNull();
    expect(screen.queryByText('dashboard.fleet.sessions')).toBeNull();
    expect(screen.queryByText('dashboard.fleet.creditUsed')).toBeNull();
    // The fleet charts are the Fleet Manager's only (owner 2026-12-13): nothing fetched.
    expect(screen.queryByText('INV-202610-0001')).toBeNull();
    expect(requested.some((p) => p.startsWith(SUMMARY_PATH))).toBe(false);
  });

  it('gives an admin no fleet chart its saved layout lists, offers none in Customize and asks no fleet summary (owner 2026-12-13)', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve(summary));
    const layout = defaultDashboardLayout({});
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: {
          ...layout,
          charts: layout.charts.map((c) =>
            c.id === 'chart.fleetEnergy' || c.id === 'chart.fleetInvoices'
              ? { ...c, hidden: false }
              : c,
          ),
        },
        customized: true,
      }),
    );
    await renderDashboard('admin', ['dashboard:read', 'payments:read', 'fleets:read'], true);
    expect(await screen.findByText('dashboard.totalStations')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    const charts = screen.getByTestId('dashboard-charts');
    for (const id of [
      'chart.fleetEnergy',
      'chart.fleetSessions',
      'chart.fleetCost',
      'chart.fleetInvoices',
    ]) {
      expect(charts.querySelector(`[data-widget="${id}"]`), id).toBeNull();
    }
    // Neither shown from the saved layout nor offered back in the Customize hidden list.
    for (const key of [
      'dashboard.fleet.energyChart',
      'dashboard.fleet.sessionsChart',
      'dashboard.fleet.costChart',
      'dashboard.fleet.invoicesChart',
    ]) {
      expect(screen.queryByText(key), key).toBeNull();
    }
    expect(screen.queryByText('INV-202610-0001')).toBeNull();
    expect(screen.queryByTestId('dashboard-fleet-cards')).toBeNull();
    expect(requested.some((p) => p.startsWith(SUMMARY_PATH))).toBe(false);
  });

  it('shows a fleet user its four fleet charts from the fleet summary it shares with its cards', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve(summary));
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({ layout: defaultDashboardLayout({ fleetUser: true }), customized: false }),
    );
    await renderDashboard(
      'fleet_manager',
      ['fleets:read', 'sessions:read', 'payments:read', 'invoices:read'],
      false,
      'fleets',
    );
    await screen.findByText('INV-202610-0001');
    const charts = screen.getByTestId('dashboard-charts');
    for (const id of [
      'chart.fleetEnergy',
      'chart.fleetSessions',
      'chart.fleetCost',
      'chart.fleetInvoices',
    ]) {
      expect(charts.querySelector(`[data-widget="${id}"]`), id).not.toBeNull();
    }
    // One summary for the cards and the charts: the fleet picker and range they share.
    const summaryCalls = requested.filter((p) => p.startsWith(SUMMARY_PATH));
    expect(summaryCalls.length).toBeGreaterThan(0);
    expect(new Set(summaryCalls).size).toBe(1);
  });

  it('shows 10,000 kWh and more in MWh, so the value fits a card two across at 375 px', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve({ ...summary, energyWh: 19_787_400 }));
    await renderDashboard('fleet_manager', ['fleets:read', 'payments:read'], false, 'fleets');
    const cards = await screen.findByTestId('dashboard-fleet-cards');
    expect(await within(cards).findByText('19.8 MWh', {}, { timeout: 5000 })).toBeTruthy();
  });

  it('leaves the money fleet cards out without payments:read', async () => {
    featureFlagsState.fleetEnabled = true;
    answers.set(SUMMARY_PATH, () => Promise.resolve({ ...summary, costCents: undefined }));
    await renderDashboard('fleet_manager', ['fleets:read'], false, 'fleets');
    const cards = await screen.findByTestId('dashboard-fleet-cards');
    expect(within(cards).getByText('dashboard.fleet.sessions')).toBeTruthy();
    expect(within(cards).queryByText('dashboard.fleet.cost')).toBeNull();
    expect(within(cards).queryByText('dashboard.fleet.creditUsed')).toBeNull();
  });

  it('shows no fleet card or chart while Fleets is off', async () => {
    await renderDashboard('admin', ['dashboard:read', 'payments:read', 'fleets:read']);
    expect(screen.queryByTestId('dashboard-fleet-cards')).toBeNull();
    expect(requested.some((p) => p.startsWith(SUMMARY_PATH))).toBe(false);
  });
});

describe('Dashboard finance items (discussion 80, D11)', () => {
  /** Renders the dashboard and waits for the finance section. */
  async function renderFinance(
    permissions: readonly string[],
    hasAllSiteAccess = true,
  ): Promise<void> {
    useAuth.setState({ role: 'finance_manager', permissions: [...permissions], hasAllSiteAccess });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByTestId('dashboard-finance');
  }

  /**
   * Charging data a Finance Manager must never request, the operator money row
   * (`/v1/dashboard/financial-stats`) and the fleet summary included (owner 2026-12-13).
   */
  const CHARGING_PATH = /^\/v1\/(dashboard\/|sessions|stations|sites|fleets|ai|load-management)/;

  it('gives a Finance Manager the finance cards and panels only, with no charging request', async () => {
    await renderFinance(FINANCE_DEFAULTS);
    await waitFor(() => {
      expect(requested).toContain('/v1/finance/outstanding-by-age');
    });
    // The finance panels are layout panels: the only ones a Finance Manager sees.
    const charts = screen.getByTestId('dashboard-charts');
    expect(
      Array.from(charts.querySelectorAll('[data-widget]')).map((w) =>
        w.getAttribute('data-widget'),
      ),
    ).toEqual([
      'chart.financeRevenue',
      'chart.financeOutstandingByAge',
      'chart.financeOverdueInvoices',
      'chart.financePaymentsToAssign',
    ]);
    expect(before(screen.getByTestId('dashboard-finance'), charts)).toBe(true);
    expect(screen.getByRole('button', { name: 'dashboard.customize' })).toBeTruthy();
    expect(screen.queryByText('dashboard.totalStations')).toBeNull();
    // Its own session revenue cards in the finance section, above Invoiced, never the
    // operator money row (owner 2026-12-13).
    const revenueCards = within(screen.getByTestId('dashboard-finance')).getByTestId(
      'finance-revenue-cards',
    );
    const invoiced = within(screen.getByTestId('dashboard-finance')).getAllByText(
      'dashboard.finance.invoiced',
    )[0];
    expect(invoiced).toBeDefined();
    expect(before(revenueCards, invoiced as Element)).toBe(true);
    expect(requested.some((p) => p.startsWith('/v1/finance/session-revenue?from='))).toBe(true);
    expect(screen.queryByText('dashboard.totalRevenue')).toBeNull();
    expect(requested).not.toContain('/v1/dashboard/financial-stats');
    expect(screen.queryByText('dashboard.live')).toBeNull();
    expect(screen.queryByTestId('active-insights')).toBeNull();
    expect(requested.filter((p) => CHARGING_PATH.test(p))).toEqual([]);
    // The finance figures, the overdue invoices and the payments to assign.
    expect(requested.some((p) => p.startsWith('/v1/finance/summary'))).toBe(true);
    expect(requested.some((p) => p.startsWith('/v1/invoices?paymentState=overdue'))).toBe(true);
    expect(requested.some((p) => p.startsWith('/v1/finance/payments-to-assign'))).toBe(true);
  });

  it('offers a Finance Manager no fleet chart in Customize while Fleets is on (owner 2026-12-13)', async () => {
    // The fleet charts are the Fleet Manager's only, whatever fleets:read the role holds.
    featureFlagsState.fleetEnabled = true;
    expect(FINANCE_DEFAULTS).toContain('fleets:read');
    await renderFinance(FINANCE_DEFAULTS);
    await waitFor(() => {
      expect(requested).toContain('/v1/finance/outstanding-by-age');
    });
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    for (const key of [
      'dashboard.fleet.energyChart',
      'dashboard.fleet.sessionsChart',
      'dashboard.fleet.costChart',
      'dashboard.fleet.invoicesChart',
    ]) {
      expect(screen.queryByText(key), key).toBeNull();
    }
    expect(screen.queryByText('dashboard.totalStations')).toBeNull();
    expect(requested.filter((p) => CHARGING_PATH.test(p))).toEqual([]);
  });

  it('shows a Finance Manager no fleet chart its saved layout shows and asks no fleet summary (owner 2026-12-13)', async () => {
    // A user moved from an operator role keeps the layout saved back then.
    featureFlagsState.fleetEnabled = true;
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: {
          version: 1,
          charts: [
            { id: 'chart.fleetEnergy', hidden: false },
            { id: 'chart.fleetCost', hidden: false },
          ],
        },
        customized: true,
      }),
    );
    await renderFinance(FINANCE_DEFAULTS);
    await waitFor(() => {
      expect(requested.some((p) => p.startsWith('/v1/finance/summary'))).toBe(true);
    });
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    const charts = screen.getByTestId('dashboard-charts');
    expect(charts.querySelector('[data-widget="chart.fleetEnergy"]')).toBeNull();
    expect(charts.querySelector('[data-widget="chart.fleetCost"]')).toBeNull();
    expect(requested.filter((p) => CHARGING_PATH.test(p))).toEqual([]);
  });

  it('keeps every charging card of an operator with invoices:read and gives it no finance item (owner 2026-12-13)', async () => {
    await renderDashboard('operator', ['dashboard:read', 'payments:read', 'invoices:read']);
    expect(screen.getAllByText('dashboard.totalStations').length).toBeGreaterThan(0);
    expect(screen.getAllByText('dashboard.totalRevenue').length).toBeGreaterThan(0);
    expect(requested).toContain('/v1/dashboard/stats');
    // The Invoices and Payments pages serve operators: no finance section or panel.
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(screen.queryByTestId('dashboard-finance')).toBeNull();
    const widgets = Array.from(
      screen.getByTestId('dashboard-charts').querySelectorAll('[data-widget]'),
    ).map((w) => w.getAttribute('data-widget'));
    expect(widgets.length).toBeGreaterThan(0);
    expect(widgets.filter((id) => id?.startsWith('chart.finance') === true)).toEqual([]);
    expect(requested.filter((p) => p.startsWith('/v1/finance'))).toEqual([]);
    expect(requested.filter((p) => p.startsWith('/v1/invoices'))).toEqual([]);
  });

  it('moves and hides a finance panel like every other panel, and saves it', async () => {
    await renderFinance(FINANCE_DEFAULTS);
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    const charts = screen.getByTestId('dashboard-charts');
    const overdue = charts.querySelector('[data-widget="chart.financeOverdueInvoices"]');
    expect(overdue).not.toBeNull();
    const panel = overdue as HTMLElement;
    expect(within(panel).getByRole('button', { name: 'dashboard.moveWidget' })).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'dashboard.moveWidgetUp' }));
    await waitFor(() => {
      expect(writes.some((w) => w.method === 'PUT')).toBe(true);
    });
    const moved = (writes.at(-1)?.body as DashboardLayout).charts.map((c) => c.id);
    expect(moved.indexOf('chart.financeOverdueInvoices')).toBe(
      moved.indexOf('chart.financeOutstandingByAge') - 1,
    );
    fireEvent.click(
      within(charts.querySelector('[data-widget="chart.financeRevenue"]') as HTMLElement).getByRole(
        'button',
        { name: 'dashboard.hideWidget' },
      ),
    );
    await waitFor(() => {
      expect(charts.querySelector('[data-widget="chart.financeRevenue"]')).toBeNull();
    });
    const hidden = (writes.at(-1)?.body as DashboardLayout).charts.find(
      (c) => c.id === 'chart.financeRevenue',
    );
    expect(hidden?.hidden).toBe(true);
  });

  it('keeps a finance panel the user hid hidden, and Payments to Assign without payments:read', async () => {
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: resolveDashboardLayout({
          version: 1,
          charts: [{ id: 'chart.financeRevenue', hidden: true }],
        }),
        customized: true,
      }),
    );
    await renderFinance(['invoices:read']);
    const charts = await screen.findByTestId('dashboard-charts');
    await waitFor(() => {
      expect(charts.querySelector('[data-widget="chart.financeOverdueInvoices"]')).not.toBeNull();
    });
    expect(charts.querySelector('[data-widget="chart.financeRevenue"]')).toBeNull();
    expect(charts.querySelector('[data-widget="chart.financeOverdueInvoices"]')).not.toBeNull();
    expect(charts.querySelector('[data-widget="chart.financePaymentsToAssign"]')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/finance/revenue'))).toEqual([]);
  });

  it('shows no finance section and asks no finance route without invoices:read', async () => {
    await renderDashboard('operator', ['dashboard:read', 'payments:read']);
    expect(screen.queryByTestId('dashboard-finance')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/finance'))).toEqual([]);
    expect(requested.filter((p) => p.startsWith('/v1/invoices'))).toEqual([]);
  });

  it('tells a user without any right to the Dashboard so, never an empty page', async () => {
    await renderDashboard('operator', ['stations:read'], true, 'sites', false);
    expect(screen.getByTestId('access-refused').textContent).toContain('common.noAccess');
    // Back to Home would lead to this same page.
    expect(screen.queryByText('common.backToHome')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/dashboard'))).toEqual([]);
  });

  it('follows a permission that changes while the page is open', async () => {
    await renderDashboard('operator', ['stations:read'], false, 'sites', false);
    expect(screen.getByTestId('access-refused').textContent).toContain('common.noAccess');
    act(() => {
      useAuth.setState({ permissions: ['invoices:read'] });
    });
    expect(screen.getByTestId('access-refused').textContent).toContain(
      'common.allSiteAccessRequired',
    );
    act(() => {
      useAuth.setState({ permissions: ['stations:read'] });
    });
    expect(screen.getByTestId('access-refused').textContent).toContain('common.noAccess');
  });

  it('shows no finance section to a user restricted to some sites', async () => {
    useAuth.setState({ role: 'operator', permissions: ['invoices:read'], hasAllSiteAccess: false });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect((await screen.findByTestId('access-refused')).textContent).toContain(
      'common.allSiteAccessRequired',
    );
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(screen.queryByTestId('dashboard-finance')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/finance'))).toEqual([]);
  });

  it('leaves out Payments to Assign without payments:read', async () => {
    await renderFinance(['invoices:read']);
    await screen.findByTestId('dashboard-charts');
    expect(screen.getByTestId('dashboard-finance')).toBeTruthy();
    expect(screen.queryByText('dashboard.finance.paymentsToAssign')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/finance/payments-to-assign'))).toEqual([]);
  });

  it('shows the finance section in the Live view, the only view a Finance Manager has', async () => {
    await renderFinance(FINANCE_DEFAULTS);
    expect(screen.getByTestId('dashboard-finance')).toBeTruthy();
    // Historical and Trend read the site snapshots (dashboard:read): no mode toggle.
    expect(screen.queryByText('dashboard.trend')).toBeNull();
    expect(screen.queryByText('dashboard.historical')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/dashboard/snapshots'))).toEqual([]);
  });

  it('gives admin and operator defaults no finance section, panel or request, not even in Customize (owner 2026-12-13)', async () => {
    const catalog = createPermissionCatalog();
    for (const role of ['admin', 'operator'] as const) {
      const permissions = catalog.defaultsFor(role);
      expect(permissions).toContain('invoices:read');
      await renderDashboard(role, permissions);
      fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
      await act(async () => {
        for (let i = 0; i < 10; i += 1) await Promise.resolve();
      });
      expect(screen.queryByTestId('dashboard-finance')).toBeNull();
      const charts = screen.getByTestId('dashboard-charts');
      expect(charts.querySelector('[data-widget^="chart.finance"]')).toBeNull();
      // The Customize list of hidden panels never offers a finance panel.
      for (const key of [
        'dashboard.finance.revenueByMonth',
        'dashboard.finance.outstandingByAge',
        'dashboard.finance.overdueInvoices',
        'dashboard.finance.paymentsToAssign',
      ]) {
        expect(screen.queryByText(key)).toBeNull();
      }
      expect(requested.filter((p) => p.startsWith('/v1/finance'))).toEqual([]);
      expect(requested.filter((p) => p.includes('paymentState=overdue'))).toEqual([]);
      cleanup();
      requested.length = 0;
    }
  });

  it('shows an operator no finance panel that its saved layout lists, shown or hidden', async () => {
    const layout = defaultDashboardLayout();
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: {
          ...layout,
          charts: layout.charts.map((c) =>
            c.id === 'chart.financeRevenue' ? { ...c, hidden: true } : { ...c, hidden: false },
          ),
        },
        customized: true,
      }),
    );
    await renderDashboard('operator', ['dashboard:read', 'payments:read', 'invoices:read']);
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    expect(
      screen.getByTestId('dashboard-charts').querySelector('[data-widget^="chart.finance"]'),
    ).toBeNull();
    expect(screen.queryByText('dashboard.finance.revenueByMonth')).toBeNull();
    expect(screen.queryByText('dashboard.finance.overdueInvoices')).toBeNull();
    expect(requested.filter((p) => p.startsWith('/v1/finance'))).toEqual([]);
  });

  it('gives a Finance Manager its revenue cards, the finance cards and the finance panels, no figure twice (owner 2026-12-13)', async () => {
    await renderFinance(FINANCE_DEFAULTS);
    await screen.findByText('dashboard.finance.sessionRevenue.revenue');
    await waitFor(() => {
      expect(screen.getByTestId('dashboard-charts').querySelectorAll('[data-widget]').length).toBe(
        4,
      );
    });
    // Every stat card title and panel name on the page, each figure once. A new card
    // showing a figure another card shows already fails here.
    const titles: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node != null; node = walker.nextNode()) {
      titles.push(node.textContent?.trim() ?? '');
    }
    const cards = [
      // The session revenue totals of the period (revenue, tax, electricity cost and profit).
      'dashboard.finance.sessionRevenue.revenue',
      'dashboard.finance.sessionRevenue.revenuePerSession',
      'dashboard.finance.sessionRevenue.transactions',
      'dashboard.finance.sessionRevenue.netRevenue',
      'dashboard.finance.sessionRevenue.tax',
      'dashboard.finance.sessionRevenue.electricityCost',
      'dashboard.finance.sessionRevenue.profit',
      // The finance section (invoices and payments).
      'dashboard.finance.invoiced',
      'dashboard.finance.received',
      'dashboard.finance.outstanding',
      'dashboard.finance.overdue',
      'dashboard.finance.invoicesIssued',
      'dashboard.finance.partiallyPaid',
      'dashboard.finance.creditNotes',
      'dashboard.finance.refunds',
      // The finance panels.
      'dashboard.finance.revenueByMonth',
      'dashboard.finance.outstandingByAge',
      'dashboard.finance.overdueInvoices',
      'dashboard.finance.paymentsToAssign',
    ];
    expect(cards).toHaveLength(19);
    const shownCards = titles.filter((text) => cards.includes(text));
    expect(new Set(shownCards).size).toBe(shownCards.length);
    expect([...shownCards].sort()).toEqual([...cards].sort());
    // None of the operator money row: those figures are all time and today, not the period.
    for (const key of [
      'dashboard.totalRevenue',
      'dashboard.todayRevenue',
      'dashboard.billedOnAccount',
      'dashboard.billedOnAccountSessions',
    ]) {
      expect(titles).not.toContain(key);
    }
  });
});

describe('Dashboard views unchanged for existing users (discussion 80)', () => {
  const catalog = createPermissionCatalog();
  const SUMMARY_PATH = '/v1/fleets/metrics-summary';

  /** A saved operator layout that shows two fleet charts. */
  function fleetChartsLayout(): DashboardLayout {
    const layout = defaultDashboardLayout({});
    return {
      ...layout,
      charts: layout.charts.map((c) =>
        c.id === 'chart.fleetEnergy' || c.id === 'chart.fleetInvoices'
          ? { ...c, hidden: false }
          : c,
      ),
    };
  }

  /**
   * What the user sees and asks for, without the finance additions of discussion 80:
   * every dashboard text on screen, the Customize button and every path requested.
   */
  async function view(): Promise<{ texts: string[]; paths: string[]; customize: boolean }> {
    // A user without any right to the Dashboard asks for no layout.
    if (screen.queryByTestId('access-refused') == null) {
      await waitFor(() => {
        expect(requested).toContain(LAYOUT_PATH);
      });
    }
    await act(async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    });
    const texts = new Set<string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node != null; node = walker.nextNode()) {
      const text = node.textContent?.trim() ?? '';
      const inFinance = node.parentElement?.closest('[data-testid="dashboard-finance"]') != null;
      // The finance panels became layout panels: their texts stay finance additions.
      if (text.startsWith('dashboard.') && !text.startsWith('dashboard.finance.') && !inFinance)
        texts.add(text);
    }
    const paths = new Set(
      requested
        .map((p) => p.split('?')[0] ?? p)
        .filter((p) => !p.startsWith('/v1/finance') && !p.startsWith('/v1/invoices')),
    );
    return {
      texts: [...texts].sort(),
      paths: [...paths].sort(),
      customize: screen.queryByRole('button', { name: 'dashboard.customize' }) != null,
    };
  }

  const CASES: Array<{
    name: string;
    role: string;
    permissions: string[];
    allSites?: boolean;
    scope?: 'sites' | 'fleets';
    fleets?: boolean;
    layout?: () => DashboardLayout;
    /** No charging content and no finance items: no panel grid renders. */
    noCharts?: boolean;
  }> = [
    { name: 'admin defaults', role: 'admin', permissions: catalog.defaultsFor('admin') },
    { name: 'operator defaults', role: 'operator', permissions: catalog.defaultsFor('operator') },
    { name: 'viewer defaults', role: 'viewer', permissions: catalog.defaultsFor('viewer') },
    {
      name: 'operator defaults on some sites',
      role: 'operator',
      permissions: catalog.defaultsFor('operator'),
      allSites: false,
    },
    { name: 'dashboard:read only', role: 'operator', permissions: ['dashboard:read'] },
    {
      name: 'dashboard:read with invoices, payments and sessions',
      role: 'operator',
      permissions: ['dashboard:read', 'payments:read', 'invoices:read', 'sessions:read'],
    },
    {
      name: 'operator defaults with Fleets on and fleet charts shown',
      role: 'operator',
      permissions: catalog.defaultsFor('operator'),
      fleets: true,
      layout: fleetChartsLayout,
    },
    {
      name: 'no dashboard:read, fleets:read with Fleets on and fleet charts shown',
      role: 'operator',
      permissions: ['fleets:read', 'payments:read', 'sessions:read'],
      fleets: true,
      layout: fleetChartsLayout,
      noCharts: true,
    },
    {
      name: 'fleet manager defaults',
      role: 'fleet_manager',
      permissions: catalog.defaultsFor('fleet_manager'),
      allSites: false,
      scope: 'fleets',
      fleets: true,
      layout: () => defaultDashboardLayout({ fleetUser: true }),
    },
  ];

  // Recorded from the Dashboard of origin/main (before the finance cards) with the same
  // renders: every card, chart, Customize button and request a user had stays.
  const BEFORE: Record<string, { texts: string[]; paths: string[]; customize: boolean }> = {
    'admin defaults': {
      texts: [
        'dashboard.activeSessions',
        'dashboard.billedOnAccount',
        'dashboard.billedOnAccountSessions',
        'dashboard.co2Avoided',
        'dashboard.dayElectricityCost',
        'dashboard.dayProfit',
        'dashboard.dnd.instructions',
        'dashboard.electricityCost',
        'dashboard.energyDelivered',
        'dashboard.faults',
        'dashboard.historical',
        'dashboard.live',
        'dashboard.netRevenue',
        'dashboard.ocppConnections',
        'dashboard.online',
        'dashboard.pingLatency',
        'dashboard.pingSuccessRate',
        'dashboard.profit',
        'dashboard.revenuePerSession',
        'dashboard.taxCollected',
        'dashboard.title',
        'dashboard.todayNetRevenue',
        'dashboard.todayRevenue',
        'dashboard.todayTaxCollected',
        'dashboard.totalPorts',
        'dashboard.totalRevenue',
        'dashboard.totalSessions',
        'dashboard.totalStations',
        'dashboard.totalTransactions',
        'dashboard.trend',
        'dashboard.uptime',
      ],
      paths: [
        '/v1/certificates/not-renewed',
        '/v1/dashboard/carbon-stats',
        '/v1/dashboard/energy-history',
        '/v1/dashboard/financial-stats',
        '/v1/dashboard/ocpp-health',
        '/v1/dashboard/payment-breakdown',
        '/v1/dashboard/peak-usage',
        '/v1/dashboard/revenue-history',
        '/v1/dashboard/session-history',
        '/v1/dashboard/snapshots/day-over-day',
        '/v1/dashboard/station-status',
        '/v1/dashboard/stats',
        '/v1/dashboard/uptime',
        '/v1/dashboard/utilization',
        '/v1/portal/branding',
        '/v1/sessions',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
    'operator defaults': {
      texts: [
        'dashboard.activeSessions',
        'dashboard.billedOnAccount',
        'dashboard.billedOnAccountSessions',
        'dashboard.co2Avoided',
        'dashboard.dayElectricityCost',
        'dashboard.dayProfit',
        'dashboard.dnd.instructions',
        'dashboard.electricityCost',
        'dashboard.energyDelivered',
        'dashboard.faults',
        'dashboard.historical',
        'dashboard.live',
        'dashboard.netRevenue',
        'dashboard.ocppConnections',
        'dashboard.online',
        'dashboard.pingLatency',
        'dashboard.pingSuccessRate',
        'dashboard.profit',
        'dashboard.revenuePerSession',
        'dashboard.taxCollected',
        'dashboard.title',
        'dashboard.todayNetRevenue',
        'dashboard.todayRevenue',
        'dashboard.todayTaxCollected',
        'dashboard.totalPorts',
        'dashboard.totalRevenue',
        'dashboard.totalSessions',
        'dashboard.totalStations',
        'dashboard.totalTransactions',
        'dashboard.trend',
        'dashboard.uptime',
      ],
      paths: [
        '/v1/certificates/not-renewed',
        '/v1/dashboard/carbon-stats',
        '/v1/dashboard/energy-history',
        '/v1/dashboard/financial-stats',
        '/v1/dashboard/ocpp-health',
        '/v1/dashboard/payment-breakdown',
        '/v1/dashboard/peak-usage',
        '/v1/dashboard/revenue-history',
        '/v1/dashboard/session-history',
        '/v1/dashboard/snapshots/day-over-day',
        '/v1/dashboard/station-status',
        '/v1/dashboard/stats',
        '/v1/dashboard/uptime',
        '/v1/dashboard/utilization',
        '/v1/portal/branding',
        '/v1/sessions',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
    'viewer defaults': {
      texts: [
        'dashboard.activeSessions',
        'dashboard.billedOnAccount',
        'dashboard.billedOnAccountSessions',
        'dashboard.co2Avoided',
        'dashboard.dayElectricityCost',
        'dashboard.dayProfit',
        'dashboard.dnd.instructions',
        'dashboard.electricityCost',
        'dashboard.energyDelivered',
        'dashboard.faults',
        'dashboard.historical',
        'dashboard.live',
        'dashboard.netRevenue',
        'dashboard.ocppConnections',
        'dashboard.online',
        'dashboard.pingLatency',
        'dashboard.pingSuccessRate',
        'dashboard.profit',
        'dashboard.revenuePerSession',
        'dashboard.taxCollected',
        'dashboard.title',
        'dashboard.todayNetRevenue',
        'dashboard.todayRevenue',
        'dashboard.todayTaxCollected',
        'dashboard.totalPorts',
        'dashboard.totalRevenue',
        'dashboard.totalSessions',
        'dashboard.totalStations',
        'dashboard.totalTransactions',
        'dashboard.trend',
        'dashboard.uptime',
      ],
      paths: [
        '/v1/certificates/not-renewed',
        '/v1/dashboard/carbon-stats',
        '/v1/dashboard/energy-history',
        '/v1/dashboard/financial-stats',
        '/v1/dashboard/ocpp-health',
        '/v1/dashboard/payment-breakdown',
        '/v1/dashboard/peak-usage',
        '/v1/dashboard/revenue-history',
        '/v1/dashboard/session-history',
        '/v1/dashboard/snapshots/day-over-day',
        '/v1/dashboard/station-status',
        '/v1/dashboard/stats',
        '/v1/dashboard/uptime',
        '/v1/dashboard/utilization',
        '/v1/portal/branding',
        '/v1/sessions',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
    'operator defaults on some sites': {
      texts: [
        'dashboard.activeSessions',
        'dashboard.billedOnAccount',
        'dashboard.billedOnAccountSessions',
        'dashboard.co2Avoided',
        'dashboard.dayElectricityCost',
        'dashboard.dayProfit',
        'dashboard.dnd.instructions',
        'dashboard.electricityCost',
        'dashboard.energyDelivered',
        'dashboard.faults',
        'dashboard.historical',
        'dashboard.live',
        'dashboard.netRevenue',
        'dashboard.ocppConnections',
        'dashboard.online',
        'dashboard.profit',
        'dashboard.revenuePerSession',
        'dashboard.taxCollected',
        'dashboard.title',
        'dashboard.todayNetRevenue',
        'dashboard.todayRevenue',
        'dashboard.todayTaxCollected',
        'dashboard.totalPorts',
        'dashboard.totalRevenue',
        'dashboard.totalSessions',
        'dashboard.totalStations',
        'dashboard.totalTransactions',
        'dashboard.trend',
        'dashboard.uptime',
      ],
      paths: [
        '/v1/certificates/not-renewed',
        '/v1/dashboard/carbon-stats',
        '/v1/dashboard/energy-history',
        '/v1/dashboard/financial-stats',
        '/v1/dashboard/ocpp-health',
        '/v1/dashboard/payment-breakdown',
        '/v1/dashboard/peak-usage',
        '/v1/dashboard/revenue-history',
        '/v1/dashboard/session-history',
        '/v1/dashboard/snapshots/day-over-day',
        '/v1/dashboard/station-status',
        '/v1/dashboard/stats',
        '/v1/dashboard/uptime',
        '/v1/dashboard/utilization',
        '/v1/portal/branding',
        '/v1/sessions',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
    'dashboard:read only': {
      texts: [
        'dashboard.activeSessions',
        'dashboard.co2Avoided',
        'dashboard.dnd.instructions',
        'dashboard.energyDelivered',
        'dashboard.faults',
        'dashboard.historical',
        'dashboard.live',
        'dashboard.ocppConnections',
        'dashboard.online',
        'dashboard.pingLatency',
        'dashboard.pingSuccessRate',
        'dashboard.title',
        'dashboard.totalPorts',
        'dashboard.totalSessions',
        'dashboard.totalStations',
        'dashboard.trend',
        'dashboard.uptime',
      ],
      paths: [
        '/v1/dashboard/carbon-stats',
        '/v1/dashboard/energy-history',
        '/v1/dashboard/ocpp-health',
        '/v1/dashboard/peak-usage',
        '/v1/dashboard/session-history',
        '/v1/dashboard/snapshots/day-over-day',
        '/v1/dashboard/station-status',
        '/v1/dashboard/stats',
        '/v1/dashboard/uptime',
        '/v1/dashboard/utilization',
        '/v1/portal/branding',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
    'dashboard:read with invoices, payments and sessions': {
      texts: [
        'dashboard.activeSessions',
        'dashboard.billedOnAccount',
        'dashboard.billedOnAccountSessions',
        'dashboard.co2Avoided',
        'dashboard.dayElectricityCost',
        'dashboard.dayProfit',
        'dashboard.dnd.instructions',
        'dashboard.electricityCost',
        'dashboard.energyDelivered',
        'dashboard.faults',
        'dashboard.historical',
        'dashboard.live',
        'dashboard.netRevenue',
        'dashboard.ocppConnections',
        'dashboard.online',
        'dashboard.pingLatency',
        'dashboard.pingSuccessRate',
        'dashboard.profit',
        'dashboard.revenuePerSession',
        'dashboard.taxCollected',
        'dashboard.title',
        'dashboard.todayNetRevenue',
        'dashboard.todayRevenue',
        'dashboard.todayTaxCollected',
        'dashboard.totalPorts',
        'dashboard.totalRevenue',
        'dashboard.totalSessions',
        'dashboard.totalStations',
        'dashboard.totalTransactions',
        'dashboard.trend',
        'dashboard.uptime',
      ],
      paths: [
        '/v1/dashboard/carbon-stats',
        '/v1/dashboard/energy-history',
        '/v1/dashboard/financial-stats',
        '/v1/dashboard/ocpp-health',
        '/v1/dashboard/payment-breakdown',
        '/v1/dashboard/peak-usage',
        '/v1/dashboard/revenue-history',
        '/v1/dashboard/session-history',
        '/v1/dashboard/snapshots/day-over-day',
        '/v1/dashboard/station-status',
        '/v1/dashboard/stats',
        '/v1/dashboard/uptime',
        '/v1/dashboard/utilization',
        '/v1/portal/branding',
        '/v1/sessions',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
    'operator defaults with Fleets on and fleet charts shown': {
      // The fleet charts are the Fleet Manager's only (owner 2026-12-13): a saved layout
      // that shows them shows nothing and asks no fleet summary.
      texts: [
        'dashboard.activeSessions',
        'dashboard.billedOnAccount',
        'dashboard.billedOnAccountSessions',
        'dashboard.co2Avoided',
        'dashboard.dayElectricityCost',
        'dashboard.dayProfit',
        'dashboard.dnd.instructions',
        'dashboard.electricityCost',
        'dashboard.energyDelivered',
        'dashboard.faults',
        'dashboard.historical',
        'dashboard.live',
        'dashboard.netRevenue',
        'dashboard.ocppConnections',
        'dashboard.online',
        'dashboard.pingLatency',
        'dashboard.pingSuccessRate',
        'dashboard.profit',
        'dashboard.revenuePerSession',
        'dashboard.taxCollected',
        'dashboard.title',
        'dashboard.todayNetRevenue',
        'dashboard.todayRevenue',
        'dashboard.todayTaxCollected',
        'dashboard.totalPorts',
        'dashboard.totalRevenue',
        'dashboard.totalSessions',
        'dashboard.totalStations',
        'dashboard.totalTransactions',
        'dashboard.trend',
        'dashboard.uptime',
      ],
      paths: [
        '/v1/certificates/not-renewed',
        '/v1/dashboard/carbon-stats',
        '/v1/dashboard/energy-history',
        '/v1/dashboard/financial-stats',
        '/v1/dashboard/ocpp-health',
        '/v1/dashboard/payment-breakdown',
        '/v1/dashboard/peak-usage',
        '/v1/dashboard/revenue-history',
        '/v1/dashboard/session-history',
        '/v1/dashboard/snapshots/day-over-day',
        '/v1/dashboard/station-status',
        '/v1/dashboard/stats',
        '/v1/dashboard/uptime',
        '/v1/dashboard/utilization',
        '/v1/portal/branding',
        '/v1/sessions',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
    'no dashboard:read, fleets:read with Fleets on and fleet charts shown': {
      // The money row needs dashboard:read again and the fleet charts are the Fleet
      // Manager's only (owner 2026-12-13): no card, panel or Customize is left, so the
      // page says that the role has no access.
      texts: [],
      paths: ['/v1/portal/branding'],
      customize: false,
    },
    'fleet manager defaults': {
      // The fleet controls lost their visible Date Range label (one section header with
      // Finance, owner 2026-12-12); the fleet picker keeps its label for screen readers.
      texts: [
        'dashboard.dnd.instructions',
        'dashboard.fleet.chargingSessions',
        'dashboard.fleet.cost',
        'dashboard.fleet.creditUsed',
        'dashboard.fleet.energy',
        'dashboard.fleet.invoicesChart',
        'dashboard.fleet.picker',
        'dashboard.fleet.sessions',
        'dashboard.fleet.title',
        'dashboard.last14d',
        'dashboard.last21d',
        'dashboard.last30d',
        'dashboard.last60d',
        'dashboard.last7d',
        'dashboard.lastMonth',
        'dashboard.thisMonth',
        'dashboard.title',
        'dashboard.to',
      ],
      // The fleet picker loads its list on open since the UI consolidation (main's
      // shared EntityCombobox), not a finance change.
      paths: [
        '/v1/fleets',
        '/v1/fleets/dashboard-sessions',
        '/v1/fleets/metrics-summary',
        '/v1/portal/branding',
        '/v1/users/me/dashboard-layout',
      ],
      customize: true,
    },
  };

  it.each(CASES)('$name sees what it saw before', async (c) => {
    featureFlagsState.fleetEnabled = c.fleets === true;
    answers.set(SUMMARY_PATH, () => new Promise(() => {}));
    if (c.layout != null) {
      const layout = c.layout();
      answers.set(LAYOUT_PATH, () => Promise.resolve({ layout, customized: true }));
    }
    await renderDashboard(
      c.role,
      c.permissions,
      c.allSites ?? true,
      c.scope ?? 'sites',
      c.noCharts !== true,
    );
    const seen = await view();
    expect(seen).toEqual(BEFORE[c.name]);
  });
});

describe('every Dashboard card of a row has one height (owner 2026-12-12)', () => {
  // jsdom has no layout engine, so this asserts the shared classes that give a row
  // one height in the browser: a stat row's tiles are three-row subgrids (header,
  // value, hint), every chart card fills its stretched grid cell, and no Dashboard
  // grid turns stretch off.
  const VIEWPORTS = { desktop: 1280, phone: 390 } as const;
  const USERS = {
    admin: async () => {
      await renderDashboard('admin', [
        'dashboard:read',
        'payments:read',
        'invoices:read',
        'aiInsights:read',
      ]);
      // The money row; the finance items are the Finance Manager's only (owner 2026-12-13).
      await screen.findAllByText('dashboard.totalRevenue');
    },
    financeManager: async () => {
      useAuth.setState({ role: 'finance_manager', permissions: [...FINANCE_DEFAULTS] });
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <Dashboard />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByTestId('dashboard-finance');
      // The finance panels render once the saved layout loaded.
      await screen.findByTestId('dashboard-charts');
      // Its session revenue cards (owner 2026-12-13).
      await screen.findAllByText('dashboard.finance.sessionRevenue.revenue');
    },
    fleetUser: async () => {
      featureFlagsState.fleetEnabled = true;
      await renderDashboard('fleet_manager', ['fleets:read', 'payments:read'], false, 'fleets');
      await screen.findByTestId('dashboard-fleet-cards');
    },
  } as const;

  const cases = Object.keys(USERS).flatMap((user) =>
    Object.entries(VIEWPORTS).map(([viewport, width]) => ({
      user: user as keyof typeof USERS,
      viewport,
      width,
    })),
  );

  it.each(cases)('keeps rows level for $user at $viewport width', async ({ user, width }) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
    await USERS[user]();

    const rows = screen.getAllByTestId('stat-grid');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      for (const tile of Array.from(row.children)) {
        for (const cls of STAT_TILE_ROW_CLASS.split(' ')) expect(tile.classList).toContain(cls);
        // Header, value and hint: the three rows every tile of the row shares.
        expect(tile.children).toHaveLength(3);
      }
    }

    const chartCards = document.querySelectorAll('[data-widget^="chart.finance"] .rounded-lg');
    const filling = Array.from(chartCards).filter((c) =>
      CHART_CARD_CLASS.split(' ').every((cls) => c.classList.contains(cls)),
    );
    if (user === 'financeManager') expect(filling.length).toBeGreaterThanOrEqual(3);
    else expect(chartCards).toHaveLength(0);

    // A grid that aligns its items to the start, center or end lets cards shrink.
    for (const grid of Array.from(document.querySelectorAll('.grid'))) {
      expect(grid.className).not.toMatch(/(^|\s)(\w+:)?items-(start|center|end|baseline)\b/);
    }
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  });
});

describe('Dashboard Local Controller charts', () => {
  const LC_IDS = [
    'chart.localControllerStatus',
    'chart.localControllerHeldMessages',
    'chart.localControllerBudget',
  ];
  const LC_NAMES = [
    'dashboard.localControllers.statusTitle',
    'dashboard.localControllers.heldMessagesTitle',
    'dashboard.localControllers.budgetTitle',
  ];
  const LC_TEST_IDS = ['chart-lc-status', 'chart-lc-held', 'chart-lc-budget'];
  const LC_PATH = '/v1/local-controllers/dashboard';

  /** The layout the API answers: the switch decides whether the items are in it. */
  function layoutReply(switchOn: boolean, shown: boolean): void {
    const layout = resolveDashboardLayout(null, { localControllersEnabled: switchOn });
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: {
          ...layout,
          charts: layout.charts.map((c) => (LC_IDS.includes(c.id) ? { ...c, hidden: !shown } : c)),
        },
        customized: shown,
      }),
    );
  }

  const offered = (): string[] => {
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    return screen
      .getAllByRole('button', { name: 'dashboard.showWidget' })
      .map((b) => b.textContent);
  };

  it('renders, offers and fetches nothing while Local Controllers are off, whatever the layout lists', async () => {
    // A layout saved while the switch was on lists them shown.
    layoutReply(true, true);
    await renderDashboard('admin', ['dashboard:read', 'stations:read']);
    for (const id of LC_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    const offeredNames = offered();
    for (const name of LC_NAMES) expect(offeredNames).not.toContain(name);
    expect(requested.some((p) => p.startsWith(LC_PATH))).toBe(false);
  });

  it('hides them by default while on, offers them under Customize and fetches nothing yet', async () => {
    featureFlagsState.localControllerEnabled = true;
    layoutReply(true, false);
    await renderDashboard('admin', ['dashboard:read', 'stations:read']);
    for (const id of LC_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    expect(offered()).toEqual(expect.arrayContaining(LC_NAMES));
    expect(requested.some((p) => p.startsWith(LC_PATH))).toBe(false);
  });

  it('renders the shown charts and asks for the state now and the held messages period', async () => {
    featureFlagsState.localControllerEnabled = true;
    layoutReply(true, true);
    await renderDashboard('admin', ['dashboard:read', 'stations:read']);
    const charts = screen.getByTestId('dashboard-charts');
    for (const id of LC_TEST_IDS) expect(within(charts).getByTestId(id)).toBeTruthy();
    await waitFor(() => {
      expect(requested).toEqual(expect.arrayContaining([LC_PATH, `${LC_PATH}?days=7`]));
    });
  });

  it('shows and offers them only with stations:read', async () => {
    featureFlagsState.localControllerEnabled = true;
    layoutReply(true, true);
    await renderDashboard('viewer', ['dashboard:read']);
    for (const id of LC_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    expect(requested.some((p) => p.startsWith(LC_PATH))).toBe(false);
  });
});

describe('Dashboard SIM charts', () => {
  const SIM_IDS = [
    'chart.simStates',
    'chart.simDataLimit',
    'chart.simDataUsage',
    'chart.simAlerts',
  ];
  const SIM_NAMES = [
    'dashboard.sims.statesTitle',
    'dashboard.sims.dataLimitTitle',
    'dashboard.sims.dataUsageTitle',
    'dashboard.sims.alertsTitle',
  ];
  const SIM_TEST_IDS = [
    'chart-sim-states',
    'chart-sim-limit',
    'chart-sim-usage',
    'chart-sim-alerts',
  ];
  const SIM_PATH = '/v1/sims/dashboard';

  /** The layout the API answers: the provider switches decide whether the items are in it. */
  function layoutReply(switchOn: boolean, shown: boolean): void {
    const layout = resolveDashboardLayout(null, { simProvidersEnabled: switchOn });
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: {
          ...layout,
          charts: layout.charts.map((c) => (SIM_IDS.includes(c.id) ? { ...c, hidden: !shown } : c)),
        },
        customized: shown,
      }),
    );
  }

  const offered = (): string[] => {
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    return screen
      .getAllByRole('button', { name: 'dashboard.showWidget' })
      .map((b) => b.textContent);
  };

  it('renders, offers and fetches nothing while no SIM provider is on, whatever the layout lists', async () => {
    layoutReply(true, true);
    await renderDashboard('admin', ['dashboard:read', 'sims:read']);
    for (const id of SIM_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    const offeredNames = offered();
    for (const name of SIM_NAMES) expect(offeredNames).not.toContain(name);
    expect(requested.some((p) => p.startsWith(SIM_PATH))).toBe(false);
  });

  it('hides them by default while on, offers them under Customize and fetches nothing yet', async () => {
    featureFlagsState.simProviderEnabled = true;
    layoutReply(true, false);
    await renderDashboard('admin', ['dashboard:read', 'sims:read']);
    for (const id of SIM_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    expect(offered()).toEqual(expect.arrayContaining(SIM_NAMES));
    expect(requested.some((p) => p.startsWith(SIM_PATH))).toBe(false);
  });

  it('renders the shown charts and asks each request for only the parts its charts show', async () => {
    featureFlagsState.simProviderEnabled = true;
    layoutReply(true, true);
    await renderDashboard('admin', ['dashboard:read', 'sims:read']);
    const charts = screen.getByTestId('dashboard-charts');
    for (const id of SIM_TEST_IDS) expect(within(charts).getByTestId(id)).toBeTruthy();
    await waitFor(() => {
      expect(requested).toEqual(
        expect.arrayContaining([
          `${SIM_PATH}?parts=states,limit`,
          `${SIM_PATH}?parts=usage&days=7`,
          `${SIM_PATH}?parts=alerts&days=7`,
        ]),
      );
    });
  });

  it('shows and offers them only with sims:read', async () => {
    featureFlagsState.simProviderEnabled = true;
    layoutReply(true, true);
    await renderDashboard('admin', ['dashboard:read', 'stations:read']);
    for (const id of SIM_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    const offeredNames = offered();
    for (const name of SIM_NAMES) expect(offeredNames).not.toContain(name);
    expect(requested.some((p) => p.startsWith(SIM_PATH))).toBe(false);
  });
});

describe('Dashboard worker charts', () => {
  const WORKER_IDS = [
    'chart.workerJobsByQueue',
    'chart.workerJobThroughput',
    'chart.workerJobDuration',
    'chart.cronJobs',
  ];
  const WORKER_NAMES = [
    'dashboard.worker.jobsByQueueTitle',
    'dashboard.worker.throughputTitle',
    'dashboard.worker.durationTitle',
    'dashboard.worker.cronJobsTitle',
  ];
  const WORKER_TEST_IDS = [
    'chart-worker-queues',
    'chart-worker-throughput',
    'chart-worker-duration',
    'chart-cron-jobs',
  ];
  const WORKER_PATH = '/v1/worker-logs/dashboard';

  /** The layout the API answers, the worker items shown or hidden. */
  function layoutReply(shown: boolean): void {
    const layout = resolveDashboardLayout(null);
    answers.set(LAYOUT_PATH, () =>
      Promise.resolve({
        layout: {
          ...layout,
          charts: layout.charts.map((c) =>
            WORKER_IDS.includes(c.id) ? { ...c, hidden: !shown } : c,
          ),
        },
        customized: shown,
      }),
    );
  }

  const offered = (): string[] => {
    fireEvent.click(screen.getByRole('button', { name: 'dashboard.customize' }));
    return screen
      .getAllByRole('button', { name: 'dashboard.showWidget' })
      .map((b) => b.textContent);
  };

  it('hides them by default, offers them under Customize and fetches nothing yet', async () => {
    layoutReply(false);
    await renderDashboard('admin', ['dashboard:read', 'logs:read']);
    for (const id of WORKER_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    expect(offered()).toEqual(expect.arrayContaining(WORKER_NAMES));
    expect(requested.some((p) => p.startsWith(WORKER_PATH))).toBe(false);
  });

  it('renders the shown charts and asks each request for only the parts its charts show', async () => {
    layoutReply(true);
    await renderDashboard('admin', ['dashboard:read', 'logs:read']);
    const charts = screen.getByTestId('dashboard-charts');
    for (const id of WORKER_TEST_IDS) expect(within(charts).getByTestId(id)).toBeTruthy();
    await waitFor(() => {
      expect(requested).toEqual(
        expect.arrayContaining([`${WORKER_PATH}?parts=queues`, `${WORKER_PATH}?parts=hours`]),
      );
    });
    // The queue and duration charts share one request; the cron card reads its own pages
    // (CronJobsCard.test.tsx), so the Dashboard sends no crons request.
    expect(requested.filter((p) => p === `${WORKER_PATH}?parts=queues`)).toHaveLength(1);
    expect(requested.some((p) => p.includes('parts=crons'))).toBe(false);
  });

  it('shows and offers them only with logs:read', async () => {
    layoutReply(true);
    await renderDashboard('admin', ['dashboard:read', 'stations:read']);
    for (const id of WORKER_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    const offeredNames = offered();
    for (const name of WORKER_NAMES) expect(offeredNames).not.toContain(name);
    expect(requested.some((p) => p.startsWith(WORKER_PATH))).toBe(false);
  });

  it('shows and offers them only to a user with access to every site', async () => {
    layoutReply(true);
    await renderDashboard('operator', ['dashboard:read', 'logs:read'], false);
    for (const id of WORKER_TEST_IDS) expect(screen.queryByTestId(id)).toBeNull();
    const offeredNames = offered();
    for (const name of WORKER_NAMES) expect(offeredNames).not.toContain(name);
    expect(requested.some((p) => p.startsWith(WORKER_PATH))).toBe(false);
  });
});
