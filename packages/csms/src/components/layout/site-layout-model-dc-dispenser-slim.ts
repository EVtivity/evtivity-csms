// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The slim DC dispenser of the 3D site layout, generic: a tall shallow body
// like a thick wall, its top rounded front and back, a full-height dark
// front fascia with the screen, light strip and emergency stop, a cable
// gland per holster on the side walls. The scene adds holsters, handles,
// cables and hooks where it puts them on the standard dispenser (one
// holster per side wall). Frame: the dispenser's front faces +z.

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
 * Tritium RTM75: 1998 H x 783 W x 309 D mm (Tritium RTM datasheet v8,
 * https://www.tritium.com.au/wp-content/uploads/2024/06/TRI153.DTA_.012_RTM-Datasheet-v8.pdf),
 * 1998 x 850 x 309 mm in the Gilbarco RTM 75 specifications
 * (https://www.gilbarco.com/eu/sites/gilbarco.com.eu/files/pdfs/RTM_SERIES_75%20Specifications_02.pdf),
 * "Simultaneous ready (dual EVSE)" option. Derived: the width is the DC
 * dispenser class median (732 mm, `DC_DISPENSER`) so the holsters, glands
 * and hooks stand where the scene puts them on every DC dispenser; the
 * 309 mm depth centered on the holster line (the front at 0.3 m); the screen,
 * light strip and stop at the standard dispenser's heights, the top corners
 * rounded 0.15 m.
 */
export const DC_DISPENSER_SLIM = {
  widthM: DC_DISPENSER.widthM,
  depthM: 0.309,
  heightM: 1.998,
  frontZ: DC_HOLSTER.z + 0.2,
  plinthM: 0.06,
  cornerM: 0.15,
  screen: { y: 1.45, widthM: 0.2, heightM: 0.12 },
  rfid: { y: 1.14 },
  lightY: 1.82,
  stop: { x: 0.24, y: 1.62 },
} as const;

export function createDcDispenserSlimKit(
  glands: ReadonlyArray<{ side: -1 | 1; backM: number; cableDiameterM: number }>,
): ChargerKit {
  const d = DC_DISPENSER_SLIM;
  const p = new ModelParts<ChargerSlot>();
  const front = d.frontZ;
  const back = front - d.depthM;
  const r = d.cornerM;
  const top = d.heightM;
  const profile: Pt[] = [
    [back, d.plinthM],
    [front, d.plinthM],
    [front, top - r],
    ...arc(front - r, top - r, r, 0, Math.PI / 2, 6).slice(1),
    ...arc(back + r, top - r, r, Math.PI / 2, Math.PI, 6).slice(1),
  ];
  p.add('shell', sideProfileG(profile, d.widthM, 0.015));
  p.add('trim', roundBoxG(d.widthM - 0.03, d.plinthM, d.depthM - 0.03, 0.008), {
    at: [0, d.plinthM / 2, (front + back) / 2],
  });
  // The full-height fascia, inset from the edges.
  const fasciaH = d.lightY + 0.06 - 0.2;
  p.add('trim', frontProfileG(roundedRect(d.widthM - 0.12, fasciaH, 0.05), 0.012, 0.003), {
    at: [0, 0.2 + fasciaH / 2, front + 0.004],
  });
  const s = d.screen;
  p.add(
    'metal',
    frontProfileG(roundedRect(s.widthM + 0.04, s.heightM + 0.04, 0.012), 0.012, 0.003),
    { at: [0, s.y, front + 0.011] },
  );
  p.add('glass', boxG(s.widthM, s.heightM, 0.006), { at: [0, s.y, front + 0.018] });
  p.add('light', frontProfileG(roundedRect(0.4, 0.016, 0.008), 0.006), {
    at: [0, d.lightY, front + 0.013],
  });
  p.add('warn', cylG(0.038, 0.038, 0.008, 18), {
    at: [d.stop.x, d.stop.y, front + 0.014],
    rot: [Math.PI / 2, 0, 0],
  });
  p.add('stop', cylG(0.026, 0.022, 0.03, 16), {
    at: [d.stop.x, d.stop.y, front + 0.03],
    rot: [Math.PI / 2, 0, 0],
  });
  // The AC or DC accent: a band down each front edge.
  for (const side of [-1, 1] as const) {
    p.add('accent', boxG(0.03, top - r - 0.3, 0.006), {
      at: [side * (d.widthM / 2 - 0.03), 0.15 + (top - r - 0.3) / 2 + 0.1, front + 0.003],
    });
    // A slim intake grille low on each side wall.
    for (const slat of louversG(d.depthM - 0.1, 0.16, 6)) {
      p.add('trim', slat, {
        at: [side * (d.widthM / 2 + 0.004), 0.35, (front + back) / 2],
        rot: [0, (side * Math.PI) / 2, 0],
      });
    }
  }
  seam(p, d.widthM - 0.08, 1.6, [0, 1.0, back - 0.002]);
  for (const g of glands) {
    const at = dcGland(g.side, g.backM);
    addCableGland(p, GLAND_SLOTS, at.at, at.axis, g.cableDiameterM);
  }
  return p.kit();
}
