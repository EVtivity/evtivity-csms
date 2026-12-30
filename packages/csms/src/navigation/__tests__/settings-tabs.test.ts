// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { FLEET_USER_PERMISSIONS, permissionCatalog } from '@evtivity/lib/permissions';
import {
  SETTINGS_TABS,
  SETTINGS_TAB_PERMISSIONS,
  settingsRefusal,
  visibleSettingsTabs,
} from '../settings-tabs';

const viewer = (
  permissions: readonly string[],
  extra: { hasAllSiteAccess?: boolean; isFleetUser?: boolean } = {},
): Parameters<typeof visibleSettingsTabs>[0] => ({
  permissions: [...permissions],
  hasAllSiteAccess: true,
  isFleetUser: false,
  ...extra,
});

describe('visibleSettingsTabs', () => {
  it('shows every tab to an administrator, in the order of the page', () => {
    expect(visibleSettingsTabs(viewer(permissionCatalog.all()))).toEqual(
      SETTINGS_TABS.map((tab) => tab.id),
    );
  });

  it.each([
    ['legalDocuments:read', ['content']],
    // The audit log would show neither settings nor messages nor documents.
    ['audit:read', []],
    ['settings.smartCharging:read', []],
    ['conformance:read', ['conformance']],
    ['settings.conformance:read', []],
    ['settings.invoiceTemplates:read', ['payment']],
    ['settings.payment:read', ['payment']],
    ['settings.security:read', ['security']],
    [
      'settings.system:read',
      ['company', 'marketing', 'sustainability', 'security', 'dataRetention', 'system'],
    ],
  ])('opens with %s alone: %j', (permission, tabs) => {
    expect(visibleSettingsTabs(viewer([permission]))).toEqual(tabs);
  });

  it.each([['settings.system:read'], ['settings.integrations:read'], ['legalDocuments:read']])(
    'opens the history with audit:read and %s',
    (permission) => {
      expect(visibleSettingsTabs(viewer([permission]))).not.toContain('history');
      expect(visibleSettingsTabs(viewer(['audit:read', permission]))).toContain('history');
    },
  );

  it('opens Smart Charging with both of its permissions', () => {
    expect(
      visibleSettingsTabs(viewer(['settings.smartCharging:read', 'smartCharging:read'])),
    ).toEqual(['smart-charging']);
  });

  it.each([
    ['admin', SETTINGS_TABS.map((tab) => tab.id)],
    ['operator', ['content', 'conformance', 'history']],
    ['viewer', ['content', 'conformance', 'history']],
    ['finance_manager', []],
  ])('shows a new %s the tabs of its default permissions', (role, tabs) => {
    const access = viewer(permissionCatalog.defaultsFor(role));
    expect(visibleSettingsTabs(access)).toEqual(tabs);
    expect(settingsRefusal(access)).toBe(tabs.length === 0 ? 'permission' : null);
  });

  it('shows a new fleet manager its API keys', () => {
    const access = viewer(permissionCatalog.defaultsFor('fleet_manager'), {
      hasAllSiteAccess: false,
      isFleetUser: true,
    });
    expect(visibleSettingsTabs(access)).toEqual(['apiKeys']);
  });

  it('keeps the company-wide tabs from a user of some sites', () => {
    expect(
      visibleSettingsTabs(viewer(permissionCatalog.all(), { hasAllSiteAccess: false })),
    ).toEqual(['payment', 'apiKeys', 'firmware', 'configuration', 'smart-charging', 'conformance']);
    expect(
      visibleSettingsTabs(viewer(['settings.invoiceTemplates:read'], { hasAllSiteAccess: false })),
    ).toEqual([]);
  });

  it('shows a fleet user its API keys only, whatever the permissions', () => {
    const fleet = { hasAllSiteAccess: false, isFleetUser: true };
    expect(visibleSettingsTabs(viewer(permissionCatalog.all(), fleet))).toEqual(['apiKeys']);
    expect(visibleSettingsTabs(viewer(FLEET_USER_PERMISSIONS, fleet))).toEqual(['apiKeys']);
    expect(visibleSettingsTabs(viewer(['fleets:read'], fleet))).toEqual([]);
  });
});

describe('settingsRefusal', () => {
  it('opens the page for every right of every tab, and the menu entry names them all', () => {
    for (const right of SETTINGS_TABS.flatMap((tab) => [...tab.rights])) {
      expect(settingsRefusal(viewer(right.permissions)), right.permissions.join()).toBeNull();
      for (const permission of right.permissions) {
        expect(SETTINGS_TAB_PERMISSIONS).toContain(permission);
      }
    }
  });

  it('names what is missing', () => {
    expect(settingsRefusal(viewer(['stations:read']))).toBe('permission');
    expect(settingsRefusal(viewer(['audit:read']))).toBe('permission');
    expect(settingsRefusal(viewer(['legalDocuments:read'], { hasAllSiteAccess: false }))).toBe(
      'allSites',
    );
    expect(
      settingsRefusal(viewer(['audit:read'], { hasAllSiteAccess: false, isFleetUser: true })),
    ).toBe('permission');
  });
});
