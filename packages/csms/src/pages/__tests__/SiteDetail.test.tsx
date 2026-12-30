// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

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

const SITE = {
  id: 's1',
  name: 'Depot',
  address: null,
  city: null,
  state: null,
  postalCode: null,
  country: null,
  latitude: null,
  longitude: null,
  timezone: 'UTC',
  contactName: null,
  contactEmail: null,
  contactPhone: null,
  contactIsPublic: false,
  hoursOfOperation: null,
  reservationsEnabled: false,
  freeVendEnabled: false,
  freeVendTemplateId21: null,
  freeVendTemplateId16: null,
  carbonRegionCode: null,
  stationMessageLanguage: null,
  aiInsightsEnabled: true,
  aiMonthlyTokenBudget: null,
  hasStations: false,
  stationCount: 0,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
};

const requested = vi.hoisted(() => [] as string[]);

// The site itself answers; every other query stays pending.
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: {
      get: (path: string) => {
        requested.push(path);
        return path === '/v1/sites/s1'
          ? Promise.resolve(SITE)
          : path === '/v1/portal/features'
            ? Promise.resolve({ aiInsightsEnabled: true, reservationEnabled: true })
            : new Promise(() => {});
      },
    },
  };
});
vi.mock('@/components/ai/usage/SiteAiCard', () => ({
  SiteAiCard: () => <div data-testid="site-ai-card" />,
}));
vi.mock('@/components/ai/insights/RecordInsightsTab', () => ({
  RecordInsightsTab: ({ filter }: { filter: { siteId?: string } }) => (
    <div data-testid="site-insights" data-site={filter.siteId} />
  ),
}));
// The Details tab form is covered elsewhere; its source is checked below.
vi.mock('@/components/site/SiteDetailsTab', async () => {
  const { TabsContent } = await import('@/components/ui/tabs');
  return {
    SiteDetailsTab: () => (
      <TabsContent value="details">
        <div data-testid="site-details" />
      </TabsContent>
    ),
  };
});

// The tabs measure themselves; jsdom has no ResizeObserver.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
);

import { SiteDetail } from '../SiteDetail';
import { useAuth } from '@/lib/auth';
import detailsTabSource from '@/components/site/SiteDetailsTab?raw';

function renderSite(permissions: string[], hasAllSiteAccess: boolean, search = ''): void {
  useAuth.setState({ role: 'operator', permissions, hasAllSiteAccess });
  // URL writers read window.location (frontend rule), so it matches the router's URL.
  window.history.replaceState(null, '', `/sites/s1${search}`);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/sites/s1${search}`]}>
        <Routes>
          <Route path="/sites/:id" element={<SiteDetail />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('Site detail AI tab (plan v0.1.45, section 6)', () => {
  it('TC-UI-LY-03 shows the AI tab with aiUsage:read, and ?tab=ai opens the card', async () => {
    renderSite(['sites:read', 'aiUsage:read'], false, '?tab=ai');
    const tab = await screen.findByRole('tab', { name: 'sites.tabs.ai' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('site-ai-card')).toBeTruthy();
  });

  it('shows the site insights in their own AI Insights tab to a user who can read insights', async () => {
    renderSite(['sites:read', 'aiInsights:read'], false, '?tab=ai-insights');
    const tab = await screen.findByRole('tab', { name: 'aiInsights.list.title' });
    // AI Usage is a separate tab this user does not get.
    expect(screen.queryByRole('tab', { name: 'sites.tabs.ai' })).toBeNull();
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('site-insights').getAttribute('data-site')).toBe('s1');
    // Without the usage or site write permissions, no AI settings card.
    expect(screen.queryByTestId('site-ai-card')).toBeNull();
  });

  it('TC-UI-LY-03 shows the AI tab to an all-site user with sites:write and settings.ai:write', async () => {
    renderSite(['sites:read', 'sites:write', 'settings.ai:write'], true);
    const tab = await screen.findByRole('tab', { name: 'sites.tabs.ai' });
    expect(screen.queryByTestId('site-ai-card')).toBeNull();
    fireEvent.click(tab);
    expect(screen.getByTestId('site-ai-card')).toBeTruthy();
  });

  it('TC-UI-LY-03 hides the AI tab otherwise, and ?tab=ai then shows nothing', async () => {
    for (const [perms, allSites] of [
      [['sites:read', 'sites:write'], false],
      [['sites:read'], true],
    ] as const) {
      renderSite([...perms], allSites, '?tab=ai');
      await screen.findByRole('tab', { name: 'common.details' });
      expect(screen.queryByRole('tab', { name: 'sites.tabs.ai' })).toBeNull();
      expect(screen.queryByTestId('site-ai-card')).toBeNull();
      // The link falls back to Details instead of an empty page.
      expect(
        screen.getByRole('tab', { name: 'common.details' }).getAttribute('aria-selected'),
      ).toBe('true');
      expect(screen.getByTestId('site-details')).toBeTruthy();
      cleanup();
    }
  });

  it('shows no AI tab to an all-site writer without settings.ai:write or aiUsage:read', async () => {
    renderSite(['sites:read', 'sites:write'], true);
    await screen.findByRole('tab', { name: 'common.details' });
    expect(screen.queryByRole('tab', { name: 'sites.tabs.ai' })).toBeNull();
    cleanup();
    renderSite(['sites:read', 'sites:write', 'settings.ai:write'], true);
    expect(await screen.findByRole('tab', { name: 'sites.tabs.ai' })).toBeTruthy();
  });

  it('TC-UI-LY-04 the Details tab no longer renders the AI card', async () => {
    renderSite(['sites:read', 'aiUsage:read'], true);
    await screen.findByTestId('site-details');
    expect(screen.queryByTestId('site-ai-card')).toBeNull();
    expect(detailsTabSource).toContain('export function SiteDetailsTab');
    expect(detailsTabSource).not.toContain('SiteAiCard');
  });
});

describe('Site detail Autocharge, Data Plan and Carbon Region tabs', () => {
  it('places the three tabs right after Free Vend, in this order', async () => {
    renderSite(['sites:read'], false);
    await screen.findByRole('tab', { name: 'common.details' });
    const names = screen.getAllByRole('tab').map((tab) => tab.textContent);
    const freeVend = names.indexOf('sites.freeVend');
    expect(names.slice(freeVend, freeVend + 4)).toEqual([
      'sites.freeVend',
      'sites.autocharge',
      'dataPlan.title',
      'sites.carbonRegion',
    ]);
  });

  it.each([
    ['?tab=autocharge', 'sites.autocharge'],
    ['?tab=data-plan', 'dataPlan.title'],
    ['?tab=carbon-region', 'sites.carbonRegion'],
  ])('%s opens its tab', async (search, name) => {
    renderSite(['sites:read'], false, search);
    const tab = await screen.findByRole('tab', { name });
    expect(tab.getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the three settings out of the Details tab source', () => {
    expect(detailsTabSource).not.toContain('autochargeEnabled');
    expect(detailsTabSource).not.toContain('SiteDataPlanCard');
    expect(detailsTabSource).not.toContain('carbon-region');
  });
});

describe('Site detail stations tab sort', () => {
  it('requests the site stations sorted by the clicked column', async () => {
    renderSite(['sites:read', 'stations:read'], true, '?tab=stations');
    fireEvent.click(await screen.findByTestId('sort-stationId'));
    await vi.waitFor(() => {
      expect(requested).toContain('/v1/sites/s1/stations?page=1&limit=10&sort=stationId&order=asc');
    });
  });

  it('reads only the list of the tab it shows, so a sort refetches no hidden list', async () => {
    requested.length = 0;
    renderSite(['sites:read', 'stations:read', 'sessions:read'], true, '?tab=stations');
    fireEvent.click(await screen.findByTestId('sort-stationId'));
    await vi.waitFor(() => {
      expect(requested).toContain('/v1/sites/s1/stations?page=1&limit=10&sort=stationId&order=asc');
    });
    expect(requested.filter((path) => path.startsWith('/v1/sites/s1/sessions'))).toEqual([]);
  });
});

describe('Site detail Reservations tab', () => {
  it('shows to a user who may read reservations or set the switch of the site', async () => {
    const open = (permissions: string[]): void => {
      requested.length = 0;
      renderSite(['sites:read', 'sessions:read', ...permissions], true, '?tab=reservations');
    };
    const asked = (): boolean => requested.some((path) => path.startsWith('/v1/reservations'));
    open(['reservations:read']);
    expect(await screen.findByRole('tab', { name: 'reservations.title' })).toBeTruthy();
    expect(asked()).toBe(true);
    cleanup();
    open(['sites:write']);
    expect(await screen.findByRole('switch', { name: 'sites.reservationsEnabled' })).toBeTruthy();
    expect(asked()).toBe(false);
    cleanup();
    open([]);
    expect(await screen.findByRole('tab', { name: 'sessions.title' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'reservations.title' })).toBeNull();
    expect(asked()).toBe(false);
  });
});

describe('a link to a tab of the site without its permission', () => {
  it.each([
    ['sessions', '/sessions'],
    ['history', '/audit'],
    ['maintenance', '/maintenance/events'],
  ])('shows Details and asks for nothing of ?tab=%s', async (tab, path) => {
    requested.length = 0;
    renderSite(['sites:read'], true, `?tab=${tab}`);
    expect(await screen.findByTestId('site-details')).toBeTruthy();
    expect(requested.filter((url) => url.includes(path))).toEqual([]);
  });

  it('asks for the sessions with the permission', async () => {
    requested.length = 0;
    renderSite(['sites:read', 'sessions:read'], true, '?tab=sessions');
    await screen.findByRole('tab', { name: 'sessions.title' });
    expect(requested.some((url) => url.startsWith('/v1/sites/s1/sessions?'))).toBe(true);
  });
});
