// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The steel U-bow guard (Rammschutzbügel) of the German and EU site layout.
// `createBowGuardKit` builds the geometry once, merged per material slot;
// `kit.build(materials)` returns a THREE.Group sharing it. Frame: y up,
// standing on y = 0, the bow in the x-y plane, its legs at +-x, centered on
// x = 0 and z = 0.

import {
  ModelParts,
  cylG,
  latheG,
  torusG,
  type ModelKit,
  type Pt,
  type Vec3,
} from '../../site-layout-model-kit';

/** Material slots of the U-bow guard. */
export const BOW_GUARD_SLOTS = ['coat', 'stripe', 'concrete'] as const;
export type BowGuardSlot = (typeof BOW_GUARD_SLOTS)[number];

/**
 * A generic U-bow guard, the class of the Schake Rammschutzbügel 477_09BG
 * data sheet (https://media.contorion.de/content/pdf/schake/de/DAT_Datenblatt_477_09BG.pdf):
 * a bent steel tube of 76 mm, 1000 mm wide and 1150 mm above the ground,
 * hot-dip galvanized with a yellow powder coat and black warning stripes,
 * cast in concrete (the Ziegler KITEE bows, 600 and 1200 x 1000 mm, use the
 * same 76 mm tube). Its height is over the CIAG 1.0 (03.2023) 5.2.5.2
 * minimum of 0.90 m for posts and bollards.
 *
 * Derived, no source gives them:
 * - `bendRadiusM`: two tube diameters to the tube's center line, so the
 *   corners read round at 1 m and stay inside the 1.00 x 1.15 m envelope.
 * - The stripes: 8 cm black bands at an 8 cm yellow pitch over the upper
 *   third of the legs and the whole top (CIAG 5.2.5.4 after DIN 18040-3:
 *   two 8 cm contrast bands, "bei Pollern mindestens im oberen Drittel").
 * - The footing: the concrete it is cast in, a collar of twice the tube
 *   radius at grade, crowned 15 mm to shed water (as the pipe bollard's).
 * - 16 segments round the tube: a multiple of 4, so the cylinders and the
 *   corner arcs share their vertices where they meet (no seam).
 */
export const BOW_GUARD = {
  tubeDiameterM: 0.076,
  widthM: 1,
  heightM: 1.15,
  bendRadiusM: 0.152,
  stripeM: 0.08,
  footing: { radiusM: 0.076, crownM: 0.015 },
  radialSegments: 16,
} as const;

/** The x of each leg's center line, in the bow's own frame. */
export const BOW_GUARD_LEG_X = BOW_GUARD.widthM / 2 - BOW_GUARD.tubeDiameterM / 2;

/** One piece of the tube's center line: a straight run or a corner arc. */
type CenterPiece =
  | { kind: 'line'; from: Vec3; to: Vec3; lengthM: number }
  | { kind: 'arc'; center: Vec3; from: number; to: number; lengthM: number };

/** The center line of the bow from the left foot over the top to the right foot. */
function centerLine(): CenterPiece[] {
  const b = BOW_GUARD;
  const r = b.tubeDiameterM / 2;
  const x = BOW_GUARD_LEG_X;
  const top = b.heightM - r;
  const R = b.bendRadiusM;
  const arcM = (Math.PI / 2) * R;
  return [
    { kind: 'line', from: [-x, 0, 0], to: [-x, top - R, 0], lengthM: top - R },
    { kind: 'arc', center: [-x + R, top - R, 0], from: Math.PI, to: Math.PI / 2, lengthM: arcM },
    { kind: 'line', from: [-x + R, top, 0], to: [x - R, top, 0], lengthM: 2 * (x - R) },
    { kind: 'arc', center: [x - R, top - R, 0], from: Math.PI / 2, to: 0, lengthM: arcM },
    { kind: 'line', from: [x, top - R, 0], to: [x, 0, 0], lengthM: top - R },
  ];
}

/**
 * Adds the tube from `s0` to `s1` meters along the bow: a straight run as an
 * open cylinder, a corner as a torus arc, so every band meets the next on the
 * same round section.
 */
function addTube(
  p: ModelParts<BowGuardSlot>,
  slot: BowGuardSlot,
  pieces: readonly CenterPiece[],
  s0: number,
  s1: number,
): void {
  const r = BOW_GUARD.tubeDiameterM / 2;
  const n = BOW_GUARD.radialSegments;
  let start = 0;
  for (const piece of pieces) {
    const end = start + piece.lengthM;
    const a = Math.max(s0, start) - start;
    const b = Math.min(s1, end) - start;
    start = end;
    if (b <= a + 1e-9) continue;
    if (piece.kind === 'line') {
      const t0 = a / piece.lengthM;
      const t1 = b / piece.lengthM;
      const at = (t: number): Vec3 => [
        piece.from[0] + (piece.to[0] - piece.from[0]) * t,
        piece.from[1] + (piece.to[1] - piece.from[1]) * t,
        piece.from[2] + (piece.to[2] - piece.from[2]) * t,
      ];
      const p0 = at(t0);
      const p1 = at(t1);
      const mid: Vec3 = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, (p0[2] + p1[2]) / 2];
      const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
      const vertical = Math.abs(p1[1] - p0[1]) > Math.abs(p1[0] - p0[0]);
      p.add(slot, cylG(r, r, len, n, true), {
        at: mid,
        rot: vertical ? [0, 0, 0] : [0, 0, Math.PI / 2],
      });
      continue;
    }
    // The arc runs from `from` to `to` (radians about its center, counterclockwise from +x).
    const t0 = piece.from + ((piece.to - piece.from) * a) / piece.lengthM;
    const t1 = piece.from + ((piece.to - piece.from) * b) / piece.lengthM;
    const lo = Math.min(t0, t1);
    const span = Math.abs(t1 - t0);
    const steps = Math.max(2, Math.ceil((span / (Math.PI / 2)) * 12));
    p.add(slot, torusG(BOW_GUARD.bendRadiusM, r, n, steps, span), {
      at: piece.center,
      rot: [0, 0, lo],
    });
  }
}

export type BowGuardKit = ModelKit<BowGuardSlot>;

/** The U-bow guard (`BOW_GUARD`). */
export function createBowGuardKit(): BowGuardKit {
  const b = BOW_GUARD;
  const r = b.tubeDiameterM / 2;
  const pieces = centerLine();
  const total = pieces.reduce((n, p) => n + p.lengthM, 0);
  const legM = pieces[0]?.lengthM ?? 0;
  // The striped stretch: from a third of the height down from the top on one
  // leg, over the top, to the same height on the other leg.
  const stripeFrom = Math.max(0, legM - (b.heightM / 3 - b.bendRadiusM - r));
  const stripeTo = total - stripeFrom;
  const p = new ModelParts<BowGuardSlot>();
  const tube = (s0: number, s1: number, slot: BowGuardSlot): void => {
    addTube(p, slot, pieces, s0, s1);
  };
  // The legs below the stripes in the yellow coat.
  tube(0, stripeFrom, 'coat');
  tube(stripeTo, total, 'coat');
  // Black bands and yellow gaps of equal width, centered on the top's middle.
  const span = stripeTo - stripeFrom;
  const bands = Math.max(1, Math.round(span / b.stripeM));
  const step = span / bands;
  for (let i = 0; i < bands; i++) {
    tube(stripeFrom + i * step, stripeFrom + (i + 1) * step, i % 2 === 0 ? 'stripe' : 'coat');
  }
  // The concrete collar each leg is cast in, crowned from the tube to grade.
  const f = b.footing;
  const collar: Pt[] = [
    [r, f.crownM],
    [f.radiusM * 0.8, f.crownM * 0.6],
    [f.radiusM - 0.006, 0.004],
    [f.radiusM, 0],
  ];
  for (const x of [-BOW_GUARD_LEG_X, BOW_GUARD_LEG_X]) {
    p.add('concrete', latheG(collar, 20), { at: [x, 0, 0] });
  }
  return p.kit();
}
