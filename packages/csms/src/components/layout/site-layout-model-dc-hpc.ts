// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The tall high-power DC dispenser of the 3D site layout, generic: a tall
// cabinet with a rounded crown, a large screen, and on each side a spring
// assisted cable management arm out over the holster that keeps the heavy
// liquid-cooled cable off the ground. The scene adds holsters, handles,
// cables and hooks. Frame: the dispenser's front faces +z.

import {
  ModelParts,
  boxG,
  cylG,
  frontProfileG,
  latheG,
  louversG,
  roundBoxG,
  sideProfileG,
  type Pt,
} from './site-layout-model-kit';
import { addCableGland } from './regions/generic/site-layout-model-cable-gland';
import {
  arc,
  roundedRect,
  seam,
  type ChargerKit,
  type ChargerSlot,
} from './regions/generic/site-layout-model-charger-parts';
import {
  DC_DISPENSER,
  DC_HOLSTER,
  GLAND_SLOTS,
  dcGland,
} from './regions/generic/site-layout-model-dc-dispenser';

/**
 * Tall high-power dispensers with cable management (H x W x D, mm): ABB
 * Terra 360 UL 2215 x 1210 x 764, "User-friendly cable retraction system"
 * (Terra 360 UL data sheet,
 * https://library.e.abb.com/public/e7c2402c24c049198ea653c93aea21f0/ABB_Emobility_Terra-360_UL_Data-Sheet_A.pdf);
 * ChargePoint Express 250 2241 x 730 x 441
 * (https://www.chargepoint.com/fleet/stations/express/specs); Kempower
 * Liquid-Cooled Satellite 1738 x 570 x 475 with spring-assisted cable support
 * (https://smatrics.com/sites/default/files/2026-03/kempower-liquid-cooled-satellite-eichrecht-datasheet-rev.1.10-12-2024-de.pdf);
 * Tritium PKM150 2360 x 535 x 1028
 * (https://www.tritium.com.au/wp-content/uploads/2024/06/PKM150_CSv6_RUv2_Datasheet.pdf).
 * Derived: 2228 mm high (the median of the four), 620 mm deep (the median
 * of 441, 475, 764 and 1028); the width the DC dispenser class median (732
 * mm, inside the 535 to 1210 mm of the four) so the holsters stand where the
 * scene puts them; each arm a 60 mm tube from the side wall top out 0.32 m
 * over its holster, its 120 mm tip pulley at 2.35 m and the support cable
 * down to a clamp at 1.55 m; the screen 15.6 in class (0.34 by
 * 0.2 m) at 1.5 m.
 */
export const DC_HPC = {
  widthM: DC_DISPENSER.widthM,
  depthM: 0.62,
  heightM: 2.228,
  frontZ: DC_HOLSTER.z + 0.24,
  plinthM: 0.08,
  crownM: 0.12,
  screen: { y: 1.5, widthM: 0.34, heightM: 0.2 },
  rfid: { y: 1.14 },
  lightY: 2.0,
  stop: { x: 0.27, y: 1.75 },
  arm: { outM: 0.32, rootYM: 2.05, tipYM: 2.35, tubeM: 0.06, pulleyM: 0.12, dropToYM: 1.55 },
} as const;

export function createDcHpcKit(
  glands: ReadonlyArray<{ side: -1 | 1; backM: number; cableDiameterM: number }>,
): ChargerKit {
  const d = DC_HPC;
  const p = new ModelParts<ChargerSlot>();
  const front = d.frontZ;
  const back = front - d.depthM;
  const top = d.heightM;
  const c = d.crownM;
  const profile: Pt[] = [
    [back, d.plinthM],
    [front, d.plinthM],
    [front, top - c],
    ...arc(front - c, top - c, c, 0, Math.PI / 2, 6).slice(1),
    [back + 0.04, top - 0.01],
    [back, top - 0.04],
  ];
  p.add('shell', sideProfileG(profile, d.widthM, 0.02));
  p.add('trim', roundBoxG(d.widthM - 0.04, d.plinthM, d.depthM - 0.04, 0.01), {
    at: [0, d.plinthM / 2, (front + back) / 2],
  });
  // The dark front panel with the screen, the accent band across the crown.
  const panelH = d.lightY - 0.06 - 0.25;
  p.add('trim', frontProfileG(roundedRect(d.widthM - 0.08, panelH, 0.04), 0.012, 0.003), {
    at: [0, 0.25 + panelH / 2, front + 0.004],
  });
  p.add('accent', boxG(d.widthM + 0.006, 0.08, 0.006), { at: [0, top - c - 0.06, front + 0.003] });
  const s = d.screen;
  p.add(
    'metal',
    frontProfileG(roundedRect(s.widthM + 0.04, s.heightM + 0.04, 0.015), 0.012, 0.003),
    { at: [0, s.y, front + 0.011] },
  );
  p.add('glass', boxG(s.widthM, s.heightM, 0.006), { at: [0, s.y, front + 0.018] });
  p.add('light', frontProfileG(roundedRect(0.5, 0.018, 0.009), 0.006), {
    at: [0, d.lightY, front + 0.013],
  });
  p.add('warn', cylG(0.04, 0.04, 0.008, 18), {
    at: [d.stop.x, d.stop.y, front + 0.014],
    rot: [Math.PI / 2, 0, 0],
  });
  p.add('stop', cylG(0.027, 0.022, 0.03, 16), {
    at: [d.stop.x, d.stop.y, front + 0.03],
    rot: [Math.PI / 2, 0, 0],
  });
  for (const slat of louversG(0.52, 0.2, 8)) {
    p.add('trim', slat, { at: [0, 0.42, front + 0.012] });
  }
  for (const side of [-1, 1] as const) {
    const sx = side * (d.widthM / 2);
    seam(p, d.depthM - 0.12, 1.7, [sx + side * 0.002, 1.05, (front + back) / 2], true);
    // The cable management arm: a root block, the sprung tube out and up, the tip pulley.
    const z = DC_HOLSTER.z;
    p.add('metal', roundBoxG(0.06, 0.12, 0.1, 0.01), { at: [sx + side * 0.03, d.arm.rootYM, z] });
    const dx = d.arm.outM;
    const dy = d.arm.tipYM - d.arm.rootYM;
    const len = Math.hypot(dx, dy);
    p.add('shell', cylG(d.arm.tubeM / 2, d.arm.tubeM / 2, len, 12), {
      at: [sx + side * (0.06 + dx / 2), d.arm.rootYM + dy / 2, z],
      rot: [0, 0, -side * Math.atan2(dx, dy)],
    });
    p.add(
      'trim',
      latheG(
        [
          [0, -0.02],
          [d.arm.pulleyM / 2, -0.02],
          [d.arm.pulleyM / 2 - 0.01, 0],
          [d.arm.pulleyM / 2, 0.02],
          [0, 0.02],
        ],
        16,
      ),
      { at: [sx + side * (0.06 + dx), d.arm.tipYM, z], rot: [Math.PI / 2, 0, 0] },
    );
    // The support cable from the pulley down to its clamp on the charging cable.
    const drop = d.arm.tipYM - d.arm.pulleyM / 2 - d.arm.dropToYM;
    p.add('rubber', cylG(0.006, 0.006, drop, 8), {
      at: [sx + side * (0.06 + dx), d.arm.dropToYM + drop / 2, z],
    });
    p.add('metal', cylG(0.02, 0.02, 0.05, 12), {
      at: [sx + side * (0.06 + dx), d.arm.dropToYM, z],
    });
  }
  for (const g of glands) {
    const at = dcGland(g.side, g.backM);
    addCableGland(p, GLAND_SLOTS, at.at, at.axis, g.cableDiameterM);
  }
  return p.kit();
}

/** The tip of the arm on `side`, where its cable hangs from. */
export function dcHpcArmTip(side: -1 | 1): [number, number, number] {
  const d = DC_HPC;
  return [side * (d.widthM / 2 + 0.06 + d.arm.outM), d.arm.tipYM, DC_HOLSTER.z];
}
