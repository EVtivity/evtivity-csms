// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site layout values that differ by region (signs, markings, stalls,
// chargers, supply). Each region's profile cites the source of every value.

/** A sign or plate face, width by height, in meters. */
export interface RegionPanelSize {
  widthM: number;
  heightM: number;
}

/** The charging sign of one placement: the sign and the plate under it, if the region uses one. */
export interface RegionSignFace {
  sign: RegionPanelSize;
  plate: RegionPanelSize | null;
}

export interface RegionSigns {
  /** `mutcd` R7-113, `de-314` Zeichen 314 with plate 1050-32, `eu-p` E-12.1 with an H-05.1 panel. */
  set: 'mutcd' | 'de-314' | 'eu-p';
  /** On a parking lot, office or retail row and a custom site. */
  lot: RegionSignFace;
  /** At a curbside stall on a public street. */
  street: RegionSignFace;
  /** Bottom edge of the lowest panel above the ground. */
  bottomM: number;
  /** Post distance from the carriageway edge; null where the post stands at the stall line instead. */
  postOffsetM: { nominal: number; min: number } | null;
  post: { shape: 'square' | 'round'; widthM: number; finish: 'galvanized' | 'grey' };
}

export interface RegionProfile {
  /** A 90 degree parking stall. */
  stall: { widthM: number; depthM: number };
  /** The two-way drive aisle between facing 90 degree rows. */
  aisleM: number;
  parallelStall: { widthM: number; lengthM: number };
  /** The accessible charging space and the marked movement area (access aisle) beside it. */
  accessible: { widthM: number; depthM: number; movementAreaM: number };
  wheelStops: boolean;
  guard: 'pipe-bollard' | 'u-bow';
  /**
   * Where a DC dispenser of a stall stands: `stall-head` in the head of its stall behind
   * its bollards, `behind-stall-head` behind the stall head line like every AC pedestal.
   */
  dcPosition: 'stall-head' | 'behind-stall-head';
  /** The height range a reader's interface stays within. */
  readerReachM: { min: number; max: number };
  /** The height of every holster cup on a DC dispenser side wall (the tethered plug's centre). */
  dcHolsterYM: number;
  /** The height of every holster cup on a split satellite side wall. */
  satelliteHolsterYM: number;
  /** Whether a wall box gets a cane rail under it (a fitting over a walkway must be cane detectable). */
  caneRailUnderWallBox: boolean;
  signs: RegionSigns;
  /** `de-green-private`: charging stalls green with the EV pictogram on a private lot, the pictogram only on a street. */
  groundMarking: 'none' | 'de-green-private';
  /** Screen color of the green stall fill, null where the region draws none. */
  stallGreen: string | null;
  /** The EV pictogram on a charging stall, width across the stall by height along it; null where none is drawn. */
  stallPictogram: RegionPanelSize | null;
  /** Width of the painted stall lines, in meters. */
  lineWidthM: number;
  acChargerForm: 'tethered' | 'socket';
  connectorLabels: 'none' | 'en17186';
  /** Charger power from which a rule asks for a card reader and a price display; null where none does. */
  payment: { cardReaderFromKw: number | null; priceDisplayFromKw: number | null };
  eichrecht: boolean;
  supply: 'us-480-208' | 'eu-230-400';
  transformerModel: 'us-pad-mount' | 'eu-compact-substation';
  /** Whether panelboards sit behind dry-type step-down transformers. */
  stepDowns: boolean;
}
