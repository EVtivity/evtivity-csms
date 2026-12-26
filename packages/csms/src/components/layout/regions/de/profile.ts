// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The German (de) region profile, each value with its source.

import { lotDimensions } from '@evtivity/lib/site-layout-generate';
import type { RegionProfile } from '../region-profile';

// The stall, aisle and parallel stall the server places equipment with too.
const LOT = lotDimensions('de');

export const DE_PROFILE: RegionProfile = {
  // EAR 23 (FGSV 283, 2023) 3.4.2, 3.4.3 Tab. 4 (secondary); depth derived: 4.50 m plus 0.70 m overhang.
  stall: { widthM: LOT.spotWidthM, depthM: LOT.spotDepthM },
  // EAR 23 Tab. 4, forward parking (secondary).
  aisleM: LOT.laneWidthM,
  // EAR 23 3.4.1 and Tab. 4, beside a raised curb with walkable area (secondary).
  parallelStall: { widthM: LOT.parallelSpotWidthM, lengthM: LOT.parallelSpotLengthM },
  // Derived: DIN SPEC 91504:2024-11 (via the 2025 Commission accessibility guideline, Table 5)
  // 3.65 x 5.20 m, above the CIAG 1.0 (03.2023) 5.2.2.2 minimum of 3.50 m; 1.50 m movement area.
  accessible: { widthM: LOT.accessibleWidthM, depthM: 5.2, movementAreaM: LOT.accessibleAisleM },
  // EAR 23 3.4.2: the curb is the stop, with the 0.70 m overhang (secondary).
  wheelStops: LOT.wheelStops,
  // CIAG 1.0 5.2.5.1 to 5.2.5.4 (at least 0.90 m, contrast); Schake 477_09BG U-bow envelope.
  guard: 'u-bow',
  // Every charger behind the stall head line, so the whole
  // 5.20 m stall with its 0.70 m overhang strip stays free for the car (EAR 23 3.4.2).
  dcPosition: 'behind-stall-head',
  // CIAG 1.0 5.1.1.1, element centre 0.85 to 1.05 m.
  readerReachM: { min: 0.85, max: 1.05 },
  // CIAG 1.0 5.1.1.1 (the tethered plug is a control, its centre 0.85 to 1.05 m); DIN SPEC
  // 91504 850 to 1050 mm (2025 Commission guideline, Table 3). The top of the range, so the
  // cable loop under the handle keeps its height.
  dcHolsterYM: 1.05,
  // The same range and source, the split satellite's holsters too.
  satelliteHolsterYM: 1.05,
  // DIN 18040-1:2010-10 4.5.4 and Bild 10 (a Tastleiste ending at most 15 cm over the floor),
  // DIN 18040-3:2014-12 5.1.1.
  caneRailUnderWallBox: true,
  // StVO Anlage 3 lfd. Nr. 7 (Zeichen 314) with plate 1050-32 (BASt VzKat 2017 change list).
  // Sizes: VwV-StVO (3 April 2025) zu §§ 39 bis 43 Rn. 13 and 15, size 1 on a lot (below 50 km/h),
  // size 2 on a street; plate height class derived from the official drawing's 4:3 aspect.
  // Mounting: Rn. 42 and 43 (plate bottom 2.00 m, post 0.50 m, at least 0.30 m from the
  // carriageway), StVO § 39 Abs. 3 (plate directly below). Post: Rn. 24 (grey),
  // SWARCO Dambach catalogue 2021 (60.3 mm round tube).
  signs: {
    set: 'de-314',
    lot: { sign: { widthM: 0.42, heightM: 0.42 }, plate: { widthM: 0.42, heightM: 0.315 } },
    street: { sign: { widthM: 0.6, heightM: 0.6 }, plate: { widthM: 0.6, heightM: 0.45 } },
    bottomM: 2,
    postOffsetM: { nominal: 0.5, min: 0.3 },
    post: { shape: 'round', widthM: 0.0603, finish: 'grey' },
  },
  // StVO § 39 Abs. 10, VwV-StVO zu § 39 Abs. 10 Rn. 6; green on private lots: Förderrichtlinie
  // Ladeinfrastruktur (19.11.2018) Nr. III; pictogram only on a street.
  groundMarking: 'de-green-private',
  // RAL gGmbH colour page, RAL 6018 Gelbgrün (screen approximation).
  stallGreen: '#689A45',
  // Landeshauptstadt München, "Markierungen: Darstellung & technische Anforderungen" (Stand
  // 24.01.2025) Nr. 2: the Sinnbild nach § 39 Abs. 10 StVO 1.00 x 1.20 m (H x B), white.
  stallPictogram: { widthM: 1.2, heightM: 1 },
  // DSGS "Hinweise für Markierungen auf Parkflächen" (Ausgabe 2026) Teil A Nr. 2: 12 cm lines.
  lineWidthM: 0.12,
  // AFIR Annex II 1.1 (Type 2 socket-outlets); generic socket pedestal.
  acChargerForm: 'socket',
  // AFIR Annex II 10.2 (EN 17186:2019).
  connectorLabels: 'en17186',
  // Regulation (EU) 2023/1804 Art. 5(1) card reader and 5(4) price display, 50 kW and above.
  payment: { cardReaderFromKw: 50, priceDisplayFromKw: 50 },
  // PTB-A 50.7 (April 2002) 3.1.1.
  eichrecht: true,
  // IEC 60038:2009 Table 1, 230/400 V at every level.
  supply: 'eu-230-400',
  // Scheidt catalogue 2024 BZ(K) 210-240 walk-in Kompaktstation (630 kVA class).
  transformerModel: 'eu-compact-substation',
  // No step-down: 230/400 V from the transformer to every charger.
  stepDowns: false,
};
