// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A DC-only station gets its station limit in W: the unit rule, the change from A,
// its failures, and the same allocation for every station as before.

import { describe, expect, it } from 'vitest';
import {
  chargingRateUnitFor,
  hasKnownAcEvse,
  hasOnlyDcEvses,
  provenRateUnit,
  sendRateUnit,
  swappableRejectedUnits,
} from '../load-management-rate-units.js';
import {
  evseDefaultLimits,
  evseDefaultsRateUnit,
  unitPhaseFactor,
  unitBoxKw,
  unitBoxPlan,
  withSendRateUnits,
} from '../load-management-rules.js';
import { stationUnitDue } from '../load-limit-reservations.js';
import { mightEnforceInWatts, mightEnforceKw } from '../load-limit-might.js';
import { acceptedLimit, limitTransition, type LimitRecord } from '../load-limit-state.js';
import { parseAppliedAllocations, type AppliedAllocation } from '../load-limit-records.js';
import { allocateZone, stationRates, zoneStations } from '../load-management-allocate.js';
import type { EvseDefaultValue } from '../evse-limit-profiles.js';
import { limitInUnit } from '../load-management-profiles.js';
import type {
  ChargingRateUnit,
  EvseSessionInfo,
  HierarchyNode,
  StationEvseInfo,
  StationPowerInfo,
} from '../load-management-model.js';

const NOW = Date.parse('2026-12-25T12:00:00Z');
type Kind = StationEvseInfo['typedKind'];

const evse = (evseNumber: number, typedKind: Kind): StationEvseInfo => ({
  evseNumber,
  unitId: null,
  kind: typedKind === 'dc' ? 'dc' : 'ac',
  typedKind,
  ratingA: 125,
  ratingKw: 50,
});

/** A station as the site status reads it, before its entry is known. */
function station(
  kinds: Kind[],
  reported: ChargingRateUnit[],
  proven: ChargingRateUnit[] = [],
): StationPowerInfo {
  const stationEvses = kinds.map((k, i) => evse(i + 1, k));
  const base = { stationEvses, supportedRateUnits: reported, provenRateUnits: proven };
  return {
    id: 'a',
    stationId: 'A',
    isOnline: true,
    ...base,
    rateUnit:
      provenRateUnit(base) ??
      chargingRateUnitFor(reported, hasKnownAcEvse(base), hasOnlyDcEvses(base)),
  } as StationPowerInfo;
}

const entry = (
  limit: LimitRecord,
  units: Partial<Pick<AppliedAllocation, 'acceptedUnits' | 'rejectedUnits'>> = {},
): AppliedAllocation => ({ stationId: 'A', stationDbId: 'a', allocatedKw: 30, limit, ...units });

/** The unit the next limit goes out in: the cycle's own two steps. */
function nextUnit(st: StationPowerInfo, held?: AppliedAllocation): ChargingRateUnit {
  const copy = { ...st };
  withSendRateUnits([copy], held == null ? null : [held]);
  const rejected = swappableRejectedUnits(held == null ? [] : [held], new Map([['a', copy]]));
  const unit = sendRateUnit(copy, rejected.get('a') ?? []);
  // The count and the send agree on the unit.
  expect(unit).toBe(copy.rateUnit);
  return unit;
}

describe('the unit of a DC-only station', () => {
  it.each([
    [['W'], 'W'],
    [['A', 'W'], 'W'],
    [[], 'W'],
    [['A'], 'A'],
  ] as [ChargingRateUnit[], ChargingRateUnit][])('reports %j: %s', (reported, unit) => {
    expect(nextUnit(station(['dc', 'dc'], reported))).toBe(unit);
  });

  it('is A after a refused W only when it reports A, or accepted A before', () => {
    const refused = { rejectedUnits: ['W'] as ChargingRateUnit[] };
    const limit = acceptedLimit(30);
    expect(nextUnit(station(['dc'], ['A', 'W']), entry(limit, refused))).toBe('A');
    expect(nextUnit(station(['dc'], [], ['A']), entry(limit, refused))).toBe('A');
    expect(nextUnit(station(['dc'], []), entry(limit, { ...refused, acceptedUnits: ['A'] }))).toBe(
      'A',
    );
    // Never A to a station that says nothing about it and never took it.
    expect(nextUnit(station(['dc'], []), entry(limit, refused))).toBe('W');
    expect(nextUnit(station(['dc'], ['W'], ['A']), entry(limit, refused))).toBe('W');
  });

  it('moves a station that accepted A to W', () => {
    const onAmps = entry(acceptedLimit(30), { acceptedUnits: ['A'] });
    expect(nextUnit(station(['dc'], ['A', 'W'], ['A']), onAmps)).toBe('W');
    expect(nextUnit(station(['dc'], [], ['A']), onAmps)).toBe('W');
    expect(nextUnit(station(['dc'], ['A'], ['A']), onAmps)).toBe('A');
  });

  it('stays on A after a refused W, also when A is refused once', () => {
    const st = station(['dc'], ['A', 'W'], ['A']);
    const limit = acceptedLimit(30);
    expect(nextUnit(st, entry(limit, { acceptedUnits: ['A'], rejectedUnits: ['W'] }))).toBe('A');
    expect(nextUnit(st, entry(limit, { acceptedUnits: ['A'], rejectedUnits: ['A', 'W'] }))).toBe(
      'A',
    );
  });

  it('is tried in turn while both are refused, the one not refused last first', () => {
    const st = station(['dc'], ['A', 'W']);
    const refusedLast = (units: ChargingRateUnit[]) =>
      nextUnit(st, entry({ state: 'refused', mightKw: null }, { rejectedUnits: units }));
    expect(refusedLast(['W'])).toBe('A');
    expect(refusedLast(['W', 'A'])).toBe('W');
    expect(refusedLast(['A', 'W'])).toBe('A');
    // The stored order survives the read of the entries.
    const [read] = parseAppliedAllocations([
      { stationId: 'A', stationDbId: 'a', allocatedKw: 0, limit: {}, rejectedUnits: ['W', 'A'] },
    ])!;
    expect(read?.rejectedUnits).toEqual(['W', 'A']);
    // One that may take W only, and every other station, as before.
    const refusedBoth = entry({ state: 'refused', mightKw: null }, { rejectedUnits: ['A', 'W'] });
    expect(nextUnit(station(['dc'], []), refusedBoth)).toBe('W');
    expect(nextUnit(station(['ac'], ['A', 'W']), refusedBoth)).toBe('A');
    const wattsLast = { ...refusedBoth, rejectedUnits: ['W', 'A'] as ChargingRateUnit[] };
    expect(nextUnit(station(['ac'], ['A', 'W']), wattsLast)).toBe('A');
  });

  it('leaves the EVSE defaults in the unit they had: any accepted A keeps A', () => {
    expect(evseDefaultsRateUnit(station(['dc'], [], ['A']))).toBe('A');
    expect(evseDefaultsRateUnit(station(['dc'], [], []))).toBe('W');
    expect(evseDefaultsRateUnit(station(['dc'], ['A', 'W'], []))).toBe('A');
  });

  it('keeps W once it accepted a station limit in W, whatever it refuses later', () => {
    const st = station(['dc'], ['A', 'W'], ['A', 'W']);
    const later: Partial<AppliedAllocation> = { acceptedUnits: ['A', 'W'], rejectedUnits: ['W'] };
    expect(nextUnit(st, entry(acceptedLimit(30, true), later))).toBe('W');
  });

  it('does not take a W TxProfile (stored on the station only) as proof for the station limit', () => {
    const st = station(['dc'], ['A', 'W'], ['A', 'W']);
    expect(nextUnit(st, entry(acceptedLimit(30), { rejectedUnits: ['W'] }))).toBe('A');
  });

  it('follows a firmware that reports other units', () => {
    const wasOnW = { acceptedUnits: ['A', 'W'] as ChargingRateUnit[] };
    expect(
      nextUnit(station(['dc'], ['A'], ['A', 'W']), entry(acceptedLimit(30, true), wasOnW)),
    ).toBe('A');
    const wasOnA = { acceptedUnits: ['A'], rejectedUnits: ['W'] } as Partial<AppliedAllocation>;
    expect(nextUnit(station(['dc'], ['W'], ['A']), entry(acceptedLimit(30), wasOnA))).toBe('W');
  });

  it('is not the rule for an AC, a mixed or an untyped EVSE, nor one without a connector', () => {
    for (const other of ['ac', 'mixed', null] as Kind[]) {
      expect(hasOnlyDcEvses(station(['dc', other], []))).toBe(false);
      expect(nextUnit(station(['dc', other], ['A', 'W']))).toBe('A');
      expect(nextUnit(station(['dc', other], [], ['A']))).toBe('A');
    }
    expect(hasOnlyDcEvses({ stationEvses: [] })).toBe(false);
    expect(hasOnlyDcEvses({ ...station(['dc'], []), hasUntypedEvse: true })).toBe(false);
  });
});

describe('the change from A to W', () => {
  const st = station(['dc'], ['A', 'W'], ['A']);
  const due = (limit: LimitRecord, of: StationPowerInfo = st) => stationUnitDue(entry(limit), of);

  it('is due at once while the accepted limit is in the other unit, and only then', () => {
    expect(due(acceptedLimit(30))).toBe(true);
    expect(due(acceptedLimit(0))).toBe(true);
    expect(due(acceptedLimit(30, true))).toBe(false);
    expect(due(acceptedLimit(30), { ...st, rateUnit: 'A' })).toBe(false);
    expect(due(acceptedLimit(30, true), { ...st, rateUnit: 'A' })).toBe(true);
    const sent = limitTransition(acceptedLimit(30), {
      type: 'send',
      commandId: 'w',
      kw: 30,
      watts: true,
    });
    expect(due(sent)).toBe(false);
    expect(due({ state: 'unknown', mightKw: null })).toBe(false);
    expect(due({ state: 'refused', mightKw: null })).toBe(false);
    expect(stationUnitDue(undefined, st)).toBe(false);
    // Every other station keeps its limit until its limits are due.
    expect(due(acceptedLimit(30), { ...station(['ac'], ['W']), rateUnit: 'W' })).toBe(false);
    // On EVSE defaults the station limit is retired, not replaced.
    expect(
      stationUnitDue(
        {
          ...entry(acceptedLimit(30)),
          method: 'evse_defaults',
          evseDefaults: [],
        } as unknown as AppliedAllocation,
        st,
      ),
    ).toBe(false);
  });

  it('counts the higher of both limits until the W limit is accepted, whatever happens', () => {
    const might = (limit: LimitRecord) => mightEnforceKw(entry(limit), { nowMs: NOW });
    const inWatts = (limit: LimitRecord) => mightEnforceInWatts(entry(limit), { nowMs: NOW });
    const send = (kw: number) =>
      limitTransition(acceptedLimit(30), { type: 'send', commandId: 'w', kw, watts: true });
    for (const kw of [20, 30, 40]) {
      const awaiting = send(kw);
      expect([might(awaiting), inWatts(awaiting)]).toEqual([Math.max(30, kw), true]);
      const lost = limitTransition(awaiting, { type: 'timeout', commandId: 'w' });
      expect([might(lost), inWatts(lost)]).toEqual([Math.max(30, kw), true]);
      // Sent again after the lost reply: still the higher one.
      const again = limitTransition(lost, { type: 'send', commandId: 'w2', kw, watts: true });
      expect(might(again)).toBe(Math.max(30, kw));
      // A late reply to the first send proves nothing for the second.
      expect(limitTransition(again, { type: 'accepted', commandId: 'w' })).toBe(again);
      const accepted = limitTransition(again, { type: 'accepted', commandId: 'w2', atMs: NOW });
      expect([might(accepted), inWatts(accepted)]).toEqual([kw, true]);
      // Refused or rebooted: no bound, the station counts at its rating.
      expect(
        might(limitTransition(awaiting, { type: 'rejected', commandId: 'w', atMs: NOW })),
      ).toBeNull();
      expect(might(limitTransition(awaiting, { type: 'boot' }))).toBeNull();
    }
  });

  it('counts the higher one on the way back to A', () => {
    const back = limitTransition(acceptedLimit(30, true), {
      type: 'send',
      commandId: 'a',
      kw: 20,
    });
    expect(mightEnforceKw(entry(back), { nowMs: NOW })).toBe(30);
    expect(mightEnforceInWatts(entry(back), { nowMs: NOW })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The allocation of every station is unchanged
// ---------------------------------------------------------------------------

/** A seeded generator (mulberry32): the same sites on every run. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Site {
  tree: HierarchyNode[];
  previous: AppliedAllocation[] | null;
  dc: Set<string>;
  phases: number;
}

function randomSite(seed: number): Site {
  const rnd = random(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)] as T;
  const phases = pick([1, 3]);
  const voltageV = phases === 1 ? pick([230, 240]) : pick([230, 277, 120]);
  const dc = new Set<string>();
  const previous: AppliedAllocation[] = [];
  const circuits = Array.from({ length: 1 + Math.floor(rnd() * 3) }, (_, c): HierarchyNode => {
    const capacity = 5 + rnd() * 120;
    // On a three-phase panel also circuits of two phases and of one.
    const phaseConnections = phases === 3 ? pick([null, null, 'L1L2', 'L2L3', 'L3']) : null;
    const conductors = phaseConnections == null ? phases : phaseConnections.length / 2;
    const stations = Array.from({ length: 1 + Math.floor(rnd() * 3) }, (_, n) => {
      const id = `s${String(c)}${String(n)}`;
      const kinds = pick<Kind[]>([
        ['dc'],
        ['dc', 'dc'],
        ['ac'],
        ['ac', 'ac'],
        ['mixed'],
        ['dc', 'ac'],
        [null],
      ]);
      const onlyDc = kinds.every((k) => k === 'dc');
      if (onlyDc) dc.add(id);
      const reported = pick<ChargingRateUnit[]>([['A', 'W'], ['A', 'W'], ['W'], ['A'], []]);
      const proven = pick<ChargingRateUnit[]>([[], ['A'], ['W'], ['A', 'W']]);
      const st = station(kinds, reported, proven);
      // A unit box over every EVSE, also one with an AC budget over DC connectors.
      const boxed = !kinds.includes('mixed') && rnd() < 0.5;
      const limitMethod = pick([
        null,
        'station_max',
        'evse_defaults_l1',
        'evse_defaults_l0',
      ] as const);
      const onDefaults = limitMethod?.startsWith('evse_defaults') === true;
      const evses = (st.stationEvses ?? []).map((e) => ({
        ...e,
        ratingA: pick([32, 65, 125, 250]),
        ratingKw: pick([5, 22, 60, 150]),
        unitId: boxed ? `${id}-box` : null,
      }));
      const sessions = kinds.flatMap((kind, i): EvseSessionInfo[] =>
        rnd() < 0.7
          ? [
              {
                sessionId: `${id}-${String(i)}`,
                transactionId: `tx-${id}-${String(i)}`,
                evseDbId: `evs-${id}-${String(i)}`,
                evseNumber: i + 1,
                unitId: boxed ? `${id}-box` : null,
                kind: kind === 'dc' ? 'dc' : 'ac',
                ratingKw: 50,
                ratingA: 125,
                tariffId: null,
                tariffMaxCurrentA: null,
                tariffLoadPriority: pick([1, 5, 10]),
                phases: phases === 3 ? pick([null, 'L1', 'L1L2L3']) : null,
                startedAt: new Date(NOW - 3_600_000 - Math.floor(rnd() * 1e6)),
              },
            ]
          : [],
      );
      const kw = Math.round(rnd() * 500) / 10;
      const held = pick<LimitRecord | null>([
        null,
        acceptedLimit(kw),
        acceptedLimit(kw, true),
        { state: 'awaiting', commandId: 'x', sentKw: kw, mightKw: kw / 2 },
        { state: 'lost', commandId: 'x', sentKw: kw, mightKw: kw },
        { state: 'refused', mightKw: null, refusals: 1, retryAfterMs: NOW - 1 },
        { state: 'unknown', mightKw: null },
      ]);
      if (held != null) {
        previous.push({
          stationId: id.toUpperCase(),
          stationDbId: id,
          allocatedKw: kw,
          limit: held,
          ...(rnd() < 0.5 ? { acceptedUnits: [pick(['A', 'W'] as const)] } : {}),
          ...(onDefaults
            ? {
                method: 'evse_defaults' as const,
                evseDefaults: evses.map((e) => ({
                  evseNumber: e.evseNumber,
                  unitId: e.unitId,
                  kind: e.kind,
                  limitA: null,
                  limitKw: kw,
                  rateUnit: 'W' as const,
                  stackLevel: 1 as const,
                  ratingKw: 50,
                  reason: 'station_share' as const,
                  limit: held,
                })),
              }
            : {}),
        });
      }
      return {
        ...st,
        id,
        stationId: id.toUpperCase(),
        circuitId: `c${String(c)}`,
        currentDrawKw: sessions.length > 0 ? rnd() * 20 : 0,
        phasePowerKw: null,
        maxPowerKw: pick([22, 50, 150]),
        loadPriority: 1 + Math.floor(rnd() * 10),
        isOnline: rnd() < 0.9,
        hasActiveSession: sessions.length > 0,
        departureTime: null,
        minPowerKw: onlyDc ? pick([0, 0, 5]) : 0,
        balancingMode: pick(['station', 'evse'] as const),
        circuitVoltageV: voltageV,
        circuitPhases: conductors,
        limitMethod,
        stationEvses: evses,
        ...(boxed
          ? {
              usesUnits: true,
              unitEvses: evses.map((e) => ({
                evseNumber: e.evseNumber,
                unitId: `${id}-box`,
                kind: e.kind,
                ratingA: e.ratingA,
                ratingKw: e.ratingKw,
              })),
              unitBudgets: [
                rnd() < 0.5 && onlyDc
                  ? {
                      unitId: `${id}-box`,
                      kind: 'dc' as const,
                      maxCurrentA: null,
                      phases: null,
                      maxPowerKw: 10 + rnd() * 90,
                    }
                  : {
                      unitId: `${id}-box`,
                      kind: 'ac' as const,
                      maxCurrentA: 16 + rnd() * 110,
                      phases: conductors < 3 ? 1 : pick([1, 3]),
                      maxPowerKw: null,
                    },
              ],
            }
          : {}),
        circuitCapacityKw: capacity,
        hasAcEvse: !onlyDc,
        sessions,
      };
    });
    return node({
      type: 'circuit',
      id: `c${String(c)}`,
      maxContinuousKw: capacity,
      phases,
      voltageV,
      phaseConnections,
      stations,
    });
  });
  const noLoad = { L1: 0, L2: 0, L3: 0 };
  const perPhase = (kw: number): Partial<HierarchyNode> =>
    phases === 3 ? { perPhaseCapacityKw: kw / 3, phaseLoad: noLoad } : {};
  // Some circuits stand behind a step-down transformer and its own panel.
  const stepped = rnd() < 0.4 ? circuits.splice(0, 1) : [];
  const subKw = 10 + rnd() * 80;
  const panelKw = 20 + rnd() * 200;
  const panel = node({
    type: 'panel',
    id: 'p',
    maxContinuousKw: panelKw,
    phases,
    voltageV,
    unmanagedLoadKw: rnd() * 10,
    ...perPhase(panelKw),
    children: [
      ...circuits,
      ...(stepped.length === 0
        ? []
        : [
            node({
              type: 'transformer',
              transformerKind: 'step_down',
              id: 't',
              maxContinuousKw: subKw * 1.2,
              phases,
              voltageV,
              ...perPhase(subKw * 1.2),
              children: [
                node({
                  type: 'panel',
                  id: 'q',
                  maxContinuousKw: subKw,
                  phases,
                  voltageV,
                  ...perPhase(subKw),
                  children: stepped,
                }),
              ],
            }),
          ]),
    ],
  });
  return { tree: [panel], previous: rnd() < 0.15 ? null : previous, dc, phases };
}

function node(
  overrides: Partial<HierarchyNode> & Pick<HierarchyNode, 'type' | 'id'>,
): HierarchyNode {
  return {
    name: overrides.id,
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

/**
 * The most current one phase of each box of a station may carry, A, by the limits it
 * is sent: its EVSE defaults, else its station limit in the unit it goes out in. A W
 * limit goes through one phase for an AC EVSE and evenly through the box's phases for DC.
 */
function boxAmps(
  st: StationPowerInfo,
  allocatedKw: number,
  unit: ChargingRateUnit,
  defaults: readonly EvseDefaultValue[] | undefined,
): { id: string; amps: number; fuseA: number }[] {
  const volts = st.circuitVoltageV ?? 0;
  const conductors = st.circuitPhases ?? 1;
  return (st.unitBudgets ?? [])
    .filter((b) => b.kind === 'ac')
    .map((b) => {
      const evenly = volts * unitPhaseFactor(b.phases, conductors);
      const dcAmps = (kw: number): number => (kw * 1000) / evenly;
      const inBox = (st.unitEvses ?? []).filter((e) => e.unitId === b.unitId);
      const rated = inBox.reduce(
        (sum, e) => sum + (e.kind === 'dc' ? dcAmps(e.ratingKw ?? Infinity) : e.ratingA),
        0,
      );
      let amps: number;
      if (defaults != null) {
        amps = defaults
          .filter((d) => d.unitId === b.unitId)
          .reduce(
            (sum, d) =>
              sum +
              (d.kind === 'dc'
                ? dcAmps(d.limitKw)
                : d.rateUnit === 'W'
                  ? (d.limitKw * 1000) / volts
                  : (d.limitA ?? Infinity)),
            0,
          );
      } else if (unit === 'A') {
        amps = (allocatedKw * 1000) / (volts * unitPhaseFactor(3, conductors));
      } else {
        amps = hasOnlyDcEvses(st) ? dcAmps(allocatedKw) : (allocatedKw * 1000) / volts;
      }
      return {
        id: `${st.stationId} ${b.unitId}`,
        amps: Math.min(amps, rated),
        fuseA: b.maxCurrentA ?? 0,
      };
    });
}

/** The unit of a DC-only station before this rule: A once it accepted or reports A, else W. */
const unitBefore = (st: StationPowerInfo): ChargingRateUnit =>
  st.provenRateUnits?.includes('A') === true || st.supportedRateUnits?.includes('A') === true
    ? 'A'
    : 'W';

/** The site with every DC-only station in the unit it had before. */
function beforeTheChange(site: Site): Site {
  const copy = structuredClone(site);
  const walk = (nodes: HierarchyNode[]): void => {
    for (const n of nodes) {
      for (const st of n.stations) {
        if (!copy.dc.has(st.id)) continue;
        if (unitBefore(st) === 'W') continue;
        // Reports A alone: held on A, its next limit too.
        st.supportedRateUnits = ['A'];
        st.rateUnit = 'A';
      }
      walk(n.children);
    }
  };
  walk(copy.tree);
  return copy;
}

describe('the allocation with DC-only stations on W', () => {
  const zone = (site: Site, strategy: 'equal_share' | 'priority_based') =>
    allocateZone({
      strategy,
      hierarchy: site.tree,
      previous: site.previous,
      storedLimits: new Map(),
      nowMs: NOW,
    });

  it('holds a box with an AC budget over DC EVSEs to its fuse, on the phases the box has', () => {
    const st = (unit: ChargingRateUnit, over: Partial<StationPowerInfo> = {}) => ({
      ...station(['dc'], ['A', 'W']),
      rateUnit: unit,
      circuitVoltageV: 230,
      circuitPhases: 3,
      hasAcEvse: false,
      ...over,
    });
    const box = (phases: number) => ({
      unitId: 'u',
      kind: 'ac' as const,
      maxCurrentA: 100,
      phases,
      maxPowerKw: null,
    });
    // 100 A at 80 percent on three phases of 230 V, in either unit.
    expect(unitBoxKw(box(3), st('A'), undefined)).toBeCloseTo(55.2, 6);
    expect(unitBoxKw(box(3), st('W'), undefined)).toBeCloseTo(55.2, 6);
    // A W limit on a single-phase box all goes through its one phase.
    expect(unitBoxKw(box(1), st('W'), undefined)).toBeCloseTo(18.4, 6);
    // A station that never took A stays at the worst case it had: never more than before.
    expect(unitBoxKw(box(3), st('W', { supportedRateUnits: ['W'] }), undefined)).toBeCloseTo(
      18.4,
      6,
    );
    // With an AC EVSE one car may draw all of a W limit on one phase.
    expect(unitBoxKw(box(3), st('W', { stationEvses: [evse(1, 'ac')] }), undefined)).toBeCloseTo(
      18.4,
      6,
    );
    // An EVSE without a connector may be AC.
    expect(unitBoxKw(box(3), st('W', { hasUntypedEvse: true }), undefined)).toBeCloseTo(18.4, 6);
  });

  /** One DC station on a three-phase 230 V circuit with one box over its EVSEs. */
  const boxed = (
    budget: { maxCurrentA: number; phases: number },
    evses: { ratingA: number; ratingKw: number | null }[],
    over: Partial<StationPowerInfo> = {},
  ): StationPowerInfo => {
    const list = evses.map((e, i) => ({ ...evse(i + 1, 'dc'), unitId: 'u', ...e }));
    return {
      ...station(['dc'], ['A', 'W'], ['A']),
      minPowerKw: 0,
      maxPowerKw: 0,
      currentDrawKw: 0,
      hasActiveSession: true,
      circuitVoltageV: 230,
      circuitPhases: 3,
      hasAcEvse: false,
      stationEvses: list,
      unitEvses: list,
      unitBudgets: [{ unitId: 'u', kind: 'ac', maxPowerKw: null, ...budget }],
      sessions: list.map((e) => ({ ...dcSession, evseNumber: e.evseNumber, unitId: 'u' })),
      ...over,
    };
  };
  const dcSession = {
    sessionId: 's',
    transactionId: 't',
    evseDbId: 'e',
    kind: 'dc',
    ratingKw: 50,
    ratingA: 125,
    tariffId: null,
    tariffMaxCurrentA: null,
    tariffLoadPriority: 5,
    phases: null,
    startedAt: new Date(NOW),
  } as unknown as EvseSessionInfo;

  it('holds the EVSE defaults of DC EVSEs to the phases of their box', () => {
    const defaults = (phases: number, count: number, over: Partial<StationPowerInfo> = {}) =>
      evseDefaultLimits(
        boxed(
          { maxCurrentA: 70, phases },
          Array.from({ length: count }, () => ({ ratingA: 125, ratingKw: 50 })),
          { limitMethod: 'evse_defaults_l1', ...over },
        ),
        200,
        undefined,
      ).reduce((sum, d) => sum + d.limitKw, 0);
    // 70 A at 80 percent on one phase of 230 V, shared by one or two EVSEs.
    expect(defaults(1, 1)).toBeCloseTo(12.88, 2);
    expect(defaults(1, 2)).toBeCloseTo(12.88, 2);
    expect(defaults(3, 1)).toBeCloseTo(38.64, 2);
    // An EVSE whose default is not in force keeps its rating in the box.
    const held = evseDefaultLimits(
      boxed(
        { maxCurrentA: 70, phases: 1 },
        [
          { ratingA: 40, ratingKw: 5 },
          { ratingA: 125, ratingKw: 50 },
        ],
        { limitMethod: 'evse_defaults_l1', unboundEvseNumbers: [1] },
      ),
      200,
      undefined,
    );
    expect(held.find((d) => d.evseNumber === 2)?.limitKw).toBeCloseTo(12.88 - 5, 2);
  });

  it('compares the fuse of a box with what a DC EVSE draws, not with its output current', () => {
    // The reviewer's case: 60 kW with 65 A output, 100 A box, 208 V on one phase.
    const st = boxed({ maxCurrentA: 100, phases: 1 }, [{ ratingA: 65, ratingKw: 60 }], {
      circuitVoltageV: 208,
      rateUnit: 'W',
    });
    expect(unitBoxPlan(st, undefined, 0).capKw).toBeCloseTo((80 * 208) / 1000, 6);
    // Its kW fit and its output current does not: held as before.
    const low = boxed({ maxCurrentA: 100, phases: 3 }, [{ ratingA: 125, ratingKw: 22 }]);
    expect(unitBoxPlan(low, undefined, 0).capKw).not.toBeNull();
    // Both fit: no cap.
    const fits = boxed({ maxCurrentA: 100, phases: 3 }, [{ ratingA: 65, ratingKw: 22 }]);
    expect(unitBoxPlan(fits, undefined, 0).capKw).toBeNull();
    const unrated = boxed({ maxCurrentA: 100, phases: 3 }, [{ ratingA: 65, ratingKw: null }]);
    expect(unitBoxPlan(unrated, undefined, 0).capKw).not.toBeNull();
  });

  it('gives every station the same power as with those stations on A, on 1000 random sites', async () => {
    let onWatts = 0;
    let charging = 0;
    let defaults = 0;
    let boxes = 0;
    for (let seed = 1; seed <= 1000; seed += 1) {
      const site = randomSite(seed);
      const strategy = seed % 2 === 0 ? 'equal_share' : 'priority_based';
      const before = beforeTheChange(site);
      const [now, then] = [await zone(site, strategy), await zone(before, strategy)];
      const label = `seed ${String(seed)}`;
      expect(now.allocations, label).toEqual(then.allocations);
      expect([...now.reservedKw], label).toEqual([...then.reservedKw]);
      expect(now.retries, label).toEqual(then.retries);
      expect([...now.evseDefaults], label).toEqual([...then.evseDefaults]);
      if (now.evseDefaults.size > 0) defaults += 1;
      expect([...now.evseLimits], label).toEqual([...then.evseLimits]);
      expect(now.pauses, label).toEqual(then.pauses);
      expect(now.unboundBreaches, label).toEqual(then.unboundBreaches);
      // Every box within its fuse, continuously and rated.
      const units = stationRates(now.hierarchy);
      const byId = new Map(zoneStations(now.hierarchy).map((x) => [x.id, x]));
      const drawsNothing = new Set(now.reservedKw.keys());
      for (const a of [...now.allocations, ...now.retries]) {
        const st = byId.get(a.stationDbId);
        if (st == null) continue;
        // On EVSE defaults a reserved station's boxes hold what is not in force at its rating.
        const values = now.evseDefaults.get(st.id);
        if (drawsNothing.has(st.id) && values != null) continue;
        const unit = units.get(st.id)?.rateUnit ?? 'A';
        for (const box of boxAmps(st, a.allocatedKw, unit, values)) {
          boxes += 1;
          expect(box.amps, `${label} ${box.id}`).toBeLessThanOrEqual(box.fuseA * 0.8 + 0.1);
        }
      }
      const [ratesNow, ratesThen] = [stationRates(now.hierarchy), stationRates(then.hierarchy)];
      for (const a of now.allocations) {
        const [rate, was] = [ratesNow.get(a.stationDbId), ratesThen.get(a.stationDbId)];
        if (!site.dc.has(a.stationDbId)) {
          expect(rate, label).toEqual(was);
          continue;
        }
        if (rate?.rateUnit !== 'W' || was?.rateUnit !== 'A') continue;
        onWatts += 1;
        if (a.allocatedKw > 0) charging += 1;
        // The sent value is the allocation itself.
        expect(limitInUnit(a.allocatedKw * 1000, rate), label).toBe(a.allocatedKw * 1000);
      }
    }
    // The sites do hold what the test is about.
    expect(onWatts).toBeGreaterThan(200);
    expect(charging).toBeGreaterThan(30);
    expect(defaults).toBeGreaterThan(300);
    expect(boxes).toBeGreaterThan(500);
  }, 20_000);
});
