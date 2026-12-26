// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A bus maintenance bay building for the site layout designer, generic: one
// drive-through bay per overhead door pair, ribbed metal cladding over a
// concrete base wall, a sectional overhead door with view panels at both ends
// of each bay, a personnel door with a view panel beside the doors, a band of
// clerestory windows along the sides and exhaust fans on the roof.
// Frame: the front facade at z = 0 facing +z, x from 0 to the building width,
// the bays running back to z = -length, y up.

import { ModelParts, type ModelKit } from './site-layout-model-kit';
import {
  type BuildingSlot,
  addBlock,
  addFlatRoof,
  addRooftopUnit,
  addSectionalDoor,
  addStorefront,
} from './site-layout-model-building-parts';
import { onWall } from './site-layout-model-wall-openings';
import { MAINTENANCE_BAY, maintenanceBayWidths } from '@evtivity/lib/site-layout-design';

/** The roof line: the clear height over the lifts plus the structure. */
export function maintenanceRoofM(): number {
  return MAINTENANCE_BAY.clearM + MAINTENANCE_BAY.structureM;
}

/** The middle of each bay along the facade, from x = 0. */
export function maintenanceBayCenters(widthM: number): number[] {
  const centers: number[] = [];
  let x = 0;
  for (const w of maintenanceBayWidths(widthM)) {
    centers.push(x + w / 2);
    x += w;
  }
  return centers;
}

/** The bollards outside the jambs of every overhead door, front and back. */
export function maintenanceBollards(
  widthM: number,
  lengthM: number,
): Array<{ x: number; z: number }> {
  const half = Math.min(MAINTENANCE_BAY.door.widthM, widthM - 1) / 2 + 0.35;
  return maintenanceBayCenters(widthM).flatMap((c) => [
    { x: c - half, z: 0.5 },
    { x: c + half, z: 0.5 },
    { x: c - half, z: -lengthM - 0.5 },
    { x: c + half, z: -lengthM - 0.5 },
  ]);
}

/** One end face in its own facade frame: base wall between the doors, the doors, a personnel door. */
function endFace(local: ModelParts<BuildingSlot>, widthM: number): void {
  const m = MAINTENANCE_BAY;
  const d = Math.min(m.door.widthM, widthM - 1);
  const h = Math.min(m.door.heightM, m.clearM - 0.5);
  const gaps = maintenanceBayCenters(widthM).map(
    (c) => [c - d / 2 - 0.15, c + d / 2 + 0.15] as const,
  );
  let from = 0;
  for (const [g0, g1] of gaps) {
    if (g0 > from) addBlock(local, 'accent', from, g0, 0, m.baseWallM, 0, 0.06);
    from = g1;
  }
  if (widthM > from) addBlock(local, 'accent', from, widthM, 0, m.baseWallM, 0, 0.06);
  for (const [g0, g1] of gaps) {
    addSectionalDoor(local, g0 + 0.15, g1 - g0 - 0.3, h, 0.02, 6);
    addBlock(local, 'light', (g0 + g1) / 2 - 0.15, (g0 + g1) / 2 + 0.15, h + 0.5, h + 0.7, 0, 0.18);
  }
  // The personnel door with its view panel, between the first two overhead doors or beside the only one.
  const first = gaps[0];
  const second = gaps[1];
  const px =
    second != null && first != null
      ? (first[1] + second[0]) / 2 - 0.46
      : Math.max(0.5, (first?.[0] ?? 2) - 1.6);
  if (px > 0.2 && px + 0.92 < widthM - 0.2) {
    addBlock(local, 'trim', px - 0.06, px + 0.98, 0, 2.2, 0.04, 0.08);
    addBlock(local, 'door', px, px + 0.92, 0, 2.13, 0.06, 0.1);
    addBlock(local, 'glass', px + 0.3, px + 0.62, 1.2, 1.9, 0.1, 0.105);
    addBlock(local, 'metal', px + 0.74, px + 0.84, 0.95, 0.99, 0.1, 0.14);
  }
}

/** One side face in its own facade frame: base wall and a clerestory band. */
function sideFace(local: ModelParts<BuildingSlot>, lengthM: number): void {
  const m = MAINTENANCE_BAY;
  addBlock(local, 'accent', 0, lengthM, 0, m.baseWallM, 0, 0.06);
  const y0 = m.clearM - 3;
  const band = lengthM - 3;
  addStorefront(local, {
    x: 1.5,
    y: y0,
    w: band,
    h: 1.4,
    cols: Math.max(1, Math.round(band / 2.5)),
  });
}

export function createMaintenanceBayKit(widthM: number, lengthM: number): ModelKit<BuildingSlot> {
  const m = MAINTENANCE_BAY;
  const p = new ModelParts<BuildingSlot>();
  const w = widthM;
  const l = lengthM;
  const roof = maintenanceRoofM();
  const top = roof + m.parapetM;
  addBlock(p, 'wall', 0, w, 0, roof, -l, 0);
  addFlatRoof(p, w, l, roof, top);
  onWall(
    p,
    (local) => {
      endFace(local, w);
    },
    [0, 0, 0],
    0,
  );
  onWall(
    p,
    (local) => {
      endFace(local, w);
    },
    [w, 0, -l],
    Math.PI,
  );
  onWall(
    p,
    (local) => {
      sideFace(local, l);
    },
    [w, 0, 0],
    Math.PI / 2,
  );
  onWall(
    p,
    (local) => {
      sideFace(local, l);
    },
    [0, 0, -l],
    -Math.PI / 2,
  );
  // Exhaust fans over the bays (the repair garage ventilation).
  for (const c of maintenanceBayCenters(w)) addRooftopUnit(p, c, -l / 2, roof);
  return p.kit();
}
