// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  siteTypeOf,
  type LayoutPowerEquipment,
  type SiteLayoutSettings,
  type SiteType,
} from '@evtivity/lib/site-layout';
import type { RoadSignSet, SiteRegion } from '@evtivity/lib/site-region';
import type { LayoutStation } from '../StationCard';
import type { HierarchyLinkNode } from '../site-layout-links';
import type { DesignerController } from './use-component-styles';
import type { DrawnSite } from '@evtivity/lib/site-layout-generate';
import type { DesignerSiteType } from '@evtivity/lib/site-layout-design';

/** A site as the designer reads it: the Layout tab's replies, or a test fixture. */
export interface DesignerSite extends DrawnSite {
  hierarchy: readonly HierarchyLinkNode[] | null;
  /** Whose road signs stand on the site (`roadSignSet`; its region's when absent). */
  roadSigns?: RoadSignSet | undefined;
  california: boolean;
  /**
   * The viewer may not read the site's power equipment (`loadManagement:read`): `equipment` is
   * empty.
   */
  equipmentHidden?: boolean | undefined;
  logoUrl: string | null;
  /** The type the rest of the product knows the site by; absent: `ownType`. */
  savedType?: SiteType | undefined;
  /** The type the site is drawn as today. */
  ownType: DesignerSiteType;
  /** The site's Local Controllers (none while the Local Controller switch is off). */
  controllers?: readonly DesignerController[] | undefined;
}

export interface DesignerSiteInput {
  stations: readonly LayoutStation[];
  stored: SiteLayoutSettings | null;
  /** The site type of the site (`siteType` of the site reply). */
  savedType?: SiteType | undefined;
  equipment: LayoutPowerEquipment;
  hierarchy: readonly HierarchyLinkNode[] | null;
  /** The region of the site's country (`siteRegion`): its stalls, charging signs and equipment. */
  region: SiteRegion;
  /** Whose road signs stand on the site (`roadSignSet`). */
  roadSigns: RoadSignSet;
  california: boolean;
  /**
   * The viewer may not read the site's power equipment (`loadManagement:read`): `equipment` is
   * empty.
   */
  equipmentHidden?: boolean | undefined;
  logoUrl: string | null;
  controllers: readonly DesignerController[];
}

/** A real site as the designer draws it: drawn as its stored type, a parking lot when it has none. */
export function designerSite(input: DesignerSiteInput): DesignerSite {
  // The same rule as the designer's `ownTypeOf`, without loading the designer.
  return { ...input, ownType: siteTypeOf(input.stored ?? {}) };
}
