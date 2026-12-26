// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The mounting post a wall box class unit stands on away from a wall,
// generic: a rectangular aluminium post on a bolted base flange with a top
// cap, the mounting plate the box hangs on and a bar out to the J cable hook
// beside the box. One box on the front (the slim single post), or two boxes
// back to back on the post's two side faces (the shared post). The boxes,
// docks and cables are the wall box's (`createAcWallBoxKit`). Frame: y up,
// the post on the origin, its front facing +z.

import { ModelParts, boxG, roundBoxG, type ModelKit } from './site-layout-model-kit';
import type { ChargerSlot } from './regions/generic/site-layout-model-charger-parts';
import { AC_WALL_BOX } from './regions/generic/site-layout-model-wall-box';
import { WALL_BOX_HOOK } from './site-layout-wall-box-cable';

/**
 * Easee Base 1-way post 1500 x 160 x 80 mm, mounting plate 380 x 160 x 45
 * mm, and the Base 2-way for two chargers back to back at the same size
 * (Easee Base product sheet,
 * https://midsummerwholesale.co.uk/pdfs/en-easee-base-productsheet-v1-03.pdf);
 * Alfen mounting post 1850 x 94 x 94 mm (https://alfen.com/media/530/download);
 * Zaptec Twin Column 1460 mm for two Zaptec Pro (Zaptec column sheet,
 * https://help.zaptec.com/hc/article_attachments/30155954457361); ABB Terra
 * AC dual pedestal 6AGC085684 1400 mm "for 2 Terra AC chargers", back to
 * back (https://sacchi.it/static/pim/hlr-system/ABB/MD22_BMECAT_20240410/EL6AGC085684.PDF).
 * Derived: the 1500 x 160 x 80 mm post of the median 1460 to 1500 mm class;
 * the box bottom 0.9 m, so its status ring reader (0.25 m up the box) is at
 * 1.15 m and its dock (0.12 m up) at 1.02 m, inside the 0.38 to 1.22 m reach
 * range of the 2010 ADA Standards 308.2 and 308.3; the hook bar a 30 x 30 mm
 * tube out to the wall box hook (`WALL_BOX_HOOK`, 0.46 m beside the box,
 * saddle at 1.2 m); the base flange 240 x 160 x 12 mm with four anchor bolts.
 */
export const CHARGER_POST = {
  widthM: 0.16,
  depthM: 0.08,
  heightM: 1.5,
  flange: { widthM: 0.24, depthM: 0.16, thickM: 0.012 },
  plate: { widthM: 0.38, heightM: 0.5, thickM: 0.012 },
  boxBottomM: 0.9,
  bar: { sizeM: 0.03 },
} as const;

/** Where a box hangs on the post: the plane (z in the box frame) its back sits on; the front face or a side face. */
export function chargerPostWallZ(side: boolean): number {
  const c = CHARGER_POST;
  return (side ? c.widthM : c.depthM) / 2 + c.plate.thickM;
}

/** The post's top, for the status marker. */
export function chargerPostTopM(): number {
  return CHARGER_POST.heightM + 0.02;
}

/**
 * The post alone: the post, flange, cap and, for each face that carries a
 * box (`faces`: turns about y, 0 the front), its mounting plate and hook bar.
 */
export function createChargerPostKit(
  faces: readonly number[],
  hookBar = true,
): ModelKit<ChargerSlot> {
  const c = CHARGER_POST;
  const p = new ModelParts<ChargerSlot>();
  p.add('shell', roundBoxG(c.widthM, c.heightM, c.depthM, 0.008), {
    at: [0, c.heightM / 2, 0],
  });
  p.add('trim', roundBoxG(c.widthM + 0.01, 0.02, c.depthM + 0.01, 0.006), {
    at: [0, c.heightM + 0.01, 0],
  });
  p.add('metal', boxG(c.flange.widthM, c.flange.thickM, c.flange.depthM), {
    at: [0, c.flange.thickM / 2, 0],
  });
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      p.add('metal', boxG(0.02, 0.03, 0.02), {
        at: [(sx * c.flange.widthM) / 2.6, c.flange.thickM + 0.015, (sz * c.flange.depthM) / 2.6],
      });
    }
  }
  // The dark trim band at the foot, where the supply cable enters.
  p.add('trim', boxG(c.widthM + 0.004, 0.12, c.depthM + 0.004), { at: [0, 0.08, 0] });
  for (const turn of faces) {
    const one = new ModelParts<ChargerSlot>();
    // The face the box hangs on: the post front for turn 0, a side face otherwise.
    const half = turn === 0 ? c.depthM / 2 : c.widthM / 2;
    const plateZ = half + c.plate.thickM / 2;
    const boxMid = c.boxBottomM + AC_WALL_BOX.heightM / 2;
    one.add('trim', roundBoxG(c.plate.widthM, c.plate.heightM, c.plate.thickM, 0.004), {
      at: [0, boxMid, plateZ],
    });
    // The bar out to the hook beside the box, under its saddle.
    const s = c.bar.sizeM;
    const barY = WALL_BOX_HOOK.saddleTopY - 0.05;
    const x0 = c.plate.widthM / 2 - 0.02;
    // A socket outlet box has no cable, so no hook bar.
    if (hookBar) {
      one.add('metal', boxG(WALL_BOX_HOOK.x - x0 + s, s, s), {
        at: [(x0 + WALL_BOX_HOOK.x) / 2, barY, half + s / 2],
      });
      one.add('metal', boxG(s * 1.6, s * 1.6, 0.006), {
        at: [WALL_BOX_HOOK.x, barY, half + s + 0.003],
      });
    }
    // A side face: the set turns with its box.
    p.addAll(one, { rot: [0, turn, 0] });
  }
  return p.kit();
}
