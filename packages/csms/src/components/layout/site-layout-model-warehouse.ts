// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A warehouse or fleet depot building, generic: a tall box of ribbed metal
// cladding over a concrete base wall, a low slope roof behind a parapet,
// rolling steel doors along the facade for trucks or buses, a personnel door
// under a small canopy and a band of clerestory windows.

import { ModelParts, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addFlatRoof,
  addRollUpDoor,
  addStorefront,
} from './site-layout-model-building-parts';

const FT = 0.3048;

/**
 * Warehouse dimensions: 28 ft clear (Cushman and Wakefield: 53 percent of US
 * stock at 27 ft or lower; CBRE: new builds average about 32 ft), the roof
 * line at 32 ft (derived: the clear height plus 4 ft of structure); 14 by 14
 * ft drive-in doors (a semi; MBTA bus maintenance facility guideline 2020,
 * Table 3.2-1 and 4.3.3). A bus depot needs 20 ft clear (MBTA Table 3.2-1), so
 * the depot footprint carries a warehouse height. The 4 ft base wall, the
 * 6 ft gap between doors are derived; the cladding ribs are the
 * `ribs` surface of the wall material (site-layout-surface.ts).
 */
export const WAREHOUSE = {
  roofM: 32 * FT,
  parapetM: 2 * FT,
  baseWallM: 4 * FT,
  door: { widthM: 14 * FT, heightM: 14 * FT, minGapM: 6 * FT },
} as const;

/** The drive-in doors a facade `lengthM` long holds (one to eight). */
export function warehouseDoors(lengthM: number): number {
  const w = WAREHOUSE.door;
  return Math.min(8, Math.max(1, Math.floor((lengthM - 6) / (w.widthM + w.minGapM))));
}

export function createWarehouseKit(lengthM: number, depthM: number): ModelKit<BuildingSlot> {
  const p = new ModelParts<BuildingSlot>();
  const w = WAREHOUSE;
  addBlock(p, 'wall', 0, lengthM, 0, w.roofM, -depthM, 0);
  addBlock(p, 'accent', -0.05, lengthM + 0.05, 0, w.baseWallM, -depthM - 0.05, 0.05);
  addFlatRoof(p, lengthM, depthM, w.roofM, w.roofM + w.parapetM);
  // The drive-in doors, spread from the right end; the personnel door at the left.
  const n = warehouseDoors(lengthM);
  const span = lengthM - 5;
  const pitch = span / n;
  for (let i = 0; i < n; i += 1) {
    const x = 5 + pitch * (i + 0.5) - w.door.widthM / 2;
    addBlock(p, 'accent', x - 0.4, x + w.door.widthM + 0.4, 0, w.door.heightM + 0.2, 0, 0.1);
    addRollUpDoor(p, x, w.door.widthM, w.door.heightM, 0.1);
  }
  addBlock(p, 'door', 1.6, 1.6 + 0.914, 0, 2.134, 0, 0.08);
  addBlock(p, 'metal', 1.2, 2.9, 2.6, 2.75, 0, 1.2);
  addBlock(p, 'light', 1.9, 2.2, 2.85, 3.05, 0, 0.18);
  // Clerestory windows high on the facade.
  addStorefront(p, { x: 0.8, y: w.roofM - 3, w: 3.2, h: 1.2, cols: 2, face: 0.04 });
  return p.kit();
}
