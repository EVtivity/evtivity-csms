// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import fc from 'fast-check';
import { type Answer, type StationScript } from './harness.js';
import { type ModelStation, type Phase } from './station-physics.js';
import { type SiteSpec } from './site-model.js';

// The random cases of the load management property test, the narrowed model of
// the safety spec: up to 3 stations and 2 unit boxes on one panel and one
// transformer, 5 cycles, and one fault set (lost, late and duplicated replies,
// refusals, timeouts, boots, offline periods, worker overlap).

export const CYCLES = 5;

export const CYCLE_MS = 10_000;

/** A station that keeps a running transaction's default for the whole run (I13). */
export const KEEPS_FOREVER_MS = 1_000_000_000;

export const START = Date.parse('2026-11-24T12:00:00Z');

export const LM_ID = 1_000_000_000;

export type EventSpec =
  | {
      kind: 'arrive';
      at: number;
      station: number;
      evse: number;
      phases: 1 | 3;
      maxA: number;
      evsePhase: 1 | 2 | 3;
      refuses: boolean;
      /** The tariff current limit of the session, A; absent or null: none. */
      tariffA?: number | null;
      /** The tariff load priority of the session, 1 to 10; absent or null: 5. */
      tariffPriority?: number | null;
    }
  | { kind: 'leave'; at: number; station: number; evse: number }
  | { kind: 'reboot'; at: number; station: number; downMs: number }
  | { kind: 'drop'; at: number; station: number; downMs: number }
  /**
   * A manual TxProfile push for the transaction on `evse` (R7): the API refuses
   * it on a load-managed station.
   */
  | {
      kind: 'txSend';
      at: number;
      station: number;
      evse: number;
      sender: 'push';
      limitA: number;
    }
  /**
   * The operator changes the station's limit method (the method route): refused
   * while the station charges. Only the fixed method change case uses it.
   */
  | {
      kind: 'method';
      at: number;
      station: number;
      to: 'station_max' | 'evse_defaults_l0' | 'evse_defaults_l1' | null;
    };

export interface StationSpec {
  protocol: ModelStation['protocol'];
  units: Array<'A' | 'W'>;
  maxStackLevel: number | null;
  single: boolean;
  singlePhaseCharger: boolean;
  wiringKnown: boolean;
  phaseSwitching: boolean;
  balancing: 'station' | 'evse';
  loadPriority: number;
  minPowerKw: number;
  /** Refuses every station max profile (an ABL eM4 master with extenders). */
  refusesStationMax: boolean;
  /**
   * Accepts a 0 A pause but keeps each AC car at 6 A (the ABL eM4). Absent in a
   * fixed case: true, the model those cases were recorded with.
   */
  ignoresPause?: boolean;
  /** Refuses every credit profile, accepts the rest (review L2; regression cases only). */
  refusesCredit?: boolean;
  /** An OCPP 2.x station that reports MaxExternalConstraintsId (B3: its credit ids are known). */
  reportsProfileId?: boolean;
  /** Held by EVSE defaults (I8): it refuses station max profiles and holds none at the start. */
  limitMethod?: 'evse_defaults_l0' | 'evse_defaults_l1' | null;
  /** Keeps a running transaction at its earlier TxDefaultProfile this long, ms (I13); null: follows. */
  keepsTxDefaultMs?: number | null;
  /** Follows a lowered default this long, then climbs back to the one before (I13); null: never. */
  climbsAfterMs?: number | null;
  evses: Array<{ dc: boolean; ratingA: number; ratingKw: number; rated: boolean; wiring: Phase[] }>;
  unit: { budgetA: number; phases: 1 | 3; continuousLoadPercent?: number } | null;
  startLimitKw: number | null;
  /** A credit profile (stack level 2) the station holds at the start, above its limit until `validInMs`. */
  startCredit: { extraKw: number; validInMs: number } | null;
  startEntry: 'accepted' | 'stored' | 'none';
  script: StationScript;
  /**
   * Review L1 modeled firmware that drops the limit it holds when a cut it never
   * answers fails to install. Not modeled since owner decision 2026-12-07 (issue
   * 76): an unanswered send counts at the higher of sent and held, and only a
   * boot, a refusal or a cleared profile may leave a station without its limit.
   * Kept on the recorded cases, read by nothing.
   */
  dropsOnLostCut?: boolean;
}

/** A worker whose lease is lost during a cycle, and the worker that takes the site over. */
export interface OverlapSpec {
  cycle: number;
  atMs: number;
}

export const PERMUTATIONS: Phase[][] = [
  ['L1', 'L2', 'L3'],
  ['L2', 'L3', 'L1'],
  ['L3', 'L1', 'L2'],
  ['L1', 'L3', 'L2'],
  ['L3', 'L2', 'L1'],
  ['L2', 'L1', 'L3'],
];

const answerArb = fc.constantFrom<Answer>(
  'accept',
  'accept',
  'accept',
  'accept',
  'reject',
  'callError',
  'silentApplied',
  'silentDropped',
  'duplicate',
);

export const stationArb: fc.Arbitrary<StationSpec> = fc
  .record({
    protocol: fc.constantFrom<ModelStation['protocol']>('ocpp1.6', 'ocpp2.0.1', 'ocpp2.1'),
    units: fc.constantFrom<Array<'A' | 'W'>>([], ['W'], ['A'], ['A', 'W']),
    maxStackLevel: fc.constantFrom<number | null>(null, 1, 2, 3),
    single: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    singlePhaseCharger: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    wiringKnown: fc.boolean(),
    phaseSwitching: fc.boolean(),
    balancing: fc.constantFrom<'station' | 'evse'>('station', 'evse'),
    loadPriority: fc.integer({ min: 1, max: 9 }),
    minPowerKw: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 12 })),
    refusesStationMax: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    ignoresPause: fc.boolean(),
    reportsProfileId: fc.boolean(),
    dropsOnLostCut: fc.integer({ min: 0, max: 4 }).map((n) => n === 0),
    limitMethod: fc.constantFrom<NonNullable<StationSpec['limitMethod']> | null>(
      null,
      null,
      null,
      null,
      'evse_defaults_l0',
      'evse_defaults_l1',
    ),
    evses: fc.array(
      fc.record({
        dc: fc.integer({ min: 0, max: 6 }).map((n) => n === 0),
        ratingA: fc.constantFrom(16, 32),
        ratingKw: fc.integer({ min: 20, max: 50 }),
        rated: fc.integer({ min: 0, max: 6 }).map((n) => n !== 0),
        wiring: fc.constantFrom(...PERMUTATIONS),
      }),
      { minLength: 1, maxLength: 3 },
    ),
    unit: fc.option(
      fc.record({
        budgetA: fc.integer({ min: 16, max: 40 }),
        phases: fc.constantFrom<1 | 3>(1, 3),
        // R11: some boxes carry their whole fuse (Continuous Load 100 percent), the
        // others the NEC default of 80 percent.
        continuousLoadPercent: fc.boolean().map((full) => (full ? 100 : 80)),
      }),
      { nil: null },
    ),
    startLimitKw: fc.option(fc.integer({ min: 2, max: 20 }), { nil: null }),
    startCredit: fc.option(
      fc.record({
        extraKw: fc.integer({ min: 1, max: 10 }),
        validInMs: fc.integer({ min: 1_000, max: 60_000 }),
      }),
      { nil: null },
    ),
    startEntry: fc.constantFrom<StationSpec['startEntry']>('accepted', 'stored', 'none'),
    // Firmware before errata 3.8: some keep the old default for a while, some for the session.
    keepsTxDefaultMs: fc.constantFrom<number | null>(null, null, 15_000, KEEPS_FOREVER_MS),
    // Owner decision 2026-11-30: some follow first and climb back later.
    climbsAfterMs: fc.constantFrom<number | null>(null, null, null, 12_000, 25_000),
    script: fc.record({
      answers: fc.array(answerArb, { minLength: 1, maxLength: 6 }),
      delaysMs: fc.array(fc.integer({ min: 0, max: 8_000 }), { minLength: 1, maxLength: 4 }),
    }),
  })
  .map((s) => ({
    ...s,
    singlePhaseCharger: s.singlePhaseCharger && s.protocol !== 'ocpp1.6' && !s.single,
    // DC on the three-phase circuit only, never on a single-phase charger.
    evses: s.evses.map((e) => ({ ...e, dc: e.dc && !s.single && !s.singlePhaseCharger })),
    // A station whose stack level stops at 1 cannot hold a stack level 2 credit profile.
    // Any other may hold one the CSMS has no entry or copy of (a lost reply, entries
    // lost with a config save): counted unknown until its clear is answered (B3).
    startCredit: s.maxStackLevel === 1 || s.limitMethod != null ? null : s.startCredit,
    // A station on the connector method refuses station max profiles and holds none (I8).
    ...(s.limitMethod != null
      ? { refusesStationMax: true, startLimitKw: null, startEntry: 'none' as const }
      : {}),
  }));

export const eventArb = (stations: number): fc.Arbitrary<EventSpec> =>
  fc.oneof(
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('txSend' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        evse: fc.integer({ min: 1, max: 3 }),
        sender: fc.constant('push' as const),
        limitA: fc.integer({ min: 6, max: 32 }),
      }),
    },
    {
      weight: 5,
      arbitrary: fc.record({
        kind: fc.constant('arrive' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        evse: fc.integer({ min: 1, max: 3 }),
        phases: fc.constantFrom<1 | 3>(1, 3),
        maxA: fc.constantFrom(10, 16, 32),
        evsePhase: fc.constantFrom<1 | 2 | 3>(1, 2, 3),
        refuses: fc.boolean(),
        tariffA: fc.constantFrom<number | null>(null, null, 8, 16, 20),
        tariffPriority: fc.constantFrom<number | null>(null, 2, 5, 8),
      }),
    },
    {
      weight: 2,
      arbitrary: fc.record({
        kind: fc.constant('leave' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        evse: fc.integer({ min: 1, max: 3 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('reboot' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        downMs: fc.integer({ min: 1_000, max: 20_000 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('drop' as const),
        at: fc.integer({ min: 0, max: CYCLES * CYCLE_MS }),
        station: fc.integer({ min: 0, max: stations - 1 }),
        downMs: fc.integer({ min: 1_000, max: 25_000 }),
      }),
    },
  );

/** At most this many unit boxes per site (one per station that has one). */
const MAX_UNIT_BOXES = 2;

/** 2 or 3 stations, at most `MAX_UNIT_BOXES` of them with a unit box, and their events. */
export const stationsArb: fc.Arbitrary<readonly [StationSpec[], EventSpec[]]> = fc
  .integer({ min: 2, max: 3 })
  .chain((n) =>
    fc.tuple(
      fc.array(stationArb, { minLength: n, maxLength: n }),
      fc.array(eventArb(n), { minLength: 0, maxLength: 16 }),
    ),
  )
  .map(([specs, events]) => {
    let boxes = 0;
    const capped = specs.map((spec) => {
      if (spec.unit == null) return spec;
      boxes += 1;
      return boxes > MAX_UNIT_BOXES ? { ...spec, unit: null } : spec;
    });
    return [capped, events] as const;
  });

export const siteArb: fc.Arbitrary<SiteSpec> = fc.record({
  transformerKw: fc.integer({ min: 30, max: 120 }),
  panelKw: fc.integer({ min: 30, max: 120 }),
  panelBreakerA: fc.integer({ min: 63, max: 160 }),
  panelUnmanagedKw: fc.integer({ min: 0, max: 6 }),
  threePhaseBreakerA: fc.integer({ min: 32, max: 100 }),
  singlePhaseBreakerA: fc.integer({ min: 16, max: 50 }),
  strategy: fc.constantFrom<SiteSpec['strategy']>('equal_share', 'priority_based'),
});

export const overlapArb: fc.Arbitrary<OverlapSpec | null> = fc.option(
  fc.record({
    cycle: fc.integer({ min: 0, max: CYCLES - 1 }),
    atMs: fc.integer({ min: 0, max: CYCLE_MS - 500 }),
  }),
  { nil: null },
);

export const solarArb = fc.record({
  creditKw: fc.integer({ min: 0, max: 25 }),
  readings: fc.array(fc.integer({ min: 0, max: 9 }), { minLength: CYCLES, maxLength: CYCLES }),
  // From under one cycle to past the credit replacement, so credits are sent, refused and lapse.
  ttlMs: fc.integer({ min: 15_000, max: 600_000 }),
});
