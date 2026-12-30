// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  LayoutDashboard,
  Building2,
  Fuel,
  Clock,
  Users,
  CreditCard,
  UserCircle,
  Truck,
  Key,
  Settings,
  MessageSquare,
  Bell,
  ScrollText,
  History,
  CalendarClock,
  FileBarChart,
  Globe,
  Shield,
  Lightbulb,
  Microchip,
  Nfc,
  FileText,
  Banknote,
  Router,
  type LucideIcon,
} from 'lucide-react';
import type { ParseKeys } from 'i18next';
import { hasPermissionCheck } from '@/lib/auth';
import type { NavFeatureFlags } from '@/hooks/use-feature-flags';
import type { ViewerAccess } from './route-access';
import { SETTINGS_TAB_PERMISSIONS, settingsRefusal } from './settings-tabs';

/**
 * The flags the nav entries read: the public feature toggles, plus whether the
 * Payment Terminals page applies (`GET /v1/payment-terminals/feature`, read only
 * with `paymentTerminals:read`), and whether the caller may see at least one SIM
 * (`GET /v1/sims?limit=1`, read only with `sims:read`).
 */
export interface NavFlags extends NavFeatureFlags {
  paymentTerminalsEnabled: boolean;
  simsExist: boolean;
  /** Reservations are on, or the caller may see an open one (`useReservationsShown`). */
  reservationsShown: boolean;
}

/** The Payment Terminals menu entry is hidden while the feature is under development. */
export const PAYMENT_TERMINALS_NAV_ENABLED = false;

/** Whether the Payment Terminals entry shows: the switch above and the feature check. */
export function paymentTerminalsNavVisible(
  flags: NavFlags,
  navEnabled: boolean = PAYMENT_TERMINALS_NAV_ENABLED,
): boolean {
  return navEnabled && flags.paymentTerminalsEnabled;
}

export interface NavEntry {
  to: string;
  labelKey: ParseKeys;
  icon: LucideIcon;
  /** Sort position in the sidebar, ascending. */
  order: number;
  /** The entry shows when the user holds this permission, or any of them for a list. */
  requiredPermission: string | readonly string[];
  /** Feature toggle check. Omitted: always visible to users with the permission. */
  isVisible?: (flags: NavFlags) => boolean;
  /**
   * Company-wide page: shown only to users with access to every site (the API
   * answers 404 to site-restricted users).
   */
  requiresAllSiteAccess?: boolean;
  /** The entry a fleet user sees; a fleet user sees no other entry. */
  fleetScope?: boolean;
  /**
   * The permission a fleet user needs for a `fleetScope` entry, in place of
   * `requiredPermission` (the Dashboard: fleets:read, a fleet user never holds
   * dashboard:read).
   */
  fleetScopePermission?: string;
  /** A page that decides by more than one permission and the site access together (Settings). */
  isAllowed?: (
    viewer: Pick<ViewerAccess, 'permissions' | 'hasAllSiteAccess' | 'isFleetUser'>,
  ) => boolean;
}

/**
 * The CSMS sidebar. A new page adds one entry here; its route guard in
 * `App.tsx` uses the same permission.
 */
export const NAV_ENTRIES: readonly NavEntry[] = [
  // Overview
  {
    to: '/',
    labelKey: 'nav.dashboard',
    icon: LayoutDashboard,
    order: 10,
    // A Finance Manager (invoices:read, no dashboard:read) gets the finance cards there.
    requiredPermission: ['dashboard:read', 'invoices:read'],
    // A fleet user's Dashboard shows its fleet cards and charts.
    fleetScope: true,
    fleetScopePermission: 'fleets:read',
  },
  // Infrastructure
  {
    to: '/sites',
    labelKey: 'nav.sites',
    icon: Building2,
    order: 20,
    requiredPermission: 'sites:read',
  },
  {
    to: '/stations',
    labelKey: 'nav.stations',
    icon: Fuel,
    order: 30,
    requiredPermission: 'stations:read',
  },
  {
    to: '/local-controllers',
    labelKey: 'nav.localControllers',
    icon: Router,
    order: 32,
    requiredPermission: 'stations:read',
    isVisible: (flags) => flags.localControllerEnabled,
  },
  {
    to: '/sims',
    labelKey: 'nav.sims',
    icon: Microchip,
    order: 35,
    requiredPermission: 'sims:read',
    // Hidden until the caller may see a SIM; the page stays reachable by URL, from
    // Settings and from the station SIM tab, so the first SIM can be added.
    isVisible: (flags) => flags.simEnabled && flags.simsExist,
  },
  // Operations
  {
    to: '/sessions',
    labelKey: 'nav.sessions',
    icon: Clock,
    order: 40,
    requiredPermission: 'sessions:read',
  },
  {
    to: '/reservations',
    labelKey: 'nav.reservations',
    icon: CalendarClock,
    order: 50,
    requiredPermission: 'reservations:read',
    isVisible: (flags) => flags.reservationsShown,
  },
  // Customers
  {
    to: '/drivers',
    labelKey: 'nav.drivers',
    icon: UserCircle,
    order: 60,
    requiredPermission: 'drivers:read',
  },
  {
    to: '/fleets',
    labelKey: 'nav.fleets',
    icon: Truck,
    order: 70,
    requiredPermission: 'fleets:read',
    isVisible: (flags) => flags.fleetEnabled,
    fleetScope: true,
  },
  {
    to: '/tokens',
    labelKey: 'nav.tokens',
    icon: Key,
    order: 80,
    requiredPermission: 'tokens:read',
  },
  // Financial
  {
    to: '/pricing',
    labelKey: 'nav.pricing',
    icon: CreditCard,
    order: 90,
    requiredPermission: 'pricing:read',
  },
  {
    to: '/payment-terminals',
    labelKey: 'nav.paymentTerminals',
    icon: Nfc,
    order: 95,
    requiredPermission: 'paymentTerminals:read',
    isVisible: (flags) => paymentTerminalsNavVisible(flags),
  },
  {
    to: '/invoices',
    labelKey: 'nav.invoices',
    icon: FileText,
    order: 96,
    requiredPermission: 'invoices:read',
    // The invoice routes answer 404 to a user restricted to some sites.
    requiresAllSiteAccess: true,
  },
  {
    to: '/payments',
    labelKey: 'nav.payments',
    icon: Banknote,
    order: 97,
    requiredPermission: 'payments:read',
    // The payment ledger routes answer 404 to a user restricted to some sites.
    requiresAllSiteAccess: true,
  },
  {
    to: '/reports',
    labelKey: 'nav.reports',
    icon: FileBarChart,
    order: 100,
    requiredPermission: 'reports:read',
  },
  // Networking
  {
    to: '/roaming',
    labelKey: 'nav.roaming',
    icon: Globe,
    order: 110,
    requiredPermission: 'roaming:read',
    isVisible: (flags) => flags.roamingEnabled,
  },
  {
    to: '/certificates',
    labelKey: 'nav.certificates',
    icon: Shield,
    order: 120,
    requiredPermission: 'certificates:read',
  },
  // Administration
  {
    to: '/users',
    labelKey: 'nav.users',
    icon: Users,
    order: 130,
    requiredPermission: 'users:read',
  },
  {
    to: '/support-cases',
    labelKey: 'nav.supportCases',
    icon: MessageSquare,
    order: 140,
    requiredPermission: 'support:read',
    isVisible: (flags) => flags.supportEnabled,
  },
  {
    // Automatic insights, with the background worker suggestions whose action
    // waits for a decision (the nav count).
    to: '/ai/insights',
    labelKey: 'nav.aiInsights',
    icon: Lightbulb,
    order: 145,
    requiredPermission: 'aiInsights:read',
    isVisible: (flags) => flags.aiInsightsEnabled,
  },
  {
    to: '/notifications',
    labelKey: 'nav.notifications',
    icon: Bell,
    order: 150,
    requiredPermission: 'notifications:read',
  },
  {
    to: '/logs',
    labelKey: 'nav.logs',
    icon: ScrollText,
    order: 160,
    requiredPermission: 'logs:read',
    // Access logs and worker logs span every site.
    requiresAllSiteAccess: true,
  },
  {
    to: '/audit',
    labelKey: 'nav.audit',
    icon: History,
    order: 170,
    requiredPermission: 'audit:read',
  },
  {
    to: '/settings',
    labelKey: 'nav.settings',
    icon: Settings,
    order: 180,
    requiredPermission: SETTINGS_TAB_PERMISSIONS,
    isAllowed: (viewer) => settingsRefusal(viewer) == null,
    // A fleet user reaches its API Keys tab here (settings.apiKeys:read).
    fleetScope: true,
  },
];

/**
 * The entries a user with `permissions` sees under `flags`, in sidebar order.
 * `hasAllSiteAccess` false hides the company-wide entries; a fleet user sees
 * only the entries marked `fleetScope` (Dashboard, Fleets, and Settings for its API keys),
 * and none while Fleets is off.
 */
export function visibleNavEntries(
  permissions: string[],
  flags: NavFlags,
  hasAllSiteAccess: boolean,
  entries: readonly NavEntry[] = NAV_ENTRIES,
  isFleetUser = false,
): NavEntry[] {
  // While Fleets is off the API answers a fleet user no route at all.
  if (isFleetUser && !flags.fleetEnabled) return [];
  return entries
    .filter((entry) => {
      if (isFleetUser && entry.fleetScope !== true) return false;
      if (entry.isVisible != null && !entry.isVisible(flags)) return false;
      if (entry.requiresAllSiteAccess === true && !hasAllSiteAccess) return false;
      if (
        entry.isAllowed != null &&
        !entry.isAllowed({ permissions, hasAllSiteAccess, isFleetUser })
      )
        return false;
      const required =
        isFleetUser && entry.fleetScopePermission != null
          ? [entry.fleetScopePermission]
          : typeof entry.requiredPermission === 'string'
            ? [entry.requiredPermission]
            : entry.requiredPermission;
      return required.some((p) => hasPermissionCheck(permissions, p));
    })
    .sort((a, b) => a.order - b.order);
}
