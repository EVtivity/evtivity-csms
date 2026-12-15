// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { permissionCatalog } from '@evtivity/lib/permissions';

/** The hooks a test's `@/lib/auth` mock may define. */
interface AuthHooksMock {
  useHasPermission?: (permission: string) => boolean;
  useHasAllSiteAccess?: () => boolean;
  useHasCompanyWidePermission?: (permission: string) => boolean;
  useIsFleetUser?: () => boolean;
  useAuth?: (select: (state: Record<string, unknown>) => unknown) => unknown;
}

/**
 * The `useAuth` of a `@/lib/auth` mock, built from the mock's own permission
 * hooks, so `EntityLink` and the page guard see the same viewer as the
 * component under test. A `useAuth` the mock already had keeps its state.
 */
export function mockUseAuth(
  mocked: AuthHooksMock,
): (select: (state: Record<string, unknown>) => unknown) => unknown {
  return (select) => {
    const access = {
      permissions: permissionCatalog.all().filter((p) => mocked.useHasPermission?.(p) === true),
      hasAllSiteAccess: mocked.useHasAllSiteAccess?.() ?? true,
      accessScope: mocked.useIsFleetUser?.() === true ? 'fleets' : 'sites',
      fleetIds: [],
    };
    if (mocked.useAuth != null) return mocked.useAuth((state) => select({ ...state, ...access }));
    return select(access);
  };
}
