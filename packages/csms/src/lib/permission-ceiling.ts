// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { FINANCE_ALLOWED, FLEET_USER_PERMISSIONS } from '@evtivity/lib/permissions';
import { requiresAllSites } from '@evtivity/lib/user-access-scope';
import { useAuth } from '@/lib/auth';

/**
 * The most a user may hold, as the API decides it: the fleet user list for a
 * fleet user, the finance allow-list for the Finance Manager role (I8), every
 * permission (undefined) otherwise. Passed to `PermissionEditor` as `allowed`,
 * so the editor never offers a permission the API refuses.
 */
export function rolePermissionCeiling(user: {
  fleetUser: boolean;
  roleName: string | undefined;
}): readonly string[] | undefined {
  if (user.fleetUser) return FLEET_USER_PERMISSIONS;
  if (user.roleName != null && requiresAllSites(user.roleName)) return FINANCE_ALLOWED;
  return undefined;
}

/**
 * Hook: whether the signed-in user's role ceiling allows the permission (true
 * without a ceiling). A station action behind a read permission (refresh an EVSE
 * status, refresh the SIM data) also needs `stations:write` in the ceiling, as
 * the API's `authorizeStationWrite` decides, so the Finance Manager gets no
 * such button.
 */
export function useRoleCeilingAllows(permission: string): boolean {
  const fleetUser = useAuth((s) => s.accessScope === 'fleets');
  const roleName = useAuth((s) => s.role) ?? undefined;
  const ceiling = rolePermissionCeiling({ fleetUser, roleName });
  return ceiling == null || ceiling.includes(permission);
}
