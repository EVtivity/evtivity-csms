// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The lot row a solar carport covers on a parking lot: picked in the Load Management solar form
// and stored on the
// asset (`carportRow`). A site with a saved layout design has its carports
// where the site layout designer put them, so the form offers no row there.

import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  effectiveLayoutSettings,
  newSolarCanopyPlace,
  NO_POWER_EQUIPMENT,
  placePowerEquipment,
  positionToBay,
  type LayoutPowerEquipment,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import { siteRegion } from '@evtivity/lib/site-region';
import { api } from '@/lib/api';
import type { LayoutStation } from '@/components/layout/StationCard';
import { layoutStationCountsOf } from '@/components/layout/site-layout-free';
import { lotDimensions } from '@/components/layout/regions';

interface SolarCarportRow {
  /** A parking lot without a saved layout design, loaded. */
  available: boolean;
  /** The lot's rows (row numbers 0 to rows - 1). */
  rows: number;
  /** The row the canopy covers now (its stored row, else its default one). */
  rowOf: (assetId: string | undefined) => number;
}

export function useSolarCarportRow(siteId: string, enabled = true): SolarCarportRow {
  // The same queries (keys and requests) as the Layout tab, so the two share them.
  const { data: site } = useQuery({
    queryKey: ['sites', siteId],
    queryFn: () =>
      api.get<{
        siteType: SiteType;
        layoutDesignType: string | null;
        layoutSettings: SiteLayoutSettings | null;
        powerEquipment?: LayoutPowerEquipment;
        country?: string | null;
        state?: string | null;
      }>(`/v1/sites/${siteId}`),
    enabled,
  });
  const { data: stations } = useQuery({
    queryKey: ['sites', siteId, 'layout'],
    queryFn: () => api.get<LayoutStation[]>(`/v1/sites/${siteId}/layout`),
    enabled,
  });

  // The lot of the site's region, as the Layout tab places the equipment on it.
  const region = site != null ? siteRegion(site) : 'us';
  const dims = useMemo(() => lotDimensions(region), [region]);
  const settings = useMemo(
    () =>
      site == null || !Array.isArray(stations)
        ? null
        : effectiveLayoutSettings(
            site.layoutSettings,
            stations.map((s) => positionToBay({ x: s.positionX, y: s.positionY })),
            layoutStationCountsOf(stations),
            dims,
          ),
    [site, stations, dims],
  );
  const placed = useMemo(
    () =>
      settings == null
        ? null
        : placePowerEquipment(
            settings,
            site?.powerEquipment ?? NO_POWER_EQUIPMENT,
            undefined,
            dims,
          ),
    [settings, site, dims],
  );

  const rowOf = useCallback(
    (assetId: string | undefined): number => {
      if (placed == null) return 0;
      const canopies = placed.energyAssets.flatMap((a) => (a.type === 'solar' ? [a] : []));
      const own = canopies.find((a) => a.id === assetId);
      if (own != null) return own.row;
      return newSolarCanopyPlace(placed, new Set(canopies.map((a) => a.row)), canopies.length).row;
    },
    [placed],
  );

  return {
    available:
      settings != null && site?.siteType === 'parking_lot' && site.layoutDesignType == null,
    rows: settings?.rows ?? 0,
    rowOf,
  };
}
