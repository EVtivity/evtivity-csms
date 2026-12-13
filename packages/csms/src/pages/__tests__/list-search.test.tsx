// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, useLocation } from 'react-router';

const { apiMock } = vi.hoisted(() => {
  // The theme store reads matchMedia when the app modules load; jsdom has none.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
  }));
  return { apiMock: { get: vi.fn() } };
});

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: apiMock };
});
vi.mock('@/lib/timezone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/timezone')>();
  return { ...actual, useUserTimezone: () => 'UTC' };
});

import { Sites } from '@/pages/Sites';
import { Stations } from '@/pages/Stations';
import { Sessions } from '@/pages/Sessions';

let lastSearch = '';
function LocationProbe(): null {
  lastSearch = useLocation().search;
  return null;
}

/** One row of each list, named so a test can see which reply is on screen. */
function row(page: string, name: string): Record<string, unknown> {
  if (page === 'sites') {
    return {
      id: `sit_${name}`,
      name,
      city: 'Austin',
      state: 'TX',
      country: 'US',
      stationCount: 0,
      createdAt: '2026-10-14T10:00:00.000Z',
    };
  }
  if (page === 'stations') {
    return {
      id: `sta_${name}`,
      stationId: name,
      siteId: null,
      siteName: null,
      model: 'M',
      createdAt: '2026-10-14T10:00:00.000Z',
    };
  }
  return {
    id: `ses_${name}`,
    stationId: 'sta_1',
    stationName: name,
    siteName: null,
    driverId: null,
    driverName: null,
    transactionId: 'tx-1',
    status: 'completed',
    startedAt: '2026-10-14T10:00:00.000Z',
    endedAt: '2026-10-14T11:00:00.000Z',
    idleStartedAt: null,
    energyDeliveredWh: 1000,
    currentCostCents: 0,
    finalCostCents: 0,
    currency: 'USD',
    freeVend: false,
    co2AvoidedKg: null,
  };
}

const PAGES = [
  { page: 'sites', Page: Sites, placeholder: 'sites.searchPlaceholder' },
  { page: 'stations', Page: Stations, placeholder: 'stations.searchPlaceholder' },
  { page: 'sessions', Page: Sessions, placeholder: 'sessions.searchPlaceholder' },
] as const;

function renderPage(Page: () => React.JSX.Element, url: string): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The app's BrowserRouter: the page reads the URL as the browser holds it.
  window.history.replaceState(null, '', url);
  render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Page />
        <LocationProbe />
      </BrowserRouter>
    </QueryClientProvider>,
  );
}

function listUrls(page: string): string[] {
  return apiMock.get.mock.calls
    .map((c) => String(c[0]))
    .filter((u) => u.startsWith(`/v1/${page}?`));
}

beforeEach(() => {
  apiMock.get.mockReset();
  lastSearch = '';
});

afterEach(() => {
  cleanup();
});

describe.each(PAGES)('the $page list search', ({ page, Page, placeholder }) => {
  beforeEach(() => {
    apiMock.get.mockImplementation((url: string) => {
      if (url.startsWith(`/v1/${page}?`)) {
        const term = new URLSearchParams(url.split('?')[1]).get('search');
        return Promise.resolve(
          term === 'Hub'
            ? { data: [row(page, 'HubRow')], total: 1 }
            : { data: [row(page, 'FirstRow'), row(page, 'OtherRow')], total: 2 },
        );
      }
      return Promise.resolve({ data: [], total: 0, locations: [] });
    });
  });

  it('searches as the user types in the desktop field, keeps the term in the URL and shows the matching rows', async () => {
    renderPage(Page, `/${page}`);
    expect(await screen.findAllByText('FirstRow')).not.toHaveLength(0);
    // ListFilterBar draws the field in the phone row and the desktop row.
    const fields = screen.getAllByPlaceholderText(placeholder);
    fireEvent.change(fields[fields.length - 1] as HTMLElement, { target: { value: 'Hub' } });

    await waitFor(() => {
      expect(
        listUrls(page).some((u) => new URLSearchParams(u.split('?')[1]).get('search') === 'Hub'),
      ).toBe(true);
    });
    expect(await screen.findAllByText('HubRow')).not.toHaveLength(0);
    expect(screen.queryAllByText('FirstRow')).toHaveLength(0);
    expect(new URLSearchParams(lastSearch).get('search')).toBe('Hub');
    for (const field of screen.getAllByPlaceholderText(placeholder)) {
      expect(field).toHaveProperty('value', 'Hub');
    }
  });

  it('opens a reload of the searched URL with the term and its rows', async () => {
    renderPage(Page, `/${page}?search=Hub`);
    expect(await screen.findAllByText('HubRow')).not.toHaveLength(0);
    expect(
      listUrls(page).every((u) => new URLSearchParams(u.split('?')[1]).get('search') === 'Hub'),
    ).toBe(true);
    for (const field of screen.getAllByPlaceholderText(placeholder)) {
      expect(field).toHaveProperty('value', 'Hub');
    }
  });

  it('lists every row again after the clear button', async () => {
    renderPage(Page, `/${page}?search=Hub`);
    expect(await screen.findAllByText('HubRow')).not.toHaveLength(0);
    const clear = screen.getAllByRole('button', { name: 'common.clearSearch' });
    fireEvent.click(clear[clear.length - 1] as HTMLElement);
    expect(await screen.findAllByText('FirstRow')).not.toHaveLength(0);
    expect(new URLSearchParams(lastSearch).has('search')).toBe(false);
  });
});
