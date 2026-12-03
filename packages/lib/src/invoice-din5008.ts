// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * DIN 5008 letter positions of the invoice address presets, in mm from the
 * top left of an A4 page. Governing standard: DIN 5008:2020-03 with
 * Berichtigung 1:2020-07, which was not available when these values were
 * set. They are the commonly published values (Macwelt "Know-how Normsatz",
 * gruendung.de "DIN 5008"); Deutsche Post ("Maschinenlesbare
 * Freimachungsvermerke, Teil 8: Premiumadress", 2023) confirms the 85 by 45 mm
 * window, 21.17 mm for address lines 1 to 6 and an address at least 25 mm from the
 * left edge. `verified` stays false until the
 * standard text is checked. Browser-safe (`@evtivity/lib/invoice-din5008`).
 */

export interface Din5008Preset {
  /** Set to true only after the values were checked against DIN 5008:2020-03. */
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
    verified: false,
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
    verified: false,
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
