// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The overhead cable management of a tall dual-port AC pedestal, generic:
// a mast up from the pedestal head to the tall pedestal's top, a cross arm,
// and at each end a spring retractor reel whose tether holds its port's
// cable up off the ground. It sits on the AC pedestal model (the head, the
// holsters, the cables and their hooks stay the pedestal's). Frame: the
// pedestal's, y up, its front facing +z.

import { ModelParts, boxG, cylG, latheG, roundBoxG, type ModelKit } from './site-layout-model-kit';
import type { ChargerSlot } from './regions/generic/site-layout-model-charger-parts';
import { AC_PEDESTAL } from './regions/generic/site-layout-model-ac-pedestal';
import { AC_HOLSTER } from './site-layout-charger-cables';

/**
 * ChargePoint CT4025: the 8 ft (2440 mm) pedestal with overhead cable
 * management, 6 ft models 1830 mm (CT4000 data sheet,
 * https://docs.chargepoint.com/ref-docs/content/pdfs/2-ac/ct4000/ct4000-ds.pdf);
 * the CT4000 takes a Cable Management Kit on a pedestal or wall (site design
 * guide, https://docs.chargepoint.com/ref-docs/content/pdfs/2-ac/ct4000/ct4000-sdg.pdf).
 * Derived: the 2.44 m top; a 100 x 100 mm mast from the head top (1.499 m);
 * the cross arm reaching over each holster (`AC_HOLSTER`), its reels 160
 * mm across at 2.3 m, each tether down to 1.75 m, above head height.
 */
export const PEDESTAL_RETRACTOR = {
  topM: 2.44,
  mastM: 0.1,
  arm: { heightM: 0.06, depthM: 0.08 },
  reel: { radiusM: 0.08, widthM: 0.07, yM: 2.3 },
  tetherEndM: 1.75,
} as const;

export function createPedestalRetractorKit(): ModelKit<ChargerSlot> {
  const r = PEDESTAL_RETRACTOR;
  const p = new ModelParts<ChargerSlot>();
  const base = AC_PEDESTAL.head.topM;
  const mastH = r.topM - base;
  p.add('shell', roundBoxG(r.mastM, mastH, r.mastM, 0.01), {
    at: [0, base + mastH / 2, -0.02],
  });
  const reach = AC_HOLSTER.x + 0.02;
  const armY = r.topM - r.arm.heightM / 2;
  p.add('shell', roundBoxG(reach * 2 + 0.06, r.arm.heightM, r.arm.depthM, 0.01), {
    at: [0, armY, -0.02],
  });
  p.add('accent', boxG(reach * 2 + 0.07, 0.012, r.arm.depthM + 0.004), {
    at: [0, armY + r.arm.heightM / 2 - 0.006, -0.02],
  });
  for (const side of [-1, 1] as const) {
    const x = side * reach;
    // The reel housing: a lathed drum hung under the arm on a bracket.
    p.add('metal', boxG(0.02, r.topM - r.reel.yM - r.arm.heightM, 0.02), {
      at: [x, (r.reel.yM + r.topM - r.arm.heightM) / 2, -0.02],
    });
    p.add(
      'trim',
      latheG(
        [
          [0, -r.reel.widthM / 2],
          [r.reel.radiusM - 0.01, -r.reel.widthM / 2],
          [r.reel.radiusM, -r.reel.widthM / 2 + 0.01],
          [r.reel.radiusM, r.reel.widthM / 2 - 0.01],
          [r.reel.radiusM - 0.01, r.reel.widthM / 2],
          [0, r.reel.widthM / 2],
        ],
        20,
      ),
      { at: [x, r.reel.yM, -0.02], rot: [0, 0, Math.PI / 2] },
    );
    // The tether down to its clamp, and the clamp.
    const len = r.reel.yM - r.reel.radiusM - r.tetherEndM;
    p.add('rubber', cylG(0.003, 0.003, len, 6), {
      at: [x, r.tetherEndM + len / 2, -0.02],
    });
    p.add('metal', cylG(0.014, 0.014, 0.04, 10), { at: [x, r.tetherEndM, -0.02] });
  }
  return p.kit();
}
