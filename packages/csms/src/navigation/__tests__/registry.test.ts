// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { Bell } from 'lucide-react';
import { permissionCatalog } from '@evtivity/lib/permissions';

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
  NAV_ENTRIES,
  PAYMENT_TERMINALS_NAV_ENABLED,
  paymentTerminalsNavVisible,
  visibleNavEntries,
  type NavEntry,
} from '../registry';

const ALL_ON = {
  roamingEnabled: true,
  pncEnabled: true,
  reservationEnabled: true,
  supportEnabled: true,
  fleetEnabled: true,
  aiInsightsEnabled: true,
  simEnabled: true,
  localControllerEnabled: true,
  paymentTerminalsEnabled: true,
  simsExist: true,
  reservationsShown: true,
};

describe('NAV_ENTRIES', () => {
  it('has unique routes and unique orders, listed in order', () => {
    expect(new Set(NAV_ENTRIES.map((e) => e.to)).size).toBe(NAV_ENTRIES.length);
    const orders = NAV_ENTRIES.map((e) => e.order);
    expect(new Set(orders).size).toBe(orders.length);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
  });
});

describe('visibleNavEntries', () => {
  it('sorts by order, accepts any permission of a list, and applies isVisible', () => {
    const entries: NavEntry[] = [
      { to: '/b', labelKey: 'nav.logs', icon: Bell, order: 2, requiredPermission: 'logs:read' },
      {
        to: '/a',
        labelKey: 'nav.audit',
        icon: Bell,
        order: 1,
        requiredPermission: ['audit:read', 'users:read'],
      },
      {
        to: '/c',
        labelKey: 'nav.users',
        icon: Bell,
        order: 3,
        requiredPermission: 'users:read',
        isVisible: (flags) => flags.fleetEnabled,
      },
    ];
    expect(
      visibleNavEntries(['users:write', 'logs:read'], ALL_ON, true, entries).map((e) => e.to),
    ).toEqual(['/a', '/b', '/c']);
    expect(
      visibleNavEntries(['users:read'], { ...ALL_ON, fleetEnabled: false }, true, entries).map(
        (e) => e.to,
      ),
    ).toEqual(['/a']);
    expect(visibleNavEntries([], ALL_ON, true, entries)).toEqual([]);
  });

  it('shows a fleet user only Dashboard, Fleets and Settings, whatever the permissions', () => {
    const all = [...permissionCatalog.all()];
    expect(visibleNavEntries(all, ALL_ON, false, NAV_ENTRIES, true).map((e) => e.to)).toEqual([
      '/',
      '/fleets',
      '/settings',
    ]);
    // Settings shows only with the API key read permission of the fleet user list.
    expect(
      visibleNavEntries(['fleets:read'], ALL_ON, false, NAV_ENTRIES, true).map((e) => e.to),
    ).toEqual(['/', '/fleets']);
    // The Dashboard entry needs fleets:read of a fleet user, dashboard:read of everyone else.
    expect(
      visibleNavEntries(['fleets:read'], ALL_ON, true, NAV_ENTRIES, false).map((e) => e.to),
    ).toEqual(['/fleets']);
    expect(
      visibleNavEntries(['settings.apiKeys:read'], ALL_ON, false, NAV_ENTRIES, true).map(
        (e) => e.to,
      ),
    ).toEqual(['/settings']);
    // The Fleets switch hides every entry of a fleet user.
    expect(
      visibleNavEntries(all, { ...ALL_ON, fleetEnabled: false }, false, NAV_ENTRIES, true),
    ).toEqual([]);
    expect(NAV_ENTRIES.filter((e) => e.fleetScope === true).map((e) => e.to)).toEqual([
      '/',
      '/fleets',
      '/settings',
    ]);
  });

  it('hides company-wide entries from a site-restricted user', () => {
    const entries: NavEntry[] = [
      {
        to: '/logs',
        labelKey: 'nav.logs',
        icon: Bell,
        order: 1,
        requiredPermission: 'logs:read',
        requiresAllSiteAccess: true,
      },
      {
        to: '/audit',
        labelKey: 'nav.audit',
        icon: Bell,
        order: 2,
        requiredPermission: 'audit:read',
      },
    ];
    const perms = ['logs:read', 'audit:read'];
    expect(visibleNavEntries(perms, ALL_ON, true, entries).map((e) => e.to)).toEqual([
      '/logs',
      '/audit',
    ]);
    expect(visibleNavEntries(perms, ALL_ON, false, entries).map((e) => e.to)).toEqual(['/audit']);
  });

  it('marks the logs entry as company-wide', () => {
    expect(NAV_ENTRIES.find((e) => e.to === '/logs')?.requiresAllSiteAccess).toBe(true);
  });
});

describe('AI Insights entry', () => {
  it('shows only while AI Insights are on, and no AI Inbox entry remains', () => {
    const on = visibleNavEntries(['aiInsights:read'], ALL_ON, true).map((e) => e.to);
    expect(on).toContain('/ai/insights');
    expect(NAV_ENTRIES.map((e) => e.to)).not.toContain('/ai/inbox');
    const off = visibleNavEntries(
      ['aiInsights:read'],
      { ...ALL_ON, aiInsightsEnabled: false },
      true,
    );
    expect(off.map((e) => e.to)).not.toContain('/ai/insights');
  });
});

describe('SIMs entry', () => {
  it('sits after Local Controllers, needs sims:read and shows only while the SIM features are on', () => {
    const order = NAV_ENTRIES.map((e) => e.to);
    expect(order.indexOf('/sims')).toBe(order.indexOf('/local-controllers') + 1);
    expect(visibleNavEntries(['sims:read'], ALL_ON, true).map((e) => e.to)).toContain('/sims');
    expect(visibleNavEntries(['stations:read'], ALL_ON, true).map((e) => e.to)).not.toContain(
      '/sims',
    );
    const off = visibleNavEntries(['sims:read'], { ...ALL_ON, simEnabled: false }, true);
    expect(off.map((e) => e.to)).not.toContain('/sims');
  });

  it('stays hidden until the caller may see a SIM', () => {
    const none = visibleNavEntries(['sims:read'], { ...ALL_ON, simsExist: false }, true);
    expect(none.map((e) => e.to)).not.toContain('/sims');
    const one = visibleNavEntries(['sims:read'], { ...ALL_ON, simsExist: true }, false);
    expect(one.map((e) => e.to)).toContain('/sims');
  });
});

describe('Reservations entry', () => {
  it('stays with reservations off while an open one is left', () => {
    const paths = (reservationsShown: boolean): string[] =>
      visibleNavEntries(
        ['reservations:read'],
        { ...ALL_ON, reservationEnabled: false, reservationsShown },
        true,
      ).map((e) => e.to);
    expect(paths(true)).toContain('/reservations');
    expect(paths(false)).not.toContain('/reservations');
  });
});

describe('Local Controllers entry', () => {
  it('sits directly below Stations', () => {
    const order = NAV_ENTRIES.map((e) => e.to);
    expect(order.indexOf('/local-controllers')).toBe(order.indexOf('/stations') + 1);
  });

  it('shows only while Local Controllers are on (off by default)', () => {
    const on = visibleNavEntries(['stations:read'], ALL_ON, true).map((e) => e.to);
    expect(on).toContain('/local-controllers');
    const off = visibleNavEntries(
      ['stations:read'],
      { ...ALL_ON, localControllerEnabled: false },
      true,
    ).map((e) => e.to);
    expect(off).not.toContain('/local-controllers');
    expect(off).toContain('/stations');
  });
});

describe('Payment Terminals entry', () => {
  it('is hidden from the menu while the feature is under development', () => {
    expect(PAYMENT_TERMINALS_NAV_ENABLED).toBe(false);
    const on = visibleNavEntries(['paymentTerminals:read'], ALL_ON, true).map((e) => e.to);
    expect(on).not.toContain('/payment-terminals');
  });

  it('sits after Pricing, needs paymentTerminals:read and shows only while the feature applies', () => {
    const order = NAV_ENTRIES.map((e) => e.to);
    expect(order.indexOf('/payment-terminals')).toBe(order.indexOf('/pricing') + 1);
    const entry = NAV_ENTRIES.find((e) => e.to === '/payment-terminals');
    expect(entry?.requiredPermission).toBe('paymentTerminals:read');
    expect(paymentTerminalsNavVisible(ALL_ON, true)).toBe(true);
    expect(paymentTerminalsNavVisible({ ...ALL_ON, paymentTerminalsEnabled: false }, true)).toBe(
      false,
    );
    expect(paymentTerminalsNavVisible(ALL_ON, false)).toBe(false);
  });
});

describe('Settings entry', () => {
  const shown = (permission: string, allSites: boolean): boolean =>
    visibleNavEntries([permission], ALL_ON, allSites).some((e) => e.to === '/settings');

  it('shows with every permission that opens a tab, and with no other', () => {
    for (const permission of ['legalDocuments:read', 'conformance:read']) {
      expect(shown(permission, true), permission).toBe(true);
    }
    expect(shown('settings.invoiceTemplates:read', true)).toBe(true);
    expect(shown('stations:write', true)).toBe(false);
    // The audit log alone shows neither settings nor messages nor documents.
    expect(shown('audit:read', true)).toBe(false);
    expect(shown('settings.conformance:read', true)).toBe(false);
  });

  it('hides from a user of some sites who has company-wide tabs only', () => {
    expect(shown('settings.system:read', false)).toBe(false);
    expect(shown('legalDocuments:read', false)).toBe(false);
    expect(shown('settings.firmware:read', false)).toBe(true);
  });
});

describe('Finance entries (discussion 80)', () => {
  const FINANCE_MANAGER = [
    'invoices:read',
    'invoices:write',
    'creditNotes:write',
    'payments:write',
    'reports:write',
    'sessions:read',
    'drivers:read',
    'fleets:read',
    'audit:read',
  ];

  it('shows the Dashboard with dashboard:read or invoices:read', () => {
    expect(visibleNavEntries(['invoices:read'], ALL_ON, true).map((e) => e.to)).toContain('/');
    expect(visibleNavEntries(['dashboard:read'], ALL_ON, true).map((e) => e.to)).toContain('/');
    expect(visibleNavEntries(['sessions:read'], ALL_ON, true).map((e) => e.to)).not.toContain('/');
  });

  it('puts Invoices after Payment Terminals and before Reports, with invoices:read and all-site access', () => {
    const order = NAV_ENTRIES.map((e) => e.to);
    expect(order.indexOf('/invoices')).toBe(order.indexOf('/payment-terminals') + 1);
    expect(order.indexOf('/reports')).toBeGreaterThan(order.indexOf('/invoices'));
    const entry = NAV_ENTRIES.find((e) => e.to === '/invoices');
    expect(entry?.requiredPermission).toBe('invoices:read');
    expect(entry?.labelKey).toBe('nav.invoices');
    expect(visibleNavEntries(['invoices:read'], ALL_ON, false).map((e) => e.to)).not.toContain(
      '/invoices',
    );
  });

  it('puts Payments right after Invoices, with payments:read and all-site access', () => {
    const order = NAV_ENTRIES.map((e) => e.to);
    expect(order.indexOf('/payments')).toBe(order.indexOf('/invoices') + 1);
    const entry = NAV_ENTRIES.find((e) => e.to === '/payments');
    expect(entry?.requiredPermission).toBe('payments:read');
    expect(entry?.labelKey).toBe('nav.payments');
    expect(visibleNavEntries(['payments:read'], ALL_ON, true).map((e) => e.to)).toContain(
      '/payments',
    );
    expect(visibleNavEntries(['payments:read'], ALL_ON, false).map((e) => e.to)).not.toContain(
      '/payments',
    );
    expect(visibleNavEntries(['invoices:read'], ALL_ON, true).map((e) => e.to)).not.toContain(
      '/payments',
    );
  });

  it('gives a Finance Manager the finance menu in sidebar order', () => {
    expect(visibleNavEntries(FINANCE_MANAGER, ALL_ON, true).map((e) => e.to)).toEqual([
      '/',
      '/sessions',
      '/drivers',
      '/fleets',
      '/invoices',
      '/payments',
      '/reports',
      '/audit',
    ]);
  });
});
