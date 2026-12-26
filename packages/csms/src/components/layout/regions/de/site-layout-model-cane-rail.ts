// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The cane rail (Tastleiste) under a German wall box: a horizontal steel tube
// low over the sidewalk, as wide as the box and its mounting plate, its front
// at the box's leading edge, on a wall arm at each end, so a long cane meets it
// before the box. DIN 18040-1:2010-10 4.5.4 and
// Bild 10: a fitting that projects into a walkway must be detectable with the
// long cane, for example by "einer Tastleiste, die max. 15 cm über dem Boden
// endet", and contrast visually; DIN 18040-3:2014-12 5.1.1 asks the same of
// fittings in usable sidewalk widths (research doc, "Protruding objects along
// a walkway"). A rail, not a plinth: the supply conduit runs down the wall
// inside the box's outline, where a plinth following that outline would stand.
//
// Frame: the wall face on z = 0, the sidewalk on y = 0, the rail centered on x.

import { ModelParts, boxG, cylG, type ModelKit } from '../../site-layout-model-kit';

/** The material slots: the yellow coat and the black contrast bands. */
export const CANE_RAIL_SLOTS = ['coat', 'stripe'] as const;
export type CaneRailSlot = (typeof CANE_RAIL_SLOTS)[number];

/**
 * The rail, derived (DIN 18040 sets no size): a 30 mm tube, its bottom 0.085
 * m and its top 0.115 m over the sidewalk (the rule: it ends at most 0.15 m
 * above the floor); its front 0.131 m off the wall, the wall box's leading
 * edge (125 mm body on its 6 mm mounting plate); on a 30 x 30 mm arm at each
 * end. Visual contrast as the U-bow guards (CIAG 1.0 5.2.5.4 after DIN
 * 18040-3): safety yellow with 8 cm black bands at an 8 cm pitch.
 */
export const CANE_RAIL = {
  tubeDiameterM: 0.03,
  bottomM: 0.085,
  frontM: 0.131,
  armM: 0.03,
  bandM: 0.08,
} as const;

/** The highest a cane rail's bottom edge may stand over the floor (DIN 18040-1 4.5.4, Bild 10). */
export const CANE_RAIL_MAX_BOTTOM_M = 0.15;

/** The rail's centre: its height over the sidewalk and its distance off the wall. */
export function caneRailCenter(): { y: number; z: number } {
  const r = CANE_RAIL;
  return { y: r.bottomM + r.tubeDiameterM / 2, z: r.frontM - r.tubeDiameterM / 2 };
}

/** The x of each wall arm of a rail of `lengthM`: at its ends, inside them. */
export function caneRailArmXs(lengthM: number): number[] {
  return [-1, 1].map((side) => side * (lengthM / 2 - CANE_RAIL.armM / 2));
}

/** The rail of `lengthM` (the box and its plate margins), its arms at the ends. */
export function createCaneRailKit(lengthM: number): ModelKit<CaneRailSlot> {
  const r = CANE_RAIL;
  const p = new ModelParts<CaneRailSlot>();
  const c = caneRailCenter();
  const radius = r.tubeDiameterM / 2;
  // The tube along x in alternating yellow and black bands, from the middle out.
  const bands = Math.max(1, Math.round(lengthM / r.bandM));
  const step = lengthM / bands;
  for (let i = 0; i < bands; i += 1) {
    const x = -lengthM / 2 + step * (i + 0.5);
    p.add(i % 2 === 0 ? 'coat' : 'stripe', cylG(radius, radius, step, 12), {
      at: [x, c.y, c.z],
      rot: [0, 0, Math.PI / 2],
    });
  }
  // An arm from the wall to the tube at each end.
  for (const x of caneRailArmXs(lengthM)) {
    p.add('coat', boxG(r.armM, r.armM, c.z), { at: [x, c.y, c.z / 2] });
  }
  return p.kit();
}
