// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { permissionCatalog } from '@evtivity/lib/permissions';
import { useAuth } from '@/lib/auth';

/**
 * Signs the test viewer in with read access to every page and every site, so
 * `EntityLink` renders its links (a test of a link's own rule sets narrower
 * access itself).
 */
export function signInReadEverything(): void {
  useAuth.setState({
    permissions: permissionCatalog.all().filter((p) => p.endsWith(':read')),
    hasAllSiteAccess: true,
    accessScope: 'sites',
    fleetIds: [],
  });
}

/** Signs the test viewer out again (no permissions). */
export function signOutTestViewer(): void {
  useAuth.setState({
    permissions: [],
    hasAllSiteAccess: false,
    accessScope: 'sites',
    fleetIds: [],
  });
}
