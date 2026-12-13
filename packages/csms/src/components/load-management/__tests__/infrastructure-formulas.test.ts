// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  computeMaxContinuousKw,
  computeTransformerCapacityKw,
} from '@evtivity/load-rules/load-allocation';
import {
  circuitCapacityFormula,
  drawPercentFormula,
  kw,
  panelCapacityFormula,
  transformerCapacityFormula,
} from '../infrastructure-formulas';
import type { DetailCircuit, DetailNode } from '../infrastructure-detail-tree';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts == null ? key : `${key}:${JSON.stringify(opts)}`) as unknown as TFunction;

function circuit(overrides: Partial<DetailCircuit> = {}): DetailCircuit {
  return {
    id: 'cir_1',
    name: 'C1',
    breakerRatingAmps: 115,
    maxContinuousKw: computeMaxContinuousKw(115, 230, 3, 80),
    currentDrawKw: 25,
    availableKw: 0,
    phaseConnections: null,
    voltageV: null,
    unmanagedLoads: [{ id: 1, name: 'Lights', estimatedDrawKw: 3 }],
    stations: [
      {
        id: 'sta_1',
        stationId: 'CS-1',
        currentDrawKw: 10,
        allocatedLimitKw: null,
        maxPowerKw: 22,
        isOnline: true,
        hasActiveSession: true,
      },
      {
        id: 'sta_2',
        stationId: 'CS-2',
        currentDrawKw: 12,
        allocatedLimitKw: null,
        maxPowerKw: 22,
        isOnline: true,
        hasActiveSession: true,
      },
    ],
    ...overrides,
  };
}

function panel(overrides: Partial<DetailNode> = {}): DetailNode {
  return {
    type: 'panel',
    id: 'pnl_1',
    name: 'Main',
    breakerRatingAmps: 125,
    voltageV: 230,
    phases: 3,
    maxContinuousKw: computeMaxContinuousKw(125, 230, 3, 80),
    safetyMarginKw: 5,
    oversubscriptionRatio: 1.5,
    currentDrawKw: 35,
    availableKw: 0,
    utilization: 0,
    totalConnectedKw: 88,
    phaseLoad: { L1: 10, L2: 12, L3: 13 },
    perPhaseCapacityKw: Math.min(
      computeMaxContinuousKw(125, 230, 1, 80),
      computeMaxContinuousKw(125, 230, 3, 80) / 3,
    ),
    ownFixedKw: 4,
    capacityKw: computeMaxContinuousKw(125, 230, 3, 80) - 5,
    circuits: [circuit({ currentDrawKw: 25 })],
    childPanels: [],
    unmanagedLoads: [],
    ...overrides,
  };
}

describe('infrastructure formulas', () => {
  it('works out the panel capacity the pane shows (breaker x voltage x phase factor x Continuous Load)', () => {
    const node = panel();
    const f = panelCapacityFormula(t, node);
    expect(kw(f.value)).toBe(kw(node.maxContinuousKw));
    expect(f.calculation).toBe(
      '125 A x 230 V x 3 x 80% (loadManagement.continuousLoadSourceCountry) = 69.0 kW',
    );
    expect(f.formula).toBe('loadManagement.formula.capacityPanel');
  });

  it('names the Continuous Load (%) in force and its source', () => {
    const iec = panelCapacityFormula(t, {
      breakerRatingAmps: 125,
      voltageV: 230,
      phases: 3,
      continuousLoad: { percent: 100, source: 'country' },
    });
    expect(iec.value).toBeCloseTo(86.25, 9);
    expect(iec.calculation).toBe(
      '125 A x 230 V x 3 x 100% (loadManagement.continuousLoadSourceCountry) = 86.3 kW',
    );
    const set = circuitCapacityFormula(
      t,
      { breakerRatingAmps: 115, continuousLoad: { percent: 70, source: 'set' } },
      { voltageV: 230, phases: 3 },
    );
    expect(set.value).toBeCloseTo(computeMaxContinuousKw(115, 230, 3, 70), 9);
    expect(set.calculation).toContain('x 70% (loadManagement.continuousLoadSourceSet) =');
  });

  it('works out the circuit capacity on its conductor phases and voltage', () => {
    const c = circuit();
    const f = circuitCapacityFormula(t, c, { voltageV: 230, phases: 3 });
    expect(kw(f.value)).toBe(kw(c.maxContinuousKw));
    expect(f.calculation).toBe(
      '115 A x 230 V x 3 x 80% (loadManagement.continuousLoadSourceCountry) = 63.5 kW',
    );

    const twoPhase = circuitCapacityFormula(
      t,
      { breakerRatingAmps: 32, phaseConnections: 'L1L2' },
      { voltageV: 230, phases: 3 },
    );
    expect(twoPhase.calculation).toBe(
      `32 A x 230 V x √3 x 80% (loadManagement.continuousLoadSourceCountry) = ${kw(computeMaxContinuousKw(32, 230, 2, 80))}`,
    );

    const lowVoltage = circuitCapacityFormula(
      t,
      { breakerRatingAmps: 20, voltageV: 120 },
      { voltageV: 240, phases: 1 },
    );
    expect(lowVoltage.value).toBe(computeMaxContinuousKw(20, 120, 1, 80));
    expect(lowVoltage.calculation).toBe(
      '20 A x 120 V x 1 x 80% (loadManagement.continuousLoadSourceCountry) = 1.9 kW',
    );
  });

  it('works out the transformer capacity, none while unrated', () => {
    const f = transformerCapacityFormula(t, {
      ratedKva: 500,
      powerFactor: 0.95,
      loadingLimitPercent: 90,
    });
    expect(f?.value).toBe(computeTransformerCapacityKw(500, 0.95, 90));
    expect(f?.calculation).toBe('500 kVA x 0.95 x 90% = 427.5 kW');
    expect(
      transformerCapacityFormula(t, { ratedKva: null, powerFactor: 0.95, loadingLimitPercent: 90 }),
    ).toBeNull();
  });

  it('gives the draw percent the pane shows', () => {
    const f = drawPercentFormula(t, 25, 63.48);
    expect(f.value).toBe(39);
    expect(f.calculation).toBe('25.0 kW / 63.5 kW x 100 = 39%');
    expect(drawPercentFormula(t, 5, 0).value).toBe(0);
  });
});
