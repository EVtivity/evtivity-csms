// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import { unboundBreaches, unitBoxBreaches } from '../load-management-rules.js';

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

  it('names the circuit of an unbound station of no known maximum, counted at the circuit', () => {
    // Its reservation is the circuit's capacity: it never passes the circuit, yet may draw more.
    const nodes = tree(20, 100, ['sta_a']);
    const circuit = nodes[0]!.children[0]!;
    circuit.stations = [{ ...station('sta_a'), maxPowerKw: 0 }];
    const reserved = new Map([['sta_a', 20]]);
    expect(unboundBreaches(nodes, reserved, new Set(['sta_a'])).map((n) => n.nodeId)).toEqual([
      'cir_a',
    ]);
    // A rated station at the same reservation fits its circuit.
    expect(unboundBreaches(tree(20, 100, ['sta_a']), reserved, new Set(['sta_a']))).toEqual([]);
  });
});

describe('unitBoxBreaches', () => {
  // A 32 A box (25.6 A continuous) with two 16 A EVSEs may pass its budget.
  function boxed(id: string, ratingA: number): StationPowerInfo {
    return {
      ...station(id),
      unitBudgets: [
        {
          unitId: 'unt_box',
          unitName: 'Box 1',
          kind: 'ac',
          maxCurrentA: 32,
          phases: 3,
          maxPowerKw: null,
        },
      ],
      unitEvses: [1, 2].map((n) => ({
        evseNumber: n,
        unitId: 'unt_box',
        kind: 'ac' as const,
        ratingA,
        ratingKw: null,
      })),
    };
  }

  it('records the box of an unbound station whose EVSE ratings pass its budget', () => {
    expect(unitBoxBreaches([boxed('sta_a', 16)], new Set(['sta_a']))).toEqual([
      { nodeId: 'unt_box', nodeName: 'Box 1', nodeType: 'unit', stationDbIds: ['sta_a'] },
    ]);
  });

  it('records the box of a station whose defaults are only partly unbound (review L1)', () => {
    // EVSE 1's default is unbound (counted at its 16 A rating), EVSE 2's holds 12 A: 28 A > 25.6 A.
    const partly = (bounded: number) =>
      new Map([
        ['sta_a', { unbound: new Set([1]), bounded: new Map([[2, { a: bounded, kw: 0 }]]) }],
      ]);
    expect(unitBoxBreaches([boxed('sta_a', 16)], new Set(), partly(12))).toEqual([
      { nodeId: 'unt_box', nodeName: 'Box 1', nodeType: 'unit', stationDbIds: ['sta_a'] },
    ]);
    // The bounded default at 6 A: 22 A fits the box.
    expect(unitBoxBreaches([boxed('sta_a', 16)], new Set(), partly(6))).toEqual([]);
    // A box with no unbound EVSE is bounded.
    const other = new Map([['sta_a', { unbound: new Set([3]), bounded: new Map() }]]);
    expect(unitBoxBreaches([boxed('sta_a', 16)], new Set(), other)).toEqual([]);
  });

  it('finds none for a bound station or a box its EVSE ratings fit', () => {
    expect(unitBoxBreaches([boxed('sta_a', 16)], new Set())).toEqual([]);
    expect(unitBoxBreaches([boxed('sta_a', 12)], new Set(['sta_a']))).toEqual([]);
  });
});
