// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Permission catalog for the CSMS.
 * Format: `resource:action` where action is `read` or `write`, plus `search` for sites
 * and stations (the names-only picker lookups).
 * Write implies read for the same resource, and read implies search.
 */

import { FINANCE_ROLE_NAME, FLEET_MANAGER_ROLE_NAME } from './user-access-scope.js';

export type PermissionAction = 'read' | 'write' | 'search';

/** A page permission guards a CSMS page, a settings permission a Settings tab. */
export type PermissionKind = 'page' | 'settings';

/** One resource of the catalog with its read and write permissions. */
export interface PermissionGroup {
  /** The resource part of the permissions, e.g. `stations` or `settings.payment`. */
  resource: string;
  kind: PermissionKind;
  /** CSMS locale key of the group label. */
  labelKey: string;
  /**
   * `<resource>:read` and `<resource>:write`, preceded by `<resource>:search` for a
   * resource with a names-only lookup (sites, stations).
   */
  permissions: readonly string[];
}

/** What a caller registers: the permissions follow from the resource. */
export interface PermissionGroupDefinition {
  resource: string;
  kind: PermissionKind;
  labelKey: string;
  /** Adds `<resource>:search`: searching the resource's names without reading it. */
  search?: boolean | undefined;
}

const BUILT_IN_GROUPS = [
  { resource: 'dashboard', kind: 'page' },
  // stations:search: the names-only station lookup of the pickers, no Stations page.
  { resource: 'stations', kind: 'page', search: true },
  { resource: 'sims', kind: 'page' },
  { resource: 'paymentTerminals', kind: 'page' },
  // sites:search: the names-only site lookup of the pickers, no Sites page.
  { resource: 'sites', kind: 'page', search: true },
  { resource: 'sessions', kind: 'page' },
  { resource: 'drivers', kind: 'page' },
  // The RFID card (Tokens) page and its routes: read lists the cards, write adds,
  // edits, imports and deactivates them. Driver accounts stay on drivers.
  { resource: 'tokens', kind: 'page' },
  { resource: 'fleets', kind: 'page' },
  // RFID cards a fleet owns: read lists them, write adds, assigns and deactivates them.
  { resource: 'fleetCards', kind: 'page' },
  // A fleet's billing profile edited by its fleet users: invoice contacts, the
  // company name and address, the VAT ID and the invoice language. Operators
  // edit the whole profile with fleets:write and payments:write.
  { resource: 'fleetBilling', kind: 'page' },
  // A fleet user's members: read lists the fleet's invitations, write invites
  // drivers, revokes invitations and removes members. Operators use fleets.
  { resource: 'fleetMembers', kind: 'page' },
  { resource: 'reservations', kind: 'page' },
  { resource: 'support', kind: 'page' },
  { resource: 'payments', kind: 'page' },
  // Invoices and member invoices: read lists, views, prints and downloads them;
  // write generates, voids and resends them.
  { resource: 'invoices', kind: 'page' },
  // Credit notes: write issues a credit note for an invoice (with invoices:read).
  // Credit notes are read as invoices, so creditNotes:read is in the catalog unused.
  { resource: 'creditNotes', kind: 'page' },
  { resource: 'pricing', kind: 'page' },
  { resource: 'roaming', kind: 'page' },
  { resource: 'smartCharging', kind: 'page' },
  { resource: 'certificates', kind: 'page' },
  { resource: 'conformance', kind: 'page' },
  { resource: 'reports', kind: 'page' },
  { resource: 'sustainability', kind: 'page' },
  { resource: 'loadManagement', kind: 'page' },
  { resource: 'notifications', kind: 'page' },
  { resource: 'logs', kind: 'page' },
  { resource: 'securityEvents', kind: 'page' },
  { resource: 'users', kind: 'page' },
  { resource: 'audit', kind: 'page' },
  { resource: 'maintenance', kind: 'page' },
  // Chatting with the AI assistant. Configuring AI stays settings.ai.
  { resource: 'aiAssistant', kind: 'page' },
  // Automatic insights: read them; write regenerates, dismisses or rates them,
  // and confirms or rejects the action an insight carries.
  { resource: 'aiInsights', kind: 'page' },
  // AI token usage and budgets. Own usage needs only aiAssistant:read.
  { resource: 'aiUsage', kind: 'page' },
  // MCP server access for API keys (`AI_MCP_USE_PERMISSION`).
  { resource: 'aiMcp', kind: 'page' },
  // The driver legal documents: read the versions, write publishes a version
  // or changes what drivers must do with a document.
  { resource: 'legalDocuments', kind: 'page' },
  { resource: 'settings.system', kind: 'settings' },
  { resource: 'settings.notification', kind: 'settings' },
  { resource: 'settings.payment', kind: 'settings' },
  { resource: 'settings.invoiceTemplates', kind: 'settings' },
  { resource: 'settings.integrations', kind: 'settings' },
  { resource: 'settings.security', kind: 'settings' },
  { resource: 'settings.apiKeys', kind: 'settings' },
  { resource: 'settings.firmware', kind: 'settings' },
  { resource: 'settings.stationConfig', kind: 'settings' },
  { resource: 'settings.smartCharging', kind: 'settings' },
  { resource: 'settings.ai', kind: 'settings' },
  { resource: 'settings.conformance', kind: 'settings' },
] as const satisfies readonly { resource: string; kind: PermissionKind; search?: true }[];

type BuiltInResource = (typeof BUILT_IN_GROUPS)[number]['resource'];

type SearchResource = Extract<(typeof BUILT_IN_GROUPS)[number], { search: true }>['resource'];

/** A built-in permission. Registered permissions are plain strings. */
export type Permission = `${BuiltInResource}:${'read' | 'write'}` | `${SearchResource}:search`;

/** Operator gets operational read/write but no settings, no users:write. */
const OPERATOR_DEFAULTS: readonly Permission[] = [
  'dashboard:read',
  'dashboard:write',
  'stations:read',
  'stations:write',
  'sims:read',
  'sims:write',
  'paymentTerminals:read',
  'paymentTerminals:write',
  'sites:read',
  'sites:write',
  'sessions:read',
  'sessions:write',
  'drivers:read',
  'drivers:write',
  'tokens:read',
  'tokens:write',
  'legalDocuments:read',
  'fleets:read',
  'fleets:write',
  'fleetCards:read',
  'fleetCards:write',
  'reservations:read',
  'reservations:write',
  'support:read',
  'support:write',
  'payments:read',
  'payments:write',
  'invoices:read',
  'invoices:write',
  'creditNotes:read',
  'creditNotes:write',
  'pricing:read',
  'pricing:write',
  'roaming:read',
  'roaming:write',
  'smartCharging:read',
  'smartCharging:write',
  'certificates:read',
  'certificates:write',
  'conformance:read',
  'notifications:read',
  'notifications:write',
  'loadManagement:read',
  'loadManagement:write',
  'logs:read',
  'securityEvents:read',
  'reports:read',
  'sustainability:read',
  'users:read',
  'audit:read',
  'maintenance:read',
  'maintenance:write',
  'aiAssistant:read',
  'aiAssistant:write',
  'aiInsights:read',
  'aiInsights:write',
  'aiUsage:read',
  'aiMcp:read',
  'aiMcp:write',
];

/** Viewer gets read-only access to operational pages. No write, no settings. */
const VIEWER_DEFAULTS: readonly Permission[] = [
  'dashboard:read',
  'stations:read',
  'sims:read',
  'paymentTerminals:read',
  'sites:read',
  'sessions:read',
  'drivers:read',
  'tokens:read',
  'legalDocuments:read',
  'fleets:read',
  'fleetCards:read',
  'reservations:read',
  'support:read',
  'payments:read',
  'invoices:read',
  'pricing:read',
  'roaming:read',
  'smartCharging:read',
  'certificates:read',
  'conformance:read',
  'notifications:read',
  'loadManagement:read',
  'logs:read',
  'reports:read',
  'sustainability:read',
  'users:read',
  'audit:read',
  'maintenance:read',
  'aiAssistant:read',
  'aiInsights:read',
];

/**
 * The most a fleet user (access scope `fleets`) and each of its API keys may hold: its
 * fleets, their sessions and invoices, the fleet RFID cards, the fleet members (invitations
 * and removal) and its own API keys. Anything else, the write permissions of fleets,
 * sessions and payments included, is refused.
 */
export const FLEET_USER_PERMISSIONS: readonly Permission[] = [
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
];

/**
 * The permissions a new user of the Fleet Manager role starts with: the fleet
 * user list without the billing profile, which an operator grants on purpose.
 */
export const FLEET_MANAGER_DEFAULTS: readonly Permission[] = FLEET_USER_PERMISSIONS.filter(
  (p) => p !== 'fleetBilling:write',
);

/**
 * The permissions of the list a fleet user may not hold. Write implies read, so a write
 * of the list covers its read; no other permission is allowed.
 */
export function fleetUserPermissionsOutside(permissions: readonly string[]): string[] {
  const allowed = new Set<string>(FLEET_USER_PERMISSIONS);
  return permissions.filter((p) => !allowed.has(p));
}

/** True when every permission is one a fleet user may hold. */
export function withinFleetUserPermissions(permissions: readonly string[]): boolean {
  return fleetUserPermissionsOutside(permissions).length === 0;
}

/**
 * The permissions a new user of the Finance Manager role starts with: invoices, credit
 * notes, payments and reports, plus reading the sessions, drivers, fleets and fleet
 * billing details an invoice refers to, and the audit log. No site or station read:
 * `sites:search` and `stations:search` (D28) let its
 * site and station filters search the names-only lookups, nothing more.
 */
export const FINANCE_DEFAULTS: readonly Permission[] = [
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

/**
 * The most a Finance Manager user may hold (I8). Site and station search only (D28): no
 * site or station read or write, session control, load management, smart charging,
 * tariff, RFID card, fleet card or member, settings, user or role permission.
 */
export const FINANCE_ALLOWED: readonly Permission[] = FINANCE_DEFAULTS;

/** The permissions of the list a Finance Manager user may not hold. */
export function financeRolePermissionsOutside(permissions: readonly string[]): string[] {
  const allowed = new Set<string>(FINANCE_ALLOWED);
  return permissions.filter((p) => !allowed.has(p));
}

/**
 * The permissions a Finance Manager user acts with: only those of the finance
 * allow-list, whatever its stored rows hold (I8).
 */
export function withinFinanceRolePermissions(permissions: readonly string[]): string[] {
  const allowed = new Set<string>(FINANCE_ALLOWED);
  return permissions.filter((p) => allowed.has(p));
}

/**
 * The report types that hold station data: every station and session report and NEVI.
 * The NEVI routes (`/v1/nevi/*`) hold the same data. The revenue report is not one: per day
 * and per site it adds up what the session list shows of each session (site, energy, cost,
 * tax, electricity cost), so it follows the money permission (`reportTypeWithinCeilings`).
 */
export const STATION_DATA_REPORT_TYPES: readonly string[] = [
  'utilization',
  'energy',
  'stationHealth',
  'sessions',
  'sustainability',
  'driverActivity',
  'tariffUsage',
  'nevi',
];

/** Which role ceilings cut a user's permissions (see `roleCeilings`). */
export interface RoleCeilingFlags {
  /** The user reaches only its fleets (access scope `fleets`). */
  fleetUser: boolean;
  /** The user holds the Finance Manager role. */
  financeRole: boolean;
}

/**
 * The most a user may hold for its role, as lists: the fleet user list for a fleet user,
 * the finance allow-list for a Finance Manager user, none for every other user.
 */
export function roleCeilings(flags: RoleCeilingFlags): readonly (readonly Permission[])[] {
  const ceilings: (readonly Permission[])[] = [];
  if (flags.fleetUser) ceilings.push(FLEET_USER_PERMISSIONS);
  if (flags.financeRole) ceilings.push(FINANCE_ALLOWED);
  return ceilings;
}

/**
 * The permissions a user acts with under these role ceilings: only those every ceiling
 * holds, whatever its stored rows hold. The same cut as the API's effective permissions,
 * for code that reads stored rows without a request (the worker's report schedules).
 */
export function withinRoleCeilings(
  permissions: readonly string[],
  ceilings: readonly (readonly string[])[],
): string[] {
  return permissions.filter((p) => ceilings.every((ceiling) => ceiling.includes(p)));
}

/**
 * Whether a user under these role ceilings may reach station data: only when every
 * ceiling allows `stations:read` or `stations:write` (`stations:search` reaches names
 * only). The Finance Manager ceiling and the fleet user list hold neither, so their users never get a station data report, the NEVI routes or
 * station side audit history, whatever permissions they hold. This is the role ceiling
 * only: the caller's own permissions (`reports:*` and the type's required permissions)
 * still apply.
 */
export function ceilingsReachStationData(ceilings: readonly (readonly string[])[]): boolean {
  return ceilings.every((ceiling) =>
    ceiling.some((p) => p === 'stations:read' || p === 'stations:write'),
  );
}

/**
 * Whether a user under these role ceilings may change a site's payment provider or payout
 * settings: only when every ceiling allows `sites:write`. The Finance Manager ceiling
 * holds no site permission, so it records and assigns payments but never redirects a
 * site's payouts (review AZ-M2).
 */
export function ceilingsReachSiteSettings(ceilings: readonly (readonly string[])[]): boolean {
  return ceilings.every((ceiling) => ceiling.includes('sites:write'));
}

/**
 * Whether a user under these role ceilings may change station data or make a station
 * start charging outside the station routes: only when every ceiling allows
 * `stations:write`. The Finance Manager ceiling holds no station permission, so it never
 * starts an ad hoc payment session (review AZ-1) and never changes NEVI station data or
 * excluded downtime.
 */
export function ceilingsReachStationWrites(ceilings: readonly (readonly string[])[]): boolean {
  return ceilings.every((ceiling) => ceiling.includes('stations:write'));
}

/**
 * Whether a user under these role ceilings may change a driver's account: its saved payment
 * methods and the hold placed on its credit card for a session. Only when every ceiling
 * allows `drivers:write`. The Finance Manager ceiling holds `drivers:read` only, so it
 * moves ledger money but never changes or charges a driver's saved credit cards (review
 * AZ-2). The fleet user list holds no `payments:write`, so its users are unchanged.
 */
export function ceilingsReachDriverAccounts(ceilings: readonly (readonly string[])[]): boolean {
  return ceilings.every((ceiling) => ceiling.includes('drivers:write'));
}

/**
 * Whether a user under these role ceilings may produce or read reports of the type:
 * a station data type (`STATION_DATA_REPORT_TYPES`) needs ceilings that reach station data,
 * the revenue report ceilings that hold reports and payments (the Finance Manager,
 * never a fleet user).
 */
export function reportTypeWithinCeilings(
  reportType: string,
  ceilings: readonly (readonly string[])[],
): boolean {
  if (reportType === 'revenue') {
    return ceilings.every((c) => c.includes('reports:read') && c.includes('payments:read'));
  }
  return !STATION_DATA_REPORT_TYPES.includes(reportType) || ceilingsReachStationData(ceilings);
}

/**
 * The scope an API key needs to call the MCP server (the plan's `aiMcp:use`).
 * Permissions are read and write pairs, so using MCP is `aiMcp:read`;
 * `aiMcp:write` implies it.
 */
export const AI_MCP_USE_PERMISSION: Permission = 'aiMcp:read';

const RESOURCE_PATTERN = /^(settings\.)?[a-z][a-zA-Z0-9]*$/;

/** The permissions a role may be granted, grouped by resource for the permission editor. */
export class PermissionCatalog {
  private readonly groupList: PermissionGroup[] = [];
  private readonly known = new Set<string>();

  /**
   * Adds a resource with its read and write permissions (and its search permission when
   * `search` is set). Throws on a duplicate or bad name.
   */
  register(definition: PermissionGroupDefinition): void {
    const { resource, kind, labelKey, search } = definition;
    if (!RESOURCE_PATTERN.test(resource)) {
      throw new Error(`Invalid permission resource "${resource}"`);
    }
    // Settings permissions keep the `settings.` prefix: hasAnySettingsPermission relies on it.
    if (resource.startsWith('settings.') !== (kind === 'settings')) {
      throw new Error(`Permission resource "${resource}" does not match kind "${kind}"`);
    }
    if (this.groupList.some((g) => g.resource === resource)) {
      throw new Error(`Permission resource "${resource}" is already registered`);
    }
    const permissions =
      search === true
        ? [`${resource}:search`, `${resource}:read`, `${resource}:write`]
        : [`${resource}:read`, `${resource}:write`];
    this.groupList.push({ resource, kind, labelKey, permissions });
    for (const p of permissions) this.known.add(p);
  }

  /** True when the permission is in the catalog. */
  isKnown(permission: string): boolean {
    return this.known.has(permission);
  }

  /** Every permission, in group order. */
  all(): string[] {
    return this.groupList.flatMap((g) => [...g.permissions]);
  }

  /** The groups in registration order. */
  groups(): PermissionGroup[] {
    return this.groupList.map((g) => ({ ...g }));
  }

  /**
   * The permissions a new user of the role starts with. Admin gets every permission, viewer
   * the read-only set, fleet_manager the fleet user set, finance_manager the finance set,
   * and operator (and any other role) the operational set.
   */
  defaultsFor(role: string | undefined): string[] {
    if (role === 'admin') return this.all();
    if (role === FLEET_MANAGER_ROLE_NAME) return [...FLEET_MANAGER_DEFAULTS];
    if (role === FINANCE_ROLE_NAME) return [...FINANCE_DEFAULTS];
    return [...(role === 'viewer' ? VIEWER_DEFAULTS : OPERATOR_DEFAULTS)];
  }
}

/** A catalog holding the built-in permissions. */
export function createPermissionCatalog(): PermissionCatalog {
  const catalog = new PermissionCatalog();
  for (const group of BUILT_IN_GROUPS) {
    catalog.register({
      resource: group.resource,
      kind: group.kind,
      labelKey: `users.permissionGroups.${group.resource}`,
      search: 'search' in group,
    });
  }
  return catalog;
}

/** The process-wide permission catalog. */
export const permissionCatalog = createPermissionCatalog();

/**
 * Check if a user has a specific permission.
 * Write implies read for the same resource.
 */
export function hasPermission(userPermissions: string[], required: string): boolean {
  if (userPermissions.includes(required)) return true;

  // Write implies read: if user has `stations:write`, `stations:read` passes
  if (required.endsWith(':read')) {
    const writeVersion = required.replace(':read', ':write');
    if (userPermissions.includes(writeVersion)) return true;
  }

  // Read (and so write) implies search: `sites:read` passes `sites:search`
  if (required.endsWith(':search')) {
    const resource = required.slice(0, -':search'.length);
    if (
      userPermissions.includes(`${resource}:read`) ||
      userPermissions.includes(`${resource}:write`)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Check if a set of permissions is a valid subset of another.
 * Used to validate API key permissions against creator's permissions.
 */
export function isSubsetOf(subset: string[], superset: string[]): boolean {
  return subset.every((perm) => hasPermission(superset, perm));
}

/**
 * Check if user has any settings permission (used to show/hide Settings nav).
 */
export function hasAnySettingsPermission(userPermissions: string[]): boolean {
  return userPermissions.some((p) => p.startsWith('settings.'));
}
