// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Tariff load priority equivalence. When every session ties on tariff priority, the allocation,
// the EVSE defaults, the TxProfile split and the pause order equal what they are with
// every tariff at 5, which the existing load management tests pin. Under Equal Share
// mixed tariff priorities change nothing.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { FakeDb } from './helpers/fake-db.js';
import type {
  EvseSessionInfo,
  StationEvseInfo,
  StationPowerInfo,
} from '../load-management-model.js';

vi.mock('@evtivity/database', async () => {
  const { createFakeDb, fakeDatabaseModule } = await import('./helpers/fake-db.js');
  const fake: FakeDb = createFakeDb();
  return fakeDatabaseModule(fake, { isOperatorStation: () => 'OPERATOR_STATION' });
});

const { computeEvseLimits, computePriorityAllocation, evseDefaultLimits, nextPause } =
  await import('../load-management-rules.js');

const V = 230;
const RATE = { rateUnit: 'A' as const, voltageV: V, phases: 3, profileId: 1_000_000_000 };
const RUNS = 200;
const BUDGET_MS = 5_000;

interface SessionShape {
  kind: 'ac' | 'dc';
  tariffMaxCurrentA: number | null;
  startMinute: number;
}

interface StationShape {
  loadPriority: number;
  maxPowerKw: number;
  onDefaults: boolean;
  sessions: SessionShape[];
}

const sessionArb: fc.Arbitrary<SessionShape> = fc.record({
  kind: fc.constantFrom('ac', 'ac', 'ac', 'dc'),
  tariffMaxCurrentA: fc.option(fc.integer({ min: 6, max: 32 }), { nil: null }),
  startMinute: fc.integer({ min: 0, max: 600 }),
});

const stationArb: fc.Arbitrary<StationShape> = fc.record({
  loadPriority: fc.integer({ min: 1, max: 10 }),
  maxPowerKw: fc.constantFrom(0, 22, 44, 66, 88),
  onDefaults: fc.boolean(),
  sessions: fc.array(sessionArb, { minLength: 1, maxLength: 4 }),
});

const siteArb = fc.record({
  stations: fc.array(stationArb, { minLength: 1, maxLength: 4 }),
  availableKw: fc.integer({ min: 0, max: 200 }),
});

/** The stations of a generated site, every session at the tariff priority `priorityOf` gives. */
function build(
  stations: readonly StationShape[],
  priorityOf: (stationIndex: number, sessionIndex: number) => number,
): StationPowerInfo[] {
  return stations.map((shape, si) => {
    const sessions: EvseSessionInfo[] = shape.sessions.map((s, i) => ({
      sessionId: `ses_${String(si)}_${String(i)}`,
      transactionId: `tx-${String(si)}-${String(i)}`,
      evseDbId: `evs_${String(si)}_${String(i)}`,
      evseNumber: i + 1,
      unitId: null,
      kind: s.kind,
      ratingKw: s.kind === 'dc' ? 50 : 22,
      ratingA: s.kind === 'dc' ? null : 32,
      tariffId: 'trf',
      tariffMaxCurrentA: s.kind === 'dc' ? null : s.tariffMaxCurrentA,
      tariffLoadPriority: priorityOf(si, i),
      phases: s.kind === 'dc' ? null : 'L1L2L3',
      startedAt: new Date(Date.UTC(2026, 11, 2, 8, s.startMinute)),
    }));
    const stationEvses: StationEvseInfo[] = sessions.map((s) => ({
      evseNumber: s.evseNumber,
      unitId: null,
      kind: s.kind,
      typedKind: s.kind,
      ratingA: s.ratingA ?? 0,
      ratingKw: s.ratingKw,
    }));
    return {
      id: `sta_${String(si)}`,
      stationId: `CS-${String(si)}`,
      circuitId: 'cir',
      currentDrawKw: 0,
      phasePowerKw: null,
      maxPowerKw: shape.maxPowerKw,
      loadPriority: shape.loadPriority,
      isOnline: true,
      hasActiveSession: true,
      departureTime: null,
      minPowerKw: 0,
      rateUnit: 'A',
      supportedRateUnits: ['A'],
      profileId: 1_000_000_000,
      circuitVoltageV: V,
      circuitPhases: 3,
      stationEvses,
      sessions,
      ...(shape.onDefaults ? { limitMethod: 'evse_defaults_l0' as const } : {}),
    };
  });
}

/** Every output the ranking reaches, under one strategy. */
function outputs(
  stations: StationPowerInfo[],
  availableKw: number,
  strategy: 'priority_based' | 'equal_share',
) {
  const short = stations.map((s) => ({ stationDbId: s.id, unitId: null, shortKw: 1 }));
  return {
    allocation:
      strategy === 'priority_based' ? computePriorityAllocation(stations, availableKw) : [],
    defaults: stations.map((s) => evseDefaultLimits(s, availableKw / 2, RATE, new Set(), strategy)),
    txProfiles: stations.map((s) => computeEvseLimits(s, availableKw / 2, RATE, strategy, null, 0)),
    pause: nextPause(stations, short, new Set(), new Set(), strategy)?.session.sessionId ?? null,
  };
}

describe('tariff load priority equivalence', () => {
  it('gives every output of the all-5 site for any tie value (I2)', () => {
    const started = Date.now();
    fc.assert(
      fc.property(siteArb, fc.integer({ min: 1, max: 10 }), (site, k) => {
        for (const strategy of ['priority_based', 'equal_share'] as const) {
          expect(
            outputs(
              build(site.stations, () => k),
              site.availableKw,
              strategy,
            ),
          ).toEqual(
            outputs(
              build(site.stations, () => 5),
              site.availableKw,
              strategy,
            ),
          );
        }
      }),
      { numRuns: RUNS },
    );
    expect(Date.now() - started).toBeLessThan(BUDGET_MS);
  });

  it('changes nothing under Equal Share with mixed tariff priorities (I5)', () => {
    const started = Date.now();
    fc.assert(
      fc.property(
        siteArb,
        fc.array(fc.integer({ min: 1, max: 10 }), { minLength: 16, maxLength: 16 }),
        (site, priorities) => {
          const mixed = build(site.stations, (si, i) => priorities[(si * 4 + i) % 16] ?? 5);
          expect(outputs(mixed, site.availableKw, 'equal_share')).toEqual(
            outputs(
              build(site.stations, () => 5),
              site.availableKw,
              'equal_share',
            ),
          );
        },
      ),
      { numRuns: RUNS },
    );
    expect(Date.now() - started).toBeLessThan(BUDGET_MS);
  });
});
