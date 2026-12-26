// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The compact DC wall charger (20 to 50 kW) of the 3D site layout on its
// floor stand, generic: the wall unit with its rounded front, screen, light
// strip and emergency stop, hung between the two side frames of the stand
// that carry its holsters, cable glands and hooks, a cross plate behind it
// and a base on the pad. Frame: the charger's front faces +z.

import {
  ModelParts,
  boxG,
  cylG,
  frontProfileG,
  louversG,
  roundBoxG,
  sideProfileG,
  type Pt,
} from './site-layout-model-kit';
import { addCableGland } from './regions/generic/site-layout-model-cable-gland';
import {
  arc,
  roundedRect,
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
 * Compact DC wall chargers (H x W x D, mm): ABB Terra DC Wallbox 24 kW
 * 770 x 584 x 294, wall or mobile cart, 3.5 or 7 m cables
 * (https://new.abb.com/ev-charging/products/car-charging/dc-wallbox); Delta
 * DC Wallbox 25 kW 680 x 430 x 230, wall or optional stand
 * (https://filecenter.deltaww.com/Products/download/08/Products-202202162316498232.pdf);
 * alpitronic HYC50 1300 x 520 x 250, wall or pedestal
 * (https://flare.shape404.agency/alpitronic/documents/ac84099e98719b3fa1827d6d1b48018d/EN_HYC50_INFO_Product_Data_Sheet_V1-2.pdf);
 * Autel MaxiCharger DC Compact 50 kW 1000 x 550 x 265, wall, pedestal or
 * wheels (https://cdn.shopify.com/s/files/1/0603/1710/6336/files/DC_Compact-040123.pdf).
 * Derived: the unit 885 x 551 x 258 mm (the median of the four); on its floor
 * stand (no wall at a free spot), its bottom 0.62 m so the screen (1.3 m) and
 * the RFID pad (1.12 m) stand inside the 0.38 to 1.22 m reach range of the
 * 2010 ADA Standards 308.2 for the pad; the stand's side frames at the DC
 * dispenser class width (732 mm) and 320 mm deep, so the holsters, glands
 * and hooks stand where the scene puts them on every DC dispenser; the frames
 * 1.55 m high.
 */
export const DC_WALLBOX = {
  unit: { widthM: 0.551, heightM: 0.885, depthM: 0.258, bottomM: 0.62 },
  frame: { widthM: DC_DISPENSER.widthM, depthM: 0.32, heightM: 1.55, thickM: 0.04 },
  frontZ: DC_HOLSTER.z + 0.2,
  screen: { y: 1.3, widthM: 0.15, heightM: 0.09 },
  rfid: { y: 1.12 },
  lightY: 1.44,
  stop: { x: 0.18, y: 1.05 },
} as const;

/** The stand top, for the status marker. */
export function dcWallboxTopM(): number {
  return Math.max(DC_WALLBOX.frame.heightM, DC_WALLBOX.unit.bottomM + DC_WALLBOX.unit.heightM);
}

export function createDcWallboxKit(
  glands: ReadonlyArray<{ side: -1 | 1; backM: number; cableDiameterM: number }>,
): ChargerKit {
  const d = DC_WALLBOX;
  const u = d.unit;
  const f = d.frame;
  const p = new ModelParts<ChargerSlot>();
  const front = d.frontZ;
  const frameMid = front - f.depthM / 2;
  // The two side frames and their feet, the cross plate behind the unit.
  for (const side of [-1, 1] as const) {
    const x = side * (f.widthM / 2 - f.thickM / 2);
    p.add('trim', roundBoxG(f.thickM, f.heightM, f.depthM, 0.008), {
      at: [x, f.heightM / 2, frameMid],
    });
    p.add('metal', boxG(f.thickM + 0.04, 0.012, f.depthM + 0.06), { at: [x, 0.006, frameMid] });
  }
  p.add('trim', boxG(f.widthM - 2 * f.thickM, f.heightM - 0.1, 0.02), {
    at: [0, (f.heightM - 0.1) / 2 + 0.05, front - u.depthM - 0.012],
  });
  p.add('metal', boxG(f.widthM, 0.03, 0.06), { at: [0, f.heightM - 0.015, frameMid] });
  // The unit: a side outline with a rounded top front and bottom front.
  const back = front - u.depthM;
  const y0 = u.bottomM;
  const y1 = u.bottomM + u.heightM;
  const r = 0.05;
  const profile: Pt[] = [
    [back, y0],
    ...arc(front - r, y0 + r, r, -Math.PI / 2, 0, 4),
    ...arc(front - r, y1 - r, r, 0, Math.PI / 2, 4),
    [back, y1],
  ];
  p.add('shell', sideProfileG(profile, u.widthM, 0.012));
  const fasciaH = u.heightM - 0.14;
  p.add('trim', frontProfileG(roundedRect(u.widthM - 0.08, fasciaH, 0.03), 0.01, 0.002), {
    at: [0, y0 + 0.07 + fasciaH / 2, front + 0.003],
  });
  p.add('accent', boxG(u.widthM - 0.02, 0.03, 0.006), { at: [0, y0 + 0.035, front - 0.002] });
  const s = d.screen;
  p.add(
    'metal',
    frontProfileG(roundedRect(s.widthM + 0.035, s.heightM + 0.035, 0.012), 0.01, 0.002),
    { at: [0, s.y, front + 0.009] },
  );
  p.add('glass', boxG(s.widthM, s.heightM, 0.005), { at: [0, s.y, front + 0.015] });
  p.add('light', frontProfileG(roundedRect(0.26, 0.014, 0.007), 0.005), {
    at: [0, d.lightY, front + 0.011],
  });
  p.add('warn', cylG(0.034, 0.034, 0.008, 18), {
    at: [d.stop.x, d.stop.y, front + 0.012],
    rot: [Math.PI / 2, 0, 0],
  });
  p.add('stop', cylG(0.024, 0.02, 0.028, 16), {
    at: [d.stop.x, d.stop.y, front + 0.026],
    rot: [Math.PI / 2, 0, 0],
  });
  for (const side of [-1, 1] as const) {
    for (const slat of louversG(u.depthM - 0.08, 0.14, 5)) {
      p.add('trim', slat, {
        at: [side * (u.widthM / 2 + 0.004), y0 + 0.2, front - u.depthM / 2],
        rot: [0, (side * Math.PI) / 2, 0],
      });
    }
  }
  for (const g of glands) {
    const at = dcGland(g.side, g.backM);
    addCableGland(p, GLAND_SLOTS, at.at, at.axis, g.cableDiameterM);
  }
  return p.kit();
}
