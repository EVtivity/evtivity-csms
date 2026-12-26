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

  it('leaves pages without a rule to their own guards', () => {
    expect(routeRefusal('/settings?tab=payment', finance)).toBeNull();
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
