// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { asc, eq, and, gte, desc, inArray, isNull, sql } from 'drizzle-orm';
import {
  db,
  circuits,
  chargingStations,
  chargingSessions,
  meterValues,
  connectors,
  evses,
  evChargingNeeds,
  stationConfigurations,
  isOperatorStation,
  sessionTariffSegments,
  stationUnitLoadBudgets,
  stationUnits,
  stationLimitChecks,
  sites,
} from '@evtivity/database';
import { continuousLoad, evseChargingKind, type ContinuousLoadSource } from '@evtivity/lib';
import {
  dcMinimumPowerKw,
  unitBudgetKw,
  unitContinuousFactor,
  unitContinuousPercent,
  unitPhaseFactor,
  UNRATED_AC_EVSE_A,
} from '@evtivity/load-rules/load-management-rules';
import { EV_PHASES } from '@evtivity/load-rules/ev-phases';
import { evNeedsLimitW } from '@evtivity/lib/ev-charging-needs-limit';
import { clampTariffLoadPriority, isLoadLimitMethod } from '@evtivity/load-rules/load-allocation';
import type { EvPhases } from '@evtivity/load-rules/ev-phases';
import {
  parseConnectorPhaseRotations,
  parsePhaseRotation,
  phasesThroughRotation,
  singlePhaseOfRotation,
} from '@evtivity/load-rules/phase-rotation';
import { isOcpp2x } from '@evtivity/lib/ocpp-version';
import type { PhaseRotation } from '@evtivity/load-rules/phase-rotation';
import type {
  UnitBudgetInfo,
  EvseSessionInfo,
  UnitEvseInfo,
  StationEvseInfo,
  Phase,
  StationPowerInfo,
  PhaseLoad,
} from '@evtivity/load-rules/load-management-model';
import {
  RATE_UNIT_VARIABLES,
  MAX_EXTERNAL_CONSTRAINTS_ID_VARIABLE,
  PROFILE_STACK_LEVEL_VARIABLES,
  chargingRateUnitFor,
  hasKnownAcEvse,
  hasOnlyDcEvses,
  supportedRateUnits,
  provenRateUnit,
  parseStationRateUnits,
} from '@evtivity/load-rules/load-management-rate-units';
import { loadManagementProfileId } from '@evtivity/load-rules/load-management-profiles';
import {
  foreignProfileStationIds,
  ownDefaultProfileIds,
} from './load-management-foreign-profiles.js';

/**
 * Maximum power of each station: the sum over its EVSEs of the highest
 * connector rating of the EVSE (the connectors of one EVSE cannot charge at
 * the same time). A station with an EVSE whose connectors have no rating gets
 * 0, which the allocation reads as unknown (capped at its equal share).
 */
export function stationMaxPowerKw(
  connectorRows: Array<{ stationId: string; evseDbId: string; maxPowerKw: string | null }>,
): Map<string, number> {
  const evseMax = new Map<string, Map<string, number | null>>();
  for (const row of connectorRows) {
    const perEvse = evseMax.get(row.stationId) ?? new Map<string, number | null>();
    const rating = row.maxPowerKw != null ? Number(row.maxPowerKw) : null;
    const known = rating != null && rating > 0 ? rating : null;
    const current = perEvse.get(row.evseDbId);
    if (current === undefined) {
      perEvse.set(row.evseDbId, known);
    } else if (known != null && (current == null || known > current)) {
      perEvse.set(row.evseDbId, known);
    }
    evseMax.set(row.stationId, perEvse);
  }
  const result = new Map<string, number>();
  for (const [stationId, perEvse] of evseMax) {
    const values = [...perEvse.values()];
    result.set(
      stationId,
      values.some((v) => v == null) ? 0 : values.reduce<number>((sum, v) => sum + (v ?? 0), 0),
    );
  }
  return result;
}

/** One EVSE of a station's connected power: its highest connector rating, null when unrated. */
export interface ConnectedEvsePart {
  evseDbId: string;
  evseNumber: number | null;
  unitId: string | null;
  kw: number | null;
}

/**
 * One unit with a load budget: its EVSEs' summed ratings and the budget cap,
 * kW, with the inputs of the cap (`unitBudgetKw`): an AC box its fuse rating
 * x continuous factor x circuit voltage x phase factor, a DC box its power
 * rating x continuous factor.
 */
export interface ConnectedUnitPart {
  unitId: string;
  unitName: string | null;
  evseKw: number;
  capKw: number | null;
  kind: 'ac' | 'dc';
  ratingA: number | null;
  ratingKw: number | null;
  continuousFactor: number;
  /** The Continuous Load (%) of the box and where it comes from (set, or the site country default). */
  continuousPercent: number;
  continuousSource: ContinuousLoadSource;
  voltageV: number | null;
  phaseFactor: number | null;
}

/** The parts of a station's connected power and their total (`stationConnectedKw`). */
export interface StationConnectedParts {
  totalKw: number;
  evses: ConnectedEvsePart[];
  units: ConnectedUnitPart[];
}

/**
 * The parts of a station's connected power: each EVSE at its highest
 * connector rating, each unit with a budget at the lower of its EVSEs'
 * summed ratings and the budget (`unitBudgetKw`). Total 0 when an EVSE has no
 * rating, as `stationMaxPowerKw`.
 */
export function stationConnectedParts(
  connectorRows: ReadonlyArray<{
    evseDbId: string;
    evseNumber?: number | null;
    unitId?: string | null;
    maxPowerKw: string | null;
  }>,
  unitBudgets: readonly UnitBudgetInfo[],
  circuitVoltageV: number | undefined,
  conductorPhases: number,
): StationConnectedParts {
  const evses = new Map<string, ConnectedEvsePart>();
  for (const row of connectorRows) {
    const rating = row.maxPowerKw != null ? Number(row.maxPowerKw) : null;
    const known = rating != null && rating > 0 ? rating : null;
    const current = evses.get(row.evseDbId);
    if (current === undefined) {
      evses.set(row.evseDbId, {
        evseDbId: row.evseDbId,
        evseNumber: row.evseNumber ?? null,
        unitId: row.unitId ?? null,
        kw: known,
      });
    } else if (known != null && (current.kw == null || known > current.kw)) {
      current.kw = known;
    }
  }
  const parts = [...evses.values()];
  const budgets = new Map(unitBudgets.map((b) => [b.unitId, b]));
  const unitTotals = new Map<string, number>();
  let total = 0;
  let unrated = false;
  for (const evse of parts) {
    if (evse.kw == null) {
      unrated = true;
      continue;
    }
    if (evse.unitId != null && budgets.has(evse.unitId)) {
      unitTotals.set(evse.unitId, (unitTotals.get(evse.unitId) ?? 0) + evse.kw);
    } else {
      total += evse.kw;
    }
  }
  const units: ConnectedUnitPart[] = [];
  for (const [unitId, unitKw] of unitTotals) {
    const budget = budgets.get(unitId);
    if (budget == null) {
      total += unitKw;
      continue;
    }
    const capKw = unitBudgetKw(budget, circuitVoltageV, conductorPhases);
    const ac = budget.kind !== 'dc';
    units.push({
      unitId,
      unitName: budget.unitName ?? null,
      evseKw: unitKw,
      capKw,
      kind: ac ? 'ac' : 'dc',
      ratingA: ac ? budget.maxCurrentA : null,
      ratingKw: ac ? null : budget.maxPowerKw,
      continuousFactor: unitContinuousFactor(budget),
      continuousPercent: unitContinuousPercent(budget),
      continuousSource: budget.continuousLoad?.source ?? 'country',
      voltageV: ac ? (circuitVoltageV ?? null) : null,
      phaseFactor: ac ? unitPhaseFactor(budget.phases, conductorPhases) : null,
    });
    total += capKw == null ? unitKw : Math.min(unitKw, capKw);
  }
  return { totalKw: unrated ? 0 : total, evses: parts, units };
}

/**
 * Connected power of one station from its connector rows: per unit with a
 * budget the lower of its EVSEs' summed ratings and the budget
 * (`unitBudgetKw`), every other EVSE at its highest connector rating. 0 when
 * an EVSE has no rating, as `stationMaxPowerKw`.
 */
export function stationConnectedKw(
  connectorRows: ReadonlyArray<{
    evseDbId: string;
    unitId?: string | null;
    maxPowerKw: string | null;
  }>,
  unitBudgets: readonly UnitBudgetInfo[],
  circuitVoltageV: number | undefined,
  conductorPhases: number,
): number {
  return stationConnectedParts(connectorRows, unitBudgets, circuitVoltageV, conductorPhases)
    .totalKw;
}

const positiveOrNull = (value: number | string | null | undefined): number | null => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * The active sessions of each station with what the per-EVSE split needs: the
 * EVSE's number, unit, kind and ratings, the tariff limit in force (the open
 * tariff segment's, else the session snapshot) and the phases. A session
 * without an EVSE is left out: it cannot get an EVSE limit.
 */
export function evseSessions(
  connectorRows: ReadonlyArray<{
    stationId: string;
    evseDbId: string;
    evseNumber?: number | null;
    unitId?: string | null;
    connectorType?: string | null;
    maxPowerKw: string | null;
    maxCurrentAmps?: number | string | null;
  }>,
  sessionRows: ReadonlyArray<{
    stationId: string;
    sessionId?: string;
    transactionId?: string;
    evseDbId?: string | null;
    startedAt?: Date | null;
    chargingKind?: string | null;
    evPhases?: string | null;
    tariffId?: string | null;
    tariffMaxCurrentA?: number | string | null;
    tariffLoadPriority?: number | null;
    segmentId?: number | null;
    segmentTariffId?: string | null;
    segmentMaxCurrentA?: number | string | null;
    segmentLoadPriority?: number | null;
  }>,
): Map<string, EvseSessionInfo[]> {
  const evseInfo = new Map<
    string,
    {
      number: number;
      unitId: string | null;
      connectors: Array<{ connectorType: string | null; maxPowerKw: string | null }>;
      ratingKw: number | null;
      ratingA: number | null;
    }
  >();
  for (const row of connectorRows) {
    const info = evseInfo.get(row.evseDbId) ?? {
      number: row.evseNumber ?? 0,
      unitId: row.unitId ?? null,
      connectors: [],
      ratingKw: null,
      ratingA: null,
    };
    info.connectors.push({ connectorType: row.connectorType ?? null, maxPowerKw: row.maxPowerKw });
    const kw = positiveOrNull(row.maxPowerKw);
    if (kw != null && (info.ratingKw == null || kw > info.ratingKw)) info.ratingKw = kw;
    const amps = positiveOrNull(row.maxCurrentAmps);
    if (amps != null && (info.ratingA == null || amps > info.ratingA)) info.ratingA = amps;
    evseInfo.set(row.evseDbId, info);
  }
  const result = new Map<string, EvseSessionInfo[]>();
  for (const row of sessionRows) {
    if (row.sessionId == null || row.evseDbId == null || row.transactionId == null) continue;
    const evse = evseInfo.get(row.evseDbId);
    const evseKind = evse != null ? evseChargingKind(evse.connectors) : null;
    const kind: 'ac' | 'dc' =
      row.chargingKind === 'ac' || row.chargingKind === 'dc'
        ? row.chargingKind
        : evseKind === 'dc'
          ? 'dc'
          : 'ac';
    const fromSegment = row.segmentId != null;
    const list = result.get(row.stationId) ?? [];
    list.push({
      sessionId: row.sessionId,
      transactionId: row.transactionId,
      evseDbId: row.evseDbId,
      evseNumber: evse?.number ?? 0,
      unitId: evse?.unitId ?? null,
      kind,
      ratingKw: evse?.ratingKw ?? null,
      ratingA: evse?.ratingA ?? null,
      tariffId: (fromSegment ? row.segmentTariffId : row.tariffId) ?? null,
      tariffMaxCurrentA: positiveOrNull(
        fromSegment ? row.segmentMaxCurrentA : row.tariffMaxCurrentA,
      ),
      // A segment from before the priority snapshot keeps the session's.
      tariffLoadPriority: clampTariffLoadPriority(
        fromSegment ? (row.segmentLoadPriority ?? row.tariffLoadPriority) : row.tariffLoadPriority,
      ),
      phases: row.evPhases ?? null,
      startedAt: row.startedAt ?? new Date(0),
    });
    result.set(row.stationId, list);
  }
  for (const list of result.values()) {
    list.sort(
      (a, b) => a.startedAt.getTime() - b.startedAt.getTime() || a.evseNumber - b.evseNumber,
    );
  }
  return result;
}

/** The stations with an EVSE that can charge DC (a DC or mixed EVSE): only they take a minimum power. */
export function stationsWithDcEvse(
  connectorRows: ReadonlyArray<{
    stationId: string;
    evseDbId: string;
    connectorType?: string | null;
    maxPowerKw: string | null;
  }>,
): Set<string> {
  const byEvse = new Map<
    string,
    {
      stationId: string;
      connectors: Array<{ connectorType: string | null; maxPowerKw: string | null }>;
    }
  >();
  for (const row of connectorRows) {
    const evse = byEvse.get(row.evseDbId) ?? { stationId: row.stationId, connectors: [] };
    evse.connectors.push({ connectorType: row.connectorType ?? null, maxPowerKw: row.maxPowerKw });
    byEvse.set(row.evseDbId, evse);
  }
  const result = new Set<string>();
  for (const evse of byEvse.values()) {
    const kind = evseChargingKind(evse.connectors);
    if (kind === 'dc' || kind === 'mixed') result.add(evse.stationId);
  }
  return result;
}

/**
 * The stations with an EVSE that is not DC (an EVSE with no typed connector
 * counts as AC), where a car may draw a W limit on one phase.
 */
export function stationsWithAcEvse(
  connectorRows: ReadonlyArray<{
    stationId: string;
    evseDbId: string;
    connectorType?: string | null;
    maxPowerKw: string | null;
  }>,
): Set<string> {
  const byEvse = new Map<
    string,
    {
      stationId: string;
      connectors: Array<{ connectorType: string | null; maxPowerKw: string | null }>;
    }
  >();
  for (const row of connectorRows) {
    const evse = byEvse.get(row.evseDbId) ?? { stationId: row.stationId, connectors: [] };
    evse.connectors.push({ connectorType: row.connectorType ?? null, maxPowerKw: row.maxPowerKw });
    byEvse.set(row.evseDbId, evse);
  }
  const result = new Set<string>();
  for (const evse of byEvse.values()) {
    if (evseChargingKind(evse.connectors) !== 'dc') result.add(evse.stationId);
  }
  return result;
}

/**
 * The stations whose in-service connectors all reported Available (at least
 * one) after the latest start of an open session there: no car is plugged
 * in, whatever session rows are still open. A status from before the session
 * started (its plug-in report lost) never counts.
 */
export function stationsWithAllEvsesAvailable(
  connectorRows: ReadonlyArray<{
    stationId: string;
    status?: string | null;
    statusReportedAt?: Date | null;
    retired?: boolean | null;
  }>,
  latestSessionStartMs: ReadonlyMap<string, number> = new Map(),
): Set<string> {
  const seen = new Set<string>();
  const notAvailable = new Set<string>();
  for (const row of connectorRows) {
    if (row.retired === true) continue;
    seen.add(row.stationId);
    const reportedMs = row.statusReportedAt?.getTime() ?? Number.NEGATIVE_INFINITY;
    const since = latestSessionStartMs.get(row.stationId) ?? Number.NEGATIVE_INFINITY;
    if (row.status !== 'available' || !(reportedMs > since)) notAvailable.add(row.stationId);
  }
  return new Set([...seen].filter((id) => !notAvailable.has(id)));
}

/**
 * Per station, the EVSEs of its units (`StationPowerInfo.unitEvses`): number,
 * unit, kind and rating. An EVSE with no typed connector counts as AC; the
 * per-phase current rating of an unrated EVSE is `UNRATED_AC_EVSE_A`, of one
 * rated in kW only its single-phase current.
 */
export function unitEvsesOf(
  connectorRows: ReadonlyArray<{
    stationId: string;
    evseDbId: string;
    evseNumber?: number | null;
    unitId?: string | null;
    connectorType?: string | null;
    maxPowerKw: string | null;
    maxCurrentAmps?: number | string | null;
  }>,
  voltageV = 230,
): Map<string, UnitEvseInfo[]> {
  return evsesOf(connectorRows, voltageV, true) as Map<string, UnitEvseInfo[]>;
}

/**
 * Per station, every EVSE (number 1 and up) with its unit (null without one),
 * kind and rating, by the rules of `unitEvsesOf`: the EVSE defaults cover
 * every EVSE of the station.
 */
export function stationEvsesOf(
  connectorRows: Parameters<typeof unitEvsesOf>[0],
  voltageV = 230,
): Map<string, StationEvseInfo[]> {
  return evsesOf(connectorRows, voltageV, false);
}

function evsesOf(
  connectorRows: Parameters<typeof unitEvsesOf>[0],
  voltageV: number,
  unitsOnly: boolean,
): Map<string, StationEvseInfo[]> {
  const evses = new Map<
    string,
    {
      stationId: string;
      evseNumber: number;
      unitId: string | null;
      connectors: Array<{ connectorType: string | null; maxPowerKw: string | null }>;
      ratingKw: number | null;
      ratingA: number | null;
    }
  >();
  for (const row of connectorRows) {
    if ((unitsOnly && row.unitId == null) || row.evseNumber == null || row.evseNumber < 1) continue;
    const evse = evses.get(row.evseDbId) ?? {
      stationId: row.stationId,
      evseNumber: row.evseNumber,
      unitId: row.unitId ?? null,
      connectors: [],
      ratingKw: null,
      ratingA: null,
    };
    evse.connectors.push({ connectorType: row.connectorType ?? null, maxPowerKw: row.maxPowerKw });
    const kw = positiveOrNull(row.maxPowerKw);
    if (kw != null && (evse.ratingKw == null || kw > evse.ratingKw)) evse.ratingKw = kw;
    const amps = positiveOrNull(row.maxCurrentAmps);
    if (amps != null && (evse.ratingA == null || amps > evse.ratingA)) evse.ratingA = amps;
    evses.set(row.evseDbId, evse);
  }
  const result = new Map<string, StationEvseInfo[]>();
  for (const evse of evses.values()) {
    const list = result.get(evse.stationId) ?? [];
    const typedKind = evseChargingKind(evse.connectors);
    list.push({
      evseNumber: evse.evseNumber,
      unitId: evse.unitId,
      kind: typedKind === 'dc' ? 'dc' : 'ac',
      typedKind,
      ratingA:
        evse.ratingA ??
        (evse.ratingKw != null ? (evse.ratingKw * 1000) / voltageV : UNRATED_AC_EVSE_A),
      ratingKw: evse.ratingKw,
    });
    result.set(evse.stationId, list);
  }
  for (const list of result.values()) list.sort((a, b) => a.evseNumber - b.evseNumber);
  return result;
}

/** The variables a station reports its phase wiring in (2.x per EVSE or connector, 1.6 per connector). */
const PHASE_ROTATION_VARIABLES = ['PhaseRotation', 'ConnectorPhaseRotation'] as const;

/**
 * The EVSE rotations one stored configuration row reports: a 2.x EVSE or
 * Connector PhaseRotation for its EVSE, or the 1.6 ConnectorPhaseRotation
 * list (connector n is EVSE n; connector 0, the grid to the meter, is left
 * out). A station level 2.x value applies to every EVSE alike, so it tells
 * nothing about how two EVSEs share a phase and is not read.
 */
export function reportedEvseRotations(row: {
  component: string;
  evseId: number | null;
  variable: string;
  value: string | null;
}): Array<[number, PhaseRotation]> {
  if (row.variable === 'ConnectorPhaseRotation') {
    return [...parseConnectorPhaseRotations(row.value)].filter(([connector]) => connector > 0);
  }
  if ((row.component === 'EVSE' || row.component === 'Connector') && row.evseId != null) {
    const rotation = parsePhaseRotation(row.value);
    return rotation != null ? [[row.evseId, rotation]] : [];
  }
  return [];
}

/**
 * The phases of a station's AC sessions as phases of its circuit, so sessions
 * of different EVSEs compare on one frame: each session's measured phases go
 * through its EVSE's rotation (the circuit's operator value, else what the
 * station reports). A station with one AC session keeps its phases (one
 * session shares no phase with another). With two or more, a session whose
 * rotation is not known is counted on every phase of its circuit (phases
 * null), so two sessions are never taken to be on different phases when
 * they may share one.
 */
export function alignSessionPhases(
  sessions: readonly EvseSessionInfo[],
  rotationOf: (session: EvseSessionInfo) => PhaseRotation | null,
): EvseSessionInfo[] {
  const ac = sessions.filter((s) => s.kind === 'ac');
  if (ac.length < 2) return [...sessions];
  return sessions.map((s) => {
    if (s.kind !== 'ac' || s.phases == null) return s;
    if (!(EV_PHASES as readonly string[]).includes(s.phases)) return { ...s, phases: null };
    const rotation = rotationOf(s);
    if (rotation == null) return { ...s, phases: null };
    return { ...s, phases: phasesThroughRotation(s.phases as EvPhases, rotation) };
  });
}

/**
 * OCPP 2.x device model variables the phase accounting reads: the phases a
 * charger or EVSE is wired to (SupplyPhases: 1 or 3 for AC, 0 for DC) and
 * whether an EVSE can pick the phase of a single-phase car
 * (SmartChargingCtrlr.ACPhaseSwitchingSupported, K01.FR.20).
 */
export const PHASE_CAPABILITY_VARIABLES = ['SupplyPhases', 'ACPhaseSwitchingSupported'] as const;

/** What one station reported about its phases, by EVSE number (0: the whole station). */
interface StationPhaseCapabilities {
  supplyPhases: Map<number, number>;
  /** SupplyPhases of the connectors of each EVSE; null when they differ. */
  connectorSupplyPhases: Map<number, number | null>;
  phaseSwitching: Map<number, boolean>;
  singlePhase: Map<number, Phase>;
}

export function emptyPhaseCapabilities(): StationPhaseCapabilities {
  return {
    supplyPhases: new Map(),
    connectorSupplyPhases: new Map(),
    phaseSwitching: new Map(),
    singlePhase: new Map(),
  };
}

/** Adds one stored configuration row to a station's phase capabilities. */
export function readPhaseCapability(
  caps: StationPhaseCapabilities,
  row: { component: string; evseId: number | null; variable: string; value: string | null },
): void {
  const value = row.value?.trim() ?? '';
  if (row.variable === 'ACPhaseSwitchingSupported') {
    if (row.component !== 'SmartChargingCtrlr') return;
    caps.phaseSwitching.set(row.evseId ?? 0, value.toLowerCase() === 'true');
    return;
  }
  if (row.component === 'Connector' && row.variable === 'SupplyPhases') {
    const n = Number(value);
    if (row.evseId == null || !(n === 0 || n === 1 || n === 3)) return;
    const seen = caps.connectorSupplyPhases.get(row.evseId);
    caps.connectorSupplyPhases.set(row.evseId, seen === undefined || seen === n ? n : null);
    return;
  }
  const evse =
    row.component === 'ChargingStation' ? 0 : row.component === 'EVSE' ? row.evseId : null;
  if (evse == null) return;
  if (row.variable === 'SupplyPhases') {
    const n = Number(value);
    if (n === 0 || n === 1 || n === 3) caps.supplyPhases.set(evse, n);
    return;
  }
  if (row.variable === 'PhaseRotation') {
    const phase = singlePhaseOfRotation(value);
    if (phase != null) caps.singlePhase.set(evse, phase);
  }
}

/**
 * True when the EVSE may be sent a phaseToUse: ACPhaseSwitchingSupported is
 * defined and true for it, or for the station as a whole and not false for it.
 */
export function phaseSwitchingSupported(
  caps: StationPhaseCapabilities,
  evseNumber: number,
): boolean {
  return caps.phaseSwitching.get(evseNumber) ?? caps.phaseSwitching.get(0) ?? false;
}

/**
 * The AC phases a charger is wired to: its station SupplyPhases, else the one
 * value every EVSE of it reports (an EVSE's own value, else the one value its
 * connectors report). Null when not reported or the EVSEs differ.
 */
export function stationSupplyPhases(
  caps: StationPhaseCapabilities,
  evseNumbers: readonly number[],
): number | null {
  const station = caps.supplyPhases.get(0);
  if (station === 1 || station === 3) return station;
  const values = new Set(
    evseNumbers.map((n) => caps.supplyPhases.get(n) ?? caps.connectorSupplyPhases.get(n) ?? null),
  );
  if (values.size !== 1) return null;
  const [only] = [...values];
  return only === 1 || only === 3 ? only : null;
}

/** The circuit phase a single-phase charger reports it is wired to; null when not known. */
export function stationSinglePhase(
  caps: StationPhaseCapabilities,
  evseNumbers: readonly number[],
): Phase | null {
  const station = caps.singlePhase.get(0);
  if (station != null) return station;
  const values = new Set(evseNumbers.map((n) => caps.singlePhase.get(n) ?? null));
  if (values.size !== 1) return null;
  return [...values][0] ?? null;
}

export async function getSitePowerStatus(siteId: string): Promise<{
  totalDrawKw: number;
  stations: StationPowerInfo[];
}> {
  const since = new Date(Date.now() - 60_000);

  // Get all stations at the site with their priority and online status.
  // Conformance test stations are never load managed.
  const stationRows = await db
    .select({
      id: chargingStations.id,
      stationId: chargingStations.stationId,
      isOnline: chargingStations.isOnline,
      loadPriority: chargingStations.loadPriority,
      loadMinPowerKw: chargingStations.loadMinPowerKw,
      circuitId: chargingStations.circuitId,
      loadBalancingMode: chargingStations.loadBalancingMode,
      usesUnits: chargingStations.usesUnits,
      loadLimitMethod: chargingStations.loadLimitMethod,
      loadLimitRateUnits: chargingStations.loadLimitRateUnits,
      evseWithoutConnector: sql<boolean>`EXISTS (
        SELECT 1 FROM evses bare
        WHERE bare.station_id = "charging_stations"."id" AND bare.retired_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM connectors bare_c WHERE bare_c.evse_id = bare.id)
      )`,
      circuitPhaseRotation: circuits.phaseRotation,
      ocppProtocol: chargingStations.ocppProtocol,
    })
    .from(chargingStations)
    .leftJoin(circuits, eq(circuits.id, chargingStations.circuitId))
    .where(and(eq(chargingStations.siteId, siteId), isOperatorStation()))
    // The Unmanaged list shows the stations in this order.
    .orderBy(asc(chargingStations.stationId));

  if (stationRows.length === 0) {
    return { totalDrawKw: 0, stations: [] };
  }

  const stationDbIds = stationRows.map((s) => s.id);

  // The remaining queries depend only on the station ids and run in parallel.
  // Power readings are read once and split into overall and per-phase below.
  const [
    connectorRows,
    activeSessions,
    allPowerValues,
    chargingNeedsRows,
    rateUnitRows,
    unitBudgetRows,
    limitCheckRows,
    endedSessionRows,
  ] = await Promise.all([
    db
      .select({
        stationId: evses.stationId,
        evseDbId: evses.id,
        evseNumber: evses.evseId,
        unitId: evses.unitId,
        connectorType: connectors.connectorType,
        maxPowerKw: connectors.maxPowerKw,
        maxCurrentAmps: connectors.maxCurrentAmps,
        status: connectors.status,
        statusReportedAt: connectors.statusReportedAt,
        retired: sql<boolean>`(${connectors.retiredAt} IS NOT NULL OR ${evses.retiredAt} IS NOT NULL)`,
      })
      .from(connectors)
      .innerJoin(evses, eq(connectors.evseId, evses.id))
      .where(inArray(evses.stationId, stationDbIds)),
    db
      .select({
        stationId: chargingSessions.stationId,
        sessionId: chargingSessions.id,
        transactionId: chargingSessions.transactionId,
        evseDbId: chargingSessions.evseId,
        startedAt: chargingSessions.startedAt,
        chargingKind: chargingSessions.chargingKind,
        evPhases: chargingSessions.evPhases,
        tariffId: chargingSessions.tariffId,
        tariffMaxCurrentA: chargingSessions.tariffMaxCurrentA,
        tariffLoadPriority: chargingSessions.tariffLoadPriority,
        segmentId: sessionTariffSegments.id,
        segmentTariffId: sessionTariffSegments.tariffId,
        segmentMaxCurrentA: sessionTariffSegments.maxCurrentA,
        segmentLoadPriority: sessionTariffSegments.loadPriority,
      })
      .from(chargingSessions)
      .leftJoin(
        sessionTariffSegments,
        and(
          eq(sessionTariffSegments.sessionId, chargingSessions.id),
          isNull(sessionTariffSegments.endedAt),
        ),
      )
      .where(
        and(
          eq(chargingSessions.status, 'active'),
          inArray(chargingSessions.stationId, stationDbIds),
        ),
      ),
    db
      .select({
        stationId: meterValues.stationId,
        evseDbId: meterValues.evseId,
        value: meterValues.value,
        unit: meterValues.unit,
        phase: meterValues.phase,
        measurand: meterValues.measurand,
        timestamp: meterValues.timestamp,
        receivedAt: meterValues.createdAt,
      })
      .from(meterValues)
      .where(
        and(
          inArray(meterValues.measurand, ['Power.Active.Import', 'Current.Import']),
          gte(meterValues.timestamp, since),
          inArray(meterValues.stationId, stationDbIds),
        ),
      )
      .orderBy(desc(meterValues.timestamp)),
    db
      .select({
        stationId: evChargingNeeds.stationId,
        departureTime: evChargingNeeds.departureTime,
        evseId: evChargingNeeds.evseId,
        chargingNeeds: evChargingNeeds.chargingNeeds,
      })
      .from(evChargingNeeds)
      .where(inArray(evChargingNeeds.stationId, stationDbIds)),
    db
      .select({
        stationId: stationConfigurations.stationId,
        component: stationConfigurations.component,
        evseId: stationConfigurations.evseId,
        variable: stationConfigurations.variable,
        value: stationConfigurations.value,
      })
      .from(stationConfigurations)
      .where(
        and(
          inArray(stationConfigurations.stationId, stationDbIds),
          inArray(stationConfigurations.variable, [
            ...RATE_UNIT_VARIABLES,
            MAX_EXTERNAL_CONSTRAINTS_ID_VARIABLE,
            ...PROFILE_STACK_LEVEL_VARIABLES,
            ...PHASE_ROTATION_VARIABLES,
            ...PHASE_CAPABILITY_VARIABLES,
          ]),
          eq(stationConfigurations.attributeType, 'Actual'),
        ),
      ),
    db
      .select({
        stationId: stationUnitLoadBudgets.stationId,
        unitId: stationUnitLoadBudgets.unitId,
        kind: stationUnitLoadBudgets.kind,
        maxCurrentA: stationUnitLoadBudgets.maxCurrentA,
        phases: stationUnitLoadBudgets.phases,
        maxPowerKw: stationUnitLoadBudgets.maxPowerKw,
        continuousLoadPercent: stationUnitLoadBudgets.continuousLoadPercent,
        siteCountry: sites.country,
        unitName: stationUnits.name,
      })
      .from(stationUnitLoadBudgets)
      .innerJoin(stationUnits, eq(stationUnits.id, stationUnitLoadBudgets.unitId))
      .innerJoin(chargingStations, eq(chargingStations.id, stationUnitLoadBudgets.stationId))
      .leftJoin(sites, eq(sites.id, chargingStations.siteId))
      .where(inArray(stationUnitLoadBudgets.stationId, stationDbIds)),
    db
      .select({
        stationId: stationLimitChecks.stationId,
        open: sql<boolean>`bool_or(${stationLimitChecks.status} = 'running')`,
        pending: sql<number>`coalesce(sum(jsonb_array_length(${stationLimitChecks.pendingClears})), 0)::int`,
      })
      .from(stationLimitChecks)
      .where(
        and(
          inArray(stationLimitChecks.stationId, stationDbIds),
          sql`(${stationLimitChecks.status} = 'running' OR jsonb_array_length(${stationLimitChecks.pendingClears}) > 0)`,
        ),
      )
      .groupBy(stationLimitChecks.stationId),
    db
      .select({
        evseDbId: chargingSessions.evseId,
        endedAt: sql<Date | string>`max(${chargingSessions.endedAt})`,
      })
      .from(chargingSessions)
      .where(
        and(
          inArray(chargingSessions.stationId, stationDbIds),
          gte(chargingSessions.endedAt, since),
        ),
      )
      .groupBy(chargingSessions.evseId),
  ]);
  const limitChecks = new Map(
    limitCheckRows.map((r) => [r.stationId, { open: r.open, pendingTestProfiles: r.pending }]),
  );
  const limitCheckOf = (id: string): Pick<StationPowerInfo, 'limitCheck'> => {
    const check = limitChecks.get(id);
    return check != null ? { limitCheck: check } : {};
  };
  const unitBudgetsByStation = new Map<string, UnitBudgetInfo[]>();
  for (const row of unitBudgetRows) {
    const list = unitBudgetsByStation.get(row.stationId) ?? [];
    list.push({
      unitId: row.unitId,
      kind: row.kind === 'dc' ? 'dc' : 'ac',
      maxCurrentA: positiveOrNull(row.maxCurrentA),
      phases: row.phases,
      maxPowerKw: positiveOrNull(row.maxPowerKw),
      continuousLoad: continuousLoad(row.continuousLoadPercent, row.siteCountry),
      unitName: row.unitName,
    });
    unitBudgetsByStation.set(row.stationId, list);
  }
  const reportedUnits = new Map<string, string[]>();
  const maxExternalIds = new Map<string, string>();
  const maxStackLevels = new Map<string, number>();
  const reportedRotations = new Map<string, Map<number, PhaseRotation>>();
  const phaseCapabilities = new Map<string, StationPhaseCapabilities>();
  for (const row of rateUnitRows) {
    if (row.value == null) continue;
    if (
      (PHASE_CAPABILITY_VARIABLES as readonly string[]).includes(row.variable) ||
      row.variable === 'PhaseRotation'
    ) {
      const caps = phaseCapabilities.get(row.stationId) ?? emptyPhaseCapabilities();
      readPhaseCapability(caps, row);
      phaseCapabilities.set(row.stationId, caps);
    }
    if ((PHASE_ROTATION_VARIABLES as readonly string[]).includes(row.variable)) {
      const byEvse = reportedRotations.get(row.stationId) ?? new Map<number, PhaseRotation>();
      for (const [evse, rotation] of reportedEvseRotations(row)) {
        // An EVSE's own value wins over one of its connectors.
        if (row.component === 'EVSE' || !byEvse.has(evse)) byEvse.set(evse, rotation);
      }
      reportedRotations.set(row.stationId, byEvse);
      continue;
    }
    if (row.variable === MAX_EXTERNAL_CONSTRAINTS_ID_VARIABLE) {
      maxExternalIds.set(row.stationId, row.value);
      continue;
    }
    if ((PROFILE_STACK_LEVEL_VARIABLES as readonly string[]).includes(row.variable)) {
      const level = Number(row.value);
      if (Number.isInteger(level) && level >= 0) maxStackLevels.set(row.stationId, level);
      continue;
    }
    const list = reportedUnits.get(row.stationId) ?? [];
    list.push(row.value);
    reportedUnits.set(row.stationId, list);
  }
  // Partition the single power query in JS: rows without a phase populate
  // the overall most-recent map, rows with a phase populate the per-phase
  // map. desc(timestamp) ordering above guarantees first-row-wins per
  // (station, [phase]) bucket.
  const readings = withoutEndedSessionReadings(allPowerValues, activeSessions, endedSessionRows);
  const powerRows = readings.filter((r) => r.measurand !== 'Current.Import');
  const powerValues = powerRows.filter((r) => r.phase == null);
  const phasePowerValues = powerRows.filter((r) => r.phase != null);
  const currentRows = readings.filter((r) => r.measurand === 'Current.Import');
  const evseCurrentA = latestEvsePhaseCurrentA(currentRows);
  const { evseCurrentAtMs, evsePowerAtMs } = evseReadingTimes(powerRows, currentRows);

  const stationMaxPower = stationMaxPowerKw(connectorRows);

  const activeStationIds = new Set(activeSessions.map((s) => s.stationId));
  const evseNumbersByStation = new Map<string, number[]>();
  for (const row of connectorRows) {
    const list = evseNumbersByStation.get(row.stationId) ?? [];
    if (!list.includes(row.evseNumber)) list.push(row.evseNumber);
    evseNumbersByStation.set(row.stationId, list);
  }
  // Load management's own defaults by the exact ids it sends each EVSE.
  const foreignProfileIds = await foreignProfileStationIds(
    stationRows.map((r) => ({
      id: r.id,
      limitMethod: isLoadLimitMethod(r.loadLimitMethod) ? r.loadLimitMethod : null,
      ownProfileIds: ownDefaultProfileIds(
        loadManagementProfileId(maxExternalIds.get(r.id)),
        evseNumbersByStation.get(r.id) ?? [],
      ),
    })),
  );
  const sessionsByStation = evseSessions(connectorRows, activeSessions);
  const unitEvsesByStation = unitEvsesOf(connectorRows);
  const stationEvsesByStation = stationEvsesOf(connectorRows);
  const acStations = stationsWithAcEvse(connectorRows);
  const dcStations = stationsWithDcEvse(connectorRows);
  const latestSessionStartMs = new Map<string, number>();
  for (const row of activeSessions) {
    const ms = row.startedAt?.getTime() ?? Number.POSITIVE_INFINITY;
    latestSessionStartMs.set(
      row.stationId,
      Math.max(latestSessionStartMs.get(row.stationId) ?? -Infinity, ms),
    );
  }
  const allAvailableStations = stationsWithAllEvsesAvailable(connectorRows, latestSessionStartMs);

  // Most recent power reading per EVSE, summed per station. A reading without
  // an EVSE is the station total and counts only when the station sent no
  // EVSE reading: a station with several EVSEs charging reports each one.
  const evsePower = new Map<string, Map<string, number>>();
  const stationLevelPower = new Map<string, number>();
  for (const row of powerValues) {
    let kw = Number(row.value);
    // Convert W to kW if unit is W or not specified
    if (row.unit == null || row.unit === 'W') {
      kw = kw / 1000;
    }
    if (row.evseDbId == null) {
      if (!stationLevelPower.has(row.stationId)) stationLevelPower.set(row.stationId, kw);
      continue;
    }
    const perEvse = evsePower.get(row.stationId) ?? new Map<string, number>();
    if (!perEvse.has(row.evseDbId)) perEvse.set(row.evseDbId, kw);
    evsePower.set(row.stationId, perEvse);
  }
  const stationPower = new Map<string, number>(stationLevelPower);
  for (const [stationId, perEvse] of evsePower) {
    stationPower.set(
      stationId,
      [...perEvse.values()].reduce((sum, kw) => sum + kw, 0),
    );
  }

  // Take the most recent per-phase reading per station
  const stationPhasePower = new Map<string, PhaseLoad>();
  const seenPhases = new Map<string, Set<string>>();
  for (const row of phasePowerValues) {
    const phase = row.phase;
    if (phase == null || !['L1', 'L2', 'L3'].includes(phase)) continue;
    const seen = seenPhases.get(row.stationId) ?? new Set<string>();
    if (seen.has(phase)) continue;
    seen.add(phase);
    seenPhases.set(row.stationId, seen);

    let kw = Number(row.value);
    if (row.unit == null || row.unit === 'W') {
      kw = kw / 1000;
    }

    const existing = stationPhasePower.get(row.stationId) ?? { L1: 0, L2: 0, L3: 0 };
    existing[phase as 'L1' | 'L2' | 'L3'] = kw;
    stationPhasePower.set(row.stationId, existing);
  }

  // Map earliest departure time per station
  const stationDeparture = new Map<string, Date>();
  for (const row of chargingNeedsRows) {
    if (row.departureTime == null) continue;
    const existing = stationDeparture.get(row.stationId);
    if (existing == null || row.departureTime < existing) {
      stationDeparture.set(row.stationId, row.departureTime);
    }
  }

  // What each EV's ISO 15118 needs limit it to now, kW, by station and EVSE number.
  const evNeedsKw = new Map<string, number>();
  const needsAtMs = Date.now();
  for (const row of chargingNeedsRows) {
    const needs = row.chargingNeeds;
    if (needs == null || typeof needs !== 'object') continue;
    const w = evNeedsLimitW(needs as Record<string, unknown>, needsAtMs);
    if (w != null) evNeedsKw.set(`${row.stationId}:${String(row.evseId)}`, w / 1000);
  }

  let totalDrawKw = 0;
  const stationInfos: StationPowerInfo[] = stationRows.map((station) => {
    const currentDrawKw = stationPower.get(station.id) ?? 0;
    totalDrawKw += currentDrawKw;
    const draws = evsePower.get(station.id);
    const override = parsePhaseRotation(station.circuitPhaseRotation);
    const reported = reportedRotations.get(station.id);
    // Phase selection and SupplyPhases are OCPP 2.x device model variables.
    const caps = isOcpp2x(station.ocppProtocol)
      ? (phaseCapabilities.get(station.id) ?? emptyPhaseCapabilities())
      : emptyPhaseCapabilities();
    const rotationOf = (s: EvseSessionInfo): PhaseRotation | null =>
      override ?? reported?.get(s.evseNumber) ?? null;
    const sessions = alignSessionPhases(
      (sessionsByStation.get(station.id) ?? []).map((s) => ({
        ...s,
        drawKw: draws?.get(s.evseDbId) ?? null,
        drawAtMs: evsePowerAtMs.get(s.evseDbId) ?? null,
        drawA: evseCurrentA.get(s.evseDbId) ?? null,
        drawAAtMs: evseCurrentAtMs.get(s.evseDbId) ?? null,
        measuredPhases: s.phases,
        rotation: rotationOf(s),
        phaseSwitching: phaseSwitchingSupported(caps, s.evseNumber),
        evNeedsKw: evNeedsKw.get(`${station.id}:${String(s.evseNumber)}`) ?? null,
      })),
      rotationOf,
    );
    const supply = stationSupplyPhases(caps, evseNumbersByStation.get(station.id) ?? []);
    const supplyPanelPhase =
      supply === 1
        ? override != null
          ? singlePhaseOfRotation(override)
          : stationSinglePhase(caps, evseNumbersByStation.get(station.id) ?? [])
        : null;
    const provenRateUnits = parseStationRateUnits(station.loadLimitRateUnits);
    const reportedRateUnits = reportedUnits.get(station.id) ?? [];
    const stationEvses = stationEvsesByStation.get(station.id) ?? [];
    const untypedEvse = station.evseWithoutConnector ? { hasUntypedEvse: true as const } : {};
    return {
      id: station.id,
      stationId: station.stationId,
      circuitId: station.circuitId,
      currentDrawKw,
      phasePowerKw: stationPhasePower.get(station.id) ?? null,
      maxPowerKw: stationMaxPower.get(station.id) ?? 0,
      loadPriority: station.loadPriority,
      isOnline: station.isOnline,
      hasActiveSession: activeStationIds.has(station.id),
      evsesAllAvailable: allAvailableStations.has(station.id),
      ...limitCheckOf(station.id),
      ...(foreignProfileIds.has(station.id) ? { foreignProfile: true as const } : {}),
      departureTime: stationDeparture.get(station.id) ?? null,
      configuredMinPowerKw: station.loadMinPowerKw != null ? Number(station.loadMinPowerKw) : 0,
      hasDcEvse: dcStations.has(station.id),
      minPowerKw: dcMinimumPowerKw(
        station.loadMinPowerKw != null ? Number(station.loadMinPowerKw) : 0,
        dcStations.has(station.id),
        sessions,
      ),
      rateUnit:
        provenRateUnit({
          provenRateUnits,
          supportedRateUnits: supportedRateUnits(reportedRateUnits),
          stationEvses,
          ...untypedEvse,
        }) ??
        chargingRateUnitFor(
          reportedRateUnits,
          hasKnownAcEvse({ stationEvses }),
          hasOnlyDcEvses({ stationEvses, ...untypedEvse }),
        ),
      supportedRateUnits: supportedRateUnits(reportedRateUnits),
      provenRateUnits,
      profileId: loadManagementProfileId(maxExternalIds.get(station.id)),
      profileIdReported: maxExternalIds.has(station.id),
      maxStackLevel: maxStackLevels.get(station.id) ?? null,
      evseDrawKw: Object.fromEntries(evsePower.get(station.id) ?? []),
      drawMeasured: stationPower.has(station.id),
      balancingMode: station.loadBalancingMode === 'evse' ? 'evse' : 'station',
      sessions,
      unitEvses: unitEvsesByStation.get(station.id) ?? [],
      hasAcEvse: acStations.has(station.id) || !evseNumbersByStation.has(station.id),
      supplyPhases: supply,
      supplyPanelPhase,
      unitBudgets: unitBudgetsByStation.get(station.id) ?? [],
      usesUnits: station.usesUnits,
      stationEvses,
      ...untypedEvse,
      limitMethod: isLoadLimitMethod(station.loadLimitMethod) ? station.loadLimitMethod : null,
      ocpp2x: isOcpp2x(station.ocppProtocol),
      ocppProtocol: station.ocppProtocol ?? null,
    };
  });

  return { totalDrawKw, stations: stationInfos };
}

/**
 * The highest of the latest `Current.Import` readings of each line phase of
 * each EVSE, A, by EVSE database id: the L1 to L3 readings (also as L1-N) when
 * the EVSE reports any, else its latest reading without a phase. The neutral
 * (N) and any other phase value never count. Rows newest first; a reading
 * without an EVSE belongs to no session and is left out.
 */
/**
 * Drops the readings an EVSE took before its last session ended while it has no active
 * session: the car stopped drawing, so a reading from the session would count a finished
 * session's power in the station draw for the rest of the reading window. Readings
 * without an EVSE, of an EVSE with an active session, or taken after the end stay.
 */
export function withoutEndedSessionReadings<
  R extends { evseDbId: string | null; timestamp: Date | string },
>(
  rows: readonly R[],
  activeSessions: readonly { evseDbId: string | null }[],
  endedSessions: readonly { evseDbId: string | null; endedAt: Date | string | null }[],
): R[] {
  const active = new Set(activeSessions.map((s) => s.evseDbId).filter((id) => id != null));
  const endedAtMs = new Map<string, number>();
  for (const s of endedSessions) {
    if (s.evseDbId == null || s.endedAt == null) continue;
    const ms = new Date(s.endedAt).getTime();
    if (Number.isFinite(ms))
      endedAtMs.set(s.evseDbId, Math.max(endedAtMs.get(s.evseDbId) ?? ms, ms));
  }
  return rows.filter((row) => {
    if (row.evseDbId == null || active.has(row.evseDbId)) return true;
    const end = endedAtMs.get(row.evseDbId);
    return end == null || new Date(row.timestamp).getTime() > end;
  });
}

/**
 * When the readings `latestEvsePhaseCurrentA` takes for each EVSE were taken,
 * epoch ms: the oldest of its phase readings (every phase must be that new).
 */
export function latestEvsePhaseCurrentAtMs(
  rows: ReadonlyArray<{
    evseDbId: string | null;
    value: string | number;
    phase: string | null;
    timestamp: Date | string;
  }>,
): Map<string, number> {
  const seen = new Set<string>();
  const perPhase = new Map<string, number>();
  const phaseless = new Map<string, number>();
  for (const row of rows) {
    if (row.evseDbId == null) continue;
    const line = row.phase == null ? null : /^(L[123])(-N)?$/.exec(row.phase)?.[1];
    if (row.phase != null && line == null) continue;
    const key = `${row.evseDbId}:${line ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const amps = Number(row.value);
    if (!Number.isFinite(amps) || amps < 0) continue;
    const atMs = new Date(row.timestamp).getTime();
    if (!Number.isFinite(atMs)) continue;
    if (line == null) phaseless.set(row.evseDbId, atMs);
    else perPhase.set(row.evseDbId, Math.min(perPhase.get(row.evseDbId) ?? atMs, atMs));
  }
  const result = new Map(phaseless);
  for (const [evse, atMs] of perPhase) result.set(evse, atMs);
  return result;
}

export function latestEvsePhaseCurrentA(
  rows: ReadonlyArray<{ evseDbId: string | null; value: string | number; phase: string | null }>,
): Map<string, number> {
  const seen = new Set<string>();
  const perPhase = new Map<string, number>();
  const phaseless = new Map<string, number>();
  for (const row of rows) {
    if (row.evseDbId == null) continue;
    const line = row.phase == null ? null : /^(L[123])(-N)?$/.exec(row.phase)?.[1];
    if (row.phase != null && line == null) continue;
    const key = `${row.evseDbId}:${line ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const amps = Number(row.value);
    if (!Number.isFinite(amps) || amps < 0) continue;
    if (line == null) phaseless.set(row.evseDbId, amps);
    else perPhase.set(row.evseDbId, Math.max(perPhase.get(row.evseDbId) ?? 0, amps));
  }
  const result = new Map(phaseless);
  for (const [evse, amps] of perPhase) result.set(evse, amps);
  return result;
}

interface TimedReading {
  evseDbId: string | null;
  value: string | number;
  phase: string | null;
  /** The station's timestamp; orders the readings. */
  timestamp: Date | string;
  /** When EVtivity stored it (`meter_values.created_at`). */
  receivedAt?: Date | string | null;
}

/**
 * When EVtivity received each EVSE's latest power and current reading, on the
 * database clock of the limit acceptances: a limit counts as followed only from
 * a later reading (D8). The station's clock (whole seconds, an offset)
 * says nothing about that order. `powerRows` and `currentRows` come newest first.
 */
export function evseReadingTimes(
  powerRows: readonly TimedReading[],
  currentRows: readonly TimedReading[],
): { evseCurrentAtMs: Map<string, number>; evsePowerAtMs: Map<string, number> } {
  const evseCurrentAtMs = latestEvsePhaseCurrentAtMs(
    currentRows.map((r) => ({ ...r, timestamp: r.receivedAt ?? r.timestamp })),
  );
  const evsePowerAtMs = new Map<string, number>();
  for (const row of powerRows) {
    if (row.evseDbId == null || row.phase != null || evsePowerAtMs.has(row.evseDbId)) continue;
    evsePowerAtMs.set(row.evseDbId, new Date(row.receivedAt ?? row.timestamp).getTime());
  }
  return { evseCurrentAtMs, evsePowerAtMs };
}
