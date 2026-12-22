// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { EntityLookup } from '@/components/entity-combobox';
import { useCanReadSource, useCanUseLookup } from '@/navigation/route-access';

/**
 * The basic-info site lookup (id, name, address) for a viewer with `sites:search` but
 * without `sites:read`, who filters by site without the Sites page (the Finance Manager).
 */
export const SITE_LOOKUP: EntityLookup = {
  permissions: ['sites:search'],
  listPath: '/v1/lookups/sites',
  itemPath: (id) => `/v1/lookups/sites/${encodeURIComponent(id)}`,
};

/** The basic-info station lookup (id, station ID, model, online, site name), for `stations:search`. */
export const STATION_LOOKUP: EntityLookup = {
  permissions: ['stations:search'],
  listPath: '/v1/lookups/stations',
  itemPath: (id) => `/v1/lookups/stations/${encodeURIComponent(id)}`,
};

/** Whether the viewer gets a site picker: `sites:read`, or `sites:search` through the lookup. */
export function useCanPickSites(): boolean {
  const canRead = useCanReadSource('/sites');
  const canLookup = useCanUseLookup(SITE_LOOKUP.permissions);
  return canRead || canLookup;
}

/** Whether the viewer gets a driver picker: `drivers:read`. */
export function useCanPickDrivers(): boolean {
  return useCanReadSource('/drivers');
}

/** Whether the viewer gets a station picker: `stations:read`, or `stations:search`. */
export function useCanPickStations(): boolean {
  const canRead = useCanReadSource('/stations');
  const canLookup = useCanUseLookup(STATION_LOOKUP.permissions);
  return canRead || canLookup;
}
