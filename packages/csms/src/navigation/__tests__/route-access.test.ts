// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { FINANCE_DEFAULTS, FLEET_USER_PERMISSIONS } from '@evtivity/lib/permissions';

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

import {
  canOpenPath,
  canReadSource,
  canUseLookup,
  routeAccessFor,
  routeRefusal,
  type ViewerAccess,
} from '../route-access';

const finance: ViewerAccess = {
  permissions: [...FINANCE_DEFAULTS],
  hasAllSiteAccess: true,
  isFleetUser: false,
  fleetIds: [],
};
const siteOperator: ViewerAccess = {
  permissions: ['stations:read', 'sessions:read', 'invoices:read', 'payments:read'],
  hasAllSiteAccess: false,
  isFleetUser: false,
  fleetIds: [],
};
const fleetUser: ViewerAccess = {
  permissions: [...FLEET_USER_PERMISSIONS],
  hasAllSiteAccess: false,
  isFleetUser: true,
  fleetIds: ['flt_1'],
};

describe('routeAccessFor', () => {
  it('picks the longest matching prefix and ignores the query and fragment', () => {
    expect(routeAccessFor('/payments/received/rpy_1?tab=history')?.permission).toBe(
      'payments:read',
    );
    expect(routeAccessFor('/payments/return?flow=method')?.permission).toBeNull();
    expect(routeAccessFor('/stations/sta_1#top')?.permission).toBe('stations:read');
    expect(routeAccessFor('/ai/insights/ins_1')?.permission).toBe('aiInsights:read');
  });

  it('matches whole path segments only', () => {
    expect(routeAccessFor('/sitesx/1')).toBeNull();
    expect(routeAccessFor('/settings?tab=payment')).toBeNull();
    expect(routeAccessFor('/')).toBeNull();
  });
});

describe('routeRefusal', () => {
  it('refuses the Finance Manager the station, site and token pages and opens its own', () => {
    expect(routeRefusal('/stations/sta_1', finance)).toBe('permission');
    expect(routeRefusal('/sites/sit_1?tab=layout', finance)).toBe('permission');
    expect(routeRefusal('/tokens/tok_1', finance)).toBe('permission');
    expect(routeRefusal('/reservations/rsv_1', finance)).toBe('permission');
    expect(routeRefusal('/sessions/ses_1', finance)).toBeNull();
    expect(routeRefusal('/drivers/drv_1', finance)).toBeNull();
    expect(routeRefusal('/invoices/inv_1', finance)).toBeNull();
    expect(routeRefusal('/payments/received/rpy_1', finance)).toBeNull();
  });

  it('refuses a create page without the write permission its form needs (E12)', () => {
    expect(routeRefusal('/fleets', finance)).toBeNull();
    expect(routeRefusal('/fleets/new', finance)).toBe('permission');
    expect(routeRefusal('/drivers/new', finance)).toBe('permission');
    const writer = { ...finance, permissions: ['fleets:write', 'pricing:read'] };
    expect(routeRefusal('/fleets/new', writer)).toBeNull();
    expect(routeRefusal('/pricing/pgr_1/tariffs/new', writer)).toBe('permission');
  });

  it('refuses an add page without every permission of the route behind it', () => {
    const viewer = (...permissions: string[]): ViewerAccess => ({ ...finance, permissions });
    const pages: [string, string[]][] = [
      ['/sites/new', ['sites:write']],
      ['/sites/sit_1/pricing/add', ['sites:write']],
      ['/stations/sta_1/pricing/add', ['stations:write']],
      ['/drivers/drv_1/pricing/add', ['drivers:write']],
      ['/drivers/drv_1/vehicles/new', ['drivers:write']],
      ['/drivers/drv_1/tokens/new', ['tokens:write', 'drivers:write']],
      ['/fleets/flt_1/pricing/add', ['fleets:write']],
      ['/fleets/flt_1/drivers/add', ['fleets:write']],
      ['/fleets/flt_1/vehicles/add', ['fleets:write']],
      ['/fleets/flt_1/stations/add', ['fleets:write']],
    ];
    const reads = ['sites:read', 'stations:read', 'drivers:read', 'fleets:read', 'tokens:read'];
    for (const [page, needs] of pages) {
      expect(routeRefusal(page, viewer(...reads, ...needs)), page).toBeNull();
      for (const missing of needs) {
        const held = needs.filter((p) => p !== missing);
        expect(routeRefusal(page, viewer(...reads, ...held)), page).toBe('permission');
      }
    }
  });

  it('refuses a site-restricted operator the pricing of drivers and fleets, and new prices', () => {
    const viewer = {
      ...siteOperator,
      permissions: ['drivers:write', 'fleets:write', 'sites:write', 'pricing:write'],
    };
    expect(routeRefusal('/drivers/drv_1/pricing/add', viewer)).toBe('allSites');
    expect(routeRefusal('/fleets/flt_1/pricing/add', viewer)).toBe('allSites');
    expect(routeRefusal('/pricing/new', viewer)).toBe('allSites');
    expect(routeRefusal('/pricing/pgr_1/tariffs/new', viewer)).toBe('allSites');
    expect(routeRefusal('/sites/sit_1/pricing/add', viewer)).toBeNull();
  });

  it('counts a write permission as read', () => {
    expect(canOpenPath('/stations/sta_1', { ...finance, permissions: ['stations:write'] })).toBe(
      true,
    );
  });

  it('refuses a site-restricted operator the company-wide pages', () => {
    expect(routeRefusal('/invoices/inv_1', siteOperator)).toBe('allSites');
    expect(routeRefusal('/payments/received/rpy_1', siteOperator)).toBe('allSites');
    expect(routeRefusal('/stations/sta_1', siteOperator)).toBeNull();
  });

  it('opens a fleet user only its fleets and fleet invoices', () => {
    expect(routeRefusal('/fleets/flt_1?tab=billing', fleetUser)).toBeNull();
    expect(routeRefusal('/fleets/flt_2', fleetUser)).toBe('permission');
    expect(routeRefusal('/invoices/inv_1', fleetUser)).toBeNull();
    expect(routeRefusal('/sessions/ses_1', fleetUser)).toBe('permission');
    expect(routeRefusal('/drivers/drv_1', fleetUser)).toBe('permission');
  });

  it('refuses the Settings page to a person without a tab there', () => {
    const viewer = (permission: string, extra: Partial<ViewerAccess> = {}): ViewerAccess => ({
      ...finance,
      permissions: [permission],
      ...extra,
    });
    // The audit log would show the Finance Manager nothing in the History tab.
    expect(routeRefusal('/settings?tab=payment', finance)).toBe('permission');
    expect(routeRefusal('/settings?tab=payment', viewer('settings.payment:read'))).toBeNull();
    expect(routeRefusal('/settings', viewer('stations:read'))).toBe('permission');
    expect(
      routeRefusal('/settings', viewer('legalDocuments:read', { hasAllSiteAccess: false })),
    ).toBe('allSites');
    expect(routeRefusal('/settings', fleetUser)).toBeNull();
  });

  it('leaves pages without a rule to their own guards', () => {
    expect(routeRefusal('/profile', finance)).toBeNull();
  });
});

describe('canReadSource', () => {
  const viewer = (permissions: string[], extra: Partial<ViewerAccess> = {}): ViewerAccess => ({
    permissions,
    hasAllSiteAccess: true,
    isFleetUser: false,
    fleetIds: [],
    ...extra,
  });

  it('needs the page permission of the source, write counting as read', () => {
    expect(canReadSource('/sites', viewer([]))).toBe(false);
    expect(canReadSource('/sites', viewer(['sites:read']))).toBe(true);
    expect(canReadSource('/sites', viewer(['sites:write']))).toBe(true);
    expect(canReadSource('/stations', viewer(['sites:read']))).toBe(false);
  });

  it('opens no site, station or token source to a Finance Manager (D28: search only)', () => {
    expect(canReadSource('/sites', finance)).toBe(false);
    expect(canReadSource('/stations', finance)).toBe(false);
    expect(canReadSource('/sites', viewer(['sites:search']))).toBe(false);
    expect(canReadSource('/tokens', finance)).toBe(false);
    expect(canReadSource('/users', finance)).toBe(false);
  });

  it('needs every extra permission', () => {
    expect(canReadSource('/fleets', viewer(['fleets:read']), ['fleetCards:read'])).toBe(false);
    expect(
      canReadSource('/fleets', viewer(['fleets:read', 'fleetCards:read']), ['fleetCards:read']),
    ).toBe(true);
  });

  it('keeps the all-site rule for a site-restricted operator, not for a fleet user', () => {
    expect(canReadSource('/invoices', viewer(['invoices:read'], { hasAllSiteAccess: false }))).toBe(
      false,
    );
    expect(
      canReadSource(
        '/invoices',
        viewer(['invoices:read'], { hasAllSiteAccess: false, isFleetUser: true }),
      ),
    ).toBe(true);
  });

  it('ignores the fleet user page list: the API scopes the rows', () => {
    expect(canReadSource('/sessions', viewer(['sessions:read'], { isFleetUser: true }))).toBe(true);
  });

  it('opens a lookup to its search permission or the read, never to a fleet user', () => {
    expect(canUseLookup(['sites:search'], finance)).toBe(true);
    expect(canUseLookup(['stations:search'], viewer(['stations:read']))).toBe(true);
    expect(canUseLookup(['sites:search'], viewer(['stations:search']))).toBe(false);
    expect(canUseLookup(['sites:search'], viewer(['sites:search'], { isFleetUser: true }))).toBe(
      false,
    );
  });

  it('refuses a source that is not a page rule', () => {
    expect(() => canReadSource('/nope', viewer([]))).toThrow('No route access rule for /nope');
  });
});
