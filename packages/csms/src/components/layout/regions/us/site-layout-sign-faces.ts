// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The faces of the US EV charging signs the 3D view draws: the MUTCD R7-113
// legend and the California Vehicle Code 22511 tow-away statement, their texts
// in the viewer's language and their canvas and letter sizes. Where the signs
// stand: site-layout-signs.ts.

import type { TFunction } from 'i18next';

/**
 * The texts of the signs the 3D view draws, in the viewer's CSMS language.
 * Real US signs are in English in practice (the MUTCD legends and the
 * California Vehicle Code 22511 statement are English); the view shows their meaning in the viewer's
 * language, line breaks marked with a newline in the locale files.
 * `reserved` and `maintenance` are the virtual status signs (overlays, not
 * physical signs).
 */
export interface SignTexts {
  /** R7-113 legend (MUTCD 11th Edition, Section 2B.53). */
  chargingOnly: string;
  /** California tow-away statement (Vehicle Code 22511(d)(1)). */
  towAway: string;
  reserved: string;
  maintenance: string;
  /** The line on every charger's RFID reader pad (site-layout-model-rfid-pad.ts). */
  rfidTap: string;
  /**
   * The EU H-05.1 panel under the E-12.1 parking sign outside Germany, which
   * the Convention lets a State write in its language (regions/eu).
   */
  chargingPanel: string;
  /** The words on the designer's signs in an EU country without its own set (`regions/road-signs.ts`). */
  roadEntrance: string;
  roadExit: string;
  roadReserved: string;
  roadStaff: string;
}

/** The i18n keys of the sign texts (every one exists in all five CSMS locales). */
export const SIGN_TEXT_KEYS = {
  chargingOnly: 'sites.layoutSigns.chargingOnly',
  towAway: 'sites.layoutSigns.towAway',
  reserved: 'sites.layoutSigns.reserved',
  maintenance: 'sites.layoutSigns.maintenance',
  rfidTap: 'sites.layoutSigns.rfidTap',
  chargingPanel: 'sites.layoutSigns.chargingPanel',
  roadEntrance: 'sites.layoutSigns.roadEntrance',
  roadExit: 'sites.layoutSigns.roadExit',
  roadReserved: 'sites.layoutSigns.roadReserved',
  roadStaff: 'sites.layoutSigns.roadStaff',
} as const satisfies Record<keyof SignTexts, string>;

/** The English texts, the legends of the real signs (the scene's default before a language loads). */
export const ENGLISH_SIGN_TEXTS: SignTexts = {
  chargingOnly: 'NO\nPARKING\nEXCEPT\nWHILE\nCHARGING',
  towAway:
    "UNAUTHORIZED\nVEHICLES NOT\nCONNECTED FOR\nELECTRIC CHARGING\nPURPOSES WILL BE\nTOWED AWAY AT\nOWNER'S EXPENSE",
  reserved: 'Reserved',
  maintenance: 'Maintenance',
  rfidTap: 'Tap RFID card',
  chargingPanel: 'Electric vehicles\nwhile charging',
  roadEntrance: 'ENTRANCE',
  roadExit: 'EXIT',
  roadReserved: 'RESERVED PARKING',
  roadStaff: 'STAFF PARKING',
};

/** The sign texts in the viewer's language (`t` of react-i18next). */
export function signTexts(t: TFunction): SignTexts {
  return {
    chargingOnly: t('sites.layoutSigns.chargingOnly'),
    towAway: t('sites.layoutSigns.towAway'),
    reserved: t('sites.layoutSigns.reserved'),
    maintenance: t('sites.layoutSigns.maintenance'),
    rfidTap: t('sites.layoutSigns.rfidTap'),
    chargingPanel: t('sites.layoutSigns.chargingPanel'),
    roadEntrance: t('sites.layoutSigns.roadEntrance'),
    roadExit: t('sites.layoutSigns.roadExit'),
    roadReserved: t('sites.layoutSigns.roadReserved'),
    roadStaff: t('sites.layoutSigns.roadStaff'),
  };
}

/**
 * Canvas px per sign inch. At 20 px per inch the legend blurred to an
 * unreadable smear once the texture was minified at a normal overview zoom;
 * 80 px per inch keeps sharp mip levels down to the size a sign shows at.
 */
export const SIGN_PX_PER_INCH = 80;
const SIGN_CANVAS_SCALE = SIGN_PX_PER_INCH / 20;

/** The canvas of a sign face: 12 by 18 in (R7-113) or 17 by 22 in (tow-away) at `SIGN_PX_PER_INCH`. */
export function signCanvasSize(kind: 'chargingOnly' | 'towAway'): {
  width: number;
  height: number;
  /** Border inset, border line width and the legend's top and side margins, in canvas px. */
  inset: number;
  border: number;
  marginY: number;
  marginX: number;
} {
  const [w, h] = kind === 'chargingOnly' ? [12, 18] : [17, 22];
  return {
    width: w * SIGN_PX_PER_INCH,
    height: h * SIGN_PX_PER_INCH,
    inset: 12 * SIGN_CANVAS_SCALE,
    border: 10 * SIGN_CANVAS_SCALE,
    marginY: 35 * SIGN_CANVAS_SCALE,
    marginX: 25 * SIGN_CANVAS_SCALE,
  };
}

/**
 * The letter size of a sign legend line, in px of its canvas
 * (`SIGN_PX_PER_INCH`): at most the English legend's size (about 2.6 in on
 * the R7-113, 1.7 in on the tow-away sign) and at most 80 percent of the line
 * pitch, so a language with more lines keeps them apart. The caller shrinks a
 * line further until it fits the width inside the border.
 */
export function signLetterPx(kind: 'chargingOnly' | 'towAway', pitchPx: number): number {
  const english = (kind === 'chargingOnly' ? 52 : 34) * SIGN_CANVAS_SCALE;
  return Math.max(12 * SIGN_CANVAS_SCALE, Math.floor(Math.min(english, pitchPx * 0.8)));
}
