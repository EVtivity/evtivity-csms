// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The EN 17186 compatibility label of an EU charging point: a regular
// horizontal hexagon with one letter, adjacent to each socket-outlet and to
// each holstered vehicle connector (AFIR, Regulation (EU) 2023/1804, Annex II
// 10.2). Form, size, colors, placement and letters after the industry guide
// to EN 17186 (ACEA, ACEM, ChargeUp Europe, CharIN and Eurelectric, "EV
// labelling, information for operators", published by DCP): "a minimum of
// 30 mm in diameter (width), with an outer line at least 3,2 points thick";
// "a regular horizontal hexagon"; the plug and socket-outlet "black symbol
// with a white / silver internal background and a black outline", the
// vehicle connector "white / silver symbol with black internal background
// and a white / silver outline"; "adjacent to socket-outlet(s) or to the
// storage location(s) of vehicle connector(s)". The standard itself was not
// read (secondary).
//
// Frame: the label's back on z = 0, its face toward +z, centered on the origin.

import { ModelParts, frontProfileG, type ModelKit, type Pt } from '../../site-layout-model-kit';
import type { ConnectorKind } from '../../site-layout-connectors';

/** The material slot of the label's plate (its face is a texture in front of it). */
export const EN17186_LABEL_SLOTS = ['plate'] as const;
export type En17186LabelSlot = (typeof EN17186_LABEL_SLOTS)[number];

/** What the label marks: a socket-outlet (and its plug) or a vehicle connector. */
export type En17186Role = 'socket' | 'vehicle-connector';

/**
 * The label: 30 mm across its points (the minimum), a regular hexagon so
 * sqrt(3)/2 of that high, a 3.2 pt (1.13 mm) outline, on a 1.5 mm plate.
 */
export const EN17186_LABEL = {
  widthM: 0.03,
  heightM: (0.03 * Math.sqrt(3)) / 2,
  outlineM: (3.2 / 72) * 0.0254,
  depthM: 0.0015,
} as const;

/** The texture size (px) of a label face, its proportions. */
export const EN17186_LABEL_PX = {
  width: 128,
  height: Math.round((128 * Math.sqrt(3)) / 2),
} as const;

/**
 * The DC voltage band the layout labels a Combo 2 or CHAdeMO connector with:
 * 200 to 920 V (L, N). EN 17186 marks a DC charging point by its voltage
 * range (K and M 50 to 500 V, L and N 200 to 920 V); the layout knows no
 * station's range, so it draws the band of a dispenser that charges 800 V
 * cars (derived).
 */
export const EN17186_DC_BAND: 'low' | 'high' = 'high';

/**
 * The EN 17186 letter of a connector kind, or null where the standard has
 * none (CCS1, NACS, MCS): Type 1 vehicle connector B, Type 2 C (plug,
 * socket-outlet and vehicle connector), Combo 2 (configuration FF) K for 50
 * to 500 V and L for 200 to 920 V, CHAdeMO (configuration AA) M and N
 * (guide, annex tables).
 */
export function en17186Letter(kind: ConnectorKind, dcBand = EN17186_DC_BAND): string | null {
  switch (kind) {
    case 'type1':
      return 'B';
    case 'type2':
      return 'C';
    case 'ccs2':
      return dcBand === 'high' ? 'L' : 'K';
    case 'chademo':
      return dcBand === 'high' ? 'N' : 'M';
    default:
      return null;
  }
}

/** The hexagon's corners, points left and right, `inset` in from the outline (counter clockwise). */
export function en17186Hexagon(inset = 0): Pt[] {
  const r = EN17186_LABEL.widthM / 2 - inset / Math.cos(Math.PI / 6);
  return Array.from({ length: 6 }, (_, i) => {
    const t = (Math.PI / 3) * i;
    return [r * Math.cos(t), r * Math.sin(t)] as const;
  });
}

/** The label's plate: the hexagon, `depthM` thick, its back on z = 0. */
export function createEn17186LabelKit(): ModelKit<En17186LabelSlot> {
  const p = new ModelParts<En17186LabelSlot>();
  p.add('plate', frontProfileG(en17186Hexagon(), EN17186_LABEL.depthM), {
    at: [0, 0, EN17186_LABEL.depthM / 2],
  });
  return p.kit();
}

/** The z of the face texture plane: just in front of the plate. */
export function en17186FaceZ(): number {
  return EN17186_LABEL.depthM + 0.0003;
}

/** The 2D drawing calls the face needs (a canvas 2D context has them). */
export interface LabelContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  clearRect: (x: number, y: number, w: number, h: number) => void;
  beginPath: () => void;
  moveTo: (x: number, y: number) => void;
  lineTo: (x: number, y: number) => void;
  closePath: () => void;
  fill: () => void;
  stroke: () => void;
  fillText: (text: string, x: number, y: number, maxWidth?: number) => void;
}

/** The colors of a label face by role: [background, symbol and outline]. */
export function en17186Colors(role: En17186Role): { background: string; ink: string } {
  return role === 'socket'
    ? { background: '#ffffff', ink: '#000000' }
    : { background: '#000000', ink: '#ffffff' };
}

/**
 * Draws a label face on a `EN17186_LABEL_PX` canvas: the hexagon filled with
 * the background, its outline and the letter in the ink color, the corners
 * outside the hexagon left clear.
 */
export function drawEn17186Label(
  ctx: LabelContext,
  letter: string,
  role: En17186Role,
  fontFamily: string,
): void {
  const { width, height } = EN17186_LABEL_PX;
  const { background, ink } = en17186Colors(role);
  const scale = width / EN17186_LABEL.widthM;
  const line = EN17186_LABEL.outlineM * scale;
  ctx.clearRect(0, 0, width, height);
  const corners = en17186Hexagon(line / 2 / scale).map(
    ([x, y]) => [width / 2 + x * scale, height / 2 - y * scale] as const,
  );
  ctx.beginPath();
  corners.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = background;
  ctx.fill();
  ctx.strokeStyle = ink;
  ctx.lineWidth = line;
  ctx.stroke();
  ctx.fillStyle = ink;
  ctx.font = `700 ${String(Math.round(height * 0.62))}px ${fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(letter, width / 2, height / 2 + height * 0.03, width * 0.6);
}

/**
 * The label of a holstered vehicle connector on a side wall at `wallX` (its
 * side `side`), over the holster centred at height `holsterY` and depth `z`:
 * `aboveM` over the cup centre, clear of the holster plate (its top 50 mm
 * over the centre) and under the EVSE plate: 0.13 m on a DC cabinet and a
 * satellite (the plate's bottom 0.21 m over the holsters), 0.11 m on an AC
 * pedestal head (its plate's bottom 0.144 m over the holster), derived.
 * Faces out of the wall.
 */
export function holsterLabelMount(
  wallX: number,
  side: -1 | 1,
  holsterY: number,
  z: number,
  aboveM = 0.13,
): { at: readonly [number, number, number]; turnY: number } {
  return { at: [wallX, holsterY + aboveM, z], turnY: side * (Math.PI / 2) };
}
