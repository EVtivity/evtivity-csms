// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// An apartment block, generic: four stories of flats over a brick ground
// floor, a flat roof behind a parapet, a window in every bay, balconies with
// guards and sliding doors in every other bay of the upper floors, and the
// lobby entrance with a canopy at the middle of the facade.

import { ModelParts, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addFlatRoof,
  addHouseWindow,
  addRailing,
  addRooftopUnit,
  addStorefront,
} from './site-layout-model-building-parts';

const FT = 0.3048;

/**
 * Apartment block: four stories at 10 ft floor to floor (WoodWorks; CTBUH
 * 3.1 m), 6 ft deep balconies (Berkeley and San Leandro minimums; Anaheim 7
 * ft). The parapet, bay width, 5 by 5 ft windows and 8 ft sliding doors are derived.
 */
export const APARTMENT_BLOCK = {
  stories: 4,
  storyM: 10 * FT,
  parapetM: 3 * FT,
  bayM: 12 * FT,
  window: { widthM: 5 * FT, heightM: 5 * FT, sillM: 3 * FT },
  balcony: { depthM: 6 * FT, widthM: 9 * FT },
  slidingDoor: { widthM: 8 * FT, heightM: 6 * FT + 8 * 0.0254 },
} as const;

export function createApartmentBlockKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const a = APARTMENT_BLOCK;
  const roof = a.stories * a.storyM;
  addBlock(p, 'accent', 0, lengthM, 0, a.storyM, -depthM, 0);
  addBlock(p, 'wall', 0, lengthM, a.storyM, roof, -depthM, 0);
  addFlatRoof(p, lengthM, depthM, roof, roof + a.parapetM);
  for (let s = 1; s < a.stories; s += 1) {
    addBlock(
      p,
      'trim',
      -0.04,
      lengthM + 0.04,
      s * a.storyM - 0.12,
      s * a.storyM + 0.08,
      -depthM - 0.04,
      0.04,
    );
  }
  const bays = Math.max(3, Math.floor(lengthM / a.bayM));
  const bw = lengthM / bays;
  const lobby = Math.floor(bays / 2);
  for (let s = 0; s < a.stories; s += 1) {
    const fy = s * a.storyM + 0.1;
    for (let b = 0; b < bays; b += 1) {
      const cx = (b + 0.5) * bw;
      if (s === 0 && b === lobby) {
        const dw = 2.2;
        addStorefront(p, {
          x: cx - dw / 2,
          y: 0,
          w: dw,
          h: 2.9,
          cols: 2,
          railY: 2.134,
          door: true,
        });
        addBlock(p, 'metal', cx - 2, cx + 2, 3.1, 3.3, 0, 2);
        addBlock(p, 'light', cx - 0.15, cx + 0.15, 3.05, 3.1, 0.9, 1.1);
        continue;
      }
      const balcony = s > 0 && b % 2 === 1;
      if (balcony) {
        const sd = a.slidingDoor;
        addStorefront(p, { x: cx - sd.widthM / 2, y: fy, w: sd.widthM, h: sd.heightM, cols: 2 });
        const bwid = a.balcony.widthM;
        const bd = a.balcony.depthM;
        addBlock(p, 'accent', cx - bwid / 2, cx + bwid / 2, fy - 0.2, fy, 0, bd);
        addRailing(p, cx - bwid / 2, bd, cx + bwid / 2, bd, fy);
        addRailing(p, cx - bwid / 2, 0, cx - bwid / 2, bd, fy);
        addRailing(p, cx + bwid / 2, 0, cx + bwid / 2, bd, fy);
      } else {
        const w = a.window;
        addHouseWindow(p, {
          x: cx - w.widthM / 2,
          y: fy + w.sillM,
          w: w.widthM,
          h: w.heightM,
          rail: false,
        });
      }
      const w = a.window;
      addHouseWindow(p, {
        x: cx - w.widthM / 2,
        y: fy + w.sillM,
        w: w.widthM,
        h: w.heightM,
        face: -depthM,
        side: 'back',
        rail: false,
      });
    }
    const w = a.window;
    for (const z of [depthM * 0.3, depthM * 0.7]) {
      addHouseWindow(p, {
        x: z - w.widthM / 2,
        y: fy + w.sillM,
        w: w.widthM,
        h: w.heightM,
        side: 'left',
        face: 0,
        rail: false,
      });
      addHouseWindow(p, {
        x: z - w.widthM / 2,
        y: fy + w.sillM,
        w: w.widthM,
        h: w.heightM,
        side: 'right',
        face: lengthM,
        rail: false,
      });
    }
  }
  for (const f of [0.25, 0.5, 0.75]) addRooftopUnit(p, lengthM * f, -depthM * 0.5, roof);
  return p.kit();
}
