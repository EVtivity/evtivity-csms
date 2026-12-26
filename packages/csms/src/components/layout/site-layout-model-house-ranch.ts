// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A one-story ranch house, generic: a long single floor on a raised
// foundation under a gable roof with its ridge along the street, the entry
// door off center, double hung windows round the walls.

import { ModelParts, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addGableRoof,
  addHouseDoor,
  addHouseWindow,
  spread,
} from './site-layout-model-building-parts';

const IN = 0.0254;

/**
 * Shared house dimensions. The wall: a 9 ft ceiling (the average new first
 * story, NAHB Trends in Home Buyer Preferences 2018) framed with a
 * 104-5/8 in precut stud and three plates, 109-1/4 in (JLC, Precut Stud
 * Lengths). Floor to floor: that wall plus an 11-7/8 in joist and a 3/4 in
 * subfloor, 121.9 in (derived; CTBUH uses 3.1 m). The entry door 3'0" by
 * 6'8" (IRC R311.2 asks 32 by 78 in clear). The window sill 36 in, between
 * the 24 in of IRC R312.2.1 and the 44 in of R310; the 36 by 60 in window
 * is derived. The 18 in crawl space foundation is derived.
 */
export const HOUSE = {
  foundationM: 18 * IN,
  wallM: 109.25 * IN,
  floorToFloorM: 121.9 * IN,
  door: { widthM: 36 * IN, heightM: 80 * IN },
  window: { widthM: 36 * IN, heightM: 60 * IN, sillM: 36 * IN },
  /** Windows no closer than this, center to center (derived). */
  windowPitchM: 2.6,
  overhangM: 18 * IN,
} as const;

/**
 * A 6 in 12 roof: mid range of the common 4 to 8 in 12 (Home Innovation
 * Research Labs, Builder Practices Reports 2019: two thirds of new homes 8 in 12 or lower).
 */
export const RANCH_HOUSE = { pitch: 6 / 12 } as const;

export function createRanchHouseKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const h = HOUSE;
  const floor = h.foundationM;
  const plate = floor + h.wallM;
  addBlock(p, 'accent', -0.02, lengthM + 0.02, 0, floor, -depthM - 0.02, 0.02);
  addBlock(p, 'wall', 0, lengthM, floor, plate, -depthM, 0);
  addCornerBoards(p, lengthM, depthM, floor, plate);
  addGableRoof(p, {
    x0: 0,
    x1: lengthM,
    zBack: -depthM,
    zFront: 0,
    eaveY: plate,
    pitch: RANCH_HOUSE.pitch,
    overhangM: h.overhangM,
  });
  const doorX = lengthM * 0.38 - h.door.widthM / 2;
  addHouseDoor(p, doorX, h.door.widthM, h.door.heightM, 0, floor);
  addWindowsAlong(p, 0.8, doorX - 0.6, floor, 'front', 0);
  addWindowsAlong(p, doorX + h.door.widthM + 0.6, lengthM - 0.8, floor, 'front', 0);
  addWindowsAlong(p, 0.8, lengthM - 0.8, floor, 'back', -depthM);
  addWindowsAlong(p, 1, depthM - 1, floor, 'left', 0);
  addWindowsAlong(p, 1, depthM - 1, floor, 'right', lengthM);
  return p.kit();
}

/** Corner boards at the four corners, from the foundation to the plate. */
export function addCornerBoards(
  p: ModelParts<BuildingSlot>,
  lengthM: number,
  depthM: number,
  y0: number,
  y1: number,
  x0 = 0,
): void {
  const w = 3.5 * IN;
  const t = 1 * IN;
  for (const x of [x0, x0 + lengthM]) {
    for (const z of [0, -depthM]) {
      const sx = x === x0 ? -1 : 1;
      const sz = z === 0 ? 1 : -1;
      addBlock(
        p,
        'trim',
        x - (sx < 0 ? t : w - t),
        x + (sx < 0 ? w - t : t),
        y0,
        y1,
        z,
        z + sz * t,
      );
      addBlock(
        p,
        'trim',
        x,
        x + sx * t,
        y0,
        y1,
        z - (sz > 0 ? w - t : t),
        z + (sz > 0 ? t : w - t),
      );
    }
  }
}

/** Double hung windows spread along one wall between `from` and `to`. */
export function addWindowsAlong(
  p: ModelParts<BuildingSlot>,
  from: number,
  to: number,
  floorY: number,
  side: 'front' | 'back' | 'left' | 'right',
  face: number,
): void {
  const w = HOUSE.window;
  for (const x of spread(from, to, w.widthM, HOUSE.windowPitchM)) {
    addHouseWindow(p, {
      x,
      y: floorY + w.sillM,
      w: w.widthM,
      h: w.heightM,
      face,
      ...(side === 'front' ? {} : { side }),
    });
  }
}
