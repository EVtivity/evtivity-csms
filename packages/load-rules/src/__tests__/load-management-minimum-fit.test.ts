// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { HierarchyNode, StationPowerInfo } from '../load-management-model.js';
import {
  dcMinimumPowerKw,
  dcMinimumSaveProblem,
  nodePerPhaseKw,
} from '../load-management-rules.js';

function node(overrides: Partial<HierarchyNode> & { type: HierarchyNode['type'] }): HierarchyNode {
  return {
    id: overrides.type === 'circuit' ? 'cir_a' : 'pnl_a',
    name: overrides.type === 'circuit' ? 'Circuit A' : 'Panel A',
    maxContinuousKw: 100,
    safetyMarginKw: 0,
    unmanagedLoadKw: 0,
    currentDrawKw: 0,
    stations: [],
    children: [],
    phases: 3,
    breakerRatingAmps: 100,
    voltageV: 230,
    oversubscriptionRatio: 1,
    phaseConnections: null,
    phaseLoad: null,
    perPhaseCapacityKw: null,
    ...overrides,
  };
}

const station = { id: 'sta_a' } as StationPowerInfo;

// A 32 A three-phase circuit at 230 V: 17.664 kW, 5.888 kW per phase (case 134).
function site(panelPerPhaseKw = 10): HierarchyNode[] {
  const circuit = node({ type: 'circuit', maxContinuousKw: 17.664, stations: [station] });
  return [node({ type: 'panel', perPhaseCapacityKw: panelPerPhaseKw, children: [circuit] })];
}

describe('DC minimum power', () => {
  it('reads a circuit per phase over its conductor phases', () => {
    expect(nodePerPhaseKw(node({ type: 'circuit', maxContinuousKw: 17.664 }))).toBeCloseTo(5.888);
    expect(
      nodePerPhaseKw(node({ type: 'circuit', maxContinuousKw: 3, phaseConnections: 'L1' })),
    ).toBeCloseTo(3);
    expect(nodePerPhaseKw(node({ type: 'panel', perPhaseCapacityKw: 10 }))).toBe(10);
  });

  it('applies a minimum power to DC EVSEs only', () => {
    expect(dcMinimumPowerKw(6, false, [])).toBe(0);
    expect(dcMinimumPowerKw(6, true, [])).toBe(6);
    expect(dcMinimumPowerKw(6, true, [{ kind: 'ac' }])).toBe(0);
    expect(dcMinimumPowerKw(6, true, [{ kind: 'ac' }, { kind: 'dc' }])).toBe(6);
  });

  it('refuses a DC minimum on an AC-only station or above a node, spread over its phases', () => {
    const dc = { id: 'sta_a', hasDcEvse: true, unitBudgets: [], maxPowerKw: 0 };
    expect(dcMinimumSaveProblem(site(), { ...dc, hasDcEvse: false }, 5)).toEqual({ kind: 'no_dc' });
    // 17.664 kW on three phases: 15 kW fits (5 kW a phase), 18 kW does not.
    expect(dcMinimumSaveProblem(site(), dc, 15)).toBeNull();
    expect(dcMinimumSaveProblem(site(), dc, 18)).toMatchObject({
      kind: 'capacity',
      nodeName: 'Circuit A',
      capacityKw: expect.closeTo(17.664, 6),
    });
    const boxed = {
      ...dc,
      unitBudgets: [
        {
          unitId: 'unt_a',
          unitName: 'Box A',
          kind: 'dc' as const,
          maxCurrentA: null,
          phases: null,
          maxPowerKw: 10,
        },
      ],
    };
    expect(dcMinimumSaveProblem(site(), boxed, 9)).toMatchObject({
      nodeType: 'unit',
      capacityKw: 8,
    });
  });
  it('sums the DC minimums of every station under a node at save (review L5)', () => {
    const dc = { id: 'sta_a', hasDcEvse: true, unitBudgets: [], maxPowerKw: 0 };
    const other = (configuredMinPowerKw: number, hasDcEvse = true) =>
      ({ id: 'sta_b', hasDcEvse, configuredMinPowerKw }) as StationPowerInfo;
    const shared = (b: StationPowerInfo): HierarchyNode[] => [
      node({
        type: 'panel',
        perPhaseCapacityKw: 10,
        children: [node({ type: 'circuit', maxContinuousKw: 17.664, stations: [station, b] })],
      }),
    ];
    // 10 kW fits the circuit alone, not beside the other station's 10 kW DC minimum.
    expect(dcMinimumSaveProblem(shared(other(0)), dc, 10)).toBeNull();
    expect(dcMinimumSaveProblem(shared(other(10)), dc, 10)).toMatchObject({
      kind: 'capacity',
      nodeName: 'Circuit A',
    });
    // An AC-only station's stored value applies nowhere.
    expect(dcMinimumSaveProblem(shared(other(10, false)), dc, 10)).toBeNull();
  });

  it('refuses a minimum above the known maximum of the station, before its nodes', () => {
    const dc = { id: 'sta_a', hasDcEvse: true, unitBudgets: [], maxPowerKw: 12 };
    expect(dcMinimumSaveProblem(site(), dc, 12)).toBeNull();
    expect(dcMinimumSaveProblem(site(), dc, 12.1)).toEqual({ kind: 'station_max', maxKw: 12 });
    expect(dcMinimumSaveProblem(site(), dc, 500)).toEqual({ kind: 'station_max', maxKw: 12 });
    // Without a rating the maximum is not known: only the nodes bound it.
    expect(dcMinimumSaveProblem(site(), { ...dc, maxPowerKw: 0 }, 12.1)).toBeNull();
  });

  it('counts a stored minimum of another station at most at its maximum', () => {
    const other = { id: 'sta_b', hasDcEvse: true, configuredMinPowerKw: 500, maxPowerKw: 5 };
    const circuit = node({
      type: 'circuit',
      maxContinuousKw: 17.664,
      stations: [station, other as StationPowerInfo],
    });
    const dc = { id: 'sta_a', hasDcEvse: true, unitBudgets: [], maxPowerKw: 50 };
    expect(dcMinimumSaveProblem([circuit], dc, 12)).toBeNull();
    expect(dcMinimumSaveProblem([circuit], dc, 13)).toMatchObject({ kind: 'capacity' });
  });
});
