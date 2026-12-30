// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Every shared picker reads its source list only for a viewer who may read it
// (the page permission of `ROUTE_ACCESS`): without it the picker renders nothing
// and sends no request (else the Finance Manager's site and
// station search answers 403). With only `sites:search` or `stations:search` (D28)
// the site and station pickers search the basic-info lookups instead.

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The auth store reads the color scheme when it loads.
  Object.defineProperty(window, 'matchMedia', {
    value: () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
});

import { cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/api', () => ({ api: { get: h.get } }));

import { useAuth } from '@/lib/auth';
import { SiteCombobox } from '../site-combobox';
import { SiteMultiPicker } from '../site-multi-picker';
import { StationCombobox } from '../station-combobox';
import { StationIdCombobox } from '../station-id-combobox';
import { DriverCombobox } from '../driver-combobox';
import { FleetCombobox } from '../fleet-combobox';
import { UserCombobox } from '../user-combobox';
import { PartnerCombobox } from '../partner-combobox';
import { PricingGroupCombobox } from '../pricing-group-combobox';
import { InvoiceCombobox } from '../payments/invoice-combobox';
import { FleetCardCombobox } from '../fleet/FleetCardCombobox';
import { FleetMemberCombobox } from '../fleet/FleetMemberCombobox';
import { FleetVehicleCombobox } from '../fleet/FleetVehicleCombobox';

interface PickerCase {
  name: string;
  node: React.JSX.Element;
  /** The permissions that open the source list. */
  permissions: string[];
  /** Company-wide source: needs access to every site too. */
  allSites?: boolean;
  /** The start of the list request the picker sends when allowed. */
  request: string;
  /** What stands there without the permission; nothing by default. */
  without?: string;
}

const noop = (): void => undefined;

const CASES: PickerCase[] = [
  {
    name: 'SiteCombobox',
    node: <SiteCombobox aria-label="pick" value="" onChange={noop} />,
    permissions: ['sites:read'],
    request: '/v1/sites?',
  },
  {
    name: 'SiteMultiPicker',
    node: <SiteMultiPicker idPrefix="p" siteIds={['sit_1']} onSiteIdsChange={noop} />,
    permissions: ['sites:read'],
    request: '/v1/sites?',
    without: 'sites.picker.noAccess',
  },
  {
    name: 'StationCombobox',
    node: <StationCombobox value={null} onSelect={noop} />,
    permissions: ['stations:read'],
    request: '/v1/stations?',
  },
  {
    name: 'StationIdCombobox',
    node: <StationIdCombobox aria-label="pick" value="" onChange={noop} />,
    permissions: ['stations:read'],
    request: '/v1/stations?',
  },
  {
    name: 'DriverCombobox',
    node: <DriverCombobox value={null} onSelect={noop} />,
    permissions: ['drivers:read'],
    request: '/v1/drivers?',
  },
  {
    name: 'FleetCombobox',
    node: <FleetCombobox value={null} onSelect={noop} />,
    permissions: ['fleets:read'],
    request: '/v1/fleets?',
  },
  {
    name: 'UserCombobox',
    node: <UserCombobox aria-label="pick" value="" onChange={noop} />,
    permissions: ['users:read'],
    request: '/v1/users?',
  },
  {
    name: 'PartnerCombobox',
    node: <PartnerCombobox aria-label="pick" value="" onChange={noop} />,
    permissions: ['roaming:read'],
    request: '/v1/ocpi/partners?',
  },
  {
    name: 'PricingGroupCombobox',
    node: <PricingGroupCombobox aria-label="pick" value="" onChange={noop} />,
    permissions: ['pricing:read'],
    request: '/v1/pricing-groups?',
  },
  {
    name: 'InvoiceCombobox',
    node: <InvoiceCombobox aria-label="pick" currency="EUR" value="" onChange={noop} />,
    permissions: ['invoices:read'],
    allSites: true,
    request: '/v1/invoices?',
  },
  {
    name: 'FleetCardCombobox',
    node: <FleetCardCombobox id="card" fleetId="flt_1" value={null} onSelect={noop} />,
    permissions: ['fleets:read', 'fleetCards:read'],
    request: '/v1/fleets/flt_1/cards?',
  },
  {
    name: 'FleetMemberCombobox',
    node: <FleetMemberCombobox id="member" fleetId="flt_1" value={null} onSelect={noop} />,
    permissions: ['fleets:read'],
    request: '/v1/fleets/flt_1/drivers?',
  },
  {
    name: 'FleetVehicleCombobox',
    node: <FleetVehicleCombobox id="vehicle" fleetId="flt_1" value="" onChange={noop} />,
    permissions: ['fleets:read'],
    request: '/v1/fleets/flt_1/vehicles?',
  },
];

function signIn(permissions: string[], hasAllSiteAccess: boolean): void {
  useAuth.setState({ permissions, hasAllSiteAccess, accessScope: 'sites', fleetIds: [] });
}

function show(node: React.JSX.Element): HTMLElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>).container;
}

afterEach(() => {
  cleanup();
  h.get.mockReset();
  signIn([], false);
});

describe('shared pickers check their source list', () => {
  for (const c of CASES) {
    it(`${c.name}: offers no pick and sends no request without ${c.permissions.join(' and ')}`, () => {
      signIn([], true);
      const shown = show(c.node);
      if (c.without == null) expect(shown.innerHTML).toBe('');
      else expect(shown.textContent).toBe(c.without);
      expect(h.get).not.toHaveBeenCalled();
    });

    it(`${c.name}: renders and reads its list with ${c.permissions.join(' and ')}`, async () => {
      h.get.mockResolvedValue(Object.assign([], { data: [], total: 0 }));
      signIn(c.permissions, true);
      expect(show(c.node).innerHTML).not.toBe('');
      await waitFor(() => {
        expect(h.get.mock.calls.map((call) => String(call[0]))).toContainEqual(
          expect.stringContaining(c.request),
        );
      });
    });

    if (c.permissions.length > 1) {
      it(`${c.name}: needs every one of its permissions`, () => {
        signIn(c.permissions.slice(0, 1), true);
        expect(show(c.node).innerHTML).toBe('');
        expect(h.get).not.toHaveBeenCalled();
      });
    }

    if (c.allSites === true) {
      it(`${c.name}: needs access to every site`, () => {
        signIn(c.permissions, false);
        expect(show(c.node).innerHTML).toBe('');
        expect(h.get).not.toHaveBeenCalled();
      });
    }
  }

  it('counts a write permission as read', async () => {
    h.get.mockResolvedValue({ data: [], total: 0 });
    signIn(['sites:write'], false);
    expect(show(<SiteCombobox aria-label="pick" value="" onChange={noop} />).innerHTML).not.toBe(
      '',
    );
    await waitFor(() => {
      expect(h.get).toHaveBeenCalled();
    });
  });

  it('reads no name by id for a picked value without the permission', () => {
    signIn([], true);
    expect(show(<SiteCombobox aria-label="pick" value="sit_1" onChange={noop} />).innerHTML).toBe(
      '',
    );
    expect(h.get).not.toHaveBeenCalled();
  });
});

interface LookupCase {
  name: string;
  node: React.JSX.Element;
  search: string;
  /** The lookup list request (`/v1/lookups/...?`). */
  request: string;
  /** The full list request it never sends without the read. */
  full: string;
  without?: string;
}

const LOOKUP_CASES: LookupCase[] = [
  {
    name: 'SiteCombobox',
    node: <SiteCombobox aria-label="pick" value="" onChange={noop} />,
    search: 'sites:search',
    request: '/v1/lookups/sites?',
    full: '/v1/sites',
  },
  {
    name: 'SiteMultiPicker',
    node: <SiteMultiPicker idPrefix="p" siteIds={['sit_1']} onSiteIdsChange={noop} />,
    search: 'sites:search',
    request: '/v1/lookups/sites?',
    full: '/v1/sites',
    without: 'sites.picker.noAccess',
  },
  {
    name: 'StationCombobox',
    node: <StationCombobox value={null} onSelect={noop} />,
    search: 'stations:search',
    request: '/v1/lookups/stations?',
    full: '/v1/stations',
  },
  {
    name: 'StationIdCombobox',
    node: <StationIdCombobox aria-label="pick" value="" onChange={noop} />,
    search: 'stations:search',
    request: '/v1/lookups/stations?',
    full: '/v1/stations',
  },
];

describe('site and station pickers with the search permission only (D28)', () => {
  for (const c of LOOKUP_CASES) {
    it(`${c.name}: searches the lookup with ${c.search}, never the full list`, async () => {
      h.get.mockResolvedValue({ data: [], total: 0 });
      signIn([c.search], true);
      expect(show(c.node).innerHTML).not.toBe('');
      await waitFor(() => {
        expect(h.get.mock.calls.map((call) => String(call[0]))).toContainEqual(
          expect.stringContaining(c.request),
        );
      });
      const urls = h.get.mock.calls.map((call) => String(call[0]));
      expect(urls.filter((u) => u === c.full || u.startsWith(`${c.full}?`))).toEqual([]);
    });

    it(`${c.name}: sends no lookup for a fleet user`, () => {
      useAuth.setState({
        permissions: [c.search],
        hasAllSiteAccess: false,
        accessScope: 'fleets',
        fleetIds: ['flt_1'],
      });
      const shown = show(c.node);
      if (c.without == null) expect(shown.innerHTML).toBe('');
      else expect(shown.textContent).toBe(c.without);
      expect(h.get).not.toHaveBeenCalled();
    });
  }

  it('reads the name of a picked site through the lookup', async () => {
    h.get.mockResolvedValue({ id: 'sit_1', name: 'Depot' });
    signIn(['sites:search'], true);
    show(<SiteCombobox aria-label="pick" value="sit_1" onChange={noop} />);
    await waitFor(() => {
      expect(h.get).toHaveBeenCalledWith('/v1/lookups/sites/sit_1');
    });
  });

  it('keeps the full list for a viewer with the read', async () => {
    h.get.mockResolvedValue({ data: [], total: 0 });
    signIn(['sites:read', 'sites:search'], true);
    show(<SiteCombobox aria-label="pick" value="" onChange={noop} />);
    await waitFor(() => {
      expect(h.get.mock.calls.map((call) => String(call[0]))).toContainEqual(
        expect.stringContaining('/v1/sites?'),
      );
    });
    expect(h.get.mock.calls.some((call) => String(call[0]).startsWith('/v1/lookups/'))).toBe(false);
  });
});
