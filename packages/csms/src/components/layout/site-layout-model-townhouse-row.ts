// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A row of townhouses, generic: three or more joined units under one gable
// roof, each with a single garage door and its entry door on the ground
// floor, its living floors above, its own finish color, and a fire wall
// parapet through the roof between units.

import { ModelParts, sideProfileG, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addPlinth,
  addGableRoof,
  addHouseDoor,
  addSectionalDoor,
} from './site-layout-model-building-parts';
import { HOUSE, addWindowsAlong } from './site-layout-model-house-ranch';

const FT = 0.3048;

/**
 * A townhouse unit: 20 ft wide (ULI 15 to 25 ft; plan libraries 20 to 24 ft
 * wide, 40 to 57 ft deep), three stories (Raleigh UDO 2.2.3 caps 3 stories
 * and 45 ft), a 9 by 7 ft single garage door (Clopay, Amarr), a 6 in 12 roof.
 */
export const TOWNHOUSE = {
  unitWidthM: 20 * FT,
  stories: 3,
  pitch: 6 / 12,
  garageDoor: { widthM: 9 * FT, heightM: 7 * FT },
} as const;

/** How many units a row of `lengthM` holds (at least two). */
export function townhouseUnits(lengthM: number): number {
  return Math.max(2, Math.round(lengthM / TOWNHOUSE.unitWidthM));
}

export function createTownhouseRowKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const t = TOWNHOUSE;
  const h = HOUSE;
  const n = townhouseUnits(lengthM);
  const u = lengthM / n;
  const base = 0.15;
  const plate = base + (t.stories - 1) * h.floorToFloorM + h.wallM;
  const gw = Math.min(t.garageDoor.widthM, u - h.door.widthM - 1.2);
  addPlinth(
    p,
    'accent',
    0,
    lengthM,
    depthM,
    base,
    0.02,
    Array.from({ length: n }, (_, i) => [i * u + 0.4, i * u + 0.4 + gw] as const),
  );
  const ridge = addGableRoof(p, {
    x0: 0,
    x1: lengthM,
    zBack: -depthM,
    zFront: 0,
    eaveY: plate,
    pitch: t.pitch,
    overhangM: h.overhangM,
  });
  for (let i = 0; i < n; i += 1) {
    const x0 = i * u;
    // Alternate the two finishes so each unit reads as its own house.
    addBlock(p, i % 2 === 0 ? 'wall' : 'accent', x0, x0 + u, base, plate, -depthM, 0);
    if (i > 0) {
      // The fire wall: 30 in over the roof surface (IRC R302.2), so over the
      // rafter line by that and the roof slab; the IRC lets a rated roof replace it.
      const half = depthM / 2;
      const up = 0.76 + 0.12 / Math.cos(Math.atan(t.pitch));
      p.add(
        'wall',
        sideProfileG(
          [
            [-half, 0],
            [half, 0],
            [half, up],
            [0, ridge - plate + up],
            [-half, up],
          ],
          0.2,
        ),
        { at: [x0, plate, -half] },
      );
    }
    addSectionalDoor(p, x0 + 0.4, gw, t.garageDoor.heightM, 0);
    const dx = x0 + u - 0.45 - h.door.widthM;
    addHouseDoor(p, dx, h.door.widthM, h.door.heightM, 0, base);
    // A small entry roof over the door.
    addBlock(p, 'roof', dx - 0.3, dx + h.door.widthM + 0.3, base + 2.45, base + 2.55, 0, 0.9);
    for (let s = 1; s < t.stories; s += 1) {
      const fy = base + s * h.floorToFloorM;
      addWindowsAlong(p, x0 + 0.6, x0 + u - 0.6, fy, 'front', 0);
      addWindowsAlong(p, x0 + 0.6, x0 + u - 0.6, fy, 'back', -depthM);
    }
  }
  for (let s = 1; s < t.stories; s += 1) {
    const fy = base + s * h.floorToFloorM;
    addWindowsAlong(p, 1.5, depthM - 1.5, fy, 'left', 0);
    addWindowsAlong(p, 1.5, depthM - 1.5, fy, 'right', lengthM);
  }
  return p.kit();
}
