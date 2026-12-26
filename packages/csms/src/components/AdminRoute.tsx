// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { hasPermission } from '@evtivity/lib/permissions';
import { AccessRefused } from '@/components/AccessRefused';
import { useAuth } from '@/lib/auth';

interface AdminRouteProps {
  children: React.ReactNode;
  requiredPermission?: string;
}

function hasPermCheck(userPermissions: string[], required: string): boolean {
  return hasPermission(userPermissions, required);
}

export function AdminRoute({ children, requiredPermission }: AdminRouteProps): React.JSX.Element {
  const permissions = useAuth((s) => s.permissions);

  if (requiredPermission != null && !hasPermCheck(permissions, requiredPermission)) {
    return <AccessRefused reason="permission" />;
  }

  // When no specific permission is required, check if user has any settings permission
  // (used for the Settings route)
  if (requiredPermission == null) {
    const hasAnySettings = permissions.some((p) => p.startsWith('settings.'));
    if (!hasAnySettings) {
      return <AccessRefused reason="permission" />;
    }
  }

  return <>{children}</>;
}
