// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  FINANCE_ROLE_NAME,
  FLEET_MANAGER_ROLE_NAME,
  accessScopeForRole,
  isUserAccessScope,
  requiresAllSites,
} from '../user-access-scope.js';

describe('accessScopeForRole', () => {
  it('gives the Fleet Manager role fleets access and every other role sites access', () => {
    expect(accessScopeForRole(FLEET_MANAGER_ROLE_NAME)).toBe('fleets');
    for (const role of ['admin', 'operator', 'viewer', 'my_custom_role', '']) {
      expect(accessScopeForRole(role)).toBe('sites');
    }
  });

  it('gives the Finance Manager role sites access', () => {
    expect(FINANCE_ROLE_NAME).toBe('finance_manager');
    expect(accessScopeForRole(FINANCE_ROLE_NAME)).toBe('sites');
  });

  it('knows only the two access scopes', () => {
    expect(isUserAccessScope('sites')).toBe(true);
    expect(isUserAccessScope('fleets')).toBe(true);
    expect(isUserAccessScope('all')).toBe(false);
  });
});

describe('requiresAllSites', () => {
  // D6: every invoice route needs access to every site, so a Finance Manager has All Sites only.
  it('requires All Sites for the Finance Manager role only', () => {
    expect(requiresAllSites(FINANCE_ROLE_NAME)).toBe(true);
    for (const role of ['admin', 'operator', 'viewer', FLEET_MANAGER_ROLE_NAME, 'finance', '']) {
      expect(requiresAllSites(role)).toBe(false);
    }
  });
});
