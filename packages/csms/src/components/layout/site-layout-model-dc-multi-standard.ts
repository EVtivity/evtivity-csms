// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The multi-standard DC dispenser of the 3D site layout, generic: one EVSE
// with a CCS and a CHAdeMO cable (and optionally an AC Type 2 cable), one
// vehicle at a time. A deep cabinet with an arched roof, a wide screen, a
// row of connector select buttons under it, the emergency stop and a cable
// gland per holster. The scene adds holsters, handles, cables and hooks.
// Frame: the dispenser's front faces +z.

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
  roundedRect,
  seam,
  type ChargerKit,
  type ChargerSlot,
} from './regions/generic/site-layout-model-charger-parts';
import {
  DC_DISPENSER,
  GLAND_SLOTS,
  dcGland,
} from './regions/generic/site-layout-model-dc-dispenser';

/**
 * ABB Terra 54 CJG: CCS 2, CHAdeMO and AC Type 2 43 kW cables of 3.9 m,
 * 1900 H x 565 W x 780 D mm, 325 kg, IP54, floor mounted (Terra 54 CJG22
 * product sheet, https://res.cloudinary.com/sonepar-fr/raw/upload/s--2IIyEAny--/v1/documents/26/51236258_FT.pdf;
 * Terra 54 CJ listing, https://onninen.fi/en/abb-laddstation-terra-54-cj/p/CGK150);
 * "simultaneous DC charging is never possible" (Terra 54 manual); Tritium
 * RTM75 CCS plus CHAdeMO, 1998 mm high (Gilbarco RTM 75 specifications).
 * Derived: 1900 mm high and 780 mm deep from the Terra 54 CJG, the width the
 * DC dispenser class median (732 mm, inside the 565 to 850 mm of the class)
 * so the holsters stand where the scene puts them; the roof an arc 60 mm
 * high; three select buttons 40 mm across, one per cable, under the screen.
 */
export const DC_MULTI_STANDARD = {
  widthM: DC_DISPENSER.widthM,
  depthM: 0.78,
  heightM: 1.9,
  frontZ: 0.4,
  plinthM: 0.08,
  archM: 0.06,
  screen: { y: 1.47, widthM: 0.22, heightM: 0.13 },
  buttons: { y: 1.3, pitchM: 0.07, radiusM: 0.02 },
  rfid: { y: 1.14 },
  lightY: 1.72,
  stop: { x: 0.25, y: 1.6 },
} as const;

export function createDcMultiStandardKit(
  glands: ReadonlyArray<{ side: -1 | 1; backM: number; cableDiameterM: number }>,
): ChargerKit {
  const d = DC_MULTI_STANDARD;
  const p = new ModelParts<ChargerSlot>();
  const front = d.frontZ;
  const back = front - d.depthM;
  const eave = d.heightM - d.archM;
  // The arched roof across the depth: an arc from the front eave to the back eave.
  const mid = (front + back) / 2;
  const half = d.depthM / 2;
  const rad = (half * half + d.archM * d.archM) / (2 * d.archM);
  const roof: Pt[] = [];
  for (let i = 1; i < 12; i += 1) {
    const z = front - (i / 12) * d.depthM;
    roof.push([z, eave + Math.sqrt(rad * rad - (z - mid) * (z - mid)) - (rad - d.archM)]);
  }
  const profile: Pt[] = [
    [back, d.plinthM],
    [front, d.plinthM],
    [front, eave],
    ...roof,
    [back, eave],
  ];
  p.add('shell', sideProfileG(profile, d.widthM, 0.02));
  p.add('trim', roundBoxG(d.widthM - 0.04, d.plinthM, d.depthM - 0.04, 0.01), {
    at: [0, d.plinthM / 2, mid],
  });
  // The roof trim band in the accent color, the dark front panel.
  p.add('accent', boxG(d.widthM + 0.006, 0.05, 0.006), { at: [0, eave - 0.05, front + 0.003] });
  const panelH = eave - 0.15 - 0.3;
  p.add('trim', frontProfileG(roundedRect(d.widthM - 0.1, panelH, 0.03), 0.012, 0.003), {
    at: [0, 0.3 + panelH / 2, front + 0.004],
  });
  const s = d.screen;
  p.add(
    'metal',
    frontProfileG(roundedRect(s.widthM + 0.05, s.heightM + 0.05, 0.015), 0.012, 0.003),
    { at: [0, s.y, front + 0.011] },
  );
  p.add('glass', boxG(s.widthM, s.heightM, 0.006), { at: [0, s.y, front + 0.018] });
  // One select button per cable, under the screen.
  for (const k of [-1, 0, 1]) {
    p.add('metal', cylG(d.buttons.radiusM + 0.006, d.buttons.radiusM + 0.006, 0.006, 16), {
      at: [k * d.buttons.pitchM, d.buttons.y, front + 0.012],
      rot: [Math.PI / 2, 0, 0],
    });
    p.add('light', cylG(d.buttons.radiusM, d.buttons.radiusM, 0.008, 16), {
      at: [k * d.buttons.pitchM, d.buttons.y, front + 0.016],
      rot: [Math.PI / 2, 0, 0],
    });
  }
  p.add('light', frontProfileG(roundedRect(0.34, 0.016, 0.008), 0.006), {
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
  for (const slat of louversG(0.5, 0.16, 7)) {
    p.add('trim', slat, { at: [0, 0.4, front + 0.012] });
  }
  for (const side of [-1, 1] as const) {
    seam(p, d.depthM - 0.14, 1.4, [side * (d.widthM / 2 + 0.002), 0.95, mid], true);
  }
  seam(p, d.widthM - 0.1, 1.5, [0, 0.95, back - 0.002]);
  for (const g of glands) {
    const at = dcGland(g.side, g.backM);
    addCableGland(p, GLAND_SLOTS, at.at, at.axis, g.cableDiameterM);
  }
  return p.kit();
}
