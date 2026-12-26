// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A convenience store of a fuel or charging stop, generic: a small one-story
// box with a flat roof, a storefront along most of the facade on a low
// bulkhead, the entrance doors toward one end, a walkway canopy along the
// facade, the sign band in the operator's brand color, pipe bollards along
// the storefront and rooftop units.

import { ModelParts, cylG, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addPlinth,
  addFlatRoof,
  addRooftopUnit,
  addStorefront,
} from './site-layout-model-building-parts';
import { EQUIPMENT_BOLLARD } from './site-layout-links';

const IN = 0.0254;
const FT = 0.3048;

/**
 * Convenience store heights: the parapet top at 20 ft (city staff reports:
 * a 17.3 ft roof in Phoenix, 24 ft in Logan UT), the roof at 17 ft (derived,
 * as the retail store); storefront glass from 2 to 10 ft (borrowed from the
 * main street glazing bands of the retail store). Bollards are the scene's
 * equipment bollards: the 6 in pipe post of the EWEB standard, the height
 * has no source. Canopy depth, bollard spacing and offset are derived.
 */
export const CONVENIENCE_STORE = {
  roofM: 17 * FT,
  parapetM: 3 * FT,
  bulkheadM: 2 * FT,
  storefrontM: 10 * FT,
  door: { widthM: 6 * FT + 4 * IN, heightM: 7 * FT },
  canopyM: 6 * FT,
  signBandM: 3 * FT,
  bollard: {
    diameterM: 2 * EQUIPMENT_BOLLARD.radiusM,
    heightM: EQUIPMENT_BOLLARD.heightM,
    pitchM: 4 * FT,
    outM: 3 * FT,
  },
} as const;

export function createConvenienceStoreKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const c = CONVENIENCE_STORE;
  addBlock(p, 'wall', 0, lengthM, 0, c.roofM, -depthM, 0);
  const doorX = lengthM * 0.3 - c.door.widthM / 2;
  addPlinth(p, 'accent', 0, lengthM, depthM, c.bulkheadM, 0.03, [
    [doorX - 0.05, doorX + c.door.widthM + 0.05],
  ]);
  addFlatRoof(p, lengthM, depthM, c.roofM, c.roofM + c.parapetM);
  // Doors a third along the facade; storefront glazing either side of them.
  const dx = lengthM * 0.3 - c.door.widthM / 2;
  const top = c.storefrontM;
  addStorefront(p, {
    x: dx,
    y: 0,
    w: c.door.widthM,
    h: top,
    cols: 2,
    railY: c.door.heightM,
    door: true,
  });
  const a0 = 0.9;
  const a1 = dx - 0.1;
  const b0 = dx + c.door.widthM + 0.1;
  const b1 = lengthM - 0.9;
  for (const [x0, x1] of [
    [a0, a1],
    [b0, b1],
  ] as const) {
    if (x1 - x0 > 1) {
      addStorefront(p, {
        x: x0,
        y: c.bulkheadM,
        w: x1 - x0,
        h: top - c.bulkheadM,
        cols: Math.ceil((x1 - x0) / 1.5),
      });
    }
  }
  // The walkway canopy along the facade, its edge and the sign band above it.
  const cy = top + 0.25;
  addBlock(p, 'metal', 0, lengthM, cy, cy + 0.3, 0, c.canopyM);
  addBlock(p, 'fascia', 0, lengthM, cy - 0.05, cy + 0.35, c.canopyM, c.canopyM + 0.08);
  addBlock(p, 'fascia', 0.5, lengthM - 0.5, cy + 0.6, cy + 0.6 + c.signBandM, 0, 0.12);
  const lights = Math.max(2, Math.round(lengthM / 3));
  for (let i = 0; i < lights; i += 1) {
    const lx = (lengthM * (i + 0.5)) / lights;
    addBlock(
      p,
      'light',
      lx - 0.1,
      lx + 0.1,
      cy - 0.02,
      cy,
      c.canopyM / 2 - 0.1,
      c.canopyM / 2 + 0.1,
    );
  }
  // Pipe bollards along the storefront, clear of the doors.
  const b = c.bollard;
  for (let x = 0.6; x < lengthM - 0.3; x += b.pitchM) {
    if (x > dx - 0.4 && x < dx + c.door.widthM + 0.4) continue;
    p.add('metal', cylG(b.diameterM / 2, b.diameterM / 2, b.heightM, 12), {
      at: [x, b.heightM / 2, b.outM],
    });
    p.add('metal', cylG(b.diameterM / 2, 0.005, 0.06, 12), { at: [x, b.heightM + 0.03, b.outM] });
  }
  addRooftopUnit(p, lengthM * 0.6, -depthM * 0.5, c.roofM);
  addBlock(p, 'door', lengthM * 0.75, lengthM * 0.75 + 0.914, 0, 2.134, -depthM - 0.04, -depthM);
  return p.kit();
}
