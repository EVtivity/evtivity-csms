// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A one-story retail store, generic: a box with a flat roof behind a
// parapet, an aluminum storefront on a low bulkhead across the middle of
// the facade with a pair of glass doors at its center, the sign band in the
// operator's brand color above it, a flat canopy over the entrance, rooftop
// units and a service door at the back.

import { ModelParts, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addPlinth,
  addFlatRoof,
  addRooftopUnit,
  addStorefront,
} from './site-layout-model-building-parts';

const IN = 0.0254;
const FT = 0.3048;

/**
 * Retail store heights: 14 ft clear (Iowa City ground floor minimum), the
 * roof at 17 ft and the parapet top at 20 ft (derived); storefront glass
 * from 2 to 10 ft with a transom to 12 ft (Iowa City, Franklin TN and New
 * York City glazing bands); a pair of 3 by 7 ft leaves (IBC 1010.1.1 asks 32
 * by 80 in clear). Sign band and canopy depth are derived. "14 ft" is Iowa
 * City's floor to structure height.
 */
export const RETAIL_STORE = {
  roofM: 17 * FT,
  parapetM: 3 * FT,
  bulkheadM: 2 * FT,
  storefrontM: 12 * FT,
  transomM: 10 * FT,
  door: { widthM: 6 * FT + 4 * IN, heightM: 7 * FT, frameM: 12 * FT },
  signBandM: 4 * FT,
  canopyM: 6 * FT,
} as const;

export function createRetailStoreKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const r = RETAIL_STORE;
  addBlock(p, 'wall', 0, lengthM, 0, r.roofM, -depthM, 0);
  const doorX = lengthM / 2 - r.door.widthM / 2;
  addPlinth(p, 'accent', 0, lengthM, depthM, r.bulkheadM, 0.03, [
    [doorX - 0.05, doorX + r.door.widthM + 0.05],
  ]);
  addFlatRoof(p, lengthM, depthM, r.roofM, r.roofM + r.parapetM);
  // The storefront across the middle, the doors at its center.
  const sw = Math.min(lengthM - 3, Math.max(6, lengthM * 0.65));
  const sx = (lengthM - sw) / 2;
  const dx = lengthM / 2 - r.door.widthM / 2;
  addStorefront(p, {
    x: dx,
    y: 0,
    w: r.door.widthM,
    h: r.door.frameM,
    cols: 2,
    railY: r.door.heightM,
    door: true,
  });
  const left = dx - 0.1 - sx;
  if (left > 1) {
    addStorefront(p, {
      x: sx,
      y: r.bulkheadM,
      w: left,
      h: r.storefrontM - r.bulkheadM,
      cols: Math.ceil(left / 1.5),
      railY: r.transomM - r.bulkheadM,
    });
    addStorefront(p, {
      x: dx + r.door.widthM + 0.1,
      y: r.bulkheadM,
      w: left,
      h: r.storefrontM - r.bulkheadM,
      cols: Math.ceil(left / 1.5),
      railY: r.transomM - r.bulkheadM,
    });
  }
  // The sign band over the storefront and the canopy over the doors.
  const bandY = r.storefrontM + 0.5;
  addBlock(p, 'fascia', sx, sx + sw, bandY, bandY + r.signBandM, 0, 0.12);
  addBlock(p, 'trim', sx - 0.05, sx + sw + 0.05, bandY - 0.08, bandY, 0, 0.16);
  const cw = r.door.widthM + 2.4;
  addBlock(
    p,
    'metal',
    lengthM / 2 - cw / 2,
    lengthM / 2 + cw / 2,
    r.door.frameM + 0.1,
    r.door.frameM + 0.35,
    0,
    r.canopyM,
  );
  for (let i = 0; i < 4; i += 1) {
    addBlock(
      p,
      'light',
      lengthM / 2 - cw / 2 + (cw * (i + 0.5)) / 4 - 0.08,
      lengthM / 2 - cw / 2 + (cw * (i + 0.5)) / 4 + 0.08,
      r.door.frameM + 0.08,
      r.door.frameM + 0.1,
      r.canopyM / 2 - 0.08,
      r.canopyM / 2 + 0.08,
    );
  }
  for (const f of [0.3, 0.7]) addRooftopUnit(p, lengthM * f, -depthM * 0.5, r.roofM);
  // A hollow metal service door at the back.
  addBlock(p, 'door', lengthM * 0.8, lengthM * 0.8 + 0.914, 0, 2.134, -depthM - 0.04, -depthM);
  addBlock(p, 'light', lengthM * 0.8 + 0.3, lengthM * 0.8 + 0.6, 2.5, 2.7, -depthM - 0.18, -depthM);
  return p.kit();
}
