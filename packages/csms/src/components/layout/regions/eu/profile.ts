// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The generic EU (eu) region profile for EU members other than Germany. AFIR sets
// no stall size or sign mounting, so the German values are reused (derived).

import { DE_PROFILE } from '../de/profile';
import type { RegionProfile } from '../region-profile';

export const EU_PROFILE: RegionProfile = {
  // Derived from DE: EAR 23 is the closest cited European design value.
  stall: DE_PROFILE.stall,
  aisleM: DE_PROFILE.aisleM,
  parallelStall: DE_PROFILE.parallelStall,
  // Derived from DE: 2025 Commission accessibility guideline recommends 2.20 to 3.50 x 4.80 to
  // 5.00 m plus 1.20 to 1.50 m; width kept at the German 3.65 m to fit the stall pitch.
  accessible: DE_PROFILE.accessible,
  // Derived from DE (EAR 23 3.4.2).
  wheelStops: false,
  // Derived from DE (IEC 60364-7-722 applies across CENELEC as HD 60364-7-722).
  guard: 'u-bow',
  // Derived from DE.
  dcPosition: DE_PROFILE.dcPosition,
  // Derived: the DE range lies inside the Commission guideline's 0.75 to 1.30 m.
  readerReachM: DE_PROFILE.readerReachM,
  // Derived from DE (the top of the same 0.85 to 1.05 m range).
  dcHolsterYM: DE_PROFILE.dcHolsterYM,
  satelliteHolsterYM: DE_PROFILE.satelliteHolsterYM,
  // None: EN 17210:2021 sets no dimensions (its protruding objects clause not read), so the
  // German rule is not carried over.
  caneRailUnderWallBox: false,
  // Convention on Road Signs and Signals as amended (in force 12 Nov 2026), Annex 1 E-12.1 with
  // an H-05.1 panel in the viewer's language; sizes and mounting
  // derived from DE (the Convention leaves sizes to national law, Art. 6 para. 4).
  signs: { ...DE_PROFILE.signs, set: 'eu-p' },
  // No EU-wide marking rule: white lines only.
  groundMarking: 'none',
  stallGreen: null,
  stallPictogram: null,
  // Derived from DE (DSGS 2026 Teil A Nr. 2, 12 cm): no EU-wide line width.
  lineWidthM: DE_PROFILE.lineWidthM,
  // AFIR Annex II 1.1 (Type 2 socket-outlets).
  acChargerForm: 'socket',
  // AFIR Annex II 10.2 (EN 17186:2019).
  connectorLabels: 'en17186',
  // Regulation (EU) 2023/1804 Art. 5(1) and 5(4), 50 kW and above.
  payment: { cardReaderFromKw: 50, priceDisplayFromKw: 50 },
  // Eichrecht (PTB-A 50.7) is German law only.
  eichrecht: false,
  // IEC 60038:2009 Table 1.
  supply: 'eu-230-400',
  // Derived from DE (Scheidt BZ(K) 210-240 Kompaktstation).
  transformerModel: 'eu-compact-substation',
  stepDowns: false,
};
