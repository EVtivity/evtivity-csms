// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Navigate } from 'react-router';
import { useHasAllSiteAccess } from '@/lib/auth';
import { AccessRefused } from '@/components/AccessRefused';

interface AllSiteRouteProps {
  children: React.ReactNode;
  /** Redirect here instead of showing the notice (for example a sibling tab). */
  fallbackTo?: string;
}

/**
 * Guards a company-wide page: the API answers 404 to a site-restricted user,
 * so such a user reaching the page directly sees a notice (or is redirected)
 * instead of an empty or failing page.
 */
export function AllSiteRoute({ children, fallbackTo }: AllSiteRouteProps): React.JSX.Element {
  const hasAllSiteAccess = useHasAllSiteAccess();

  if (hasAllSiteAccess) return <>{children}</>;
  if (fallbackTo != null) return <Navigate to={fallbackTo} replace />;

  return <AccessRefused reason="allSites" />;
}
