// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a site gives up while its layout has another type: the site takes the
// type of its saved design (`storedTypeOf`), and a few parts of the CSMS are
// for one type only. The designer says so before the type changes. Pure.

import {
  chargerPlacementOf,
  showsTransformers,
  type ChargerPlacement,
} from '@evtivity/lib/site-layout';
import { storedTypeOf, type DesignerSiteType } from '@evtivity/lib/site-layout-design';
import type { DesignerSite } from './designer-site';

export type TypeChangeNote = 'typeHidesPower' | 'typeDepot' | 'typeCarport' | 'typeLotEdge';

/** `placement`: the charger placement the layout is drawn with now. */
export function typeChangeNotes(
  site: DesignerSite,
  type: DesignerSiteType,
  placement: ChargerPlacement = chargerPlacementOf(site.stored ?? {}),
): TypeChangeNote[] {
  // Not of the stored settings: those stay what the first layout was made from.
  const before = site.savedType ?? storedTypeOf(site.ownType);
  const after = storedTypeOf(type);
  const hides: TypeChangeNote[] =
    site.equipment.transformers.length + site.equipment.energyAssets.length > 0 &&
    !showsTransformers({ siteType: after })
      ? ['typeHidesPower']
      : [];
  if (after === before) return [];
  if (before === 'depot') return [...hides, 'typeDepot'];
  if (before !== 'parking_lot') return hides;
  return [
    ...hides,
    ...(site.equipment.energyAssets.some((a) => a.type === 'solar')
      ? (['typeCarport'] as const)
      : []),
    ...(placement === 'lot_edge' ? (['typeLotEdge'] as const) : []),
  ];
}
