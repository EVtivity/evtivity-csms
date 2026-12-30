// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hasPermission } from '@evtivity/lib/permissions';
import { settingsRefusal } from '@/navigation/settings-tabs';
import { AccessRefused } from '@/components/AccessRefused';
import { useAuth } from '@/lib/auth';

interface AdminRouteProps {
  children: React.ReactNode;
  /** Omitted only on the Settings route, which opens with any one of its tabs. */
  requiredPermission?: string;
}

function hasPermCheck(userPermissions: string[], required: string): boolean {
  return hasPermission(userPermissions, required);
}

export function AdminRoute({ children, requiredPermission }: AdminRouteProps): React.JSX.Element {
  const permissions = useAuth((s) => s.permissions);
  const hasAllSiteAccess = useAuth((s) => s.hasAllSiteAccess);
  const isFleetUser = useAuth((s) => s.accessScope === 'fleets');

  if (requiredPermission != null && !hasPermCheck(permissions, requiredPermission)) {
    return <AccessRefused reason="permission" />;
  }

  if (requiredPermission == null) {
    const reason = settingsRefusal({ permissions, hasAllSiteAccess, isFleetUser });
    if (reason != null) return <AccessRefused reason={reason} />;
  }

  return <>{children}</>;
}
