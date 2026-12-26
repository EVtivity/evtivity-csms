// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// One Type 2 socket-outlet of a German or other EU AC charger (the socket
// pedestal and the socket wall box): a round flange on the charger's face,
// the collar the plug seats in and the socket face with its contact openings.
//
// Frame: the outlet's center at (x, y), its face toward +z, standing on the
// plane `baseZ + 0.007` (the 7 mm face panel or front plate of the charger).

import { ModelParts, cylG, frontProfileG, type Pt, type Vec3 } from '../../site-layout-model-kit';
import {
  CONNECTOR_SPECS,
  HOLSTER,
  HOLSTER_DEPTH_M,
  faceOutline,
} from '../../site-layout-connectors';

/**
 * The outlet, derived from the plug it takes: the collar mouth is the Type 2
 * face outline (IEC 62196-2) plus the holster clearance, the collar 7 mm
 * wall standing `collarM` proud of the base plane, so the plug seats in it as
 * a handle seats in a holster; a 50 mm flange round it.
 */
export const TYPE2_SOCKET = { collarM: 0.045, flangeRM: 0.05, panelM: 0.007 } as const;

/** The material slots an outlet's parts go in, by the host model's names. */
export interface Type2SocketSlots<S extends string> {
  trim: S;
  rubber: S;
  metal: S;
}

/** Reversed points (a hole of a front outline runs clockwise). */
function hole(points: readonly Pt[]): Pt[] {
  return [...points].reverse();
}

function circle(cx: number, cy: number, r: number, n = 12): Pt[] {
  return Array.from({ length: n }, (_, i) => {
    const t = (2 * Math.PI * i) / n;
    return [cx + r * Math.cos(t), cy + r * Math.sin(t)] as const;
  });
}

/**
 * Adds one Type 2 socket-outlet centered at (`x`, `y`) on the plane `baseZ`:
 * the flange, the collar round the mouth, and inside it the socket face
 * with the seven contact openings of IEC 62196-2 Type 2; the five power and
 * earth openings closed by their shutters (a shuttered socket-outlet keeps
 * them closed until a plug enters), the two signal openings dark.
 */
export function addType2Socket<S extends string>(
  p: ModelParts<S>,
  slots: Type2SocketSlots<S>,
  x: number,
  y: number,
  baseZ: number,
): void {
  const t = TYPE2_SOCKET;
  const spec = CONNECTOR_SPECS.type2;
  const z0 = baseZ + t.panelM;
  const mouth = faceOutline(spec, HOLSTER.clearanceM).map(([px, py]) => [px, py] as const);
  const outer = faceOutline(spec, HOLSTER.clearanceM + 0.007).map(([px, py]) => [px, py] as const);
  // The flange on the face panel.
  p.add(slots.trim, frontProfileG(circle(0, 0, t.flangeRM, 28), 0.006, 0.002), {
    at: [x, y, z0 + 0.003],
  });
  // The collar round the mouth, to the mouth plane.
  const collarDepth = t.collarM - t.panelM;
  p.add(slots.trim, frontProfileG(outer, collarDepth, 0.0015, [hole(mouth)]), {
    at: [x, y, z0 + collarDepth / 2],
  });
  // The socket face 3 mm behind where a plug's face seats, with the contact openings.
  const faceZ = baseZ + t.collarM - HOLSTER.cupDepthM + 0.006 - 0.003;
  const openings = spec.contacts.map((c) => hole(circle(c.x, c.y, c.d / 2 + 0.0008, 10)));
  p.add(slots.rubber, frontProfileG(mouth, 0.003, 0, openings), { at: [x, y, faceZ] });
  // Behind the openings the dark socket body; the shutters close the power and earth ones.
  p.add(slots.trim, frontProfileG(mouth, 0.002), { at: [x, y, faceZ - 0.004] });
  for (const c of spec.contacts) {
    if (c.role === 'signal') continue;
    p.add(slots.metal, cylG(c.d / 2 + 0.0006, c.d / 2 + 0.0006, 0.0015, 12), {
      at: [x + c.x, y + c.y, faceZ - 0.0008],
      rot: [Math.PI / 2, 0, 0],
    });
  }
}

/**
 * The mounting point of the outlet at (`x`, `y`) on `baseZ`, in the frame of
 * `holsterPose`: the collar mouth stands `HOLSTER_DEPTH_M` in front of it, so
 * a plug seats in the socket exactly as a handle seats in a holster (facing
 * +z, level).
 */
export function type2SocketMount(x: number, y: number, baseZ: number): Vec3 {
  return [x, y, baseZ + TYPE2_SOCKET.collarM - HOLSTER_DEPTH_M];
}
