// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback } from 'react';
import { hasPermission, type Permission } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { fleetUserPathAllowed } from './fleet-user-paths';
import { settingsRefusal } from './settings-tabs';

/**
 * The read permission of a CSMS page, by path prefix. One map for the page
 * guard in `Layout` (a typed URL shows the access refused state) and for every
 * link to a page (`EntityLink`, `useCanOpenPath`: a link the viewer cannot
 * open renders as plain text), so a link and its page never disagree.
 */
export interface RouteAccess {
  /** The path and every path under it (`/stations` covers `/stations/abc?tab=x`). */
  prefix: string;
  /** The permission the page needs (write implies read); null: no permission. */
  permission: Permission | null;
  /**
   * Company-wide page: the API answers 404 to a site-restricted operator. A
   * fleet user is limited by its own page list instead (`fleetUserPathAllowed`).
   */
  allSites?: true;
}

/**
 * `routeAccessFor` picks the longest matching prefix. Literal permission
 * names, so the CSMS permission scan sees each one.
 */
export const ROUTE_ACCESS: readonly RouteAccess[] = [
  { prefix: '/sites', permission: 'sites:read' },
  { prefix: '/stations', permission: 'stations:read' },
  { prefix: '/local-controllers', permission: 'stations:read' },
  { prefix: '/sims', permission: 'sims:read' },
  { prefix: '/payment-terminals', permission: 'paymentTerminals:read' },
  { prefix: '/sessions', permission: 'sessions:read' },
  { prefix: '/invoices', permission: 'invoices:read', allSites: true },
  { prefix: '/payments', permission: 'payments:read', allSites: true },
  // The card issuer's 3D Secure return while adding a driver's card.
  { prefix: '/payments/return', permission: null },
  { prefix: '/reservations', permission: 'reservations:read' },
  { prefix: '/drivers', permission: 'drivers:read' },
  { prefix: '/pricing', permission: 'pricing:read' },
  { prefix: '/fleets', permission: 'fleets:read' },
  { prefix: '/tokens', permission: 'tokens:read' },
  { prefix: '/users', permission: 'users:read' },
  { prefix: '/reports', permission: 'reports:read' },
  { prefix: '/support-cases', permission: 'support:read' },
  { prefix: '/ai/insights', permission: 'aiInsights:read' },
  { prefix: '/roaming', permission: 'roaming:read' },
  { prefix: '/firmware-campaigns', permission: 'settings.firmware:read' },
  { prefix: '/smart-charging', permission: 'smartCharging:read' },
  { prefix: '/station-configurations', permission: 'settings.stationConfig:read' },
  { prefix: '/station-configuration-pushes', permission: 'settings.stationConfig:read' },
  { prefix: '/conformance', permission: 'conformance:read' },
  { prefix: '/certificates', permission: 'certificates:read' },
  { prefix: '/notifications', permission: 'notifications:read' },
  { prefix: '/logs', permission: 'logs:read', allSites: true },
  { prefix: '/audit', permission: 'audit:read' },
];

interface CreatePage {
  page: RegExp;
  /** Every permission the route behind the form asks for. */
  needs: readonly Permission[];
  /** The route answers 404 to a user of some sites. */
  allSites?: true;
}

/** Create and add pages: what the route behind their form needs, so nobody fills a form in vain. */
const CREATE_PAGES: readonly CreatePage[] = [
  { page: /^\/stations\/new$/, needs: ['stations:write'] },
  { page: /^\/reservations\/new$/, needs: ['reservations:write'] },
  { page: /^\/drivers\/new$/, needs: ['drivers:write'] },
  { page: /^\/pricing\/new$/, needs: ['pricing:write'], allSites: true },
  { page: /^\/pricing\/[^/]+\/tariffs\/new$/, needs: ['pricing:write'], allSites: true },
  { page: /^\/fleets\/new$/, needs: ['fleets:write'] },
  { page: /^\/support-cases\/new$/, needs: ['support:write'] },
  { page: /^\/firmware-campaigns\/new$/, needs: ['settings.firmware:write'] },
  { page: /^\/certificates\/batches\/new$/, needs: ['certificates:write'] },
  { page: /^\/smart-charging\/new$/, needs: ['smartCharging:write'] },
  { page: /^\/station-configurations\/new$/, needs: ['settings.stationConfig:write'] },
  { page: /^\/sites\/new$/, needs: ['sites:write'], allSites: true },
  { page: /^\/sites\/[^/]+\/pricing\/add$/, needs: ['sites:write'] },
  { page: /^\/stations\/[^/]+\/pricing\/add$/, needs: ['stations:write'] },
  { page: /^\/drivers\/[^/]+\/pricing\/add$/, needs: ['drivers:write'], allSites: true },
  { page: /^\/drivers\/[^/]+\/tokens\/new$/, needs: ['tokens:write', 'drivers:write'] },
  { page: /^\/drivers\/[^/]+\/vehicles\/new$/, needs: ['drivers:write'] },
  { page: /^\/fleets\/[^/]+\/pricing\/add$/, needs: ['fleets:write'], allSites: true },
  // A fleet with account billing asks for more, which its pages read from the fleet.
  { page: /^\/fleets\/[^/]+\/(drivers|vehicles|stations)\/add$/, needs: ['fleets:write'] },
];

/** The path part of a link target: no query string or fragment, no trailing slash. */
function pathOf(target: string): string {
  const end = target.search(/[?#]/);
  const path = end === -1 ? target : target.slice(0, end);
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

/** The rule of a path (the longest matching prefix), or null for a page without one. */
export function routeAccessFor(target: string): RouteAccess | null {
  const path = pathOf(target);
  let best: RouteAccess | null = null;
  for (const rule of ROUTE_ACCESS) {
    if (path !== rule.prefix && !path.startsWith(`${rule.prefix}/`)) continue;
    if (best == null || rule.prefix.length > best.prefix.length) best = rule;
  }
  return best;
}

export interface ViewerAccess {
  permissions: readonly string[];
  hasAllSiteAccess: boolean;
  isFleetUser: boolean;
  fleetIds: readonly string[];
}

/** Why a viewer cannot open a page, or null when it can. */
export type RouteRefusal = 'permission' | 'allSites' | null;

/** Whether the viewer may open the page at `target`, and if not, why. */
export function routeRefusal(target: string, viewer: ViewerAccess): RouteRefusal {
  const path = pathOf(target);
  if (viewer.isFleetUser) {
    if (!fleetUserPathAllowed(path)) return 'permission';
    const fleet = /^\/fleets\/([^/]+)$/.exec(path);
    if (fleet?.[1] != null && !viewer.fleetIds.includes(decodeURIComponent(fleet[1]))) {
      return 'permission';
    }
  }
  if (path === '/settings') return settingsRefusal(viewer);
  const rule = routeAccessFor(path);
  if (rule == null) return null;
  if (rule.permission != null && !hasPermission([...viewer.permissions], rule.permission)) {
    return 'permission';
  }
  const create = CREATE_PAGES.find(({ page }) => page.test(path));
  if (create != null && !create.needs.every((p) => hasPermission([...viewer.permissions], p))) {
    return 'permission';
  }
  const allSites = rule.allSites === true || create?.allSites === true;
  if (allSites && !viewer.hasAllSiteAccess && !viewer.isFleetUser) {
    return 'allSites';
  }
  return null;
}

/** True when the viewer may open the page at `target`. */
export function canOpenPath(target: string, viewer: ViewerAccess): boolean {
  return routeRefusal(target, viewer) == null;
}

/**
 * Whether the viewer may read the records listed on the page at `prefix` (an exact
 * `ROUTE_ACCESS` prefix): the page's permission, any `also` permission, and the page's
 * all-site rule. A fleet user's page list does not apply: the API scopes the rows.
 * The shared pickers read their source list through this, so a picker never sends a
 * request its viewer cannot make.
 */
export function canReadSource(
  prefix: string,
  viewer: ViewerAccess,
  also: readonly Permission[] = [],
): boolean {
  const rule = ROUTE_ACCESS.find((r) => r.prefix === prefix);
  if (rule == null) throw new Error(`No route access rule for ${prefix}`);
  const needed = rule.permission == null ? [...also] : [rule.permission, ...also];
  if (!needed.every((p) => hasPermission([...viewer.permissions], p))) return false;
  return rule.allSites !== true || viewer.hasAllSiteAccess || viewer.isFleetUser;
}

/** Hook: `canReadSource` for the signed-in user. */
export function useCanReadSource(prefix: string, also: readonly Permission[] = []): boolean {
  return canReadSource(prefix, useViewerAccess(), also);
}

/**
 * Whether the viewer may use a picker lookup (`GET /v1/lookups/sites`, `/v1/lookups/stations`)
 * opened by any one of `anyOf` (`sites:search`, implied by the read): the API refuses fleet users.
 */
export function canUseLookup(anyOf: readonly Permission[], viewer: ViewerAccess): boolean {
  if (viewer.isFleetUser) return false;
  return anyOf.some((p) => hasPermission([...viewer.permissions], p));
}

/** Hook: `canUseLookup` for the signed-in user (always false without `anyOf`). */
export function useCanUseLookup(anyOf: readonly Permission[] | undefined): boolean {
  const viewer = useViewerAccess();
  return anyOf != null && canUseLookup(anyOf, viewer);
}

/** The signed-in user's access, as the route rules read it. */
export function useViewerAccess(): ViewerAccess {
  const permissions = useAuth((s) => s.permissions);
  const hasAllSiteAccess = useAuth((s) => s.hasAllSiteAccess);
  const isFleetUser = useAuth((s) => s.accessScope === 'fleets');
  const fleetIds = useAuth((s) => s.fleetIds);
  return { permissions, hasAllSiteAccess, isFleetUser, fleetIds };
}

/**
 * Hook: a check of whether the signed-in user may open a page, for links and
 * row clicks that cannot use `EntityLink` (a table row that opens a record).
 */
export function useCanOpenPath(): (target: string) => boolean {
  const { permissions, hasAllSiteAccess, isFleetUser, fleetIds } = useViewerAccess();
  return useCallback(
    (target: string) =>
      canOpenPath(target, { permissions, hasAllSiteAccess, isFleetUser, fleetIds }),
    [permissions, hasAllSiteAccess, isFleetUser, fleetIds],
  );
}
