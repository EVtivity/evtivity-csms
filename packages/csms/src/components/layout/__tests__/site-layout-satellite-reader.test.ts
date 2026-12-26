// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { READER_INTERFACE_ABOVE_MOUNT_M } from '../site-layout-grid';
import { SPLIT_SATELLITE } from '../regions/generic/site-layout-model-split-satellite';
import { DE_PROFILE } from '../regions/de/profile';
import { US_PROFILE } from '../regions/us/profile';
import { SATELLITE_READER, satelliteReaderMount } from '../site-layout-satellite-reader';

describe('split satellite reader mount', () => {
  it('stands on the front face, centred, below the screen', () => {
    const at = satelliteReaderMount();
    expect(at.x).toBe(0);
    expect(at.turnY).toBe(0);
    expect(at.z).toBeCloseTo(SPLIT_SATELLITE.depthM / 2 + SATELLITE_READER.plateFaceM, 9);
    const s = SPLIT_SATELLITE.screen;
    expect(at.y + READER_INTERFACE_ABOVE_MOUNT_M).toBeLessThan(s.yM - s.heightM / 2);
  });

  it('puts the card interface inside the US and German reach ranges, near 0.95 m', () => {
    const y = satelliteReaderMount().y + READER_INTERFACE_ABOVE_MOUNT_M;
    expect(Math.abs(y - 0.95)).toBeLessThan(0.05);
    for (const reach of [US_PROFILE.readerReachM, DE_PROFILE.readerReachM]) {
      expect(y).toBeGreaterThanOrEqual(reach.min);
      expect(y).toBeLessThanOrEqual(reach.max);
    }
  });
});
