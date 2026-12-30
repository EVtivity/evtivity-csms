// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, cleanup, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { permissionCatalog } from '@evtivity/lib/permissions';

const { getMock } = vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
  return { getMock: vi.fn() };
});

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, api: { get: getMock } };
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

vi.mock('@/hooks/use-event-stream', () => ({ useEventStream: () => undefined }));
vi.mock('@/components/ai/AiAssistantLauncher', () => ({ AiAssistantLauncher: () => null }));
vi.mock('@/components/layout/UserDropdown', () => ({ UserDropdown: () => null }));

import { Layout } from '../Layout';
import { useAuth } from '@/lib/auth';

type Settings = Record<string, unknown> | undefined;

// The nav as it was before the entry list: every route in sidebar order.
const ALL_ROUTES = [
  ['/', 'dashboard:read'],
  ['/sites', 'sites:read'],
  ['/stations', 'stations:read'],
  ['/local-controllers', 'stations:read'],
  ['/sessions', 'sessions:read'],
  ['/reservations', 'reservations:read'],
  ['/drivers', 'drivers:read'],
  ['/fleets', 'fleets:read'],
  ['/tokens', 'tokens:read'],
  ['/pricing', 'pricing:read'],
  ['/invoices', 'invoices:read'],
  ['/payments', 'payments:read'],
  ['/reports', 'reports:read'],
  ['/roaming', 'roaming:read'],
  ['/certificates', 'certificates:read'],
  ['/users', 'users:read'],
  ['/support-cases', 'support:read'],
  ['/ai/insights', 'aiInsights:read'],
  ['/notifications', 'notifications:read'],
  ['/logs', 'logs:read'],
  ['/audit', 'audit:read'],
  ['/settings', null],
] as const;

function has(perms: string[], required: string): boolean {
  return perms.includes(required) || perms.includes(required.replace(/:read$/, ':write'));
}

/** The filter Layout applied before the nav became an entry list. */
function expectedNav(settings: Settings, perms: string[]): string[] {
  const roaming = settings != null && settings['roaming.enabled'] === true;
  const reservation = settings == null || settings['reservation.enabled'] !== false;
  const support = settings == null || settings['support.enabled'] !== false;
  const fleet = settings == null || settings['fleet.enabled'] !== false;
  const settingsReads = permissionCatalog
    .groups()
    .filter((g) => g.kind === 'settings')
    .map((g) => `${g.resource}:read`)
    // Two tabs of Settings open with the right of their own page.
    .concat('legalDocuments:read', 'conformance:read');
  return ALL_ROUTES.filter(([to, required]) => {
    if (to === '/roaming' && !roaming) return false;
    if (to === '/reservations' && !reservation) return false;
    if (to === '/support-cases' && !support) return false;
    if (to === '/fleets' && !fleet) return false;
    // Not a stored setting: the features answer derives it ('ai.insights' stands in here).
    if (to === '/ai/insights' && settings?.['ai.insights'] !== true) return false;
    if (to === '/local-controllers' && settings?.['localController.enabled'] !== true) {
      return false;
    }
    if (to === '/settings') return settingsReads.some((p) => has(perms, p));
    return has(perms, required);
  }).map(([to]) => to);
}

const FLAG_KEYS = [
  'roaming.enabled',
  'pnc.enabled',
  'reservation.enabled',
  'support.enabled',
  'fleet.enabled',
] as const;

// Every on/off combination of the five flags, plus no flags stored and no
// answer at all (the request failed). The nav must equal the one Layout built
// from GET /v1/settings before it read the public features endpoint.
const SETTINGS_CASES: { name: string; settings: Settings }[] = [
  { name: 'settings unavailable', settings: undefined },
  { name: 'no flags stored', settings: {} },
  ...Array.from({ length: 2 ** FLAG_KEYS.length }, (_, mask) => {
    const settings: Record<string, unknown> = {};
    FLAG_KEYS.forEach((key, i) => {
      settings[key] = (mask & (1 << i)) !== 0;
    });
    return { name: FLAG_KEYS.map((k) => `${k}=${String(settings[k])}`).join(' '), settings };
  }),
  // AI Insights are on: the AI Insights entry shows.
  { name: 'AI Insights on', settings: { 'ai.insights': true } },
  // Local Controllers on: the Local Controllers entry shows (off by default).
  { name: 'Local Controllers on', settings: { 'localController.enabled': true } },
];

const ALL = permissionCatalog.all();
const PERMISSION_CASES: { name: string; perms: string[] }[] = [
  { name: 'none', perms: [] },
  { name: 'every read', perms: ALL.filter((p) => p.endsWith(':read')) },
  { name: 'every write', perms: ALL.filter((p) => p.endsWith(':write')) },
  { name: 'operator', perms: permissionCatalog.defaultsFor('operator') },
  {
    name: 'mixed',
    perms: [
      'sites:write',
      'drivers:read',
      'reports:read',
      'roaming:write',
      'support:read',
      'settings.payment:write',
    ],
  },
];

function navHrefs(container: HTMLElement): string[] {
  const nav = container.querySelector('nav');
  if (nav == null) throw new Error('no nav rendered');
  return Array.from(nav.querySelectorAll('a')).map((a) => a.getAttribute('href') ?? '');
}

/** What `GET /v1/portal/features` answers for these stored settings. */
function featuresFor(settings: Record<string, unknown>): Record<string, boolean> {
  return {
    roamingEnabled: settings['roaming.enabled'] === true,
    pncEnabled: settings['pnc.enabled'] === true,
    reservationEnabled: settings['reservation.enabled'] !== false,
    supportEnabled: settings['support.enabled'] !== false,
    fleetEnabled: settings['fleet.enabled'] !== false,
    aiInsightsEnabled: settings['ai.insights'] === true,
    localControllerEnabled: settings['localController.enabled'] === true,
  };
}

async function renderLayout(
  settings: Settings,
  branding: Record<string, string> = {},
  sims?: { simEnabled: boolean; total: number },
  openReservations?: { scheduled: number; active: number },
): Promise<HTMLElement> {
  getMock.mockImplementation((url: string) => {
    if (url === '/v1/portal/features') {
      return settings == null
        ? Promise.reject(new Error('unavailable'))
        : Promise.resolve({
            ...featuresFor(settings),
            ...(sims != null ? { simEnabled: sims.simEnabled } : {}),
          });
    }
    if (url === '/v1/sims?limit=1' && sims != null) {
      return Promise.resolve({ data: [], total: sims.total });
    }
    const status = /^\/v1\/reservations\?status=(scheduled|active)&limit=1$/.exec(url)?.[1];
    if (openReservations != null && (status === 'scheduled' || status === 'active')) {
      return Promise.resolve({ data: [], total: openReservations[status] });
    }
    if (url === '/v1/portal/branding') return Promise.resolve(branding);
    if (url === '/v1/support-cases/unassigned-count') return Promise.resolve({ count: 0 });
    return Promise.reject(new Error(`unexpected ${url}`));
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        <Layout />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(client.isFetching()).toBe(0);
    expect(getMock).toHaveBeenCalled();
  });
  await act(async () => {
    await Promise.resolve();
  });
  return container;
}

beforeEach(() => {
  useAuth.setState({ hasAllSiteAccess: true });
});

afterEach(() => {
  cleanup();
  getMock.mockReset();
  useAuth.setState({ permissions: [], hasAllSiteAccess: false });
});

describe('Layout navigation', () => {
  it.each(SETTINGS_CASES)('matches the previous nav with $name', async ({ settings }) => {
    for (const { name, perms } of PERMISSION_CASES) {
      useAuth.setState({ permissions: perms });
      const container = await renderLayout(settings);
      expect(navHrefs(container), name).toEqual(expectedNav(settings, perms));
      cleanup();
      getMock.mockReset();
    }
  });

  it('never reads the settings API, which needs settings.system:read', async () => {
    useAuth.setState({ permissions: ['dashboard:read', 'roaming:read'] });
    const container = await renderLayout({ 'roaming.enabled': true });
    expect(navHrefs(container)).toEqual(['/', '/roaming']);
    expect(getMock.mock.calls.map((call) => String(call[0]))).not.toContain('/v1/settings');
  });

  it('shows the company name, logo and favicon from the public branding', async () => {
    useAuth.setState({ permissions: ['dashboard:read'] });
    const container = await renderLayout(
      {},
      { name: 'Acme Charging', logo: 'https://example.com/logo.png', favicon: '/acme.ico' },
    );
    expect(container.textContent).toContain('Acme Charging');
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://example.com/logo.png',
    );
    expect(document.title).toBe('Acme Charging CSMS');
    expect(document.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe('/acme.ico');
  });

  it('falls back to EVtivity when no company name is set', async () => {
    useAuth.setState({ permissions: ['dashboard:read'] });
    const container = await renderLayout({});
    expect(container.textContent).toContain('EVtivity');
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/evtivity-logo-animated.svg');
    expect(document.title).toBe('EVtivity CSMS');
  });

  it('covers every nav route in some case', () => {
    const seen = new Set<string>();
    for (const { settings } of SETTINGS_CASES) {
      for (const { perms } of PERMISSION_CASES) {
        for (const to of expectedNav(settings, perms)) seen.add(to);
      }
    }
    expect([...seen].sort()).toEqual(ALL_ROUTES.map(([to]) => to).sort());
  });

  it('hides the company-wide logs entry from a site-restricted user', async () => {
    useAuth.setState({
      permissions: ['dashboard:read', 'logs:read', 'audit:read'],
      hasAllSiteAccess: false,
    });
    const container = await renderLayout({});
    expect(navHrefs(container)).toEqual(['/', '/audit']);
  });

  describe('Reservations entry while reservations are off', () => {
    const OFF = { 'reservation.enabled': false };
    const asked = (): string[] =>
      getMock.mock.calls
        .map((call) => String(call[0]))
        .filter((url) => url.startsWith('/v1/reservations'));

    it.each([
      { scheduled: 1, active: 0 },
      { scheduled: 0, active: 1 },
    ])('stays with an open reservation: %o', async (open) => {
      useAuth.setState({ permissions: ['reservations:read'] });
      const container = await renderLayout(OFF, {}, undefined, open);
      await waitFor(() => {
        expect(navHrefs(container)).toEqual(['/reservations']);
      });
    });

    it('leaves without an open reservation', async () => {
      useAuth.setState({ permissions: ['reservations:read'] });
      const container = await renderLayout(OFF, {}, undefined, { scheduled: 0, active: 0 });
      await waitFor(() => {
        expect(asked()).toHaveLength(2);
      });
      expect(navHrefs(container)).toEqual([]);
    });

    it('asks nothing without reservations:read and while reservations are on', async () => {
      useAuth.setState({ permissions: ['dashboard:read'] });
      await renderLayout(OFF, {}, undefined, { scheduled: 1, active: 1 });
      expect(asked()).toEqual([]);
      cleanup();
      getMock.mockReset();
      useAuth.setState({ permissions: ['reservations:read'] });
      await renderLayout({}, {}, undefined, { scheduled: 1, active: 1 });
      expect(asked()).toEqual([]);
    });
  });

  describe('SIM Cards entry', () => {
    it('stays hidden while the caller sees no SIM', async () => {
      useAuth.setState({ permissions: ['dashboard:read', 'sims:read'] });
      const container = await renderLayout({}, {}, { simEnabled: true, total: 0 });
      expect(navHrefs(container)).toEqual(['/']);
      expect(getMock.mock.calls.map((call) => String(call[0]))).toContain('/v1/sims?limit=1');
    });

    it('shows once the caller sees a SIM', async () => {
      useAuth.setState({ permissions: ['dashboard:read', 'sims:read'] });
      const container = await renderLayout({}, {}, { simEnabled: true, total: 1 });
      expect(navHrefs(container)).toEqual(['/', '/sims']);
    });

    it('reads no SIM without sims:read and while the SIM features are off', async () => {
      useAuth.setState({ permissions: ['dashboard:read'] });
      const container = await renderLayout({}, {}, { simEnabled: true, total: 1 });
      expect(navHrefs(container)).toEqual(['/']);
      expect(getMock.mock.calls.map((call) => String(call[0]))).not.toContain('/v1/sims?limit=1');
      cleanup();
      getMock.mockReset();
      useAuth.setState({ permissions: ['dashboard:read', 'sims:read'] });
      const off = await renderLayout({}, {}, { simEnabled: false, total: 1 });
      expect(navHrefs(off)).toEqual(['/']);
      expect(getMock.mock.calls.map((call) => String(call[0]))).not.toContain('/v1/sims?limit=1');
    });
  });
});
