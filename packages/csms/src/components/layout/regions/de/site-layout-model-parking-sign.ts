// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The German charging stall sign: Zeichen 314 (Parken, StVO Anlage 3 lfd.
// Nr. 7) with the plate 1050-32 "Elektrofahrzeuge während des Ladevorgangs"
// directly below it (StVO § 39 Abs. 3; BASt, Änderungen im
// Verkehrszeichenkatalog 2017, "Neue Zusatzzeichen"), which restricts the
// parking permission to electric vehicles while they charge (Anlage 3 Nr. 7
// Erläuterung 3 a). Sizes from the region profile (VwV-StVO zu §§ 39 bis 43
// Rn. 13 and 15), the plate's bottom edge at 2.00 m (Rn. 42), a grey 60.3 mm
// round post (Rn. 24, SWARCO Dambach catalogue 2021). The plate face follows
// the official drawing (Wikimedia Commons, "Zusatzzeichen 1050-32 -
// Elektrofahrzeuge während des Ladevorgangs, StVO 2011.svg"): its text only,
// no pictogram, in three lines whose widths are measured off the drawing.
// The post, clamps, blanks and the P face are the shared European parts
// (regions/eu/site-layout-model-parking-sign.ts).

import {
  createParkingSignKit,
  paintPlate,
  type ParkingSignInks,
  type ParkingSignInput,
  type ParkingSignKit,
} from '../eu/site-layout-model-parking-sign';

/**
 * The official German text of plate 1050-32 and each line's width on the
 * drawing, a share of the plate width (441.0, 336.6 and 356.8 of 538.7 px).
 * Signs show it in German whatever the viewer's language; hovering a German sign shows its
 * meaning translated.
 */
export const ZUSATZZEICHEN_1050_32 = {
  lines: ['Elektrofahrzeuge', 'während des', 'Ladevorgangs'],
  widthShares: [441.0 / 538.7, 336.6 / 538.7, 356.8 / 538.7],
} as const;

/** Paints plate 1050-32 on a canvas of the plate's 4:3 proportions. */
export function paintZusatzzeichen1050_32(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  fontFamily: string,
  inks: ParkingSignInks,
): void {
  paintPlate(
    ctx,
    width,
    height,
    ZUSATZZEICHEN_1050_32.lines,
    fontFamily,
    inks,
    ZUSATZZEICHEN_1050_32.widthShares,
  );
}

/** The post, clamps and blanks of Zeichen 314 with plate 1050-32. */
export function createGermanParkingSignKit(input: ParkingSignInput): ParkingSignKit {
  return createParkingSignKit(input);
}
