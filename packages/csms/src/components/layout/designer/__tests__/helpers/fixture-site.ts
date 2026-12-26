// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A fixture site of the site layout designer: the three replies the Layout tab
// reads, turned into the inputs `SiteLayout3D` gets, the way `SiteLayout.tsx`
// turns them (the stored settings, else the default lot grown to hold the
// stations, and the power equipment rows at their positions).

import {
  NO_POWER_EQUIPMENT,
  effectiveLayoutSettings,
  layoutStationPlaces,
  placePowerEquipment,
  positionToBay,
  type LayoutPowerEquipment,
  type PlacedLayoutSettings,
  type SiteLayoutSettings,
} from '@evtivity/lib/site-layout';
import type { LayoutStation } from '../../../StationCard';
import type { HierarchyLinkNode } from '../../../site-layout-links';
import { layoutStationCountsOf } from '../../../site-layout-free';
import { isCaliforniaSite, siteRegion, type SiteRegion } from '@evtivity/lib/site-region';
import { lotDimensions } from '../../../regions';

/** One fixture file: the replies of a demo site, or hand-made. */
export interface FixtureSite {
  name: string;
  site: {
    id: string;
    name: string;
    state?: string | null;
    country?: string | null;
    layoutSettings: SiteLayoutSettings | null;
    powerEquipment?: LayoutPowerEquipment;
  };
  layout: LayoutStation[];
  loadManagement: { hierarchy?: HierarchyLinkNode[] | null } | null;
  /** The site's Local Controllers (added by hand to a fixture to show one). */
  localControllers?: Array<{ id: string; stationId: string }>;
}

/** What `SiteLayout3D` draws a fixture site from. */
export interface FixtureInputs {
  stations: LayoutStation[];
  settings: PlacedLayoutSettings;
  hierarchy: HierarchyLinkNode[] | null;
  region: SiteRegion;
  california: boolean;
}

export function fixtureInputs(fixture: FixtureSite): FixtureInputs {
  const stations = fixture.layout;
  // The lot of the site's region, as the Layout tab measures it (`useSiteLayoutView`).
  const region = siteRegion(fixture.site);
  const dims = lotDimensions(region);
  const layoutSettings = effectiveLayoutSettings(
    fixture.site.layoutSettings,
    stations.map((s) => positionToBay({ x: s.positionX, y: s.positionY })),
    layoutStationCountsOf(stations),
    dims,
  );
  const settings = placePowerEquipment(
    layoutSettings,
    fixture.site.powerEquipment ?? NO_POWER_EQUIPMENT,
    layoutStationPlaces(stations, layoutSettings, dims),
    dims,
  );
  return {
    stations,
    settings,
    hierarchy: fixture.loadManagement?.hierarchy ?? null,
    region,
    california: isCaliforniaSite(fixture.site),
  };
}
