// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes, useLocation } from 'react-router';

const { apiMock, downloadMock } = vi.hoisted(() => {
  // The theme store reads matchMedia when the app modules load; jsdom has none.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return { apiMock: { get: vi.fn() }, downloadMock: vi.fn(() => Promise.resolve(new Headers())) };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      typeof opts?.['value'] === 'string' ? `${key}:${opts['value']}` : key,
    i18n: { language: 'en' },
  }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/timezone')>();
  return { ...actual, useUserTimezone: () => 'UTC' };
});
vi.mock('@/hooks/use-column-visibility', () => ({
  useColumnVisibility: () => ({ visibility: {}, setVisibility: () => undefined }),
}));
vi.mock('@/components/ElectricityCostNotices', () => ({
  RecalculateElectricityCostAction: () => null,
}));

vi.mock('@/lib/csv-download', () => ({ downloadApiFile: downloadMock }));

import { Sessions } from '@/pages/Sessions';
import { SESSIONS_COLUMNS } from '@/components/SessionsTable';
import { STATIONS_COLUMNS } from '@/components/StationsTable';
import { formatCents } from '@/lib/formatting';
import { useAuth } from '@/lib/auth';
import { FINANCE_DEFAULTS } from '@evtivity/lib/permissions';
import { permissionCatalog } from '@evtivity/lib/permissions';

// Every list permission, so the site and station filters render.
useAuth.setState({ permissions: permissionCatalog.all(), hasAllSiteAccess: true });

const SESSION = {
  id: 'ses_1',
  stationId: 'sta_000000000001',
  stationName: 'CS-1',
  siteName: null,
  driverId: null,
  driverName: null,
  transactionId: 'tx-1',
  status: 'faulted',
  startedAt: '2026-10-14T10:00:00.000Z',
  endedAt: '2026-10-14T11:00:00.000Z',
  idleStartedAt: null,
  energyDeliveredWh: 1000,
  currentCostCents: 300,
  finalCostCents: null,
  currency: 'USD',
  freeVend: false,
  co2AvoidedKg: null,
};

let lastSearch = '';
function LocationProbe(): null {
  lastSearch = useLocation().search;
  return null;
}

function renderPage(url: string): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The app's BrowserRouter: the page reads the URL as the browser holds it.
  window.history.replaceState(null, '', url);
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Routes>
          <Route
            path="/sessions"
            element={
              <>
                <Sessions />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

function listUrls(): string[] {
  return apiMock.get.mock.calls
    .map((c) => String(c[0]))
    .filter((u) => u.startsWith('/v1/sessions?'));
}

beforeEach(() => {
  apiMock.get.mockReset();
  lastSearch = '';
});

afterEach(() => {
  cleanup();
});

describe('Sessions list', () => {
  it('shows the translated status and a faulted session at 0, not its running cost', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url.startsWith('/v1/sessions?')
        ? Promise.resolve({ data: [SESSION], total: 1 })
        : Promise.resolve({ data: [], total: 0 }),
    );
    renderPage('/sessions');
    const row = await screen.findByTestId('session-row-ses_1');
    expect(within(row).getByText('status.faulted')).toBeDefined();
    expect(within(row).getByText(formatCents(0, 'USD'))).toBeDefined();
    expect(within(row).queryByText(formatCents(300, 'USD'))).toBeNull();
  });

  it('counts the days of the uncollected list in the company time zone, as the card that opens it', async () => {
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(
        url === '/v1/portal/branding' ? { timezone: 'Asia/Tokyo' } : { data: [], total: 0 },
      ),
    );
    const asked = (zone: string): boolean =>
      apiMock.get.mock.calls.some(
        ([url]) =>
          String(url).startsWith('/v1/sessions?') &&
          new URLSearchParams(String(url).split('?')[1]).get('timeZone') === zone,
      );
    renderPage('/sessions?status=uncollected&from=2026-06-01&to=2026-06-02');
    await waitFor(() => {
      expect(asked('Asia/Tokyo')).toBe(true);
    });
    cleanup();
    apiMock.get.mockClear();
    renderPage('/sessions?status=completed&from=2026-06-01&to=2026-06-02');
    await waitFor(() => {
      expect(asked('UTC')).toBe(true);
    });
    expect(asked('Asia/Tokyo')).toBe(false);
  });

  it('names the currencies the uncollected list leaves out', async () => {
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/sessions?')
          ? { data: [SESSION], total: 1, otherCurrencies: [{ currency: 'EUR', sessionCount: 2 }] }
          : { data: [], total: 0 },
      ),
    );
    renderPage('/sessions?status=uncollected');
    expect((await screen.findByTestId('sessions-other-currencies')).textContent).toBe(
      'sessions.uncollectedOtherCurrencies',
    );
  });

  it('has no filter about payments without payments:read, also from a link', async () => {
    const all = permissionCatalog.all();
    useAuth.setState({ permissions: all.filter((p) => !p.startsWith('payments:')) });
    try {
      renderPage('/sessions?status=uncollected');
      const status = await screen.findByRole('combobox', { name: 'common.status' });
      expect((status as HTMLSelectElement).value).toBe('');
      const values = [...status.querySelectorAll('option')].map((o) => o.value);
      expect(values).toContain('check_billing');
      expect(values).not.toContain('manual_billing');
      expect(values).not.toContain('uncollected');
      const lists = apiMock.get.mock.calls
        .map(([url]) => String(url))
        .filter((url) => url.startsWith('/v1/sessions?'));
      expect(lists.length).toBeGreaterThan(0);
      expect(lists.some((url) => url.includes('status='))).toBe(false);
    } finally {
      useAuth.setState({ permissions: all });
    }
  });

  it('tells of sessions without an electricity cost only while the list has some', async () => {
    let left = 1;
    apiMock.get.mockImplementation((url: string) =>
      Promise.resolve(
        url.startsWith('/v1/sessions?') && left > 0
          ? { data: [SESSION], total: left }
          : { data: [], total: 0 },
      ),
    );
    renderPage('/sessions?costMissing=true');
    expect(await screen.findByTestId('sessions-cost-missing-notice')).toBeDefined();
    cleanup();
    left = 0;
    renderPage('/sessions?costMissing=true');
    await screen.findByTestId('empty-state');
    expect(screen.queryByTestId('sessions-cost-missing-notice')).toBeNull();
  });

  it('sorts the list on the server when a header is clicked', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url.startsWith('/v1/sessions?')
        ? Promise.resolve({ data: [SESSION], total: 1 })
        : Promise.resolve({ data: [], total: 0 }),
    );
    renderPage('/sessions');
    await screen.findByTestId('session-row-ses_1');
    fireEvent.click(screen.getByTestId('sort-energy'));
    await waitFor(() => {
      expect(listUrls().some((u) => u.includes('sort=energy') && u.includes('order=asc'))).toBe(
        true,
      );
    });
    expect(screen.getByTestId('sort-vehicle')).toBeTruthy();
    expect(screen.queryByTestId('sort-guestSession')).toBeNull();
  });

  it('shows the load error with a Retry that loads the list again', async () => {
    apiMock.get.mockImplementation((url: string) =>
      url.startsWith('/v1/sessions?')
        ? Promise.reject(new Error('down'))
        : Promise.resolve({ data: [], total: 0 }),
    );
    renderPage('/sessions');
    fireEvent.click(await screen.findByRole('button', { name: 'common.retry' }));
    expect(screen.getByText('common.loadError')).toBeDefined();
    await waitFor(() => {
      expect(listUrls().length).toBe(2);
    });
  });

  it('loads the list without a filter value the API would refuse', async () => {
    renderPage('/sessions?status=broken&siteId=nonsense');
    await waitFor(() => {
      expect(listUrls()).toContain('/v1/sessions?page=1&limit=10');
    });
    expect(listUrls().filter((url) => /broken|nonsense/.test(url))).toEqual([]);
  });

  it('reads the filters from the URL and writes a changed one back', async () => {
    apiMock.get.mockImplementation((url: string) => {
      if (url.startsWith('/v1/sites?'))
        return Promise.resolve({ data: [{ id: 'sit_000000000001', name: 'North' }], total: 1 });
      return Promise.resolve({ data: [], total: 0 });
    });
    renderPage('/sessions?siteId=sit_000000000001&status=completed');
    await waitFor(() => {
      expect(listUrls()).toContain(
        '/v1/sessions?page=1&limit=10&siteId=sit_000000000001&status=completed',
      );
    });
    fireEvent.change(screen.getAllByLabelText('common.status')[0] as HTMLElement, {
      target: { value: 'faulted' },
    });
    await waitFor(() => {
      expect(lastSearch).toContain('status=faulted');
    });
    expect(lastSearch).toContain('siteId=sit_000000000001');
    await waitFor(() => {
      expect(listUrls()).toContain(
        '/v1/sessions?page=1&limit=10&siteId=sit_000000000001&status=faulted',
      );
    });
  });

  it('keeps the search in the URL when a filter changes right after the debounced search', async () => {
    apiMock.get.mockImplementation((url: string) => {
      if (url.startsWith('/v1/sites?'))
        return Promise.resolve({ data: [{ id: 'sit_000000000001', name: 'North' }], total: 1 });
      return Promise.resolve({ data: [], total: 0 });
    });
    renderPage('/sessions');
    await waitFor(() => {
      expect(listUrls()).toContain('/v1/sessions?page=1&limit=10');
    });
    vi.useFakeTimers();
    try {
      fireEvent.change(
        screen.getAllByPlaceholderText('sessions.searchPlaceholder')[0] as HTMLElement,
        { target: { value: 'RFID' } },
      );
      // The debounced search and a filter change land before the page renders the new URL.
      act(() => {
        vi.advanceTimersByTime(300);
        fireEvent.change(screen.getAllByLabelText('common.status')[0] as HTMLElement, {
          target: { value: 'faulted' },
        });
      });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => {
      expect(lastSearch).toContain('status=faulted');
    });
    expect(lastSearch).toContain('search=RFID');
  });

  it('shows a selected site past the first page of results by its name, read by id', async () => {
    apiMock.get.mockImplementation((url: string) => {
      if (url.startsWith('/v1/sites?'))
        return Promise.resolve({ data: [{ id: 'sit_000000000001', name: 'North' }], total: 150 });
      if (url === '/v1/sites/sit_000000000150')
        return Promise.resolve({ id: 'sit_000000000150', name: 'Far' });
      return Promise.resolve({ data: [], total: 0 });
    });
    renderPage('/sessions?siteId=sit_000000000150');
    await waitFor(() => {
      const field = screen.getAllByLabelText('sites.title')[0] as HTMLInputElement;
      expect(field.value).toBe('Far');
    });
  });

  it('searches the sites of the site filter and filters the list by the pick', async () => {
    apiMock.get.mockImplementation((url: string) => {
      if (url.startsWith('/v1/sites?'))
        return Promise.resolve({ data: [{ id: 'sit_000000000001', name: 'North' }], total: 1 });
      if (url === '/v1/sites/sit_000000000001')
        return Promise.resolve({ id: 'sit_000000000001', name: 'North' });
      return Promise.resolve({ data: [], total: 0 });
    });
    renderPage('/sessions');
    const field = screen.getAllByLabelText('sites.title')[0] as HTMLInputElement;
    fireEvent.change(field, { target: { value: 'Nor' } });
    await waitFor(() => {
      expect(apiMock.get).toHaveBeenCalledWith('/v1/sites?page=1&limit=10&search=Nor');
    });
    fireEvent.click((await screen.findAllByRole('option', { name: 'North' }))[0] as HTMLElement);
    await waitFor(() => {
      expect(listUrls()).toContain('/v1/sessions?page=1&limit=10&siteId=sit_000000000001');
    });
  });
});

describe('Sessions list filters and export', () => {
  it('lists and exports the sessions of a driver and a start day of the URL', async () => {
    renderPage('/sessions?driverId=drv_000000000001&from=2026-03-05&to=2026-03-05&search=cs%20955');
    const wanted = {
      driverId: 'drv_000000000001',
      fromDay: '2026-03-05',
      toDay: '2026-03-05',
      timeZone: 'UTC',
      search: 'cs 955',
    };
    await waitFor(() => {
      const url = apiMock.get.mock.calls
        .map(([called]) => String(called))
        .find((called) => called.startsWith('/v1/sessions?'));
      expect(Object.fromEntries(new URLSearchParams(url?.split('?')[1]))).toMatchObject(wanted);
    });
    fireEvent.click(screen.getByRole('button', { name: 'sites.exportCsv' }));
    const [url, name] = downloadMock.mock.calls[0] as unknown as [string, string];
    expect(name).toBe('sessions.csv');
    expect(url).toContain('/v1/sessions/export?');
    expect(Object.fromEntries(new URLSearchParams(url.split('?')[1]))).toEqual(wanted);
  });

  it('shows the state of a session and a station first', () => {
    const first = (columns: { key: string; defaultVisible: boolean }[]) =>
      columns.filter((c) => c.defaultVisible).map((c) => c.key);
    expect(first(SESSIONS_COLUMNS)).toEqual([
      'sessionId',
      'status',
      'stationName',
      'driverName',
      'energy',
      'cost',
      'started',
      'duration',
    ]);
    expect(first(STATIONS_COLUMNS).slice(0, 3)).toEqual(['stationId', 'evseStatus', 'online']);
  });
});

describe('Sessions list links by role', () => {
  const row = { ...SESSION, driverId: 'drv_000000000001', driverName: 'Ada Driver' };
  afterEach(() => {
    useAuth.setState({ permissions: [], hasAllSiteAccess: false });
  });

  function answerOneRow(): void {
    apiMock.get.mockImplementation((url: string) =>
      url.startsWith('/v1/sessions?')
        ? Promise.resolve({ data: [row], total: 1 })
        : Promise.resolve({ data: [], total: 0 }),
    );
  }

  it('shows the station as plain text without stations:read and keeps the driver link', async () => {
    useAuth.setState({ permissions: ['sessions:read', 'drivers:read'], hasAllSiteAccess: true });
    answerOneRow();
    renderPage('/sessions');
    const tr = await screen.findByTestId('session-row-ses_1');
    expect(within(tr).getByText('CS-1').closest('a')).toBeNull();
    expect(
      within(tr)
        .queryAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/drivers/drv_000000000001']);
  });

  it('shows the station as plain text for a Finance Manager, who only searches stations (D28)', async () => {
    useAuth.setState({ permissions: [...FINANCE_DEFAULTS], hasAllSiteAccess: true });
    answerOneRow();
    renderPage('/sessions');
    const tr = await screen.findByTestId('session-row-ses_1');
    expect(within(tr).getByText('CS-1').closest('a')).toBeNull();
  });

  it('links the station for a viewer with stations:read', async () => {
    useAuth.setState({
      permissions: [...FINANCE_DEFAULTS, 'stations:read'],
      hasAllSiteAccess: true,
    });
    answerOneRow();
    renderPage('/sessions');
    const tr = await screen.findByTestId('session-row-ses_1');
    expect(within(tr).getByText('CS-1').closest('a')?.getAttribute('href')).toBe(
      '/stations/sta_000000000001',
    );
  });
});
