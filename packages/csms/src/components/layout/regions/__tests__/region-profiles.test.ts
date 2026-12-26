// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { ACCESSIBLE_SPACE, EV_SIGNS, STANDARD_DIMENSIONS } from '@evtivity/lib/site-layout';
import type { SiteRegion } from '@evtivity/lib/site-region';
import { STALL_LINE_M } from '../../site-layout-grid';
import { DC_HOLSTER } from '../generic/site-layout-model-dc-dispenser';
import { SPLIT_SATELLITE } from '../generic/site-layout-model-split-satellite';
import { REGION_PROFILES, regionProfile } from '../index';
import { DE_PROFILE } from '../de/index';
import { EU_PROFILE } from '../eu/index';
import type { RegionProfile } from '../region-profile';

const REGIONS: readonly SiteRegion[] = ['us', 'de', 'eu'];

const FIELDS: readonly (keyof RegionProfile)[] = [
  'stall',
  'aisleM',
  'parallelStall',
  'accessible',
  'wheelStops',
  'guard',
  'dcPosition',
  'readerReachM',
  'dcHolsterYM',
  'satelliteHolsterYM',
  'caneRailUnderWallBox',
  'signs',
  'groundMarking',
  'stallGreen',
  'stallPictogram',
  'lineWidthM',
  'acChargerForm',
  'connectorLabels',
  'payment',
  'eichrecht',
  'supply',
  'transformerModel',
  'stepDowns',
];

describe('region profiles', () => {
  it('has a profile with every field for every region', () => {
    for (const region of REGIONS) {
      const profile = regionProfile(region);
      expect(profile).toBe(REGION_PROFILES[region]);
      for (const field of FIELDS) expect(profile[field], `${region}.${field}`).toBeDefined();
      expect(Object.keys(profile).sort()).toEqual([...FIELDS].sort());
    }
  });

  it('keeps the US profile equal to the current constants', () => {
    const us = regionProfile('us');
    expect(us.stall).toEqual({
      widthM: STANDARD_DIMENSIONS.spotWidthM,
      depthM: STANDARD_DIMENSIONS.spotDepthM,
    });
    expect(us.aisleM).toBe(STANDARD_DIMENSIONS.laneWidthM);
    expect(us.parallelStall).toEqual({
      widthM: STANDARD_DIMENSIONS.parallelSpotWidthM,
      lengthM: STANDARD_DIMENSIONS.parallelSpotLengthM,
    });
    expect(us.accessible).toEqual({
      widthM: 2 * STANDARD_DIMENSIONS.spotWidthM - ACCESSIBLE_SPACE.aisleWidthM,
      depthM: STANDARD_DIMENSIONS.spotDepthM,
      movementAreaM: ACCESSIBLE_SPACE.aisleWidthM,
    });
    expect(us.wheelStops).toBe(true);
    expect(us.guard).toBe('pipe-bollard');
    expect(us.dcPosition).toBe('stall-head');
    expect(us.readerReachM.min).toBeCloseTo(0.381, 3);
    expect(us.readerReachM.max).toBeCloseTo(1.219, 3);
    expect(us.dcHolsterYM).toBe(DC_HOLSTER.y);
    expect(us.satelliteHolsterYM).toBe(SPLIT_SATELLITE.holsterYM);
    expect(us.caneRailUnderWallBox).toBe(false);
    expect(us.signs).toEqual({
      set: 'mutcd',
      lot: { sign: EV_SIGNS.chargingOnly, plate: null },
      street: { sign: EV_SIGNS.chargingOnly, plate: null },
      bottomM: EV_SIGNS.mountBottomM,
      postOffsetM: null,
      post: { shape: 'square', widthM: EV_SIGNS.postWidthM, finish: 'galvanized' },
    });
    expect(us.groundMarking).toBe('none');
    expect(us.stallGreen).toBeNull();
    expect(us.stallPictogram).toBeNull();
    expect(us.lineWidthM).toBe(0.1);
    expect(us.lineWidthM).toBe(STALL_LINE_M);
    expect(us.acChargerForm).toBe('tethered');
    expect(us.connectorLabels).toBe('none');
    expect(us.payment).toEqual({ cardReaderFromKw: null, priceDisplayFromKw: null });
    expect(us.eichrecht).toBe(false);
    expect(us.supply).toBe('us-480-208');
    expect(us.transformerModel).toBe('us-pad-mount');
    expect(us.stepDowns).toBe(true);
  });

  it('holds the verified German values', () => {
    const de = regionProfile('de');
    expect(de).toBe(DE_PROFILE);
    expect(de.stall).toEqual({ widthM: 2.65, depthM: 5.2 });
    expect(de.aisleM).toBe(6);
    expect(de.parallelStall).toEqual({ widthM: 2, lengthM: 5.8 });
    expect(de.accessible).toEqual({ widthM: 3.65, depthM: 5.2, movementAreaM: 1.5 });
    expect(de.wheelStops).toBe(false);
    expect(de.guard).toBe('u-bow');
    expect(de.dcPosition).toBe('behind-stall-head');
    expect(de.readerReachM).toEqual({ min: 0.85, max: 1.05 });
    // The holster at the top of the reach range, its centre inside it.
    expect(de.dcHolsterYM).toBe(de.readerReachM.max);
    expect(de.satelliteHolsterYM).toBe(de.readerReachM.max);
    expect(de.caneRailUnderWallBox).toBe(true);
    expect(de.signs).toEqual({
      set: 'de-314',
      lot: { sign: { widthM: 0.42, heightM: 0.42 }, plate: { widthM: 0.42, heightM: 0.315 } },
      street: { sign: { widthM: 0.6, heightM: 0.6 }, plate: { widthM: 0.6, heightM: 0.45 } },
      bottomM: 2,
      postOffsetM: { nominal: 0.5, min: 0.3 },
      post: { shape: 'round', widthM: 0.0603, finish: 'grey' },
    });
    expect(de.groundMarking).toBe('de-green-private');
    expect(de.stallGreen).toBe('#689A45');
    expect(de.stallPictogram).toEqual({ widthM: 1.2, heightM: 1 });
    expect(de.lineWidthM).toBe(0.12);
    expect(de.acChargerForm).toBe('socket');
    expect(de.connectorLabels).toBe('en17186');
    expect(de.payment).toEqual({ cardReaderFromKw: 50, priceDisplayFromKw: 50 });
    expect(de.eichrecht).toBe(true);
    expect(de.supply).toBe('eu-230-400');
    expect(de.transformerModel).toBe('eu-compact-substation');
    expect(de.stepDowns).toBe(false);
  });

  it('reuses the German dimensions for the EU with its own sign and no marking', () => {
    const de = regionProfile('de');
    const eu = regionProfile('eu');
    expect(eu).toBe(EU_PROFILE);
    expect(eu.stall).toEqual(de.stall);
    expect(eu.aisleM).toBe(de.aisleM);
    expect(eu.parallelStall).toEqual(de.parallelStall);
    expect(eu.accessible).toEqual(de.accessible);
    expect(eu.wheelStops).toBe(false);
    expect(eu.guard).toBe('u-bow');
    expect(eu.dcPosition).toBe('behind-stall-head');
    expect(eu.readerReachM).toEqual({ min: 0.85, max: 1.05 });
    expect(eu.dcHolsterYM).toBe(1.05);
    expect(eu.satelliteHolsterYM).toBe(1.05);
    expect(eu.caneRailUnderWallBox).toBe(false);
    expect(eu.signs).toEqual({ ...de.signs, set: 'eu-p' });
    expect(eu.groundMarking).toBe('none');
    expect(eu.stallGreen).toBeNull();
    expect(eu.stallPictogram).toBeNull();
    expect(eu.lineWidthM).toBe(0.12);
    expect(eu.acChargerForm).toBe('socket');
    expect(eu.connectorLabels).toBe('en17186');
    expect(eu.payment).toEqual({ cardReaderFromKw: 50, priceDisplayFromKw: 50 });
    expect(eu.eichrecht).toBe(false);
    expect(eu.supply).toBe('eu-230-400');
    expect(eu.transformerModel).toBe('eu-compact-substation');
    expect(eu.stepDowns).toBe(false);
  });
});
