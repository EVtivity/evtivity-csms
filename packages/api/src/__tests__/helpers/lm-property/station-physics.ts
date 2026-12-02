// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The independent station model of the load management property test: what a
// charging station holds (its charging profiles, composed by the OCPP stacking
// rules) and the most its cars can draw under them, per panel phase. Nothing
// here reads a CSMS record or a service function: the checks compare the CSMS
// against this model.

export type Phase = 'L1' | 'L2' | 'L3';
export const PHASES: readonly Phase[] = ['L1', 'L2', 'L3'];
export type PhaseKw = Record<Phase, number>;

export const PHASE_VOLTAGE_V = 230;

export interface ModelProfile {
  id: number;
  purpose: string;
  stackLevel: number;
  /** 0: the whole station. */
  evseId: number;
  transactionId?: string;
  unit: 'A' | 'W';
  limit: number;
  validToMs?: number;
}

export interface ModelEvse {
  number: number;
  kind: 'ac' | 'dc';
  /** AC: the most current per phase; DC: the power. */
  ratingA: number;
  ratingKw: number;
  /** The rating the CSMS has for the EVSE's connector; null: unrated. */
  reportedKw: number | null;
  unitId: string | null;
  /** The panel phase each EVSE phase is wired to (index 0 is EVSE phase 1). */
  wiring: readonly Phase[];
}

export interface ModelCar {
  sessionId: string;
  transactionId: string;
  startedAtMs: number;
  phases: 1 | 3;
  maxA: number;
  /** The EVSE phase (1 to 3) a single-phase car charges on. */
  evsePhase: 1 | 2 | 3;
  /** A phase the car was sent and moves to at `atMs`; null: it stays. */
  switchTo: { phase: 1 | 2 | 3; atMs: number } | null;
  /** The car does not follow a phase choice. */
  refusesSwitch: boolean;
  /** The tariff current limit of its session, A (the CSMS holds the default to it); null: none. */
  tariffA?: number | null;
  /** The tariff load priority of its session, 1 to 10; null: 5. */
  tariffPriority?: number | null;
  /** It was charging when its station, which ignores a 0 A pause, got a new limit: it keeps 6 A. */
  keepsFloor?: boolean;
  /**
   * The cycle (`Harness.cyclesStarted`) that first read the car after it began
   * to keep its 6 A: the CSMS counts the reading from then on (R2). Absent: no
   * cycle read it yet.
   */
  floorReadCycle?: number;
  /**
   * Its station replaced its TxDefaultProfile while it charged and keeps the one
   * before for the transaction until `untilMs` (null: the EVSE rating), I13.
   */
  keptDefault?: {
    profile: ModelProfile | null;
    sinceMs: number;
    untilMs: number;
    /** When the station accepted the default the car did not take. */
    acceptedMs: number;
  };
  /** What the latest cycle read of the car: its current per phase, A, and when. */
  read?: { atMs: number; a: number };
  /** The car follows a lowered default this long, then climbs back to the default before (I13). */
  climbsAtMs?: number;
}

export interface ModelUnit {
  id: string;
  /** The box fuse, A per phase. */
  budgetA: number;
  phases: 1 | 3;
  /** Continuous Load (%) set on the box; absent: the NEC default of 80 (R11). */
  continuousLoadPercent?: number;
}

export interface ModelStation {
  id: string;
  ocppId: string;
  protocol: 'ocpp1.6' | 'ocpp2.0.1' | 'ocpp2.1';
  reportedUnits: Array<'A' | 'W'>;
  maxStackLevel: number | null;
  circuit: 'three' | 'single';
  /** A single-phase charger on the three-phase circuit (2.x reports it). */
  singlePhaseCharger: boolean;
  /** The CSMS knows the wiring (circuit rotation or reported PhaseRotation). */
  wiringKnown: boolean;
  phaseSwitching: boolean;
  balancing: 'station' | 'evse';
  loadPriority: number;
  evses: ModelEvse[];
  units: ModelUnit[];
  profiles: ModelProfile[];
  cars: Map<number, ModelCar>;
  online: boolean;
  /** Raised on every disconnect: a CALL sent on an earlier connection never runs. */
  connection: number;
  /** The station's `load_min_power_kw` (0: none). */
  minPowerKw: number;
  /** Refuses every ChargingStationMaxProfile, as a master with extenders does (discussion 64). */
  refusesStationMax?: boolean;
  /** Refuses every credit profile (a station max profile at stack level 2), accepts the rest (review L2). */
  refusesCredit?: boolean;
  /** An OCPP 2.x station that reports MaxExternalConstraintsId: the CSMS knows its profile ids. */
  reportsProfileId?: boolean;
  /** The operator's limit method; a connector method holds the station by its TxDefaultProfiles. */
  limitMethod?: 'station_max' | 'evse_defaults_l0' | 'evse_defaults_l1' | null;
  /** Accepts a 0 A limit but each AC car keeps drawing 6 A on its phases. */
  pauseIgnored?: boolean;
  /**
   * A station with an unrated EVSE, installed to code (NEC 625.41, 210.19,
   * 210.20): its cars together draw at most its circuit's continuous capacity,
   * A per phase (80 percent of the breaker). Absent: no such bound.
   */
  installedMaxA?: number;
  /**
   * Firmware before OCPP 1.6 errata 3.8: accepts a new TxDefaultProfile but a
   * running transaction keeps the one it had for this long, ms (I13).
   */
  keepsTxDefaultMs?: number | null;
  /**
   * Firmware that follows a lowered default first, then lets a running
   * transaction climb back to the one before after this long, ms (I13).
   */
  climbsAfterMs?: number | null;
  /**
   * Firmware that drops the limit it holds when a cut never answered fails to
   * install (review L1): the station runs above its old limit, up to its rating.
   */
  dropsOnLostCut?: boolean;
  /** How many held limits the station dropped on an unanswered cut (review L1). */
  lostCutDrops?: number;
  /** How many times a car of the station kept its earlier default (I13). */
  keptDefaults?: number;
}

/** The OCPP composite: the highest stack level of a purpose that is valid now. */
export function top(profiles: readonly ModelProfile[], nowMs: number): ModelProfile | null {
  let best: ModelProfile | null = null;
  for (const p of profiles) {
    if (p.validToMs != null && p.validToMs <= nowMs) continue;
    if (best == null || p.stackLevel > best.stackLevel) best = p;
  }
  return best;
}

/** The station limit in force (ChargingStationMaxProfile, highest stack level). */
export function stationLimit(station: ModelStation, nowMs: number): ModelProfile | null {
  return top(
    station.profiles.filter((p) => p.purpose === 'ChargingStationMaxProfile' && p.evseId === 0),
    nowMs,
  );
}

/** Local generation the station may draw on top of every limit (K27). */
function localGenerationKw(station: ModelStation, nowMs: number): number {
  const p = top(
    station.profiles.filter((x) => x.purpose === 'LocalGeneration'),
    nowMs,
  );
  if (p == null) return 0;
  return p.unit === 'W' ? p.limit / 1000 : (p.limit * PHASE_VOLTAGE_V * 3) / 1000;
}

/** The panel phases an EVSE's car draws on. */
export function carPanelPhases(station: ModelStation, evse: ModelEvse, car: ModelCar): Phase[] {
  if (station.circuit === 'single') return ['L2'];
  if (evse.kind === 'dc') return [...PHASES];
  if (station.singlePhaseCharger) return [evse.wiring[0] ?? 'L1'];
  if (car.phases === 3) return [...evse.wiring];
  return [evse.wiring[car.evsePhase - 1] ?? 'L1'];
}

/** The transaction level limit of an EVSE (PriorityCharging, TxProfile, TxDefaultProfile). */
function txLimit(
  station: ModelStation,
  evse: ModelEvse,
  car: ModelCar,
  nowMs: number,
): ModelProfile | null {
  const forEvse = (p: ModelProfile): boolean => p.evseId === 0 || p.evseId === evse.number;
  const priority = top(
    station.profiles.filter(
      (p) =>
        p.purpose === 'PriorityCharging' && p.transactionId === car.transactionId && forEvse(p),
    ),
    nowMs,
  );
  if (priority != null) return priority;
  const tx = top(
    station.profiles.filter(
      (p) => p.purpose === 'TxProfile' && p.transactionId === car.transactionId,
    ),
    nowMs,
  );
  if (tx != null) return tx;
  const own = top(
    station.profiles.filter((p) => p.purpose === 'TxDefaultProfile' && p.evseId === evse.number),
    nowMs,
  );
  return (
    own ??
    top(
      station.profiles.filter((p) => p.purpose === 'TxDefaultProfile' && p.evseId === 0),
      nowMs,
    )
  );
}

/** The most current per phase an EVSE's car can draw under its EVSE limits, A. */
export function evseCapA(
  station: ModelStation,
  evse: ModelEvse,
  car: ModelCar,
  nowMs: number,
): number {
  const phases = carPanelPhases(station, evse, car);
  const ratingA =
    evse.kind === 'dc'
      ? (evse.ratingKw * 1000) / (PHASE_VOLTAGE_V * 3)
      : Math.min(evse.ratingA, car.maxA);
  const capOf = (tx: ModelProfile | null): number => {
    if (tx == null) return ratingA;
    const txA = tx.unit === 'A' ? tx.limit : tx.limit / (PHASE_VOLTAGE_V * phases.length);
    return Math.max(0, Math.min(ratingA, txA));
  };
  const tx = txLimit(station, evse, car, nowMs);
  const cap = capOf(tx);
  // A transaction that keeps its earlier default draws up to the higher of both (I13).
  const kept = car.keptDefault;
  // How long a car keeps a default runs on real time, not on the (lagging) station clock.
  if (kept != null && keptNow(kept) && (tx == null || tx.purpose === 'TxDefaultProfile')) {
    return Math.max(cap, capOf(kept.profile));
  }
  return cap;
}

/** True while a car still keeps its earlier default (real time). */
function keptNow(kept: { sinceMs: number; untilMs: number }): boolean {
  const nowMs = Date.now();
  return kept.sinceMs <= nowMs && nowMs < kept.untilMs;
}

/** True when `next` holds less than `before` (the same unit; a unit change counts as lower). */
function lowers(next: ModelProfile, before: ModelProfile): boolean {
  return next.unit !== before.unit || next.limit < before.limit;
}

/** The TxDefaultProfile a transaction on `evse` runs under now (its own EVSE's, else the station's). */
function defaultOf(station: ModelStation, evseNumber: number, nowMs: number): ModelProfile | null {
  const own = top(
    station.profiles.filter((p) => p.purpose === 'TxDefaultProfile' && p.evseId === evseNumber),
    nowMs,
  );
  return (
    own ??
    top(
      station.profiles.filter((p) => p.purpose === 'TxDefaultProfile' && p.evseId === 0),
      nowMs,
    )
  );
}

interface Draw {
  phases: Phase[];
  capA: number;
  unitId: string | null;
  ac: boolean;
  /** The car keeps drawing 6 A whatever its limit (`ModelCar.keepsFloor`). */
  keepsFloor: boolean;
}

function draws(station: ModelStation, nowMs: number): Draw[] {
  const result: Draw[] = [];
  if (!station.online && station.cars.size === 0) return result;
  for (const evse of station.evses) {
    const car = station.cars.get(evse.number);
    if (car == null) continue;
    result.push({
      phases: carPanelPhases(station, evse, car),
      capA: evseCapA(station, evse, car, nowMs),
      unitId: evse.unitId,
      ac: evse.kind !== 'dc',
      keepsFloor: car.keepsFloor === true,
    });
  }
  return result;
}

/**
 * The most the station's cars can draw on panel phase `phase` together, kW,
 * however the station shares its limit among them.
 */
export function maxPhaseKw(station: ModelStation, phase: Phase, nowMs: number): number {
  const floorKw = ignoredPauseFloors(station, nowMs).filter((d) => d.phases.includes(phase)).length;
  return Math.max(limitedPhaseKw(station, phase, nowMs), (floorKw * 6 * PHASE_VOLTAGE_V) / 1000);
}

/** The AC cars of a station that ignores a 0 A pause that keep drawing 6 A. */
function ignoredPauseFloors(station: ModelStation, nowMs: number): Draw[] {
  if (station.pauseIgnored !== true) return [];
  return draws(station, nowMs).filter((d) => d.ac && d.keepsFloor);
}

function limitedPhaseKw(station: ModelStation, phase: Phase, nowMs: number): number {
  const list = draws(station, nowMs).filter((d) => d.phases.includes(phase));
  const limit = stationLimit(station, nowMs);
  const extra = localGenerationKw(station, nowMs);
  const open = Math.min(
    list.reduce((sum, d) => sum + d.capA, 0),
    station.installedMaxA ?? Number.POSITIVE_INFINITY,
  );
  if (limit == null) return (open * PHASE_VOLTAGE_V) / 1000 + extra;
  if (limit.unit === 'A') return (Math.min(open, limit.limit) * PHASE_VOLTAGE_V) / 1000 + extra;
  // A W limit bounds the total: a car on fewer phases puts more of it on this one.
  let budgetA = limit.limit / PHASE_VOLTAGE_V;
  let taken = 0;
  for (const d of [...list].sort((a, b) => a.phases.length - b.phases.length)) {
    const x = Math.max(0, Math.min(d.capA, budgetA / d.phases.length));
    budgetA -= x * d.phases.length;
    taken += x;
  }
  return (Math.min(taken, open) * PHASE_VOLTAGE_V) / 1000 + extra;
}

/** The most the station's cars can draw in all, kW. */
export function maxTotalKw(station: ModelStation, nowMs: number): number {
  const floorA = ignoredPauseFloors(station, nowMs).reduce(
    (sum, d) => sum + 6 * d.phases.length,
    0,
  );
  return Math.max(limitedTotalKw(station, nowMs), (floorA * PHASE_VOLTAGE_V) / 1000);
}

function limitedTotalKw(station: ModelStation, nowMs: number): number {
  const list = draws(station, nowMs);
  const limit = stationLimit(station, nowMs);
  const extra = localGenerationKw(station, nowMs);
  const installed = station.installedMaxA ?? Number.POSITIVE_INFINITY;
  // The installed bound caps each phase; the open draw is the sum of the phases.
  const open = PHASES.reduce(
    (sum, phase) =>
      sum +
      Math.min(
        list.filter((d) => d.phases.includes(phase)).reduce((s, d) => s + d.capA, 0),
        installed,
      ),
    0,
  );
  if (limit == null) return (open * PHASE_VOLTAGE_V) / 1000 + extra;
  if (limit.unit === 'W')
    return Math.min((open * PHASE_VOLTAGE_V) / 1000, limit.limit / 1000) + extra;
  let totalA = 0;
  for (const phase of PHASES) {
    const onPhase = list.filter((d) => d.phases.includes(phase)).reduce((s, d) => s + d.capA, 0);
    totalA += Math.min(onPhase, installed, limit.limit);
  }
  return (totalA * PHASE_VOLTAGE_V) / 1000 + extra;
}

/** The most current a unit box carries on `phase`, A. */
export function maxUnitPhaseA(
  station: ModelStation,
  unitId: string,
  phase: Phase,
  nowMs: number,
): number {
  const floors = ignoredPauseFloors(station, nowMs).filter(
    (d) => d.unitId === unitId && d.phases.includes(phase),
  ).length;
  return Math.max(limitedUnitPhaseA(station, unitId, phase, nowMs), floors * 6);
}

function limitedUnitPhaseA(
  station: ModelStation,
  unitId: string,
  phase: Phase,
  nowMs: number,
): number {
  const onUnit = draws(station, nowMs).filter(
    (d) => d.unitId === unitId && d.phases.includes(phase),
  );
  // A station installed to code draws at most 80 percent of its branch breaker (R11).
  const sum = Math.min(
    onUnit.reduce((s, d) => s + d.capA, 0),
    station.installedMaxA ?? Number.POSITIVE_INFINITY,
  );
  const limit = stationLimit(station, nowMs);
  if (limit == null) return sum;
  if (limit.unit === 'A') return Math.min(sum, limit.limit);
  let budgetA = limit.limit / PHASE_VOLTAGE_V;
  let taken = 0;
  for (const d of [...onUnit].sort((a, b) => a.phases.length - b.phases.length)) {
    const x = Math.max(0, Math.min(d.capA, budgetA / d.phases.length));
    budgetA -= x * d.phases.length;
    taken += x;
  }
  return taken;
}

/** What the station enforces as its limit, kW in the CSMS terms (null: none). */
export function enforcedStationKw(station: ModelStation, nowMs: number): number | null {
  const limit = stationLimit(station, nowMs);
  if (limit == null) return null;
  const phases = station.circuit === 'single' || station.singlePhaseCharger ? 1 : 3;
  const kw =
    limit.unit === 'W' ? limit.limit / 1000 : (limit.limit * PHASE_VOLTAGE_V * phases) / 1000;
  return kw + localGenerationKw(station, nowMs);
}

/**
 * What a station on the connector method enforces, kW in the CSMS terms: each
 * EVSE at its own TxDefaultProfile (A on every circuit phase), else its rating;
 * the station max profile on top when it holds one. `asRead`: a car that keeps
 * an earlier default counts at it in full only while no cycle read the car since
 * the acceptance, and then at most at what that read showed (the counting rule
 * lags by one meter interval: a climb counts from the next reading).
 */
export function evseDefaultsKw(station: ModelStation, nowMs: number, asRead = false): number {
  const phases = station.circuit === 'single' || station.singlePhaseCharger ? 1 : 3;
  let sum = 0;
  for (const evse of station.evses) {
    // A TxProfile of the EVSE's transaction replaces its TxDefaultProfile (1.6 3.13.2, 2.x K08).
    const car = station.cars.get(evse.number);
    const tx =
      car == null
        ? null
        : top(
            station.profiles.filter(
              (p) => p.purpose === 'TxProfile' && p.transactionId === car.transactionId,
            ),
            nowMs,
          );
    const own =
      tx ??
      top(
        station.profiles.filter(
          (p) => p.purpose === 'TxDefaultProfile' && p.evseId === evse.number,
        ),
        nowMs,
      );
    const ratingKw =
      evse.kind === 'dc' ? evse.ratingKw : (evse.ratingA * PHASE_VOLTAGE_V * phases) / 1000;
    const kwOf = (p: ModelProfile | null): number =>
      p == null
        ? ratingKw
        : p.unit === 'W'
          ? p.limit / 1000
          : (p.limit * PHASE_VOLTAGE_V * phases) / 1000;
    // A transaction that keeps its earlier default holds the higher of both (I13).
    const kept = car?.keptDefault;
    // What a car keeping its earlier default can draw is its own most (a reading of
    // it at the new limit is all the CSMS can see), never above that default.
    const ownKw =
      car == null
        ? 0
        : evse.kind === 'dc'
          ? evse.ratingKw
          : (Math.min(evse.ratingA, car.maxA) * PHASE_VOLTAGE_V * phases) / 1000;
    const read = car?.read;
    const readSince = asRead && kept != null && read != null && read.atMs >= kept.acceptedMs;
    // A reading counts in the terms of the EVSE's own default: a W default bounds the total.
    const readKw =
      read == null || car == null
        ? 0
        : own?.unit === 'W'
          ? (read.a * PHASE_VOLTAGE_V * carPanelPhases(station, evse, car).length) / 1000
          : (read.a * PHASE_VOLTAGE_V * phases) / 1000;
    const keptKw =
      tx == null && kept != null && keptNow(kept)
        ? Math.min(kwOf(kept.profile), ownKw, readSince ? readKw : Number.POSITIVE_INFINITY)
        : 0;
    sum += Math.min(ratingKw, Math.max(kwOf(own), keptKw));
  }
  const withGeneration = sum + localGenerationKw(station, nowMs);
  const limit = enforcedStationKw(station, nowMs);
  return limit == null ? withGeneration : Math.min(withGeneration, limit);
}

/** Records what a cycle reads of every car of an online station (offline readings age out). */
export function recordCycleReads(station: ModelStation, nowMs: number): void {
  if (!station.online) return;
  const draws = actualDraws(station, nowMs);
  for (const [evseNumber, car] of station.cars) {
    car.read = { atMs: nowMs, a: draws.get(evseNumber)?.a ?? 0 };
  }
}

/** Applies an accepted SetChargingProfile: the same id, or the same slot, is replaced. */
export function applyProfile(station: ModelStation, profile: ModelProfile): void {
  // Firmware before errata 3.8 keeps a running transaction at the default it had (I13).
  // A climbing one follows first and climbs back for the rest of the transaction.
  const climbMs = station.climbsAfterMs ?? 0;
  const keepMs = station.keepsTxDefaultMs ?? (station.climbsAfterMs != null ? 1_000_000_000 : null);
  if (keepMs != null && profile.purpose === 'TxDefaultProfile') {
    const nowMs = Date.now();
    for (const [evseNumber, car] of station.cars) {
      if (profile.evseId !== 0 && profile.evseId !== evseNumber) continue;
      if (car.keptDefault != null && nowMs < car.keptDefault.untilMs) continue;
      const before = defaultOf(station, evseNumber, nowMs);
      // Only a default the new one lowers is kept.
      if (before != null && !lowers(profile, before)) continue;
      car.keptDefault = {
        profile: before == null ? null : { ...before },
        sinceMs: nowMs + climbMs,
        untilMs: nowMs + climbMs + keepMs,
        acceptedMs: nowMs,
      };
      station.keptDefaults = (station.keptDefaults ?? 0) + 1;
    }
  }
  // The cars this send takes below their 6 A (R2): one that keeps drawing it is new
  // to the CSMS, which counts the accepted limit and sees the car at its next reading.
  const appliedAtMs = Date.now();
  const capsBefore = new Map(
    station.evses.flatMap((evse) => {
      const car = station.cars.get(evse.number);
      return car == null ? [] : [[evse.number, evseCapA(station, evse, car, appliedAtMs)] as const];
    }),
  );
  station.profiles = station.profiles.filter(
    (p) =>
      p.id !== profile.id &&
      !(
        p.purpose === profile.purpose &&
        p.stackLevel === profile.stackLevel &&
        p.evseId === profile.evseId &&
        p.transactionId === profile.transactionId
      ),
  );
  station.profiles.push(profile);
  // A station that ignores a 0 A pause keeps every car already charging at its 6 A.
  keepFloors(station);
  if (station.pauseIgnored !== true) return;
  for (const evse of station.evses) {
    const car = station.cars.get(evse.number);
    const before = capsBefore.get(evse.number);
    if (car?.keepsFloor !== true || before == null || before < 6) continue;
    if (evseCapA(station, evse, car, appliedAtMs) < 6) delete car.floorReadCycle;
  }
}

/** A station that ignores a 0 A pause: every car it has keeps drawing its 6 A from now on. */
export function keepFloors(station: ModelStation): void {
  if (station.pauseIgnored !== true) return;
  for (const car of station.cars.values()) {
    if (car.keepsFloor === true) continue;
    car.keepsFloor = true;
    delete car.floorReadCycle;
  }
}

/** Applies an accepted ClearChargingProfile; true when it removed a profile. */
export function applyClear(
  station: ModelStation,
  criteria: {
    id: number | null;
    purpose: string | null;
    stackLevel: number | null;
    evseId: number | null;
  },
): boolean {
  const before = station.profiles.length;
  station.profiles = station.profiles.filter((p) => {
    // A station keeps local generation on any clear (K10.FR.06).
    if (p.purpose === 'LocalGeneration') return true;
    if (criteria.id != null) return p.id !== criteria.id;
    const match =
      (criteria.purpose == null || criteria.purpose === p.purpose) &&
      (criteria.stackLevel == null || criteria.stackLevel === p.stackLevel) &&
      (criteria.evseId == null || criteria.evseId === p.evseId);
    return !match;
  });
  return station.profiles.length !== before;
}

/** A copy of a station whose profiles and cars a check may change. */
export function cloneStation(station: ModelStation): ModelStation {
  return {
    ...station,
    profiles: station.profiles.map((p) => ({ ...p })),
    cars: new Map([...station.cars].map(([n, c]) => [n, { ...c }])),
  };
}

/**
 * Car fills of the worst case: a new car (no TxProfile, 32 A) on every EVSE,
 * three-phase, or single-phase on the EVSE phase wired to one grid phase.
 * A car that is there may leave and another start before the next cycle, so
 * every EVSE counts a new car.
 */
export const WORST_FILLS: ReadonlyArray<{ phases: 1 | 3; grid: Phase | null }> = [
  { phases: 3, grid: null },
  { phases: 1, grid: 'L1' },
  { phases: 1, grid: 'L2' },
  { phases: 1, grid: 'L3' },
];

export function withNewCars(
  station: ModelStation,
  fill: { phases: 1 | 3; grid: Phase | null },
  startedAtMs: number,
  keepCars = false,
): ModelStation {
  const copy = cloneStation(station);
  copy.online = true;
  for (const evse of copy.evses) {
    if (keepCars && copy.cars.has(evse.number)) continue;
    const onGrid = fill.grid == null ? 0 : Math.max(0, evse.wiring.indexOf(fill.grid));
    copy.cars.set(evse.number, {
      sessionId: `worst-${station.id}-${String(evse.number)}`,
      transactionId: `worst-${station.id}-${String(evse.number)}`,
      startedAtMs,
      phases: evse.kind === 'dc' ? 3 : fill.phases,
      maxA: 32,
      evsePhase: (onGrid + 1) as 1 | 2 | 3,
      switchTo: null,
      refusesSwitch: true,
    });
  }
  return copy;
}

/**
 * What each car draws now, the station sharing its limit evenly (one level of
 * current for every car, capped by each car): per EVSE number, A per phase and kW.
 */
export function actualDraws(
  station: ModelStation,
  nowMs: number,
): Map<number, { a: number; kw: number; phases: Phase[] }> {
  const items: Array<{ evse: number; phases: Phase[]; capA: number; floor: boolean }> = [];
  for (const evse of station.evses) {
    const car = station.cars.get(evse.number);
    if (car == null) continue;
    items.push({
      evse: evse.number,
      phases: carPanelPhases(station, evse, car),
      capA: evseCapA(station, evse, car, nowMs),
      // A car that ignores a 0 A pause draws its 6 A, and the station measures it.
      floor: station.pauseIgnored === true && evse.kind !== 'dc' && car.keepsFloor === true,
    });
  }
  const limit = stationLimit(station, nowMs);
  const at = (level: number): number[] => items.map((i) => Math.min(i.capA, level));
  const installed = station.installedMaxA;
  const fits = (level: number): boolean => {
    const x = at(level);
    const onPhase = (p: Phase): number =>
      items.reduce((s, i, k) => s + (i.phases.includes(p) ? (x[k] ?? 0) : 0), 0);
    if (installed != null && PHASES.some((p) => onPhase(p) > installed + 1e-9)) return false;
    if (limit == null) return true;
    if (limit.unit === 'W') {
      const used = items.reduce((s, i, k) => s + (x[k] ?? 0) * i.phases.length, 0);
      return used * PHASE_VOLTAGE_V <= limit.limit + 1e-9;
    }
    return PHASES.every((p) => onPhase(p) <= limit.limit + 1e-9);
  };
  let lo = 0;
  let hi = Math.max(0, ...items.map((i) => i.capA));
  if (!fits(hi)) {
    for (let step = 0; step < 50; step += 1) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    hi = lo;
  }
  const levels = at(hi);
  const result = new Map<number, { a: number; kw: number; phases: Phase[] }>();
  items.forEach((i, k) => {
    const a = Math.max(levels[k] ?? 0, i.floor ? 6 : 0);
    result.set(i.evse, { a, kw: (a * PHASE_VOLTAGE_V * i.phases.length) / 1000, phases: i.phases });
  });
  return result;
}
