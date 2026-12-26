// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The region profile of each site region.

import type { SiteRegion } from '@evtivity/lib/site-region';
import { DE_PROFILE } from './de/profile';
import { EU_PROFILE } from './eu/profile';
import type { RegionProfile } from './region-profile';
import { US_PROFILE } from './us/profile';

export type { RegionPanelSize, RegionProfile, RegionSignFace, RegionSigns } from './region-profile';

export const REGION_PROFILES: Readonly<Record<SiteRegion, RegionProfile>> = {
  us: US_PROFILE,
  de: DE_PROFILE,
  eu: EU_PROFILE,
};

export function regionProfile(region: SiteRegion): RegionProfile {
  return REGION_PROFILES[region];
}

export { lotDimensions } from '@evtivity/lib/site-layout-generate';
