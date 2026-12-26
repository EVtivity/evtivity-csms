// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Local Controller's weatherproof enclosure, generic: a light grey
// polycarbonate box with a hinged door and its seam, a key lock, a drip
// hood over the top, cable glands in the bottom, a short LTE antenna on top
// and a status window; and the mounts it stands on away from a wall (a
// strut frame on the equipment pad, or a galvanized post with a pole kit).
// Frame: y up, the enclosure's back on z = 0, its front facing +z, centered
// on x; `bottomM` is the enclosure bottom above grade.

import {
  ModelParts,
  boxG,
  cylG,
  latheG,
  roundBoxG,
  sideProfileG,
  type ModelKit,
} from './site-layout-model-kit';
import { strutChannelG } from './regions/generic/site-layout-model-strut';

export const CONTROLLER_SLOTS = [
  'body',
  'door',
  'trim',
  'metal',
  'rubber',
  'light',
  'concrete',
] as const;
export type ControllerSlot = (typeof CONTROLLER_SLOTS)[number];

/**
 * Fibox ARCA 304021: 300 x 400 x 210 mm, polycarbonate RAL 7035 light grey,
 * IP66 (EN 60529), IK10, 3 mm double-bit lock with key, pole mount and rain
 * canopy accessories (https://www.farnell.com/datasheets/2361777.pdf); the
 * class bracketed by the Hammond PJ12106 308 x 261 x 156 mm NEMA 4X
 * (https://www.hammfg.com/part/pj1086), the Siemens VersiComm 305 x 406 x
 * 254 mm and the ChargePoint Gateway 281 x 341 x 135 mm; conduit into the
 * bottom (https://docs.chargepoint.com/cpdocs-sec/content/2-ac/cpgw/lte/ig/cpgw-lte.htm);
 * an external LTE antenna 80 x 14.7 x 74 mm on an M10 thread through the
 * cabinet roof (KEBA KeContact M20 technical data,
 * https://manuals.plus/m/bb9e6ac4e73f4834eb6e0d556b7b3ad512a9e671a7790c1b66a24f408f206e8c).
 * Derived: on a strut frame or post the bottom at 1.2 m and the top at 1.6
 * m (inside the 2.0 m of NEC 404.8(A), below the 1.8 to 2.4 m radio height of
 * the ChargePoint Gateway; no code sets a controller height); on a facade
 * over a sidewalk the bottom at 0.68 m, so the 210 mm deep box keeps the
 * 27 in protrusion limit of the 2010 ADA Standards 307.2; the drip hood 30
 * mm proud, sloping down to the front; three M20 glands; the strut frame
 * two 1.8 m posts on a 600 x 450 mm pad; the post a 2-3/8 in galvanized pipe
 * 1.9 m high in a 300 mm footing (pole kits take 76 mm pipe and up, nVent
 * Hoffman, https://hoffman.nvent.com/en-ca/products/pole-mount-kit).
 */
export const CONTROLLER_ENCLOSURE = {
  widthM: 0.3,
  heightM: 0.4,
  depthM: 0.21,
  bottomOnFrameM: 1.2,
  bottomOnFacadeM: 0.68,
  hood: { projectM: 0.03, thickM: 0.008 },
  antenna: { heightM: 0.074, widthM: 0.08, depthM: 0.0147 },
  glands: 3,
  frame: { postM: 1.8, padW: 0.6, padD: 0.45, padH: 0.1, spanM: 0.36 },
  post: { heightM: 1.9, radiusM: 0.0302, footingM: 0.3 },
} as const;

/** The enclosure, its bottom `bottomM` above grade. */
export function createControllerEnclosureKit(bottomM: number): ModelKit<ControllerSlot> {
  const e = CONTROLLER_ENCLOSURE;
  const p = new ModelParts<ControllerSlot>();
  const midY = bottomM + e.heightM / 2;
  p.add('body', roundBoxG(e.widthM, e.heightM, e.depthM - 0.02, 0.01), {
    at: [0, midY, (e.depthM - 0.02) / 2],
  });
  // The door: a shallow lid over the front, its seam a dark gap around it.
  p.add('trim', boxG(e.widthM - 0.01, e.heightM - 0.01, 0.004), {
    at: [0, midY, e.depthM - 0.021],
  });
  p.add('door', roundBoxG(e.widthM - 0.014, e.heightM - 0.014, 0.02, 0.008), {
    at: [0, midY, e.depthM - 0.01],
  });
  // The key lock and the hinges.
  p.add('metal', cylG(0.011, 0.011, 0.012, 14), {
    at: [e.widthM / 2 - 0.035, midY, e.depthM + 0.004],
    rot: [Math.PI / 2, 0, 0],
  });
  p.add('trim', boxG(0.003, 0.008, 0.002), { at: [e.widthM / 2 - 0.035, midY, e.depthM + 0.011] });
  for (const y of [midY - 0.12, midY + 0.12]) {
    p.add('trim', cylG(0.006, 0.006, 0.05, 10), {
      at: [-e.widthM / 2 + 0.004, y, e.depthM - 0.01],
    });
  }
  // The status window: a small dark lens with the router's light behind it.
  p.add('trim', roundBoxG(0.06, 0.025, 0.004, 0.004), { at: [0, midY + 0.12, e.depthM + 0.002] });
  p.add('light', boxG(0.012, 0.008, 0.003), { at: [-0.015, midY + 0.12, e.depthM + 0.004] });
  p.add('light', boxG(0.012, 0.008, 0.003), { at: [0.015, midY + 0.12, e.depthM + 0.004] });
  // The drip hood: a sloped sheet over the top and out past the door.
  const top = bottomM + e.heightM;
  p.add(
    'metal',
    sideProfileG(
      [
        [-0.005, top + 0.03],
        [e.depthM + e.hood.projectM, top + 0.005],
        [e.depthM + e.hood.projectM, top - 0.015],
        [e.depthM + e.hood.projectM - e.hood.thickM, top - 0.015],
        [e.depthM + e.hood.projectM - e.hood.thickM, top - 0.003],
        [-0.005, top + 0.03 - e.hood.thickM],
      ],
      e.widthM + 0.04,
    ),
  );
  // The cable glands in the bottom.
  for (let i = 0; i < e.glands; i += 1) {
    const x = (i - (e.glands - 1) / 2) * 0.08;
    p.add(
      'rubber',
      latheG(
        [
          [0, 0],
          [0.014, 0],
          [0.014, -0.012],
          [0.011, -0.02],
          [0.008, -0.03],
          [0, -0.03],
        ],
        12,
      ),
      { at: [x, bottomM, e.depthM / 2] },
    );
  }
  // The LTE antenna on top, through the hood (a fin on its threaded foot).
  const a = e.antenna;
  p.add('metal', cylG(0.008, 0.008, 0.012, 10), { at: [0, top + 0.035, e.depthM / 2] });
  p.add('trim', roundBoxG(a.depthM, a.heightM, a.widthM * 0.6, 0.006), {
    at: [0, top + 0.041 + a.heightM / 2, e.depthM / 2],
  });
  return p.kit();
}

/** The strut frame the enclosure stands on at the equipment pad, its pad included. */
export function createControllerStrutFrameKit(): ModelKit<ControllerSlot> {
  const e = CONTROLLER_ENCLOSURE;
  const f = e.frame;
  const p = new ModelParts<ControllerSlot>();
  p.add('concrete', roundBoxG(f.padW, f.padH, f.padD, 0.015), { at: [0, f.padH / 2, 0] });
  for (const sx of [-1, 1]) {
    p.add('metal', strutChannelG(f.postM, 'y'), {
      at: [(sx * f.spanM) / 2, f.padH + f.postM / 2, -0.02],
    });
    p.add('metal', boxG(0.1, 0.006, 0.1), { at: [(sx * f.spanM) / 2, f.padH + 0.003, -0.02] });
  }
  for (const y of [e.bottomOnFrameM + 0.05, e.bottomOnFrameM + e.heightM - 0.05]) {
    p.add('metal', strutChannelG(f.spanM + 0.06, 'x'), { at: [0, y, 0.0] });
  }
  return p.kit();
}

/** The galvanized post with its footing and the pole kit's two straps. */
export function createControllerPostKit(): ModelKit<ControllerSlot> {
  const e = CONTROLLER_ENCLOSURE;
  const o = e.post;
  const p = new ModelParts<ControllerSlot>();
  p.add('concrete', cylG(o.footingM / 2, o.footingM / 2, 0.1, 18), { at: [0, 0.05, -o.radiusM] });
  p.add('metal', cylG(o.radiusM, o.radiusM, o.heightM, 14), { at: [0, o.heightM / 2, -o.radiusM] });
  p.add('metal', cylG(o.radiusM + 0.006, o.radiusM + 0.006, 0.02, 14), {
    at: [0, o.heightM + 0.01, -o.radiusM],
  });
  for (const y of [e.bottomOnFrameM + 0.08, e.bottomOnFrameM + e.heightM - 0.08]) {
    p.add('trim', boxG(0.12, 0.03, 0.02), { at: [0, y, 0.0] });
    p.add('metal', cylG(o.radiusM + 0.004, o.radiusM + 0.004, 0.02, 14, true), {
      at: [0, y, -o.radiusM],
    });
  }
  return p.kit();
}
