// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A Local Controller built into other equipment, generic: in a switchboard
// a viewing window in the door shows the DIN rail module and the cellular
// router behind it, with an LTE antenna on the roof; in a charger only the
// antenna on its roof and a small status light show (the parts are inside).
// Frame: y up; the window kit on the door face at z = 0 facing +z (the
// modules stand in the window's recess in front of it), centered on x; the
// antenna kit standing on the origin.

import { ModelParts, boxG, cylG, roundBoxG, type ModelKit } from './site-layout-model-kit';
import {
  CONTROLLER_ENCLOSURE,
  type ControllerSlot,
} from './site-layout-model-controller-enclosure';

/**
 * RevPi Connect 4 96 H x 45 W x 110.5 D mm on a TH35 DIN rail
 * (https://hr.mouser.com/datasheet/3/5999/1/Technical_Datasheet_RevPi_Connect_4.pdf),
 * the ChargePilot controller hardware "in the control cabinet"
 * (https://revolutionpi.com/en/success-stories/detail/chargepilot-charging-and-energy-management);
 * Teltonika RUT956 110 x 50 x 100 mm, DIN rail
 * (https://wiki.teltonika-networks.com/view/RUT956_Spatial_Measurements_%26_Weight);
 * modules are IP20 and need the host enclosure (Phoenix Contact CHARX SEC-3100,
 * https://www.phoenixcontact.com/en-us/products/ac-charging-controller-charx-sec-3100-1139012);
 * an LTE antenna on the cabinet roof when there is no wired internet (KEBA
 * KeContact M20). Derived (no source): a 300 x 200 mm window frame 20 mm
 * deep, the TH35 rail 35 mm high in its recess, a 22 mm wide power supply
 * beside the two modules (drawn 12 mm deep, their fronts only).
 */
export const CONTROLLER_DIN = {
  window: { widthM: 0.3, heightM: 0.2, frameM: 0.015 },
  railM: 0.035,
  computer: { widthM: 0.045, heightM: 0.096 },
  router: { widthM: 0.05, heightM: 0.11 },
  supply: { widthM: 0.022, heightM: 0.09 },
} as const;

/** The viewing window with the modules behind it. */
export function createControllerWindowKit(): ModelKit<ControllerSlot> {
  const d = CONTROLLER_DIN;
  const w = d.window;
  const p = new ModelParts<ControllerSlot>();
  // The window frame on the door, and a dark back plate behind the rail.
  for (const [fw, fh, x, y] of [
    [w.widthM + 2 * w.frameM, w.frameM, 0, (w.heightM + w.frameM) / 2],
    [w.widthM + 2 * w.frameM, w.frameM, 0, -(w.heightM + w.frameM) / 2],
    [w.frameM, w.heightM, (w.widthM + w.frameM) / 2, 0],
    [w.frameM, w.heightM, -(w.widthM + w.frameM) / 2, 0],
  ] as const) {
    p.add('trim', boxG(fw, fh, 0.02), { at: [x, y, 0.01] });
  }
  p.add('trim', boxG(w.widthM, w.heightM, 0.002), { at: [0, 0, 0.001] });
  p.add('metal', boxG(w.widthM - 0.02, d.railM, 0.004), { at: [0, -0.01, 0.004] });
  // The modules on the rail: the computer, the router and the power supply.
  const parts = [
    { ...d.computer, x: -0.07 },
    { ...d.router, x: 0.0 },
    { ...d.supply, x: 0.06 },
  ];
  for (const m of parts) {
    p.add('body', roundBoxG(m.widthM, m.heightM, 0.012, 0.003), {
      at: [m.x, -0.01, 0.012],
    });
    p.add('light', boxG(0.006, 0.006, 0.002), {
      at: [m.x, -0.01 + m.heightM / 2 - 0.015, 0.019],
    });
  }
  return p.kit();
}

/** The LTE antenna on its threaded foot, and a status light beside it. */
export function createControllerAntennaKit(): ModelKit<ControllerSlot> {
  const a = CONTROLLER_ENCLOSURE.antenna;
  const p = new ModelParts<ControllerSlot>();
  p.add('metal', cylG(0.012, 0.014, 0.012, 12), { at: [0, 0.006, 0] });
  p.add('trim', roundBoxG(a.depthM, a.heightM, a.widthM * 0.6, 0.006), {
    at: [0, 0.012 + a.heightM / 2, 0],
  });
  p.add('light', cylG(0.008, 0.008, 0.006, 12), { at: [0.05, 0.003, 0] });
  return p.kit();
}
