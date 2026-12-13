// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';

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

import { renderHook } from '@testing-library/react';
import { FINANCE_ALLOWED, FLEET_USER_PERMISSIONS } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';
import { rolePermissionCeiling, useRoleCeilingAllows } from '../permission-ceiling';

afterEach(() => {
  useAuth.setState({ role: null, accessScope: 'sites' });
});

describe('rolePermissionCeiling', () => {
  it('names the fleet user list, the finance allow-list, else none', () => {
    expect(rolePermissionCeiling({ fleetUser: true, roleName: 'fleet_manager' })).toEqual(
      FLEET_USER_PERMISSIONS,
    );
    expect(rolePermissionCeiling({ fleetUser: false, roleName: 'finance_manager' })).toEqual(
      FINANCE_ALLOWED,
    );
    expect(rolePermissionCeiling({ fleetUser: false, roleName: 'viewer' })).toBeUndefined();
  });
});

describe('useRoleCeilingAllows', () => {
  const allows = (permission: string): boolean =>
    renderHook(() => useRoleCeilingAllows(permission)).result.current;

  it('allows every permission to a role without a ceiling', () => {
    useAuth.setState({ role: 'viewer', accessScope: 'sites' });
    expect(allows('stations:write')).toBe(true);
  });

  it('refuses a station read and write to the Finance Manager, which only searches stations', () => {
    useAuth.setState({ role: 'finance_manager', accessScope: 'sites' });
    expect(allows('stations:search')).toBe(true);
    expect(allows('stations:read')).toBe(false);
    expect(allows('stations:write')).toBe(false);
  });

  it('refuses a station write to a fleet user', () => {
    useAuth.setState({ role: 'fleet_manager', accessScope: 'fleets' });
    expect(allows('stations:write')).toBe(false);
  });
});
