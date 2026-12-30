// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const h = vi.hoisted(() => ({
  fleetUser: false,
  allSites: true,
  permissions: new Set<string>(),
  billingProps: [] as { readOnly?: boolean }[],
  fleetEnabled: true,
}));

vi.mock('@/hooks/use-feature-flags', () => ({
  useFeatureFlags: () => ({
    flags: { fleetEnabled: h.fleetEnabled },
    isLoading: false,
    isLoaded: true,
  }),
}));

vi.mock('@/lib/auth', () => ({
  useIsFleetUser: () => h.fleetUser,
  useHasAllSiteAccess: () => h.allSites,
  useHasPermission: (p: string) =>
    h.permissions.has(p) ||
    (p.endsWith(':read') && h.permissions.has(p.replace(':read', ':write'))),
}));
vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({
  api: {
    get: () =>
      Promise.resolve({
        id: 'flt_1',
        name: 'Acme Vans',
        description: null,
        accountBillingEnabled: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      }),
  },
}));
vi.mock('@/components/entity-nav-buttons', () => ({ EntityNavButtons: () => null }));
vi.mock('@/components/EntityHistoryTab', () => ({ EntityHistoryTab: () => <p>fleet history</p> }));
vi.mock('@/components/fleet/FleetDetailsTab', () => ({ FleetDetailsTab: () => null }));
vi.mock('@/components/fleet/FleetSessionsTab', () => ({ FleetSessionsTab: () => null }));
vi.mock('@/components/fleet/FleetStationsTab', () => ({ FleetStationsTab: () => null }));
vi.mock('@/components/fleet/FleetVehiclesTab', () => ({ FleetVehiclesTab: () => null }));
vi.mock('@/components/fleet/FleetDeparturesTab', () => ({ FleetDeparturesTab: () => null }));
vi.mock('@/components/fleet/FleetDriversTab', () => ({ FleetDriversTab: () => null }));
vi.mock('@/components/fleet/FleetPricingTab', () => ({ FleetPricingTab: () => null }));
vi.mock('@/components/fleet/FleetReservationsTab', () => ({ FleetReservationsTab: () => null }));
vi.mock('@/components/fleet/FleetCardsTab', () => ({ FleetCardsTab: () => null }));
vi.mock('@/components/fleet/FleetManagersTab', () => ({ FleetManagersTab: () => null }));
vi.mock('@/components/fleet/FleetBillingTab', () => ({
  FleetBillingTab: (props: { readOnly?: boolean }) => {
    h.billingProps.push(props);
    return null;
  },
}));
vi.mock('@/components/fleet/FleetBillingProfileCard', () => ({
  FleetBillingProfileCard: () => <p>billing profile card</p>,
}));
vi.mock('@/components/fleet/FleetCreditLimitCard', () => ({ FleetCreditLimitCard: () => null }));
vi.mock('@/components/fleet/FleetInvoicesCard', () => ({
  FleetUnbilledSessionsCard: () => <p>unbilled sessions card</p>,
  FleetInvoiceListCard: () => <p>invoice list card</p>,
}));
vi.mock('@/components/fleet/FleetUsageLimitsCard', () => ({
  FleetUsageLimitsCard: () => <p>usage limits card</p>,
}));

import { FleetDetail } from '../FleetDetail';

function LocationProbe(): React.JSX.Element {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function renderPage(tab = 'details'): void {
  // useTab builds the next address from window.location, which MemoryRouter does not move.
  window.history.replaceState(null, '', `/fleets/flt_1?tab=${tab}`);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/fleets/flt_1?tab=${tab}`]}>
        <Routes>
          <Route
            path="/fleets/:id"
            element={
              <>
                <FleetDetail />
                <LocationProbe />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function tabNames(): Promise<string[]> {
  await screen.findByText('Acme Vans');
  return screen.getAllByRole('tab').map((tab) => tab.textContent);
}

afterEach(() => {
  cleanup();
  h.fleetUser = false;
  h.allSites = true;
  h.permissions = new Set();
  h.billingProps.length = 0;
  h.fleetEnabled = true;
});

describe('FleetDetail tabs', () => {
  it('shows a fleet user only Details, Sessions, Vehicles, Members, RFID Cards and Billing', async () => {
    h.fleetUser = true;
    h.allSites = false;
    h.permissions = new Set([
      'fleets:read',
      'sessions:read',
      'payments:read',
      'fleetCards:write',
      'audit:read',
      'reservations:read',
    ]);
    renderPage();
    expect(await tabNames()).toEqual([
      'common.details',
      'sessions.title',
      'fleets.vehicles',
      'fleets.drivers',
      'fleets.cards.title',
      'fleets.billingTab',
    ]);
  });

  it('shows a fleet user no Billing tab without payments:read and no Cards tab without fleetCards:read', async () => {
    h.fleetUser = true;
    h.allSites = false;
    h.permissions = new Set(['fleets:read', 'sessions:read']);
    renderPage();
    const names = await tabNames();
    expect(names).not.toContain('fleets.billingTab');
    expect(names).not.toContain('fleets.cards.title');
  });

  it('shows a fleet user a read-only Billing tab without the billing profile card', async () => {
    h.fleetUser = true;
    h.allSites = false;
    h.permissions = new Set(['fleets:read', 'payments:read']);
    renderPage('billing');
    await screen.findByText('Acme Vans');
    expect(h.billingProps.at(-1)?.readOnly).toBe(true);
    expect(screen.queryByText('billing profile card')).toBeNull();
  });

  it('keeps every operator tab and adds RFID Cards with fleetCards:read', async () => {
    h.permissions = new Set(['fleets:write', 'fleetCards:read', 'audit:read', 'reservations:read']);
    renderPage();
    expect(await tabNames()).toEqual([
      'common.details',
      'sessions.title',
      'fleets.stations',
      'fleets.vehicles',
      'fleets.departures.title',
      'fleets.drivers',
      'fleets.pricing',
      'fleets.cards.title',
      'fleets.billingTab',
      'fleets.bulkReservations',
      'audit.history',
    ]);
  });

  it('opens the history from the address only with audit:read', async () => {
    h.permissions = new Set(['fleets:read', 'audit:read']);
    renderPage('history');
    expect(await screen.findByText('fleet history')).toBeTruthy();
    cleanup();

    h.permissions = new Set(['fleets:read']);
    renderPage('history');
    expect(await tabNames()).not.toContain('audit.history');
    expect(screen.queryByText('fleet history')).toBeNull();
  });

  it('adds Fleet Managers for an all-site operator who reads users, never for others', async () => {
    h.permissions = new Set(['fleets:read', 'users:read']);
    renderPage();
    const names = await tabNames();
    // Right after the Drivers tab.
    expect(names[names.indexOf('fleets.drivers') + 1]).toBe('fleets.managers.title');
    cleanup();

    h.fleetEnabled = false;
    renderPage();
    expect(await tabNames()).not.toContain('fleets.managers.title');
    h.fleetEnabled = true;
    cleanup();

    h.allSites = false;
    renderPage();
    expect(await tabNames()).not.toContain('fleets.managers.title');
    cleanup();

    h.allSites = true;
    h.permissions = new Set(['fleets:read']);
    renderPage();
    expect(await tabNames()).not.toContain('fleets.managers.title');
    cleanup();

    h.fleetUser = true;
    h.allSites = false;
    h.permissions = new Set(['fleets:read', 'users:read']);
    renderPage();
    expect(await tabNames()).not.toContain('fleets.managers.title');
  });
});

/** The Billing sub-tabs: the second tab list, inside the Billing tab. */
async function billingSubTabs(): Promise<string[]> {
  await screen.findByText('Acme Vans');
  const lists = screen.getAllByRole('tablist');
  expect(lists).toHaveLength(2);
  return within(lists[1] as HTMLElement)
    .getAllByRole('tab')
    .map((tab) => tab.textContent);
}

const SHOWN_CARDS = [
  'billing profile card',
  'unbilled sessions card',
  'invoice list card',
  'usage limits card',
];

function shownCards(): string[] {
  return SHOWN_CARDS.filter((card) => screen.queryByText(card) != null);
}

describe('FleetDetail Billing sub-tabs', () => {
  it('groups the operator billing cards in four sub-tabs, Billing Settings first', async () => {
    h.permissions = new Set(['fleets:write', 'payments:write', 'invoices:read']);
    renderPage('billing');
    expect(await billingSubTabs()).toEqual([
      'fleets.billingTabs.settings',
      'fleets.invoices.unbilledTitle',
      'fleets.billingTabs.invoices',
      'fleets.usageLimits.title',
    ]);
    // Billing Settings: the Billing card, the profile and the credit limit only.
    expect(h.billingProps.at(-1)?.readOnly).toBe(false);
    expect(shownCards()).toEqual(['billing profile card']);
  });

  it('opens the sub-tab the address names and keeps it in the address', async () => {
    h.permissions = new Set(['fleets:write', 'payments:write', 'invoices:read']);
    for (const [sub, card] of [
      ['unbilled', 'unbilled sessions card'],
      ['invoices', 'invoice list card'],
      ['usage-limits', 'usage limits card'],
    ] as const) {
      renderPage(`billing&sub=${sub}`);
      await billingSubTabs();
      expect(shownCards()).toEqual([card]);
      expect(h.billingProps).toHaveLength(0);
      cleanup();
    }

    renderPage('billing');
    await billingSubTabs();
    fireEvent.click(screen.getByRole('tab', { name: 'fleets.billingTabs.invoices' }));
    expect(screen.getByTestId('location').textContent).toBe('?tab=billing&sub=invoices');
    expect(shownCards()).toEqual(['invoice list card']);
    cleanup();

    // Another fleet tab drops the Billing sub-tab from the address.
    renderPage('billing&sub=invoices');
    await billingSubTabs();
    fireEvent.click(screen.getByRole('tab', { name: 'sessions.title' }));
    expect(screen.getByTestId('location').textContent).toBe('?tab=sessions');
  });

  it('leaves out Unbilled Sessions and Invoices without invoices:read', async () => {
    h.permissions = new Set(['fleets:write', 'payments:write']);
    renderPage('billing&sub=invoices');
    expect(await billingSubTabs()).toEqual([
      'fleets.billingTabs.settings',
      'fleets.usageLimits.title',
    ]);
    // A sub-tab the user cannot open shows the first one instead.
    expect(shownCards()).toEqual(['billing profile card']);
  });

  it('shows a fleet user without payments:read the profile and usage limits only', async () => {
    h.fleetUser = true;
    h.allSites = false;
    h.permissions = new Set(['fleets:read', 'fleetBilling:read', 'invoices:read']);
    renderPage('billing');
    expect(await billingSubTabs()).toEqual([
      'fleets.billingTabs.settings',
      'fleets.usageLimits.title',
    ]);
    expect(h.billingProps).toHaveLength(0);
    expect(shownCards()).toEqual(['billing profile card']);
  });
});
