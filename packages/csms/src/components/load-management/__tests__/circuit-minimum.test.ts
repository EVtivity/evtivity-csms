// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { circuitMinimumKwMissed, treeCircuitMinimumKwMissed } from '../circuit-minimum';

const THREE_PHASE = {
  breakerRatingAmps: 16,
  continuousLoadPercent: 100,
  usedVoltageV: 230,
  conductorPhases: 3,
  stations: [],
};

describe('circuitMinimumKwMissed', () => {
  it('warns when a circuit gives less than 6 A on each phase', () => {
    expect(circuitMinimumKwMissed(THREE_PHASE)).toBeNull();
    expect(circuitMinimumKwMissed({ ...THREE_PHASE, breakerRatingAmps: 6 })).toBeNull();
    // 6 A at 80 percent is 4.8 A.
    expect(
      circuitMinimumKwMissed({ ...THREE_PHASE, breakerRatingAmps: 6, continuousLoadPercent: 80 }),
    ).toBeCloseTo(4.14);
    // One phase needs less: 1.38 kW.
    expect(
      circuitMinimumKwMissed({ ...THREE_PHASE, breakerRatingAmps: 5, conductorPhases: 1 }),
    ).toBeCloseTo(1.38);
  });

  it('warns for DC stations on a circuit of 2.1 kW, which is enough for one AC phase', () => {
    const small = { ...THREE_PHASE, breakerRatingAmps: 9, conductorPhases: 1 };
    expect(circuitMinimumKwMissed({ ...small, stations: [{ chargingKind: 'ac' }] })).toBeNull();
    expect(circuitMinimumKwMissed({ ...small, stations: [{ chargingKind: 'dc' }] })).toBe(5);
    expect(
      circuitMinimumKwMissed({
        ...small,
        stations: [{ chargingKind: 'dc' }, { chargingKind: 'ac' }],
      }),
    ).toBeNull();
  });

  it('says nothing while the breaker rating is empty, and reads a circuit of the tree', () => {
    expect(circuitMinimumKwMissed({ ...THREE_PHASE, breakerRatingAmps: 0 })).toBeNull();
    expect(
      treeCircuitMinimumKwMissed(
        { breakerRatingAmps: 3, stations: [], continuousLoad: { percent: 80 } },
        { voltageV: 230, phases: 3 },
      ),
    ).toBeCloseTo(4.14);
  });
});
