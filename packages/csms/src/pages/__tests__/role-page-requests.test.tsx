// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Renders the pages a limited role can open with the API answering as the API
// would (403 for a route the viewer's permissions do not reach) and fails when a
// page sends a request the role cannot make: a picker, filter or card that
// fetches a list its viewer may not read (for example the Finance
// Manager's site and station search).

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';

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
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock('@/components/ui/apex-chart', () => ({ ApexChart: () => null }));
vi.mock('@/lib/version', () => ({ APP_VERSION: '0.0.0-test' }));

const h = vi.hoisted(() => {
  const state: {
    requested: string[];
    /** Whether the API refuses the URL for the role under test; each test sets it. */
    refuse: (url: string) => boolean;
  } = { requested: [], refuse: () => false };
  return state;
});
vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return {
    ...actual,
    api: {
      get: (url: string) => {
        h.requested.push(url);
        if (h.refuse(url)) {
          return Promise.reject(
            new actual.ApiError(403, {
              error: 'Insufficient permissions',
              code: 'INSUFFICIENT_PERMISSIONS',
            }),
          );
        }
        if (url.startsWith('/v1/finance/summary')) {
          return Promise.resolve({
            currency: 'USD',
            issuedCount: 0,
            invoiced: { grossCents: 0 },
            creditNotes: { count: 0, grossCents: 0 },
            received: { totalCents: 0 },
            outstandingCents: 0,
            overdue: { cents: 0, count: 0 },
            unpaidCount: 0,
            partiallyPaid: { count: 0, cents: 0 },
            refunds: null,
          });
        }
        // An empty list in both reply shapes: a page ({ data, total }) and a bare array.
        return Promise.resolve(Object.assign([], { data: [], total: 0 }));
      },
      post: () => Promise.resolve({}),
      put: () => Promise.resolve({}),
      patch: () => Promise.resolve({}),
      delete: () => Promise.resolve({}),
    },
  };
});

import {
  FINANCE_DEFAULTS,
  FLEET_MANAGER_DEFAULTS,
  type Permission,
} from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { canOpenPath, type ViewerAccess } from '@/navigation/route-access';
import { apiReadRefusal, apiReadRoutes } from '../../__tests__/helpers/api-read-permissions';
import { Dashboard } from '../Dashboard';
import { Sessions } from '../Sessions';
import { Invoices } from '../Invoices';
import { Payments } from '../Payments';
import { Reports } from '../Reports';
import { Reservations } from '../Reservations';
import { Audit } from '../Audit';

const ROUTES = apiReadRoutes();

interface Role {
  name: string;
  viewer: ViewerAccess;
}

const ROLES: Role[] = [
  {
    name: 'Finance Manager',
    viewer: {
      permissions: [...FINANCE_DEFAULTS],
      hasAllSiteAccess: true,
      isFleetUser: false,
      fleetIds: [],
    },
  },
  {
    name: 'fleet user',
    viewer: {
      permissions: [...FLEET_MANAGER_DEFAULTS],
      hasAllSiteAccess: false,
      isFleetUser: true,
      fleetIds: ['flt_1'],
    },
  },
  {
    name: 'site-restricted operator without site and station read',
    viewer: {
      permissions: [
        'sessions:read',
        'reservations:read',
        'reports:read',
        'reports:write',
        'audit:read',
        'payments:read',
        'invoices:read',
        'drivers:read',
      ] satisfies Permission[],
      hasAllSiteAccess: false,
      isFleetUser: false,
      fleetIds: [],
    },
  },
];

const PAGES: { path: string; element: React.JSX.Element; route: string }[] = [
  { path: '/', element: <Dashboard />, route: '/' },
  { path: '/sessions', element: <Sessions />, route: '/sessions' },
  { path: '/invoices', element: <Invoices />, route: '/invoices' },
  { path: '/payments', element: <Payments />, route: '/payments' },
  { path: '/reports?tab=generate', element: <Reports />, route: '/reports' },
  { path: '/reports?tab=schedules', element: <Reports />, route: '/reports' },
  { path: '/reports?tab=sustainability', element: <Reports />, route: '/reports' },
  { path: '/reports?tab=nevi', element: <Reports />, route: '/reports' },
  { path: '/reports?tab=generated', element: <Reports />, route: '/reports' },
  { path: '/reservations', element: <Reservations />, route: '/reservations' },
  { path: '/audit', element: <Audit />, route: '/audit' },
];

/** Public routes outside the operator API (branding, feature flags) answer everyone. */
function isPublic(url: string): boolean {
  return url.startsWith('/v1/portal/');
}

function refusalsOf(role: Role): string[] {
  return h.requested
    .filter((url) => !isPublic(url))
    .flatMap((url) => {
      const why = apiReadRefusal(ROUTES, url, {
        permissions: role.viewer.permissions,
        fleetUser: role.viewer.isFleetUser,
      });
      return why == null ? [] : [`${why}: ${url}`];
    });
}

afterEach(() => {
  cleanup();
  h.requested.length = 0;
});

describe('pages send only requests their role can make', () => {
  it('reads the API guards of the GET routes', () => {
    expect(ROUTES.length).toBeGreaterThan(300);
    expect(ROUTES.find((r) => r.path === '/sites')?.permissions).toEqual(['sites:read']);
    expect(ROUTES.find((r) => r.path === '/stations')?.permissions).toEqual(['stations:read']);
  });

  for (const role of ROLES) {
    for (const page of PAGES) {
      if (page.route !== '/' && !canOpenPath(page.path, role.viewer)) continue;
      it(`${role.name}: ${page.path}`, async () => {
        useAuth.setState({
          permissions: [...role.viewer.permissions],
          hasAllSiteAccess: role.viewer.hasAllSiteAccess,
          accessScope: role.viewer.isFleetUser ? 'fleets' : 'sites',
          fleetIds: [...role.viewer.fleetIds],
        });
        h.refuse = (url) =>
          !isPublic(url) &&
          apiReadRefusal(ROUTES, url, {
            permissions: role.viewer.permissions,
            fleetUser: role.viewer.isFleetUser,
          }) != null;
        const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        render(
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[page.path]}>
              <Routes>
                <Route path={page.route} element={page.element} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>,
        );
        await waitFor(() => {
          expect(h.requested.length).toBeGreaterThan(0);
        });
        await waitFor(() => {
          expect(client.isFetching()).toBe(0);
        });
        expect(refusalsOf(role)).toEqual([]);
      });
    }
  }
});

describe('Finance Manager site and station search (D28)', () => {
  const finance: Role = {
    name: 'Finance Manager',
    viewer: {
      permissions: [...FINANCE_DEFAULTS],
      hasAllSiteAccess: true,
      isFleetUser: false,
      fleetIds: [],
    },
  };

  it('opens no Sites or Stations page', () => {
    for (const path of [
      '/sites',
      '/sites/sit_000000000001',
      '/stations',
      '/stations/sta_000000000001',
    ]) {
      expect(canOpenPath(path, finance.viewer), path).toBe(false);
    }
  });

  it('reads the lookup guards: search, implied by the read', () => {
    expect(ROUTES.find((r) => r.path === '/lookups/sites')?.permissions).toEqual(['sites:search']);
    expect(ROUTES.find((r) => r.path === '/lookups/stations')?.permissions).toEqual([
      'stations:search',
    ]);
  });

  it('searches sites and stations through the lookups on Sessions, never the full lists', async () => {
    useAuth.setState({
      permissions: [...finance.viewer.permissions],
      hasAllSiteAccess: true,
      accessScope: 'sites',
      fleetIds: [],
    });
    h.refuse = (url) =>
      !isPublic(url) &&
      apiReadRefusal(ROUTES, url, { permissions: finance.viewer.permissions, fleetUser: false }) !=
        null;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/sessions']}>
          <Routes>
            <Route path="/sessions" element={<Sessions />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(h.requested.some((u) => u.startsWith('/v1/lookups/sites?'))).toBe(true);
      expect(h.requested.some((u) => u.startsWith('/v1/lookups/stations?'))).toBe(true);
    });
    await waitFor(() => {
      expect(client.isFetching()).toBe(0);
    });
    expect(h.requested.filter((u) => /^\/v1\/(sites|stations)(\?|\/|$)/.test(u))).toEqual([]);
    expect(refusalsOf(finance)).toEqual([]);
  });
});

describe('Finance Manager Sessions with a site filter in the URL (D28)', () => {
  it('reads the filtered site name through the site lookup, never GET /v1/sites/:id', async () => {
    const permissions = [...FINANCE_DEFAULTS];
    useAuth.setState({ permissions, hasAllSiteAccess: true, accessScope: 'sites', fleetIds: [] });
    h.refuse = (url) =>
      !isPublic(url) && apiReadRefusal(ROUTES, url, { permissions, fleetUser: false }) != null;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/sessions?siteId=sit_000000000001']}>
          <Routes>
            <Route path="/sessions" element={<Sessions />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(h.requested).toContain('/v1/lookups/sites/sit_000000000001');
    });
    await waitFor(() => {
      expect(client.isFetching()).toBe(0);
    });
    expect(h.requested.filter((u) => u.startsWith('/v1/sites/'))).toEqual([]);
    expect(
      h.requested.filter(
        (u) => !isPublic(u) && apiReadRefusal(ROUTES, u, { permissions, fleetUser: false }) != null,
      ),
    ).toEqual([]);
  });
});
