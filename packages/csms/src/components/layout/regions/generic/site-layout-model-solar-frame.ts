// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The steel of a solar carport in one mesh: W-shape columns on their base
// plates with stiffeners, a tapered plate girder over each column and the
// C-channel purlins along the row. Frame of the canopy (`CarportFrame`): x
// along the row, z across it from the back edge, y up.

import * as THREE from 'three';
import { SOLAR_CARPORT, type CarportFrame } from '../../site-layout-solar';
import { ModelParts, boxG, sideProfileG, type Pt } from '../../site-layout-model-kit';

/**
 * Plate thicknesses of the light W and built-up sections of the class, derived
 * (flanges 20 mm, webs 12 mm); the purlin a cold formed C of 3 mm with 20 mm
 * lips, drawn 5 mm so its edge reads at 3 m.
 */
export const SOLAR_FRAME = {
  flangeM: 0.02,
  webM: 0.012,
  purlinM: 0.005,
  purlinLipM: 0.02,
  stiffenerM: 0.14,
} as const;

/** A plate `width` across x that follows the line from (z0, y0) to (z1, y1), `t` thick, under it for a negative `t`. */
function slopedPlate(
  p: ModelParts<'steel'>,
  x: number,
  width: number,
  a: Pt,
  b: Pt,
  t: number,
): void {
  const [dz, dy] = [b[0] - a[0], b[1] - a[1]];
  const len = Math.hypot(dz, dy);
  if (len < 0.01) return;
  const slope = Math.atan2(dy, dz);
  p.add('steel', boxG(width, Math.abs(t), len), {
    at: [
      x,
      (a[1] + b[1]) / 2 + (Math.cos(slope) * t) / 2,
      (a[0] + b[0]) / 2 - (Math.sin(slope) * t) / 2,
    ],
    rot: [-slope, 0, 0],
  });
}

export function carportSteelParts(frame: CarportFrame): ModelParts<'steel'> {
  const c = SOLAR_CARPORT;
  const s = SOLAR_FRAME;
  const p = new ModelParts<'steel'>();
  const bottom = frame.pierTopY + c.basePlateThickM;
  const h = frame.columnTopY - bottom;
  const u = frame.columnU;
  for (const x of frame.columnXs) {
    // The web runs across the stalls (the strong axis carries the cantilever).
    for (const side of [-1, 1]) {
      p.add('steel', boxG(c.columnFlangeM, h, s.flangeM), {
        at: [x, bottom + h / 2, u + side * (c.columnDepthM / 2 - s.flangeM / 2)],
      });
      // Stiffeners between flange and base plate.
      const k = s.stiffenerM;
      for (const across of [-0.06, 0.06]) {
        const tri = new THREE.Shape();
        tri.moveTo(0, 0);
        tri.lineTo(k * 0.55, 0);
        tri.lineTo(0, k);
        tri.closePath();
        const g = new THREE.ExtrudeGeometry(tri, { depth: 0.012, bevelEnabled: false });
        p.add('steel', g, {
          at: [x + across + (side > 0 ? -0.006 : 0.006), bottom, u + (side * c.columnDepthM) / 2],
          rot: [0, side > 0 ? -Math.PI / 2 : Math.PI / 2, 0],
        });
      }
    }
    p.add('steel', boxG(s.webM, h, c.columnDepthM - 2 * s.flangeM), {
      at: [x, bottom + h / 2, u],
    });
    // The girder over the full depth, its bottom on the column top, tapered to
    // each tip: a web between a top flange and two sloped bottom flanges.
    const low = (z: number): Pt => [z, frame.girderBottomAt(z)];
    const high = (z: number): Pt => [z, frame.girderTopAt(z)];
    const D = frame.depthM;
    p.add('steel', sideProfileG([low(0), low(u), low(D), high(D), high(0)], s.webM), {
      at: [x, 0, 0],
    });
    slopedPlate(p, x, c.girderWidthM, high(0), high(D), -s.flangeM);
    slopedPlate(p, x, c.girderWidthM, low(0), low(u), s.flangeM);
    slopedPlate(p, x, c.girderWidthM, low(u), low(D), s.flangeM);
    // End plates close the tips, web stiffeners stand over the column flanges.
    for (const z of [0, D]) {
      const [y0, y1] = [frame.girderBottomAt(z), frame.girderTopAt(z)];
      p.add('steel', boxG(c.girderWidthM, y1 - y0, 0.01), { at: [x, (y0 + y1) / 2, z] });
    }
    for (const side of [-1, 1]) {
      const z = u + side * (c.columnDepthM / 2 - s.flangeM / 2);
      if (z < 0 || z > D) continue;
      const [y0, y1] = [frame.girderBottomAt(z), frame.girderTopAt(z)];
      p.add('steel', boxG(c.girderWidthM, y1 - y0, 0.012), { at: [x, (y0 + y1) / 2, z] });
    }
  }
  // The purlins: C sections open toward the back edge, along the whole row.
  const length = frame.maxX - frame.minX;
  const mid = (frame.minX + frame.maxX) / 2;
  const w = c.purlinWidthM / 2;
  const t = s.purlinM;
  for (const q of frame.purlins) {
    const d = q.topY - q.bottomY;
    const lip = s.purlinLipM;
    const section: Pt[] = [
      [-w, 0],
      [w, 0],
      [w, d],
      [-w, d],
      [-w, d - lip],
      [-w + t, d - lip],
      [-w + t, d - t],
      [w - t, d - t],
      [w - t, t],
      [-w + t, t],
      [-w + t, lip],
      [-w, lip],
    ];
    p.add('steel', sideProfileG(section, length), { at: [mid, q.bottomY, q.u] });
  }
  return p;
}
