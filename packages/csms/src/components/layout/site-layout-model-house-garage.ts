// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A one-story house with an attached two-car garage, generic: the living
// part on a raised foundation under its gable roof, the garage wing at the
// right end on a slab at grade under a lower roof, its front flush with the
// house, a double sectional door facing the street (where home chargers
// usually hang, on the garage wall).

import { ModelParts, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addPlinth,
  addGableRoof,
  addHouseDoor,
  addSectionalDoor,
} from './site-layout-model-building-parts';
import {
  HOUSE,
  RANCH_HOUSE,
  addCornerBoards,
  addWindowsAlong,
} from './site-layout-model-house-ranch';

const FT = 0.3048;

/**
 * The two-car garage (65 percent of new homes have one, Census
 * Characteristics of New Housing 2024): 24 by 24 ft (builder guidance, 20 by
 * 20 ft the minimum), a 16 by 7 ft double door (Clopay and Amarr sizing
 * guides), the house wall height (a 7 ft door needs about 8 ft, Clopay).
 */
export const ATTACHED_GARAGE = {
  widthM: 24 * FT,
  depthM: 24 * FT,
  door: { widthM: 16 * FT, heightM: 7 * FT },
  wallM: HOUSE.wallM,
} as const;

export function createGarageHouseKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const h = HOUSE;
  const g = ATTACHED_GARAGE;
  const gw = Math.min(g.widthM, lengthM * 0.45);
  const gd = Math.min(g.depthM, depthM);
  const hx = lengthM - gw;
  const floor = h.foundationM;
  const plate = floor + h.wallM;
  // The living part.
  addBlock(p, 'accent', -0.02, hx, 0, floor, -depthM - 0.02, 0.02);
  addBlock(p, 'wall', 0, hx, floor, plate, -depthM, 0);
  addCornerBoards(p, hx, depthM, floor, plate);
  addGableRoof(p, {
    x0: 0,
    x1: hx,
    zBack: -depthM,
    zFront: 0,
    eaveY: plate,
    pitch: RANCH_HOUSE.pitch,
    overhangM: h.overhangM,
  });
  const doorX = hx * 0.55 - h.door.widthM / 2;
  addHouseDoor(p, doorX, h.door.widthM, h.door.heightM, 0, floor);
  addWindowsAlong(p, 0.8, doorX - 0.6, floor, 'front', 0);
  addWindowsAlong(p, doorX + h.door.widthM + 0.6, hx - 0.6, floor, 'front', 0);
  addWindowsAlong(p, 0.8, hx - 0.8, floor, 'back', -depthM);
  addWindowsAlong(p, 1, depthM - 1, floor, 'left', 0);
  // The garage wing: a curb of foundation, the walls, its own lower roof.
  const dw = Math.min(g.door.widthM, gw - 1);
  const dx = hx + (gw - dw) / 2;
  addPlinth(p, 'accent', hx, lengthM, gd, 0.15, 0.02, [[dx, dx + dw]]);
  addBlock(p, 'wall', hx, lengthM, 0.15, g.wallM, -gd, 0);
  addCornerBoards(p, gw, gd, 0.15, g.wallM, hx);
  addGableRoof(p, {
    x0: hx,
    x1: lengthM,
    zBack: -gd,
    zFront: 0,
    eaveY: g.wallM,
    pitch: RANCH_HOUSE.pitch,
    overhangM: h.overhangM,
  });
  addSectionalDoor(p, dx, dw, g.door.heightM, 0);
  addWindowsAlong(p, 1, gd - 1, 0.15, 'right', lengthM);
  return p.kit();
}
