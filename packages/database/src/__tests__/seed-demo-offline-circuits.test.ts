// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { LAYOUT_DEMO } from '../seed-demo-layout-plan.js';
import {
  DEMO_LIMIT_STATUS_TEST_STATIONS,
  demoOfflineCircuitOf,
} from '../seed-demo-offline-circuits.js';
import { sitePowerCircuitId } from '../seed-site-power.js';

const layoutStations = LAYOUT_DEMO.sites.flatMap((s) => s.stations);
const layout = (stationId: string) => {
  const s = layoutStations.find((x) => x.stationId === stationId);
  if (s == null) throw new Error(`no layout station ${stationId}`);
  return { id: s.id, stationId: s.stationId, securityProfile: 1, circuitId: s.circuitId };
};

describe('demoOfflineCircuitOf', () => {
  it('keeps the limit status test station on its circuit, and it has no simulator', () => {
    expect(DEMO_LIMIT_STATUS_TEST_STATIONS).toEqual(['CS-3008']);
    const s = layoutStations.find((x) => x.stationId === 'CS-3008');
    expect(s?.offline).toBe(true);
    expect(demoOfflineCircuitOf(layout('CS-3008'))).toBeNull();
  });

  it('takes every other layout station without a simulator off its plan circuit', () => {
    const offline = layoutStations.filter((s) => s.offline === true && s.stationId !== 'CS-3008');
    expect(offline.map((s) => s.stationId).sort()).toEqual(['CS-3021', 'CS-3033']);
    for (const s of offline) {
      expect(demoOfflineCircuitOf(layout(s.stationId)), s.stationId).toBe(s.circuitId);
    }
  });

  it('keeps a layout station with a simulator, even at security profile 3', () => {
    const s = layout('CS-3007');
    expect(demoOfflineCircuitOf({ ...s, securityProfile: 3 })).toBeNull();
  });

  it('takes a base seed security profile 3 station off its power plan circuit only', () => {
    const id = 'sta_abc123def456';
    expect(demoOfflineCircuitOf({ id, stationId: 'CS-0953', securityProfile: 3 })).toBe(
      sitePowerCircuitId(id),
    );
    for (const securityProfile of [0, 1, 2]) {
      expect(demoOfflineCircuitOf({ id, stationId: 'CS-0500', securityProfile })).toBeNull();
    }
  });
});
