// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The US region profile: today's US constants, read from where they are cited,
// so a US site draws exactly as before.

import { ACCESSIBLE_SPACE, EV_SIGNS, STANDARD_DIMENSIONS } from '@evtivity/lib/site-layout';
import type { RegionProfile } from '../region-profile';

const CHARGING_ONLY_SIGN = { sign: EV_SIGNS.chargingOnly, plate: null };

export const US_PROFILE: RegionProfile = {
  // Town of Rolesville UDO 10.1.4, 9 x 18 ft (STANDARD_DIMENSIONS).
  stall: { widthM: STANDARD_DIMENSIONS.spotWidthM, depthM: STANDARD_DIMENSIONS.spotDepthM },
  // Town of Rolesville UDO 10.1.4, 24 ft two-way aisle.
  aisleM: STANDARD_DIMENSIONS.laneWidthM,
  // Existing parallel spot along a curb (STANDARD_DIMENSIONS).
  parallelStall: {
    widthM: STANDARD_DIMENSIONS.parallelSpotWidthM,
    lengthM: STANDARD_DIMENSIONS.parallelSpotLengthM,
  },
  // US Access Board EV charging recommendations (2022): derived, two stalls less the 60 in aisle.
  accessible: {
    widthM: 2 * STANDARD_DIMENSIONS.spotWidthM - ACCESSIBLE_SPACE.aisleWidthM,
    depthM: STANDARD_DIMENSIONS.spotDepthM,
    movementAreaM: ACCESSIBLE_SPACE.aisleWidthM,
  },
  // Municipal wheel stop standards, 2 ft from the stall head (WHEEL_STOP).
  wheelStops: true,
  // EWEB ED5-1.0800 pipe bollards (EQUIPMENT_BOLLARD).
  guard: 'pipe-bollard',
  // DC dispensers of grid rows in the head of their stall.
  dcPosition: 'stall-head',
  // 2010 ADA Standards for Accessible Design 308.2 forward reach and 308.3 side reach
  // (unobstructed), 15 to 48 in.
  readerReachM: { min: 15 * 0.0254, max: 48 * 0.0254 },
  // The generic DC dispenser's holster (DC_HOLSTER.y), its handle inside the same 48 in.
  dcHolsterYM: 1.1,
  // The generic split satellite's holster (SPLIT_SATELLITE.holsterYM), inside the same 48 in.
  satelliteHolsterYM: 1.12,
  // 2010 ADA 307.2 holds instead: the box's leading edge under 27 in (WALL_BOX_BOTTOM_M).
  caneRailUnderWallBox: false,
  // MUTCD 11th Edition 2B.53 (R7-113, 12 x 18 in) and 2A.15 (bottom 7 ft); 2 in square tube post,
  // standing at the stall line (SIGN_POST_INSET_M), not at a carriageway offset.
  signs: {
    set: 'mutcd',
    lot: CHARGING_ONLY_SIGN,
    street: CHARGING_ONLY_SIGN,
    bottomM: EV_SIGNS.mountBottomM,
    postOffsetM: null,
    post: { shape: 'square', widthM: EV_SIGNS.postWidthM, finish: 'galvanized' },
  },
  // No US marking rule is drawn.
  groundMarking: 'none',
  stallGreen: null,
  stallPictogram: null,
  // Today's 4 in stall line (equal to STALL_LINE_M, common US practice, no source).
  lineWidthM: 0.1,
  // Tethered J1772 pedestal (AC_PEDESTAL class envelope).
  acChargerForm: 'tethered',
  connectorLabels: 'none',
  // 23 CFR 680.106(f) sets no power threshold: the demo seed pairs a reader to public DC chargers.
  payment: { cardReaderFromKw: null, priceDisplayFromKw: null },
  eichrecht: false,
  // 480Y/277 V switchboards, 208Y/120 V panelboards behind step-down transformers (SDG&E EV-11.10).
  supply: 'us-480-208',
  // IEEE C57.12.34 pad-mount transformer.
  transformerModel: 'us-pad-mount',
  stepDowns: true,
};
