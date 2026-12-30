// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hasPermission, type Permission } from '@evtivity/lib/permissions';
import type { ViewerAccess } from './route-access';

/** The permissions that together open a tab: its routes ask for every one of them. */
interface SettingsTabRight {
  permissions: readonly [Permission, ...Permission[]];
  /** The routes behind the tab answer 404 to a user of some sites. */
  allSites?: true;
}

interface SettingsTab {
  id: string;
  /** Any one of them opens the tab; the tab shows only the parts of the rights a person has. */
  rights: readonly SettingsTabRight[];
  /** A fleet user sees the tab (its own API keys). */
  fleetUsers?: true;
}

/** What the History tab lists: the settings, the station message templates, the legal documents. */
export const SETTINGS_HISTORY_PERMISSIONS = [
  'settings.system:read',
  'settings.integrations:read',
  'legalDocuments:read',
] as const satisfies readonly Permission[];

/**
 * The tabs of the Settings page in their order, and the rights that open each one. One table
 * for the menu entry (`registry.ts`), the page guard (`settingsRefusal`) and the page itself,
 * so a person who may open a tab always reaches it. Company-wide configuration needs access to
 * every site (features/site-access-control.md).
 */
export const SETTINGS_TABS = [
  { id: 'company', rights: [{ permissions: ['settings.system:read'], allSites: true }] },
  { id: 'marketing', rights: [{ permissions: ['settings.system:read'], allSites: true }] },
  { id: 'content', rights: [{ permissions: ['legalDocuments:read'], allSites: true }] },
  { id: 'notification', rights: [{ permissions: ['settings.notification:read'], allSites: true }] },
  { id: 'sustainability', rights: [{ permissions: ['settings.system:read'], allSites: true }] },
  {
    id: 'payment',
    rights: [
      { permissions: ['settings.payment:read'] },
      // The Invoice Templates card of its Invoices tab.
      { permissions: ['settings.invoiceTemplates:read'], allSites: true },
    ],
  },
  { id: 'integrations', rights: [{ permissions: ['settings.integrations:read'], allSites: true }] },
  {
    id: 'security',
    rights: [
      { permissions: ['settings.security:read'], allSites: true },
      // Its Charger Certificates tab reads the system settings.
      { permissions: ['settings.system:read'], allSites: true },
    ],
  },
  { id: 'apiKeys', rights: [{ permissions: ['settings.apiKeys:read'] }], fleetUsers: true },
  { id: 'firmware', rights: [{ permissions: ['settings.firmware:read'] }] },
  { id: 'configuration', rights: [{ permissions: ['settings.stationConfig:read'] }] },
  {
    id: 'smart-charging',
    rights: [{ permissions: ['settings.smartCharging:read', 'smartCharging:read'] }],
  },
  { id: 'ai', rights: [{ permissions: ['settings.ai:read'], allSites: true }] },
  { id: 'dataRetention', rights: [{ permissions: ['settings.system:read'], allSites: true }] },
  { id: 'system', rights: [{ permissions: ['settings.system:read'], allSites: true }] },
  { id: 'conformance', rights: [{ permissions: ['conformance:read'] }] },
  {
    id: 'history',
    // The audit log leaves out the rows of a type its reader may not read, so without one of
    // these the tab has nothing to show.
    rights: SETTINGS_HISTORY_PERMISSIONS.map((permission) => ({
      permissions: ['audit:read', permission] as const,
      allSites: true as const,
    })),
  },
] as const satisfies readonly SettingsTab[];

export type SettingsTabId = (typeof SETTINGS_TABS)[number]['id'];

type SettingsViewer = Pick<ViewerAccess, 'permissions' | 'hasAllSiteAccess' | 'isFleetUser'>;

/** Every permission that helps to open some tab of the Settings page. */
export const SETTINGS_TAB_PERMISSIONS: readonly Permission[] = [
  ...new Set(
    SETTINGS_TABS.flatMap((tab: SettingsTab) => tab.rights.flatMap((right) => right.permissions)),
  ),
];

/** The tabs of the Settings page this person sees, in their order. */
export function visibleSettingsTabs(viewer: SettingsViewer): SettingsTabId[] {
  const permissions = [...viewer.permissions];
  return SETTINGS_TABS.filter((tab: SettingsTab) => {
    if (viewer.isFleetUser && tab.fleetUsers !== true) return false;
    return tab.rights.some(
      (right) =>
        (right.allSites !== true || viewer.hasAllSiteAccess) &&
        right.permissions.every((permission) => hasPermission(permissions, permission)),
    );
  }).map((tab) => tab.id);
}

/** Why a person cannot open the Settings page, or null when it has a tab there. */
export function settingsRefusal(viewer: SettingsViewer): 'permission' | 'allSites' | null {
  if (visibleSettingsTabs(viewer).length > 0) return null;
  if (viewer.isFleetUser) return 'permission';
  return visibleSettingsTabs({ ...viewer, hasAllSiteAccess: true }).length > 0
    ? 'allSites'
    : 'permission';
}
