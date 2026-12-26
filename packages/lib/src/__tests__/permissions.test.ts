// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  hasPermission,
  isSubsetOf,
  hasAnySettingsPermission,
  createPermissionCatalog,
  permissionCatalog,
  PermissionCatalog,
  FLEET_USER_PERMISSIONS,
  FLEET_MANAGER_DEFAULTS,
  withinFleetUserPermissions,
  fleetUserPermissionsOutside,
  AI_MCP_USE_PERMISSION,
  FINANCE_DEFAULTS,
  FINANCE_ALLOWED,
  financeRolePermissionsOutside,
  withinFinanceRolePermissions,
  STATION_DATA_REPORT_TYPES,
  roleCeilings,
  ceilingsReachSiteSettings,
  ceilingsReachStationWrites,
  ceilingsReachStationData,
  reportTypeWithinCeilings,
} from '../permissions.js';
import {
  USER_ACCESS_SCOPES,
  FLEET_MANAGER_ROLE_NAME,
  FINANCE_ROLE_NAME,
  isUserAccessScope,
} from '../user-access-scope.js';

describe('hasPermission', () => {
  it('returns true when the exact permission is present', () => {
    expect(hasPermission(['stations:read', 'sites:read'], 'stations:read')).toBe(true);
  });

  it('returns false when the permission is not present', () => {
    expect(hasPermission(['stations:read'], 'sessions:read')).toBe(false);
  });

  it('returns false for empty permissions array', () => {
    expect(hasPermission([], 'stations:read')).toBe(false);
  });

  it('write implies read for the same resource', () => {
    expect(hasPermission(['stations:write'], 'stations:read')).toBe(true);
  });

  it('write implies read for settings resources', () => {
    expect(hasPermission(['settings.system:write'], 'settings.system:read')).toBe(true);
  });

  it('read does not imply write', () => {
    expect(hasPermission(['stations:read'], 'stations:write')).toBe(false);
  });

  it('write on one resource does not imply read on another', () => {
    expect(hasPermission(['stations:write'], 'sessions:read')).toBe(false);
  });

  it('handles non-read/write suffixes correctly', () => {
    expect(hasPermission(['custom:action'], 'custom:action')).toBe(true);
    expect(hasPermission(['custom:action'], 'custom:read')).toBe(false);
  });
});

describe('isSubsetOf', () => {
  it('returns true when subset is empty', () => {
    expect(isSubsetOf([], ['stations:read'])).toBe(true);
  });

  it('returns true when all subset permissions are in superset', () => {
    expect(
      isSubsetOf(['stations:read', 'sites:read'], ['stations:read', 'sites:read', 'sessions:read']),
    ).toBe(true);
  });

  it('returns false when a subset permission is missing', () => {
    expect(isSubsetOf(['stations:read', 'sessions:read'], ['stations:read'])).toBe(false);
  });

  it('accounts for write-implies-read when checking subset', () => {
    expect(isSubsetOf(['stations:read'], ['stations:write'])).toBe(true);
  });

  it('returns false when superset is empty and subset is not', () => {
    expect(isSubsetOf(['stations:read'], [])).toBe(false);
  });
});

describe('hasAnySettingsPermission', () => {
  it('returns true when user has a settings permission', () => {
    expect(hasAnySettingsPermission(['settings.system:read', 'stations:read'])).toBe(true);
  });

  it('returns false when user has no settings permissions', () => {
    expect(hasAnySettingsPermission(['stations:read', 'sessions:write'])).toBe(false);
  });

  it('returns false for empty permissions', () => {
    expect(hasAnySettingsPermission([])).toBe(false);
  });

  it('detects any settings prefix', () => {
    expect(hasAnySettingsPermission(['settings.apiKeys:write'])).toBe(true);
    expect(hasAnySettingsPermission(['settings.firmware:read'])).toBe(true);
  });
});

describe('built-in permission catalog', () => {
  const all = permissionCatalog.all();

  it('holds 48 resources with read and write each, plus site and station search', () => {
    expect(permissionCatalog.groups()).toHaveLength(48);
    expect(all).toHaveLength(98);
    expect(new Set(all).size).toBe(all.length);
  });

  it('lists every permission in resource:action format without wildcards', () => {
    for (const p of all) {
      expect(p).toMatch(/^[\w.]+:(read|write|search)$/);
      expect(p).not.toContain('*');
    }
  });

  it('gives every group its read and write permission, kind and label key', () => {
    for (const g of permissionCatalog.groups()) {
      const search = g.resource === 'sites' || g.resource === 'stations';
      expect(g.permissions).toEqual([
        ...(search ? [`${g.resource}:search`] : []),
        `${g.resource}:read`,
        `${g.resource}:write`,
      ]);
      expect(g.kind).toBe(g.resource.startsWith('settings.') ? 'settings' : 'page');
      expect(g.labelKey).toBe(`users.permissionGroups.${g.resource}`);
    }
  });

  it('lists all permissions in group order', () => {
    expect(all).toEqual(permissionCatalog.groups().flatMap((g) => [...g.permissions]));
  });

  it('knows its permissions and nothing else', () => {
    expect(permissionCatalog.isKnown('stations:read')).toBe(true);
    expect(permissionCatalog.isKnown('settings.payment:write')).toBe(true);
    expect(permissionCatalog.isKnown('stations:delete')).toBe(false);
    expect(permissionCatalog.isKnown('unknown:read')).toBe(false);
    expect(permissionCatalog.isKnown('')).toBe(false);
  });

  it('gives admin every permission', () => {
    expect(permissionCatalog.defaultsFor('admin')).toEqual(all);
  });

  it('gives operator operational access without settings or users:write', () => {
    const operator = permissionCatalog.defaultsFor('operator');
    expect(operator).toHaveLength(59);
    // Discussion 80 (D1): operators keep every invoice and credit note capability.
    for (const p of ['invoices:read', 'invoices:write', 'creditNotes:read', 'creditNotes:write']) {
      expect(operator).toContain(p);
    }
    // D12: the RFID card page moved off drivers:*; operators keep it.
    expect(operator).toContain('tokens:read');
    expect(operator).toContain('tokens:write');
    expect(operator).toContain('legalDocuments:read');
    expect(operator).not.toContain('legalDocuments:write');
    expect(operator).toContain('fleetCards:read');
    expect(operator).toContain('fleetCards:write');
    expect(operator).toContain('securityEvents:read');
    expect(operator).not.toContain('securityEvents:write');
    expect(operator).toContain('paymentTerminals:write');
    expect(operator).toContain('sims:read');
    expect(operator).toContain('sims:write');
    expect(operator).toContain('aiAssistant:read');
    expect(operator).toContain('aiAssistant:write');
    expect(operator).not.toContain('users:write');
    expect(operator.some((p) => p.startsWith('settings.'))).toBe(false);
    expect(operator).toContain('notifications:read');
    expect(operator).toContain('notifications:write');
    expect(operator).toContain('conformance:read');
    expect(operator).not.toContain('conformance:write');
    for (const p of operator) expect(permissionCatalog.isKnown(p)).toBe(true);
  });

  it('gives viewer read-only access to every page but AI usage, MCP, security events, credit notes and the fleet billing and member permissions', () => {
    const viewer = permissionCatalog.defaultsFor('viewer');
    const pageReads = permissionCatalog
      .groups()
      .filter((g) => g.kind === 'page')
      .map((g) => `${g.resource}:read`)
      .filter(
        (p) =>
          p !== 'aiUsage:read' &&
          p !== 'aiMcp:read' &&
          p !== 'securityEvents:read' &&
          p !== 'fleetBilling:read' &&
          p !== 'fleetMembers:read' &&
          p !== 'creditNotes:read',
      );
    expect([...viewer].sort()).toEqual([...pageReads].sort());
    // A viewer can read AI conversations but not chat (aiAssistant:write).
    expect(viewer).toContain('aiAssistant:read');
    expect(viewer).not.toContain('aiAssistant:write');
    // Station security events are for operators and admins only.
    expect(viewer).not.toContain('securityEvents:read');
    // The fleet billing profile permission is for fleet users an operator grants it to.
    expect(viewer).not.toContain('fleetBilling:read');
    // Operators manage fleet members through fleets:read and fleets:write.
    expect(viewer).not.toContain('fleetMembers:read');
    // Viewers read the legal documents and a driver's acceptances.
    expect(viewer).toContain('legalDocuments:read');
    expect(viewer).not.toContain('legalDocuments:write');
    // Discussion 80: viewers read invoices and the RFID card page, write nothing.
    expect(viewer).toContain('invoices:read');
    expect(viewer).toContain('tokens:read');
    expect(viewer).not.toContain('creditNotes:read');
    expect(viewer.some((p) => p.endsWith(':write'))).toBe(false);
  });

  it('gives any other role the operator defaults', () => {
    expect(permissionCatalog.defaultsFor('custom')).toEqual(
      permissionCatalog.defaultsFor('operator'),
    );
    expect(permissionCatalog.defaultsFor(undefined)).toEqual(
      permissionCatalog.defaultsFor('operator'),
    );
  });

  it('returns copies callers cannot use to change the catalog', () => {
    permissionCatalog.all().push('x:read');
    permissionCatalog.defaultsFor('operator').push('x:read');
    const [first] = permissionCatalog.groups();
    if (first != null) first.resource = 'changed';
    expect(permissionCatalog.all()).toHaveLength(98);
    expect(permissionCatalog.defaultsFor('operator')).toHaveLength(59);
    permissionCatalog.defaultsFor('fleet_manager').push('x:read');
    expect(permissionCatalog.defaultsFor('fleet_manager')).toHaveLength(10);
    permissionCatalog.defaultsFor('finance_manager').push('x:read');
    expect(permissionCatalog.defaultsFor('finance_manager')).toHaveLength(15);
    expect(permissionCatalog.groups()[0]?.resource).toBe('dashboard');
  });
});

describe('PermissionCatalog.register', () => {
  it('adds a resource with read and write, known and granted to admin', () => {
    const catalog = createPermissionCatalog();
    catalog.register({ resource: 'chargers', kind: 'page', labelKey: 'plugin.chargers' });
    expect(catalog.isKnown('chargers:read')).toBe(true);
    expect(catalog.isKnown('chargers:write')).toBe(true);
    expect(catalog.groups().at(-1)).toEqual({
      resource: 'chargers',
      kind: 'page',
      labelKey: 'plugin.chargers',
      permissions: ['chargers:read', 'chargers:write'],
    });
    expect(catalog.defaultsFor('admin')).toContain('chargers:write');
    expect(catalog.defaultsFor('operator')).not.toContain('chargers:read');
    expect(permissionCatalog.isKnown('chargers:read')).toBe(false);
  });

  it('adds a settings resource', () => {
    const catalog = new PermissionCatalog();
    catalog.register({ resource: 'settings.plugin', kind: 'settings', labelKey: 'plugin.tab' });
    expect(catalog.all()).toEqual(['settings.plugin:read', 'settings.plugin:write']);
  });

  it('refuses a duplicate resource', () => {
    const catalog = createPermissionCatalog();
    expect(() => {
      catalog.register({ resource: 'stations', kind: 'page', labelKey: 'x' });
    }).toThrow('already registered');
  });

  it('refuses a kind that does not match the settings prefix', () => {
    const catalog = new PermissionCatalog();
    expect(() => {
      catalog.register({ resource: 'settings.plugin', kind: 'page', labelKey: 'x' });
    }).toThrow('does not match kind');
    expect(() => {
      catalog.register({ resource: 'plugin', kind: 'settings', labelKey: 'x' });
    }).toThrow('does not match kind');
  });

  it('refuses a resource name that is not a plain identifier', () => {
    const catalog = new PermissionCatalog();
    for (const resource of ['', 'a:b', 'a*', 'Plugin', 'a.b', 'settings.', 'a b']) {
      expect(() => {
        catalog.register({ resource, kind: 'page', labelKey: 'x' });
      }).toThrow('Invalid permission resource');
    }
  });
});

describe('AI roadmap permissions (TC-AI-C-12)', () => {
  it('registers the insight group: operators read and write, viewers read', () => {
    expect(permissionCatalog.isKnown('aiInsights:read')).toBe(true);
    expect(permissionCatalog.isKnown('aiInsights:write')).toBe(true);
    const operator = permissionCatalog.defaultsFor('operator');
    expect(operator).toContain('aiInsights:read');
    expect(operator).toContain('aiInsights:write');
    const viewer = permissionCatalog.defaultsFor('viewer');
    expect(viewer).toContain('aiInsights:read');
    expect(viewer).not.toContain('aiInsights:write');
  });

  it('TC-AI-IA-06 registers the usage and MCP groups, and no AI Inbox proposal permission', () => {
    expect(permissionCatalog.isKnown('aiProposals:read')).toBe(false);
    expect(permissionCatalog.isKnown('aiProposals:write')).toBe(false);
    for (const p of ['aiUsage:read', 'aiMcp:read', 'aiMcp:write']) {
      expect(permissionCatalog.isKnown(p)).toBe(true);
    }
    expect(AI_MCP_USE_PERMISSION).toBe('aiMcp:read');
  });

  it('gives operators every AI permission but aiUsage:write, viewers no usage or MCP', () => {
    const operator = permissionCatalog.defaultsFor('operator');
    expect(operator.filter((p) => /^ai(Usage|Mcp):/.test(p)).sort()).toEqual([
      'aiMcp:read',
      'aiMcp:write',
      'aiUsage:read',
    ]);
    const viewer = permissionCatalog.defaultsFor('viewer');
    expect(viewer.filter((p) => /^ai(Usage|Mcp):/.test(p))).toEqual([]);
  });
});

describe('fleet user permissions', () => {
  it('lists the eleven fleet user permissions, all in the catalog', () => {
    expect([...FLEET_USER_PERMISSIONS]).toEqual([
      'fleets:read',
      'sessions:read',
      'payments:read',
      'invoices:read',
      'fleetCards:read',
      'fleetCards:write',
      'fleetBilling:write',
      'fleetMembers:read',
      'fleetMembers:write',
      'settings.apiKeys:read',
      'settings.apiKeys:write',
    ]);
    for (const p of FLEET_USER_PERMISSIONS) expect(permissionCatalog.isKnown(p)).toBe(true);
  });

  it('gives the fleet_manager role the fleet user permissions but the billing profile, as a copy', () => {
    expect(FLEET_MANAGER_ROLE_NAME).toBe('fleet_manager');
    const defaults = permissionCatalog.defaultsFor(FLEET_MANAGER_ROLE_NAME);
    expect(defaults).toEqual([...FLEET_MANAGER_DEFAULTS]);
    expect(defaults).not.toContain('fleetBilling:write');
    defaults.push('stations:read');
    expect(permissionCatalog.defaultsFor('fleet_manager')).toEqual(
      FLEET_USER_PERMISSIONS.filter((p) => p !== 'fleetBilling:write'),
    );
  });

  it('accepts permissions inside the list, an empty list included', () => {
    expect(withinFleetUserPermissions([])).toBe(true);
    expect(withinFleetUserPermissions(['fleets:read', 'fleetCards:write'])).toBe(true);
    expect(withinFleetUserPermissions([...FLEET_USER_PERMISSIONS])).toBe(true);
    expect(fleetUserPermissionsOutside(['fleetCards:read', 'payments:read'])).toEqual([]);
    expect(withinFleetUserPermissions(['settings.apiKeys:read', 'settings.apiKeys:write'])).toBe(
      true,
    );
    expect(withinFleetUserPermissions(['fleets:read', 'fleetBilling:write'])).toBe(true);
  });

  it('refuses every write outside fleet cards and every other permission', () => {
    const refused = [
      'fleets:write',
      'sessions:write',
      'payments:write',
      'fleetBilling:read',
      'stations:read',
      'drivers:read',
      'tokens:read',
      'invoices:write',
      'creditNotes:write',
      'settings.system:read',
      'settings.security:write',
      'users:read',
      'unknown:read',
    ];
    for (const p of refused) expect(withinFleetUserPermissions(['fleets:read', p])).toBe(false);
    expect(fleetUserPermissionsOutside(['fleets:read', ...refused])).toEqual(refused);
  });
});

describe('finance manager role (discussion 80)', () => {
  const expected = [
    // Site and station search only (D28).
    'sites:search',
    'stations:search',
    'invoices:read',
    'invoices:write',
    'creditNotes:read',
    'creditNotes:write',
    'payments:read',
    'payments:write',
    'reports:read',
    'reports:write',
    'sessions:read',
    'drivers:read',
    'fleets:read',
    'fleetBilling:read',
    'audit:read',
  ];

  it('gives the finance_manager role the finance defaults, as a copy', () => {
    expect(FINANCE_ROLE_NAME).toBe('finance_manager');
    expect([...FINANCE_DEFAULTS].sort()).toEqual([...expected].sort());
    const defaults = permissionCatalog.defaultsFor(FINANCE_ROLE_NAME);
    expect(defaults).toEqual([...FINANCE_DEFAULTS]);
    for (const p of defaults) expect(permissionCatalog.isKnown(p)).toBe(true);
  });

  it('I8: allows exactly the finance permissions and nothing else', () => {
    expect([...FINANCE_ALLOWED].sort()).toEqual([...expected].sort());
    expect(financeRolePermissionsOutside([...expected])).toEqual([]);
    expect(financeRolePermissionsOutside([])).toEqual([]);
    const outside = permissionCatalog.all().filter((p) => !expected.includes(p));
    expect(financeRolePermissionsOutside(outside)).toEqual(outside);
    expect(financeRolePermissionsOutside(['invoices:read', 'unknown:read'])).toEqual([
      'unknown:read',
    ]);
  });

  it('I8: cuts stored permissions to the finance allow-list', () => {
    expect(
      withinFinanceRolePermissions([
        'invoices:read',
        'stations:write',
        'tokens:read',
        'audit:read',
      ]),
    ).toEqual(['invoices:read', 'audit:read']);
    expect(withinFinanceRolePermissions([...expected])).toEqual([...expected]);
  });

  it('I8: refuses every exclusion the discussion names', () => {
    const named = [
      // Sites, Stations and Station Units: no read either
      'sites:read',
      'sites:write',
      'stations:read',
      'stations:write',
      // Starting and stopping sessions
      'sessions:write',
      'loadManagement:read',
      'loadManagement:write',
      'smartCharging:read',
      'smartCharging:write',
      // Tariffs
      'pricing:read',
      'pricing:write',
      // RFID cards and driver accounts (D12)
      'drivers:write',
      'tokens:read',
      'tokens:write',
      // Memberships
      'fleetCards:read',
      'fleetCards:write',
      'fleetMembers:read',
      'fleetMembers:write',
      'fleets:write',
      // Operator accounts and permissions
      'users:read',
      'users:write',
    ];
    const settings = permissionCatalog.all().filter((p) => p.startsWith('settings.'));
    expect(settings.length).toBeGreaterThan(0);
    for (const p of [...named, ...settings]) {
      expect(FINANCE_ALLOWED).not.toContain(p);
      expect(permissionCatalog.defaultsFor(FINANCE_ROLE_NAME)).not.toContain(p);
      expect(financeRolePermissionsOutside([p])).toEqual([p]);
    }
  });

  it('gives the fleet manager invoice reads and no other finance permission', () => {
    const defaults = permissionCatalog.defaultsFor(FLEET_MANAGER_ROLE_NAME);
    expect(defaults).toContain('invoices:read');
    expect(defaults).not.toContain('invoices:write');
    expect(defaults.some((p) => p.startsWith('creditNotes:'))).toBe(false);
    expect(defaults.some((p) => p.startsWith('tokens:'))).toBe(false);
  });
});

describe('user access scopes', () => {
  it('knows sites and fleets only', () => {
    expect([...USER_ACCESS_SCOPES]).toEqual(['sites', 'fleets']);
    expect(isUserAccessScope('sites')).toBe(true);
    expect(isUserAccessScope('fleets')).toBe(true);
    expect(isUserAccessScope('all')).toBe(false);
    expect(isUserAccessScope(null)).toBe(false);
  });
});

describe('station data reports and the role ceiling', () => {
  const stationTypes = [
    'utilization',
    'energy',
    'stationHealth',
    'sessions',
    'sustainability',
    'driverActivity',
    'tariffUsage',
    'nevi',
  ];

  it('lists every station and session report type and NEVI', () => {
    expect([...STATION_DATA_REPORT_TYPES].sort()).toEqual([...stationTypes].sort());
  });

  it('maps the role to its ceilings', () => {
    expect(roleCeilings({ fleetUser: false, financeRole: false })).toEqual([]);
    expect(roleCeilings({ fleetUser: false, financeRole: true })).toEqual([FINANCE_ALLOWED]);
    expect(roleCeilings({ fleetUser: true, financeRole: false })).toEqual([FLEET_USER_PERMISSIONS]);
    expect(roleCeilings({ fleetUser: true, financeRole: true })).toEqual([
      FLEET_USER_PERMISSIONS,
      FINANCE_ALLOWED,
    ]);
  });

  it('reaches station data without a ceiling or under a ceiling with a station permission', () => {
    expect(ceilingsReachStationData([])).toBe(true);
    expect(ceilingsReachStationData([['stations:read', 'reports:read']])).toBe(true);
    expect(ceilingsReachStationData([['stations:write']])).toBe(true);
  });

  it('never reaches station data under the Finance Manager or fleet user ceiling', () => {
    expect(ceilingsReachStationData([FINANCE_ALLOWED])).toBe(false);
    expect(ceilingsReachStationData([['stations:read'], FINANCE_ALLOWED])).toBe(false);
    expect(ceilingsReachStationData([FLEET_USER_PERMISSIONS])).toBe(false);
    expect(ceilingsReachStationData([FLEET_USER_PERMISSIONS, FINANCE_ALLOWED])).toBe(false);
  });

  it('reaches site payment settings only without a ceiling or under one with sites:write (AZ-M2)', () => {
    expect(ceilingsReachSiteSettings([])).toBe(true);
    expect(ceilingsReachSiteSettings([['sites:write']])).toBe(true);
    expect(ceilingsReachSiteSettings([['sites:read']])).toBe(false);
    expect(ceilingsReachSiteSettings([FINANCE_ALLOWED])).toBe(false);
    expect(ceilingsReachSiteSettings([FLEET_USER_PERMISSIONS])).toBe(false);
  });

  it('reaches station control only without a ceiling or under one with stations:write (AZ-1)', () => {
    expect(ceilingsReachStationWrites([])).toBe(true);
    expect(ceilingsReachStationWrites([['stations:write']])).toBe(true);
    expect(ceilingsReachStationWrites([['stations:read']])).toBe(false);
    expect(ceilingsReachStationWrites([FINANCE_ALLOWED])).toBe(false);
    expect(ceilingsReachStationWrites([FLEET_USER_PERMISSIONS])).toBe(false);
  });

  it('gives the revenue report to a Finance Manager, never to a fleet user', () => {
    const finance = roleCeilings({ fleetUser: false, financeRole: true });
    const fleet = roleCeilings({ fleetUser: true, financeRole: false });
    const both = roleCeilings({ fleetUser: true, financeRole: true });
    expect(reportTypeWithinCeilings('revenue', [])).toBe(true);
    expect(reportTypeWithinCeilings('revenue', finance)).toBe(true);
    expect(reportTypeWithinCeilings('revenue', fleet)).toBe(false);
    expect(reportTypeWithinCeilings('revenue', both)).toBe(false);
  });

  it('refuses a station data report type only under a ceiling without station data', () => {
    const finance = roleCeilings({ fleetUser: false, financeRole: true });
    const fleet = roleCeilings({ fleetUser: true, financeRole: false });
    const none = roleCeilings({ fleetUser: false, financeRole: false });
    for (const type of stationTypes) {
      expect(reportTypeWithinCeilings(type, finance)).toBe(false);
      expect(reportTypeWithinCeilings(type, fleet)).toBe(false);
      expect(reportTypeWithinCeilings(type, none)).toBe(true);
    }
    for (const type of ['invoices', 'receivedPayments', 'refunds', 'unknown']) {
      expect(reportTypeWithinCeilings(type, finance)).toBe(true);
      expect(reportTypeWithinCeilings(type, fleet)).toBe(true);
      expect(reportTypeWithinCeilings(type, none)).toBe(true);
    }
  });
});

describe('site and station search permissions (D28, owner decision 2026-12-13)', () => {
  it('are known, and read or write implies search, never the other way', () => {
    for (const resource of ['sites', 'stations']) {
      expect(permissionCatalog.isKnown(`${resource}:search`)).toBe(true);
      expect(hasPermission([`${resource}:read`], `${resource}:search`)).toBe(true);
      expect(hasPermission([`${resource}:write`], `${resource}:search`)).toBe(true);
      expect(hasPermission([`${resource}:search`], `${resource}:read`)).toBe(false);
      expect(hasPermission([`${resource}:search`], `${resource}:write`)).toBe(false);
    }
    expect(hasPermission(['stations:read'], 'sites:search')).toBe(false);
    expect(permissionCatalog.isKnown('drivers:search')).toBe(false);
  });

  it('adds a search permission only to a group registered with it', () => {
    const catalog = createPermissionCatalog();
    catalog.register({ resource: 'gadgets', kind: 'page', labelKey: 'x', search: true });
    expect(catalog.isKnown('gadgets:search')).toBe(true);
    expect(catalog.isKnown('drivers:search')).toBe(false);
  });

  it('gives the Finance Manager search, never the read, and no other built-in role', () => {
    expect(FINANCE_ALLOWED).toContain('sites:search');
    expect(FINANCE_ALLOWED).toContain('stations:search');
    expect(FINANCE_ALLOWED).not.toContain('sites:read');
    expect(FINANCE_ALLOWED).not.toContain('stations:read');
    for (const role of ['operator', 'viewer', 'fleet_manager']) {
      expect(permissionCatalog.defaultsFor(role)).not.toContain('sites:search');
      expect(permissionCatalog.defaultsFor(role)).not.toContain('stations:search');
    }
    expect(FLEET_USER_PERMISSIONS).not.toContain('sites:search');
  });

  it('keeps station data out of reach of stations:search alone', () => {
    expect(ceilingsReachStationData([['stations:search']])).toBe(false);
    expect(ceilingsReachSiteSettings([['sites:search']])).toBe(false);
    expect(ceilingsReachStationWrites([['stations:search']])).toBe(false);
  });
});
