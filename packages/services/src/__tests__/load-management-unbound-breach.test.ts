// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import { unboundBreaches } from '../load-management-unbound-breach.js';

function station(id: string): StationPowerInfo {
  return {
    id,
    stationId: id.toUpperCase(),
    circuitId: 'cir_a',
    currentDrawKw: 0,
    phasePowerKw: null,
    maxPowerKw: 22,
    loadPriority: 5,
    isOnline: true,
    hasActiveSession: true,
    departureTime: null,
    minPowerKw: 0,
    rateUnit: 'A',
    profileId: 1_000_000_000,
    circuitVoltageV: 230,
    circuitPhases: 3,
  };
}

function tree(circuitKw: number, panelKw: number, ids: string[]): HierarchyNode[] {
  const base = {
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    phases: 3,
    breakerRatingAmps: 100,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
  };
  const circuit: HierarchyNode = {
    ...base,
    type: 'circuit',
    id: 'cir_a',
    name: 'Circuit A',
    maxContinuousKw: circuitKw,
    perPhaseCapacityKw: null,
    stations: ids.map(station),
    children: [],
  };
  return [
    {
      ...base,
      type: 'panel',
      id: 'pnl_a',
      name: 'Panel A',
      maxContinuousKw: panelKw,
      perPhaseCapacityKw: panelKw / 3,
      stations: [],
      children: [circuit],
    },
  ];
}

describe('unboundBreaches (I1 unavoidable breach)', () => {
  it('names the circuit whose unbound stations alone exceed it, and only those stations', () => {
    const reserved = new Map([
      ['sta_b', 11],
      ['sta_a', 11],
      ['sta_c', 5],
    ]);
    const found = unboundBreaches(
      tree(20, 100, ['sta_a', 'sta_b', 'sta_c']),
      reserved,
      new Set(['sta_a', 'sta_b']),
    );
    expect(found).toEqual([
      {
        nodeId: 'cir_a',
        nodeName: 'Circuit A',
        nodeType: 'circuit',
        stationDbIds: ['sta_a', 'sta_b'],
      },
    ]);
  });

  it('finds none while the unbound stations fit, whatever the others hold', () => {
    const reserved = new Map([
      ['sta_a', 11],
      ['sta_c', 15],
    ]);
    expect(
      unboundBreaches(tree(20, 100, ['sta_a', 'sta_c']), reserved, new Set(['sta_a'])),
    ).toEqual([]);
  });

  it('names the panel too when the unbound stations exceed it', () => {
    const reserved = new Map([['sta_a', 30]]);
    const found = unboundBreaches(tree(20, 25, ['sta_a']), reserved, new Set(['sta_a']));
    expect(found.map((n) => n.nodeId)).toEqual(['cir_a', 'pnl_a']);
  });
});
