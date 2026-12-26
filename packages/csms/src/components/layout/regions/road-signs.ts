// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The designer's road signs of each country: the form, size and standard
// legend of the height limit, one way, entrance, exit and reserved signs.
//
// Height limit and one way are official signs:
// - us: MUTCD 11th Edition W12-2 and R6-1 (sizes in `ROAD_SIGN_PLATES`).
// - eu: the Convention on Road Signs and Signals (ECE/TRANS/WP.1/2023/2/Rev.2),
//   C-06.2 "no entry for too high vehicles" (black figure in meters between two
//   arrowheads on white in a wide red ring, 0.60 m or more outside built-up
//   areas) and E-04.2 "one-way" (an elongated rectangle, a white arrow on blue
//   that may be reversed).
// - de: StVO Anlage 2 lfd. Nr. 39 Zeichen 265 and lfd. Nr. 9 Zeichen 220 (the
//   word Einbahnstraße on its arrow). VwV-StVO zu den Paragraphen 39 bis 43
//   III 3 b and d: a round sign is 420 mm up to 20 km/h. Zeichen 220 is a special
//   size of the VzKat, which was not read: 800 by 300 mm, flagged.
// - fr: Instruction interministérielle sur la signalisation routière, part 4
//   annex 1 B12 and part 5 annex 1 C12 (a square with the arrow up); part 1
//   article 5, normal range: disc 850 mm, square 700 mm; article 9 b: bottom
//   edge up to 2.30 m in built-up areas.
// - nl: RVV 1990 bijlage 1 C19 and C4 (a rectangle, the arrow sideways); the
//   RVV gives no sizes: 600 mm from the convention, C4 in the proportions of
//   its drawing, derived.
// - uk: TSRGD 2016 (SI 2016/362) Schedule 3 diagram 629.2A (meters and feet and
//   inches on one sign, 750 mm the smallest) and Schedule 9 diagram 652 (the
//   arrow up, 300 by 450 mm).
//
// No country has an official sign for the entrance, the exit or a reserved area
// of a private lot. Outside the US they are drawn as information signs, white on
// blue (the convention's E signs), 420 by 630 mm (VwV-StVO, rectangle size 1), the
// UK at 300 by 450 mm: derived. The words are the usual ones of each country.

import type { RoadSignSet } from '@evtivity/lib/site-region';
import { CLEAR_HEIGHT, type ROAD_SIGN_FACES } from '@evtivity/lib/site-layout-design';
import { EV_SIGNS } from '@evtivity/lib/site-layout';
import type { SignTexts } from './us/site-layout-sign-faces';

export type RoadSignFace = (typeof ROAD_SIGN_FACES)[number];

const IN = 0.0254;

export interface RoadSignPlate {
  /** A diamond is a square plate standing on its corner. */
  shape: 'rect' | 'diamond' | 'round';
  widthM: number;
  heightM: number;
}

/** How a face is painted (`designer/road-sign-faces.ts`). */
export type RoadSignStyle =
  | 'us-arrow'
  | 'us-warning'
  | 'us-permissive'
  | 'limit-ring'
  | 'arrow-right'
  | 'arrow-up'
  | 'words';

export interface RoadSignSpec {
  plate: RoadSignPlate;
  style: RoadSignStyle;
}

export interface RoadSignMount {
  /** Bottom edge of the plate above the ground. */
  bottomM: number;
  post: { shape: 'square' | 'round'; widthM: number };
}

const rect = (widthM: number, heightM: number): RoadSignPlate => ({
  shape: 'rect',
  widthM,
  heightM,
});
const round = (d: number): RoadSignPlate => ({ shape: 'round', widthM: d, heightM: d });

const words = (plate: RoadSignPlate, style: RoadSignStyle = 'words') => ({
  entrance: { plate, style },
  exit: { plate, style },
  reserved: { plate, style },
});

/**
 * The road signs of each country (sources above). The US plates: MUTCD 11th Edition (December 2023): R6-1 ONE WAY 36 by 12 in
 * (Table 2B-1, Section 2B.49); W12-2 Low Clearance 36 by 36 in diamond (Table
 * 2C-2, Section 2C.25, black on yellow, the clearance shown). Parking areas are
 * outside the MUTCD (23 CFR 655.603) and it has no sign for a lot ENTRANCE, EXIT
 * or general RESERVED PARKING (Section 2B.52 leaves parking messages to local
 * law): those three are drawn as permissive parking signs, green legend on white
 * (2B.52), at the 12 by 18 in size of the R7 parking series (R7-108, Table 2B-1),
 * derived.
 */
export const ROAD_SIGNS: Readonly<
  Record<RoadSignSet, Readonly<Record<RoadSignFace, RoadSignSpec>>>
> = {
  us: {
    one_way: { plate: rect(36 * IN, 12 * IN), style: 'us-arrow' },
    height_limit: {
      plate: { shape: 'diamond', widthM: 36 * IN, heightM: 36 * IN },
      style: 'us-warning',
    },
    ...words(rect(12 * IN, 18 * IN), 'us-permissive'),
  },
  eu: {
    one_way: { plate: rect(0.9, 0.3), style: 'arrow-right' },
    height_limit: { plate: round(0.6), style: 'limit-ring' },
    ...words(rect(0.42, 0.63)),
  },
  de: {
    one_way: { plate: rect(0.8, 0.3), style: 'arrow-right' },
    height_limit: { plate: round(0.42), style: 'limit-ring' },
    ...words(rect(0.42, 0.63)),
  },
  fr: {
    one_way: { plate: rect(0.7, 0.7), style: 'arrow-up' },
    height_limit: { plate: round(0.85), style: 'limit-ring' },
    ...words(rect(0.42, 0.63)),
  },
  nl: {
    one_way: { plate: rect(0.6, 0.4), style: 'arrow-right' },
    height_limit: { plate: round(0.6), style: 'limit-ring' },
    ...words(rect(0.42, 0.63)),
  },
  uk: {
    one_way: { plate: rect(0.3, 0.45), style: 'arrow-up' },
    height_limit: { plate: round(0.75), style: 'limit-ring' },
    ...words(rect(0.3, 0.45)),
  },
};

/**
 * How the signs stand. US: MUTCD Section 2A.15, 7 ft where parking or pedestrians
 * move. Elsewhere the round 60.3 mm post and the 2.00 m bottom edge of the German
 * charging sign (VwV-StVO zu den Paragraphen 39 bis 43 III 13 a; derived for the
 * other countries), France 2.30 m.
 */
export function roadSignMount(set: RoadSignSet): RoadSignMount {
  if (set === 'us') {
    return {
      bottomM: EV_SIGNS.mountBottomM,
      post: { shape: 'square', widthM: EV_SIGNS.postWidthM },
    };
  }
  return { bottomM: set === 'fr' ? 2.3 : 2, post: { shape: 'round', widthM: 0.0603 } };
}

type RoadSignWords = Record<'entrance' | 'exit' | 'reserved' | 'staff', string>;

const ENGLISH: RoadSignWords = {
  entrance: 'ENTRANCE',
  exit: 'EXIT',
  reserved: 'RESERVED PARKING',
  staff: 'STAFF PARKING',
};
const WORDS: Readonly<Record<Exclude<RoadSignSet, 'eu'>, RoadSignWords>> = {
  us: ENGLISH,
  uk: ENGLISH,
  de: {
    entrance: 'EINFAHRT',
    exit: 'AUSFAHRT',
    reserved: 'RESERVIERT',
    staff: 'NUR FÜR MITARBEITER',
  },
  fr: {
    entrance: 'ENTRÉE',
    exit: 'SORTIE',
    reserved: 'PARKING RÉSERVÉ',
    staff: 'PARKING PERSONNEL',
  },
  nl: {
    entrance: 'INRIT',
    exit: 'UITRIT',
    reserved: 'GERESERVEERD',
    staff: 'PARKEREN PERSONEEL',
  },
};

/** The words of a set; the other EU countries read in the viewer's language, like the charging sign's panel. */
export function roadSignWords(set: RoadSignSet, texts: SignTexts): RoadSignWords {
  if (set !== 'eu') return WORDS[set];
  return {
    entrance: texts.roadEntrance,
    exit: texts.roadExit,
    reserved: texts.roadReserved,
    staff: texts.roadStaff,
  };
}

/** The clear height for cars on a US sign, in feet and inches. */
function feetAndInches(m: number): string {
  const inches = Math.floor(m / IN + 1e-6);
  return `${String(Math.floor(inches / 12))}'-${String(inches % 12)}"`;
}

/**
 * The standard legend of a face, empty where the real sign carries no words. A
 * height is rounded down, to a tenth of a meter outside the US, so a sign never
 * promises more room than there is.
 */
export function defaultSignText(face: RoadSignFace, set: RoadSignSet, texts: SignTexts): string {
  if (face === 'one_way') return set === 'us' ? 'ONE WAY' : set === 'de' ? 'Einbahnstraße' : '';
  if (face !== 'height_limit') return roadSignWords(set, texts)[face];
  const m = CLEAR_HEIGHT.carM;
  if (set === 'us') return feetAndInches(m);
  const meters = (Math.floor(m * 10 + 1e-6) / 10).toFixed(1);
  if (set === 'uk') return `${meters} m ${feetAndInches(m)}`;
  return `${meters.replace('.', ',')} m`;
}
