// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A two-story house, generic: two floors on a raised foundation, a belt
// board between them, a steeper gable roof, and a covered front porch on
// posts across part of the facade with the entry door under it.

import { ModelParts, boxG, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addGableRoof,
  addHouseDoor,
  addPost,
} from './site-layout-model-building-parts';
import { HOUSE, addCornerBoards, addWindowsAlong } from './site-layout-model-house-ranch';

const FT = 0.3048;

/**
 * The two-story roof (6 in 12, as the ranch) and an 8 ft deep front porch
 * (Petaluma SmartCode 4.40.050 and Fircrest WA frontage standards 2020; 6 ft
 * in Columbia TN and Chapel Hill).
 */
export const TWO_STORY_HOUSE = {
  pitch: 6 / 12,
  /** The porch's share of the facade, post height and roof rise are derived. */
  porch: { depthM: 8 * FT, shareOfFacade: 0.55 },
} as const;

export function createTwoStoryHouseKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const h = HOUSE;
  const floor = h.foundationM;
  const second = floor + h.floorToFloorM;
  const plate = second + h.wallM;
  addBlock(p, 'accent', -0.02, lengthM + 0.02, 0, floor, -depthM - 0.02, 0.02);
  addBlock(p, 'wall', 0, lengthM, floor, plate, -depthM, 0);
  addBlock(p, 'trim', -0.03, lengthM + 0.03, second - 0.1, second + 0.1, -depthM - 0.03, 0.03);
  addCornerBoards(p, lengthM, depthM, floor, plate);
  addGableRoof(p, {
    x0: 0,
    x1: lengthM,
    zBack: -depthM,
    zFront: 0,
    eaveY: plate,
    pitch: TWO_STORY_HOUSE.pitch,
    overhangM: h.overhangM,
  });
  // The porch: a deck at floor height, posts at its front edge and a shed roof.
  const porch = TWO_STORY_HOUSE.porch;
  const px0 = 0.6;
  const px1 = Math.min(lengthM - 0.6, px0 + lengthM * porch.shareOfFacade);
  const pd = porch.depthM;
  addBlock(p, 'accent', px0, px1, 0, floor, 0, pd);
  addBlock(p, 'accent', (px0 + px1) / 2 - 0.7, (px0 + px1) / 2 + 0.7, 0, floor / 2, pd, pd + 0.3);
  const postTop = floor + 2.6;
  const posts = Math.max(2, Math.round((px1 - px0) / 2.4) + 1);
  for (let i = 0; i < posts; i += 1) {
    addPost(p, px0 + 0.1 + ((px1 - px0 - 0.2) * i) / (posts - 1), pd - 0.1, floor, postTop);
  }
  addBlock(p, 'trim', px0, px1, postTop, postTop + 0.25, pd - 0.2, pd);
  const rise = 0.5;
  const slope = Math.atan(rise / pd);
  p.add('roof', boxG(px1 - px0 + 0.3, 0.1, pd + 0.3), {
    at: [(px0 + px1) / 2, postTop + 0.25 + rise / 2 + 0.06, pd / 2],
    rot: [slope, 0, 0],
  });
  const doorX = (px0 + px1) / 2 - h.door.widthM / 2;
  addHouseDoor(p, doorX, h.door.widthM, h.door.heightM, 0, floor);
  addWindowsAlong(p, px0 + 0.5, doorX - 0.5, floor, 'front', 0);
  addWindowsAlong(p, doorX + h.door.widthM + 0.5, lengthM - 0.8, floor, 'front', 0);
  addWindowsAlong(p, 0.8, lengthM - 0.8, second, 'front', 0);
  for (const y of [floor, second]) {
    addWindowsAlong(p, 0.8, lengthM - 0.8, y, 'back', -depthM);
    addWindowsAlong(p, 1, depthM - 1, y, 'left', 0);
    addWindowsAlong(p, 1, depthM - 1, y, 'right', lengthM);
  }
  return p.kit();
}
