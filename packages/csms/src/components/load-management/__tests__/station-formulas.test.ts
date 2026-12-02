// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { allocatedFormula, maxPowerFormula } from '../station-formulas';
import { kw } from '../infrastructure-formulas';
import type { StationPath } from '../infrastructure-detail-tree';
import { unitDefaultsSummary, type EvseLimitView } from '../evse-limit-text';

const t = ((key: string, opts?: Record<string, unknown>) =>
  opts == null ? key : `${key}:${JSON.stringify(opts)}`) as unknown as TFunction;

const path: StationPath = {
  circuit: {
    id: 'cir_1',
    name: 'C1',
    breakerRatingAmps: 115,
    maxContinuousKw: 63.48,
    currentDrawKw: 20,
    availableKw: 0,
    unmanagedLoads: [],
    stations: [
      {
        id: 'sta_1',
        stationId: 'CS-1',
        currentDrawKw: 10,
        allocatedLimitKw: 21.2,
        maxPowerKw: 22,
        isOnline: true,
        hasActiveSession: true,
      },
      {
        id: 'sta_2',
        stationId: 'CS-2',
        currentDrawKw: 10,
        allocatedLimitKw: 21.2,
        maxPowerKw: 22,
        isOnline: true,
        hasActiveSession: true,
      },
      {
        id: 'sta_3',
        stationId: 'CS-3',
        currentDrawKw: 0,
        allocatedLimitKw: 0,
        maxPowerKw: 22,
        isOnline: true,
        hasActiveSession: false,
      },
    ],
  },
  ancestors: [
    {
      type: 'panel',
      id: 'pnl_1',
      name: 'Main',
      breakerRatingAmps: 125,
      voltageV: 230,
      phases: 3,
      maxContinuousKw: 69,
      safetyMarginKw: 5,
      capacityKw: 64,
      oversubscriptionRatio: 1,
      currentDrawKw: 20,
      availableKw: 0,
      utilization: 0,
      totalConnectedKw: 66,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      circuits: [],
      childPanels: [],
      unmanagedLoads: [],
    },
    {
      type: 'transformer',
      id: 'tfm_1',
      name: 'Service',
      breakerRatingAmps: 0,
      voltageV: 230,
      phases: 3,
      maxContinuousKw: 300,
      safetyMarginKw: 0,
      oversubscriptionRatio: 1,
      currentDrawKw: 20,
      availableKw: 0,
      utilization: 0,
      totalConnectedKw: 0,
      phaseLoad: null,
      perPhaseCapacityKw: null,
      circuits: [],
      childPanels: [],
      unmanagedLoads: [],
    },
  ],
};

describe('station formulas', () => {
  it('adds Max Power from the EVSE ratings and the unit caps, as stationMaxKw', () => {
    const parts = {
      evses: [
        { evseNumber: 1, unitId: 'u1', kw: 22 },
        { evseNumber: 2, unitId: 'u1', kw: 22 },
        { evseNumber: 3, unitId: null, kw: 11 },
      ],
      units: [{ unitId: 'u1', evseKw: 44, capKw: 17.664 }],
    };
    const stationMaxKw = 11 + 17.664;
    const f = maxPowerFormula(t, parts, new Map([['u1', 'Box 1']]));
    expect(kw(f?.value ?? -1)).toBe(kw(stationMaxKw));
    expect(f?.formula).toBe('loadManagement.formula.maxPowerBoxes');
    expect(f?.calculation).toBe('EVSE 3 11.0 kW + Box 1 17.66 kW = 28.7 kW');
  });

  it('builds the Max Power of eight capped boxes as one grouped term (EM4 master, 141.3 kW)', () => {
    const capKw = (32 * 0.8 * 230 * 3) / 1000;
    const parts = {
      evses: Array.from({ length: 16 }, (_, i) => ({
        evseNumber: i + 1,
        unitId: `u${String(Math.floor(i / 2) + 1)}`,
        kw: 22,
      })),
      units: Array.from({ length: 8 }, (_, i) => ({
        unitId: `u${String(i + 1)}`,
        evseKw: 44,
        capKw,
      })),
    };
    const f = maxPowerFormula(t, parts, new Map());
    expect(f?.value).toBeCloseTo(141.312, 6);
    expect(kw(f?.value ?? -1)).toBe('141.3 kW');
    expect(f?.calculation).toBe(
      'loadManagement.formula.boxCount:{"count":8} x 17.66 kW = 141.3 kW',
    );
  });

  it('builds the Max Power from the EVSE ratings when no box caps it', () => {
    const parts = {
      evses: Array.from({ length: 4 }, (_, i) => ({ evseNumber: i + 1, unitId: null, kw: 22 })),
      units: [],
    };
    const f = maxPowerFormula(t, parts, new Map());
    expect(f?.formula).toBe('loadManagement.formula.maxPower');
    expect(f?.value).toBe(88);
    expect(f?.calculation).toBe('loadManagement.formula.evseCount:{"count":4} x 22.0 kW = 88.0 kW');
  });

  it('says why Max Power is unknown when an EVSE has no rating', () => {
    const f = maxPowerFormula(
      t,
      { evses: [{ evseNumber: 2, unitId: null, kw: null }], units: [] },
      new Map(),
    );
    expect(f?.value).toBe(0);
    expect(f?.calculation).toBe('loadManagement.formula.maxPowerUnrated:{"evse":2}');
    expect(maxPowerFormula(t, null, new Map())).toBeNull();
  });

  it('names the circuit that held an allocation with its numbers', () => {
    const f = allocatedFormula(
      t,
      {
        allocatedLimitKw: 21.2,
        allocationLimitedBy: 'circuit_limit',
        maxPowerKw: 22,
        stationMaxKw: 22,
      },
      path,
      new Map(),
    );
    expect(f?.value).toBe(21.2);
    expect(f?.formula).toContain('loadManagement.reasons.circuit_limit');
    expect(f?.calculation).toContain('"name":"C1","capacity":"63.5 kW","count":2');
    expect(f?.calculation).toContain('"kw":"21.2 kW"');
  });

  it('names every panel above for a panel limit and every transformer for a transformer limit', () => {
    const station = { allocatedLimitKw: 10, maxPowerKw: 22, stationMaxKw: 22 };
    const panelF = allocatedFormula(
      t,
      { ...station, allocationLimitedBy: 'panel_limit' },
      path,
      new Map(),
    );
    expect(panelF?.calculation).toContain('"name":"Main","capacity":"64.0 kW"');
    expect(panelF?.calculation).not.toContain('Service');
    const txF = allocatedFormula(
      t,
      { ...station, allocationLimitedBy: 'transformer_limit' },
      path,
      new Map(),
    );
    expect(txF?.calculation).toContain('"name":"Service","capacity":"300.0 kW"');
    expect(txF?.calculation).not.toContain('Main');
  });

  it('shows the station maximum and the reserved power by their reasons', () => {
    const max = allocatedFormula(
      t,
      { allocatedLimitKw: 22, allocationLimitedBy: 'station_max', maxPowerKw: 22 },
      null,
      new Map(),
    );
    expect(max?.calculation).toContain('bindingStationMax:{"max":"22.0 kW"}');
    const reserved = allocatedFormula(
      t,
      { allocatedLimitKw: 22, allocationLimitedBy: 'reserved', maxPowerKw: 22 },
      null,
      new Map(),
    );
    expect(reserved?.calculation).toContain('bindingReserved');
    expect(
      allocatedFormula(t, { allocatedLimitKw: null, maxPowerKw: 22 }, null, new Map()),
    ).toBeNull();
    const unknown = allocatedFormula(t, { allocatedLimitKw: 5, maxPowerKw: 22 }, null, new Map());
    expect(unknown?.formula).toBe('loadManagement.formula.allocatedUnknown');
  });

  it('holds the unit Total against its fuse rating at its Continuous Load (%)', () => {
    const limits: EvseLimitView[] = [
      { evseNumber: 1, unitId: 'u1', kind: 'ac', limitA: 6, limitKw: 4.14, paused: false },
      { evseNumber: 2, unitId: 'u1', kind: 'ac', limitA: 7.6, limitKw: 5.24, paused: false },
    ];
    const summary = unitDefaultsSummary(limits, { kind: 'ac', maxCurrentA: 32, maxPowerKw: null });
    expect(summary?.total).toBeCloseTo(13.6, 9);
    expect(summary?.max).toBeCloseTo(25.6, 9);
    expect(summary?.unit).toBe('A');
    const rated = unitDefaultsSummary(limits, {
      kind: 'ac',
      maxCurrentA: 32,
      maxPowerKw: null,
      continuousLoad: { percent: 100, source: 'set' },
    });
    expect(rated?.max).toBe(32);
  });
});
