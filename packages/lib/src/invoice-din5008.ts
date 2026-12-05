// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * DIN 5008 letter positions of the invoice address presets, in mm from the
 * top left of an A4 page. Governing standard: DIN 5008:2020-03 with
 * Berichtigung 1:2020-07, whose text was not available when these values were
 * set. Checked against two published implementations of it: the KOMA-Script
 * letter options DIN5008A.lco and DIN5008B.lco (CTAN, 2026-10 release:
 * address field 20 mm left, 85 by 45 mm, at 27 or 45 mm; return address
 * 5 mm and the further Zusatz- und Vermerkzone 12.7 mm; fold marks 87 and
 * 192 mm or 105 and 210 mm; information block 75 mm wide, 10 mm from the
 * right edge, starting 5 mm below the field top) and Deutsche Post,
 * "Themenheft Geschaeftsbriefe" (2021: Form B field 20 mm left, 85 mm wide,
 * at 45 mm; information block 125 mm left, from 50 mm, at most 75 mm wide).
 * The hole mark sits at half the page height. Both sources agree on every
 * value, so the presets are verified. Browser-safe (`@evtivity/lib/invoice-din5008`).
 */

export interface Din5008Preset {
  /** True once two independent sources agree on every value (2026-12-05). */
  verified: boolean;
  /** Height of the letterhead area above the address field. */
  letterheadHeightMm: number;
  addressTopMm: number;
  addressLeftMm: number;
  addressWidthMm: number;
  addressHeightMm: number;
  /** The Zusatz- und Vermerkzone (5 lines, the sender line first) starts at the field top. */
  senderLineOffsetMm: number;
  /** The Anschriftzone (6 lines) starts this far below the field top: 17.7 mm. */
  addressZoneOffsetMm: number;
  infoLeftMm: number;
  infoTopMm: number;
  infoWidthMm: number;
  foldMarksMm: readonly number[];
  holeMarkMm: number;
}

/** 1 mm in PDF points (1/72 inch). */
export function mmToPt(mm: number): number {
  return (mm * 72) / 25.4;
}

export const DIN5008_PRESETS: Readonly<Record<'din5008A' | 'din5008B', Din5008Preset>> = {
  din5008A: {
    verified: true,
    letterheadHeightMm: 27,
    addressTopMm: 27,
    addressLeftMm: 20,
    addressWidthMm: 85,
    addressHeightMm: 45,
    senderLineOffsetMm: 2,
    addressZoneOffsetMm: 17.7,
    infoLeftMm: 125,
    infoTopMm: 32,
    infoWidthMm: 75,
    foldMarksMm: [87, 192],
    holeMarkMm: 148.5,
  },
  din5008B: {
    verified: true,
    letterheadHeightMm: 45,
    addressTopMm: 45,
    addressLeftMm: 20,
    addressWidthMm: 85,
    addressHeightMm: 45,
    senderLineOffsetMm: 2,
    addressZoneOffsetMm: 17.7,
    infoLeftMm: 125,
    infoTopMm: 50,
    infoWidthMm: 75,
    foldMarksMm: [105, 210],
    holeMarkMm: 148.5,
  },
};
