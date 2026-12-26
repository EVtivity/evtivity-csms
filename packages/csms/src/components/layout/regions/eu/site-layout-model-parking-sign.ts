// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The European parking sign of a charging stall: a square blue sign with a
// white P and a white plate directly below it, on a round grey post. The
// Convention on Road Signs and Signals (Vienna, 1968, as amended, in force
// 12 Nov 2026), Annex 1, E-12.1 ("square or rectangular with a blue ground
// and ... the letter in white used in the State concerned to denote
// Parking") with an additional panel below it (Section H: "always placed
// under the signs"); Germany draws the same sign as Zeichen 314 with plate
// 1050-32 (regions/de/site-layout-model-parking-sign.ts). Generic: the
// proportions come from the official German drawings, which conform to
// E-12.1; the Convention leaves sizes to national law (Art. 6 para. 4), so
// the EU sign reuses the German sizes and mounting (derived).
//
// `createParkingSignKit` builds the post, clamps and aluminium blanks, merged
// per material slot; the faces are canvas textures (transparent outside their
// rounded corners) on planes at `parkingSignPanels`. Frame: y up, the post on the origin, the
// faces toward +z.

import {
  ModelParts,
  boxG,
  cylG,
  frontProfileG,
  type ModelKit,
  type Pt,
} from '../../site-layout-model-kit';
import type { RegionPanelSize } from '../region-profile';

/** Material slots of the parking sign. */
export const PARKING_SIGN_SLOTS = ['post', 'back'] as const;
export type ParkingSignSlot = (typeof PARKING_SIGN_SLOTS)[number];

/**
 * Zeichen 314 as drawn in the official StVO drawing (Wikimedia Commons,
 * "Zeichen 314 - Parken, StVO 2017.svg", public domain, a 600 mm sign in
 * the viewBox): shares of the side. White edge 12 mm (0.02), outer corner
 * radius 36 mm (0.06), the blue field's corner radius 24 mm (0.04); the
 * blue is the drawing's fill, hex 154889 (RAL 5017 traffic blue). The P outline
 * in drawing units of a 480.8 unit side, origin bottom left, y up: the stem
 * 122.1 to 173.2 wide from 72.4 to 408.2 high, the bowl out to 358.7 and
 * down to 204.9, the counter 174.1 to 307.6 by 253.4 to 360.0.
 */
export const ZEICHEN_314 = {
  sideUnits: 480.8,
  edgeShare: 0.02,
  outerRadiusShare: 0.06,
  fieldRadiusShare: 0.04,
} as const;

/**
 * The outline of the drawing's P, in drawing units (y up), as a move, lines
 * and cubic curves: the outer contour, then the counter.
 */
const P_OUTER: readonly (readonly number[])[] = [
  [173.184, 72.399],
  [122.094, 72.399],
  [122.57, 408.2],
  [248.723, 408.399],
  [261.551, 408.399, 273.934, 407.036, 285.812, 404.301],
  [297.691, 401.563, 310.047, 395.125, 322.875, 385.028],
  [332.859, 377.219, 341.34, 366.508, 348.281, 352.848],
  [355.227, 339.184, 358.707, 323.34, 358.707, 305.297],
  [358.707, 281.454, 349.953, 258.754, 332.441, 237.223],
  [314.926, 215.696, 289.328, 204.93, 255.664, 204.93],
  [174.133, 204.93],
];
const P_COUNTER: readonly (readonly number[])[] = [
  [251.312, 359.961],
  [174.133, 359.961],
  [174.133, 253.372],
  [253.098, 253.372],
  [271.418, 253.372, 285.059, 258.977, 294.098, 270.161],
  [303.102, 281.344, 307.621, 293.5, 307.621, 306.665],
  [307.621, 326.602, 300.535, 341.274, 286.398, 350.672],
  [277.309, 356.86, 265.625, 359.961, 251.312, 359.961],
];

/** The P outlines as shares of the side (x right, y down), for a canvas of any size. */
export function zeichen314Letter(): { outer: number[][]; counter: number[][] } {
  const s = ZEICHEN_314.sideUnits;
  const toShare = (seg: readonly number[]): number[] =>
    seg.map((v, i) => (i % 2 === 0 ? v / s : (s - v) / s));
  return { outer: P_OUTER.map(toShare), counter: P_COUNTER.map(toShare) };
}

/**
 * Plate 1050-32 as drawn in the official StVO drawing (Wikimedia Commons,
 * "Zusatzzeichen 1050-32 - Elektrofahrzeuge während des Ladevorgangs, StVO
 * 2011.svg", 538.7 by 404.1 px, 4:3): shares of the plate height. Black
 * border from 0.0228 to 0.0561 in from the edge, corner radii 0.089 (white
 * edge), 0.067 (border) and 0.034 (inner white). Three text lines, their
 * letter tops at 0.173, 0.430 and 0.687, ascender height 0.141, baselines
 * 0.314, 0.571 and 0.828 (line pitch 0.257). The EU panel H-05.1 reuses
 * this frame (derived).
 */
export const PLATE_1050_32 = {
  aspect: 538.7 / 404.1,
  borderOuterShare: 9.2 / 404.1,
  borderInnerShare: 22.7 / 404.1,
  outerRadiusShare: 36.1 / 404.1,
  borderRadiusShare: 26.9 / 404.1,
  innerRadiusShare: 13.6 / 404.1,
  firstBaselineShare: 126.9 / 404.1,
  pitchShare: 103.9 / 404.1,
  ascenderShare: 57.0 / 404.1,
  /** The widest line of the drawing, a share of the plate width (line 1, 441.0 px). */
  maxLineWidthShare: 441.0 / 538.7,
} as const;

/** The text block of a plate: each line's baseline and letter height, shares of the plate height. */
export function plateTextLayout(lineCount: number): { baselines: number[]; ascender: number } {
  const p = PLATE_1050_32;
  // The drawing's three lines span the band from the first letter top to the last descender.
  const bandTop = p.firstBaselineShare - p.ascenderShare;
  const bandBottom = p.firstBaselineShare + 2 * p.pitchShare + (73.3 - 57.0) / 404.1;
  const n = Math.max(1, lineCount);
  const descenderShare = (73.3 - 57.0) / 404.1;
  // More lines than the drawing's three shrink together to fit its band.
  const full = (n - 1) * p.pitchShare + p.ascenderShare + descenderShare;
  const scale = Math.min(1, (bandBottom - bandTop) / full);
  const pitch = p.pitchShare * scale;
  const ascender = p.ascenderShare * scale;
  const height = full * scale;
  const top = (bandTop + bandBottom - height) / 2;
  return {
    baselines: Array.from({ length: n }, (_, i) => top + ascender + i * pitch),
    ascender,
  };
}

/** Sign and plate mounting: the clamp depth between the post and a blank, and the blank thickness. */
export const PARKING_SIGN_MOUNT = {
  /** Derived: a band clamp's bracket (SWARCO Dambach catalogue 2021, clamps for 60.3 mm tubes). */
  clampDepthM: 0.012,
  /** Derived: a 3 mm aluminium blank. */
  blankThickM: 0.003,
  /**
   * How far a face lies in front of its blank: 5 mm, the least at which the
   * blank never shows through the face at a distance (close-up renders).
   */
  faceProudM: 0.005,
} as const;

export interface ParkingSignInput {
  sign: RegionPanelSize;
  plate: RegionPanelSize;
  /** Bottom edge of the plate above the ground. */
  plateBottomM: number;
  /** Round post outside diameter; ignored on a wall. */
  postWidthM: number;
  /** Flat on a facade: no post, the blanks' backs on z = 0. */
  onWall: boolean;
}

export interface ParkingSignPanel {
  widthM: number;
  heightM: number;
  centerY: number;
  /** z of the face plane. */
  faceZ: number;
  cornerRadiusM: number;
}

/**
 * Where the sign and its plate hang: the plate's bottom at `plateBottomM`,
 * the sign directly above it (StVO § 39 Abs. 3: the plate directly below).
 */
export function parkingSignPanels(input: ParkingSignInput): {
  sign: ParkingSignPanel;
  plate: ParkingSignPanel;
  backZ: number;
  topM: number;
} {
  const m = PARKING_SIGN_MOUNT;
  const backZ = input.onWall ? 0 : input.postWidthM / 2 + m.clampDepthM;
  const faceZ = backZ + m.blankThickM + m.faceProudM;
  const plateY = input.plateBottomM + input.plate.heightM / 2;
  const signBottom = input.plateBottomM + input.plate.heightM;
  return {
    plate: {
      widthM: input.plate.widthM,
      heightM: input.plate.heightM,
      centerY: plateY,
      faceZ,
      cornerRadiusM: input.plate.heightM * PLATE_1050_32.outerRadiusShare,
    },
    sign: {
      widthM: input.sign.widthM,
      heightM: input.sign.heightM,
      centerY: signBottom + input.sign.heightM / 2,
      faceZ,
      cornerRadiusM: input.sign.widthM * ZEICHEN_314.outerRadiusShare,
    },
    backZ,
    topM: signBottom + input.sign.heightM,
  };
}

/** A rounded rectangle outline, centered, counter clockwise. */
function roundedRect(w: number, h: number, r: number, steps = 4): Pt[] {
  const pts: Pt[] = [];
  const corners: [number, number, number][] = [
    [w / 2 - r, -h / 2 + r, -Math.PI / 2],
    [w / 2 - r, h / 2 - r, 0],
    [-w / 2 + r, h / 2 - r, Math.PI / 2],
    [-w / 2 + r, -h / 2 + r, Math.PI],
  ];
  for (const [cx, cy, a0] of corners) {
    for (let i = 0; i <= steps; i++) {
      const a = a0 + (i / steps) * (Math.PI / 2);
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return pts;
}

export type ParkingSignKit = ModelKit<ParkingSignSlot>;

/**
 * The post, the clamps and the blanks of a parking sign: a round tube from
 * the ground to the sign's top with a cap, two band clamps behind each
 * panel, and the aluminium blanks with rounded corners (VwV-StVO zu §§ 39
 * bis 43 Rn. 24: posts and sign backs grey). On a wall: the blanks only.
 */
export function createParkingSignKit(input: ParkingSignInput): ParkingSignKit {
  const m = PARKING_SIGN_MOUNT;
  const { sign, plate, backZ, topM } = parkingSignPanels(input);
  const p = new ModelParts<ParkingSignSlot>();
  for (const panel of [sign, plate]) {
    p.add(
      'back',
      frontProfileG(roundedRect(panel.widthM, panel.heightM, panel.cornerRadiusM), m.blankThickM),
      {
        at: [0, panel.centerY, backZ + m.blankThickM / 2],
      },
    );
  }
  if (!input.onWall) {
    const r = input.postWidthM / 2;
    const segments = 16;
    p.add('post', cylG(r, r, topM, segments, true), { at: [0, topM / 2, 0] });
    // The post cap.
    p.add('post', cylG(r * 1.04, r * 1.04, 0.012, segments), { at: [0, topM + 0.006, 0] });
    for (const panel of [sign, plate]) {
      for (const share of [-0.25, 0.25]) {
        const y = panel.centerY + share * panel.heightM;
        p.add('back', cylG(r + 0.003, r + 0.003, 0.03, segments, true), { at: [0, y, 0] });
        p.add('back', boxG(0.06, 0.03, m.clampDepthM), { at: [0, y, r + m.clampDepthM / 2] });
      }
    }
  }
  return p.kit();
}

/** The colors a face painter draws with (the scene's sign colors). */
export interface ParkingSignInks {
  white: string;
  blue: string;
  black: string;
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Paints the blue P sign (E-12.1, Zeichen 314) on a square canvas of `size` px. */
export function paintParkingLetterFace(
  ctx: CanvasRenderingContext2D,
  size: number,
  inks: ParkingSignInks,
): void {
  const z = ZEICHEN_314;
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = inks.white;
  roundedRectPath(ctx, 0, 0, size, size, z.outerRadiusShare * size);
  ctx.fill();
  const edge = z.edgeShare * size;
  ctx.fillStyle = inks.blue;
  roundedRectPath(ctx, edge, edge, size - 2 * edge, size - 2 * edge, z.fieldRadiusShare * size);
  ctx.fill();
  const { outer, counter } = zeichen314Letter();
  ctx.fillStyle = inks.white;
  ctx.beginPath();
  for (const contour of [outer, counter]) {
    contour.forEach((seg, i) => {
      const p = seg.map((v) => v * size);
      if (i === 0) ctx.moveTo(p[0] ?? 0, p[1] ?? 0);
      else if (p.length === 2) ctx.lineTo(p[0] ?? 0, p[1] ?? 0);
      else ctx.bezierCurveTo(p[0] ?? 0, p[1] ?? 0, p[2] ?? 0, p[3] ?? 0, p[4] ?? 0, p[5] ?? 0);
    });
    ctx.closePath();
  }
  ctx.fill('evenodd');
}

/**
 * Paints a white plate with its black border (the 1050-32 frame) and the
 * given lines in black, each line `widthShares[i]` of the plate width when
 * given (the official drawing's measured widths), else at its natural width
 * up to the drawing's widest line.
 */
export function paintPlate(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  lines: readonly string[],
  fontFamily: string,
  inks: ParkingSignInks,
  widthShares?: readonly number[],
): void {
  const p = PLATE_1050_32;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = inks.white;
  roundedRectPath(ctx, 0, 0, width, height, p.outerRadiusShare * height);
  ctx.fill();
  const bo = p.borderOuterShare * height;
  const bi = p.borderInnerShare * height;
  ctx.fillStyle = inks.black;
  roundedRectPath(ctx, bo, bo, width - 2 * bo, height - 2 * bo, p.borderRadiusShare * height);
  ctx.fill();
  ctx.fillStyle = inks.white;
  roundedRectPath(ctx, bi, bi, width - 2 * bi, height - 2 * bi, p.innerRadiusShare * height);
  ctx.fill();
  const layout = plateTextLayout(lines.length);
  const ascender = layout.ascender * height;
  ctx.fillStyle = inks.black;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  lines.forEach((line, i) => {
    // A DIN 1451 Mittelschrift stand-in: the font scaled to the drawing's letter height and width.
    let px = ascender / 0.72;
    ctx.font = `600 ${String(Math.round(px))}px ${fontFamily}`;
    const tall = ctx.measureText('Elk').actualBoundingBoxAscent;
    if (tall > 0) {
      px = (px * ascender) / tall;
      ctx.font = `600 ${String(Math.round(px))}px ${fontFamily}`;
    }
    const natural = ctx.measureText(line).width;
    const target = widthShares?.[i];
    const maxW = p.maxLineWidthShare * width;
    const sx =
      natural <= 0 ? 1 : target != null ? (target * width) / natural : Math.min(1, maxW / natural);
    ctx.save();
    ctx.translate(width / 2, (layout.baselines[i] ?? 0) * height);
    ctx.scale(sx, 1);
    ctx.fillText(line, 0, 0);
    ctx.restore();
  });
}
