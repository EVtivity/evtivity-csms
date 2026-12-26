// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A small freestanding outdoor cabinet for the Local Controller, generic: a
// concrete plinth, the cabinet with its roof overhang, one door with its
// seam, a three-point handle with a padlock hasp, louvers low and high on
// the sides and the LTE antenna on the roof. Frame: y up, centered on the
// origin, the door facing +z.

import {
  ModelParts,
  boxG,
  cylG,
  louversG,
  roundBoxG,
  sideProfileG,
  type ModelKit,
} from './site-layout-model-kit';
import {
  CONTROLLER_ENCLOSURE,
  type ControllerSlot,
} from './site-layout-model-controller-enclosure';

/**
 * Hammond PJFS freestanding NEMA 4X fiberglass cabinet 1829 H x 635 W x 622
 * D mm, three-point stainless handle with padlock provision, IP66
 * (https://www.hammfg.com/pdf/PJFS.pdf); freestanding NEMA 3R, 4 and 4X steel
 * lines in the same catalog
 * (https://cdn.automationdirect.com/static/specs/h_n3r44x_fs.pdf); the
 * Flipturn controller "installable standalone or with a weather-resistant
 * enclosure" (https://www.getflipturn.com/flipturn-controller). No source
 * gives a cabinet built for a controller alone. Derived: a small pedestal of
 * the class, 1100 mm high (inside the 1.0 to 1.2 m of the research) with the
 * PJFS width and two thirds of its depth (635 x 415 mm), on a 100 mm plinth;
 * the roof 30 mm over each side; the LTE antenna of `CONTROLLER_ENCLOSURE`.
 */
export const CONTROLLER_CABINET = {
  widthM: 0.635,
  depthM: 0.415,
  heightM: 1.1,
  plinthM: 0.1,
  roofOverM: 0.03,
} as const;

export function createControllerCabinetKit(): ModelKit<ControllerSlot> {
  const c = CONTROLLER_CABINET;
  const p = new ModelParts<ControllerSlot>();
  p.add('concrete', roundBoxG(c.widthM + 0.12, c.plinthM, c.depthM + 0.12, 0.015), {
    at: [0, c.plinthM / 2, 0],
  });
  const y0 = c.plinthM;
  const bodyH = c.heightM - c.plinthM - 0.03;
  p.add('body', roundBoxG(c.widthM, bodyH, c.depthM, 0.012), { at: [0, y0 + bodyH / 2, 0] });
  // The roof: a sheet sloping to the back, over the body on every side.
  const top = y0 + bodyH;
  const hd = c.depthM / 2 + c.roofOverM;
  p.add(
    'metal',
    sideProfileG(
      [
        [-hd, top],
        [hd, top],
        [hd, top + 0.02],
        [-hd, top + 0.035],
      ],
      c.widthM + 2 * c.roofOverM,
    ),
  );
  // The door, its seam and the three-point handle with its hasp.
  const doorH = bodyH - 0.1;
  p.add('trim', boxG(c.widthM - 0.05, doorH + 0.01, 0.004), {
    at: [0, y0 + 0.05 + doorH / 2, c.depthM / 2 + 0.001],
  });
  p.add('door', roundBoxG(c.widthM - 0.06, doorH, 0.012, 0.006), {
    at: [0, y0 + 0.05 + doorH / 2, c.depthM / 2 + 0.006],
  });
  const hx = c.widthM / 2 - 0.08;
  const hy = y0 + 0.05 + doorH * 0.55;
  p.add('metal', roundBoxG(0.03, 0.16, 0.025, 0.008), { at: [hx, hy, c.depthM / 2 + 0.024] });
  p.add('metal', cylG(0.012, 0.012, 0.012, 12), {
    at: [hx, hy - 0.11, c.depthM / 2 + 0.018],
    rot: [Math.PI / 2, 0, 0],
  });
  // Louvers low and high on each side wall (air in low, out high).
  for (const side of [-1, 1] as const) {
    for (const y of [y0 + 0.15, top - 0.15]) {
      for (const slat of louversG(c.depthM * 0.55, 0.12, 4)) {
        p.add('trim', slat, {
          at: [side * (c.widthM / 2 + 0.004), y, 0],
          rot: [0, (side * Math.PI) / 2, 0],
        });
      }
    }
  }
  // The LTE antenna on the roof.
  const a = CONTROLLER_ENCLOSURE.antenna;
  p.add('metal', cylG(0.008, 0.008, 0.012, 10), { at: [0, top + 0.04, -0.05] });
  p.add('trim', roundBoxG(a.depthM, a.heightM, a.widthM * 0.6, 0.006), {
    at: [0, top + 0.046 + a.heightM / 2, -0.05],
  });
  return p.kit();
}
