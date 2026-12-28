// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { type EvPhases, phaseCountOf } from './ev-phases.js';
import {
  AC_MIN_CURRENT_A,
  circuitConductorPhases,
  conductorFactor,
  continuousLoad,
  continuousRating,
  DEFAULT_TARIFF_LOAD_PRIORITY,
  evseDefaultsStackLevel,
  isEvseDefaultsMethod,
  type LoadAllocationStrategy,
  type LoadLimitMethod,
} from './load-allocation.js';
import type { LoadAllocationReason } from './load-allocation-reasons.js';
import { refusalBackoffMs } from './load-limit-state.js';
import { componentPhaseOn, phasesThroughRotation } from './phase-rotation.js';
import type { EvseDefaultValue } from './evse-limit-profiles.js';
import { CREDIT_CLOCK_MARGIN_MS } from './load-limit-credit.js';
import { sessionLimitAccepted, stationMaximumKw, type StoredLimit } from './load-limit-might.js';
import type { AppliedAllocation, AppliedPause, AppliedSessionStop } from './load-limit-records.js';
import {
  countedUnbounded,
  heldByForeignProfile,
  limitReservations,
  mayBeCharging,
  partlyUnboundEvses,
  unboundEvseDefaults,
} from './load-limit-reservations.js';
import {
  type AllocationResult,
  EPSILON_KW,
  type EvseSessionInfo,
  type HierarchyNode,
  LOAD_MANAGEMENT_CYCLE_MS,
  type LoadBalancingMode,
  type Phase,
  type PhaseLoad,
  type PlannedAllocationInput,
  type StationEvseInfo,
  type StationPowerInfo,
  type UnitBudgetInfo,
  type UnitEvseInfo,
  type ZoneLoad,
} from './load-management-model.js';
import { evenLoad, isZone, reserveAtLeast } from './load-management-zone.js';
import { type StationRate, takesCreditProfile } from './load-management-profiles.js';
import {
  chargingRateUnitFor,
  hasKnownAcEvse,
  hasOnlyDcEvses,
  provenRateUnit,
  sendRateUnit,
} from './load-management-rate-units.js';

export const ALL_PHASES: readonly Phase[] = ['L1', 'L2', 'L3'];

/**
 * The phases of a three-phase panel a circuit is connected to, from its
 * phaseConnections value (none: all three).
 */
export function getCircuitPhases(phaseConnections: string | null): Phase[] {
  if (phaseConnections == null || phaseConnections === 'L1L2L3') return ['L1', 'L2', 'L3'];
  const map: Record<string, Array<'L1' | 'L2' | 'L3'>> = {
    L1: ['L1'],
    L2: ['L2'],
    L3: ['L3'],
    L1L2: ['L1', 'L2'],
    L1L3: ['L1', 'L3'],
    L2L3: ['L2', 'L3'],
    L1L2L3: ['L1', 'L2', 'L3'],
  };
  return map[phaseConnections] ?? ['L1', 'L2', 'L3'];
}

/**
 * The phases a circuit loads below a three-phase panel, and the share of its
 * power each of them carries. Phase loads are in kW as phase current x phase
 * to neutral voltage, the unit of `perPhaseCapacityKw`. The current on each
 * conductor is P / (V x 1, sqrt(3) or 3) for 1, 2 or 3 conductor phases
 * (`conductorFactor`), so each phase carries P / conductorFactor(n): all of it
 * on one phase, P / sqrt(3) (not P / 2) on each of two phases, P / 3 on each of
 * three.
 *
 * `panelPhases` is the circuit's own panel. A circuit of a single-phase
 * sub-panel below a three-phase panel is counted with all of its power on
 * every phase: the CSMS does not know which phase feeds the sub-panel.
 */
export function circuitPhaseShare(
  phaseConnections: string | null,
  panelPhases: number,
): { phases: readonly Phase[]; share: number } {
  if (panelPhases !== 3) return { phases: ALL_PHASES, share: 1 };
  const phases = getCircuitPhases(phaseConnections);
  return { phases, share: 1 / conductorFactor(phases.length) };
}

/**
 * Share of a panel's own (unmanaged) load on each phase: balanced on a
 * three-phase panel, all of it on every phase for a single-phase sub-panel.
 */
export function panelOwnPhaseShare(panelPhases: number): number {
  return panelPhases === 3 ? 1 / 3 : 1;
}

/**
 * The phases of a three-phase `parent` a single-phase sub-panel loads, and the
 * share of its power each carries. Without phase connections (or below a
 * single-phase parent): all of it on every phase (conservative). With them:
 * the phase current x the parent's phase to neutral voltage, P x Vparent /
 * Vsub on each named phase, never less than the circuit rule
 * (1 / conductorFactor(n)), so a sub-panel voltage entered too high does not
 * hide load.
 */
export function subPanelPhaseShare(
  parent: HierarchyNode,
  child: HierarchyNode,
): { phases: readonly Phase[]; share: number } {
  if (parent.phases !== 3 || child.phases === 3 || child.phaseConnections == null) {
    return { phases: ALL_PHASES, share: 1 };
  }
  const phases = getCircuitPhases(child.phaseConnections);
  if (phases.length === 3) return { phases: ALL_PHASES, share: 1 };
  // A transformer of unknown secondary voltage has voltageV 0: full share.
  const byVoltage =
    child.voltageV > 0 && parent.voltageV > 0 ? parent.voltageV / child.voltageV : 1;
  return { phases, share: Math.min(1, Math.max(1 / conductorFactor(phases.length), byVoltage)) };
}

/**
 * Weight of a child's load in its single-phase panel's capacity check. A
 * circuit below the panel voltage (a 120 V branch of a 240 V split-phase
 * panel) draws its current from one leg, so P kW at 120 V loads that leg like
 * 2P kW at 240 V: weight Vpanel / Vcircuit. Every other child: 1. The
 * capacity (kW at the panel voltage) then bounds the current of each leg even
 * when every lower-voltage circuit sits on the same leg.
 */
export function legWeight(parent: HierarchyNode, child: HierarchyNode): number {
  if (parent.phases === 3 || child.type !== 'circuit') return 1;
  return child.voltageV > 0 && child.voltageV < parent.voltageV
    ? parent.voltageV / child.voltageV
    : 1;
}

/**
 * Whether `child` is a three-phase step-down transformer below a three-phase
 * `parent`: its secondary phase loads map onto the parent's phases through
 * `stepDownPrimaryPhases`. A three-phase sub-panel
 * directly below a three-phase panel keeps the 1:1 mapping.
 */
export function mapsThroughStepDown(parent: HierarchyNode, child: HierarchyNode): boolean {
  return child.type === 'transformer' && parent.phases === 3 && child.phases === 3;
}

/**
 * Per-phase load on the primary of a three-phase delta-wye step-down
 * transformer from the load on its secondary phases (derived, D16). A
 * secondary line to neutral load on phase a sits across one delta winding, so
 * it draws on two primary lines: in the per-phase unit of the hierarchy
 * (phase current x phase to neutral voltage) that is P / sqrt(3) on each of
 * them, the two-phase rule of `circuitPhaseShare`. Secondary L1, L2, L3 load
 * primary L1L2, L2L3, L3L1. A balanced load P counts 2 / (3 sqrt 3) = 0.385 P
 * on each primary phase instead of P / 3 (up to 15 percent high, the safe side).
 */
export function stepDownPrimaryPhases(secondary: PhaseLoad): PhaseLoad {
  const k = 1 / Math.sqrt(3);
  return {
    L1: (secondary.L1 + secondary.L3) * k,
    L2: (secondary.L1 + secondary.L2) * k,
    L3: (secondary.L2 + secondary.L3) * k,
  };
}

// The secondary phases of a step-down transformer that load each primary
// phase (the inverse of `stepDownPrimaryPhases`).
export const STEP_DOWN_SECONDARY_OF: Record<Phase, readonly Phase[]> = {
  L1: ['L1', 'L3'],
  L2: ['L1', 'L2'],
  L3: ['L2', 'L3'],
};

/**
 * Load of the node itself that no allocation can change, kW: its unmanaged
 * loads and the load of the batteries connected at it.
 */
export function ownFixedKw(node: HierarchyNode): number {
  return node.unmanagedLoadKw + (node.supplyLoadKw ?? 0) + (node.localGenerationKw ?? 0);
}

/**
 * Most a node can carry for what it feeds, kW: its capacity after the safety
 * margin plus its supply credit, and never more than its own loads plus what
 * its children can carry (a credit never raises a node past the limits of the
 * nodes below it). A circuit: its capacity.
 */
function feedCapacityKw(node: HierarchyNode): number {
  if (node.type === 'circuit') return node.maxContinuousKw;
  const own = node.maxContinuousKw - node.safetyMarginKw + (node.supplyCreditKw ?? 0);
  const fed = node.children.reduce((sum, child) => sum + feedCapacityKw(child), ownFixedKw(node));
  return Math.min(own, fed);
}

/**
 * Capacity of a panel or transformer for its stations and fixed loads, kW:
 * its capacity after the safety margin plus its supply credit, the credited
 * part never above what its children can carry (`feedCapacityKw`). Without a
 * credit: the capacity after the margin, unchanged.
 */
export function nodeCapacityKw(node: HierarchyNode): number {
  const base = node.maxContinuousKw - node.safetyMarginKw;
  const credit = node.supplyCreditKw ?? 0;
  if (credit <= 0) return base;
  const fed = node.children.reduce((sum, child) => sum + feedCapacityKw(child), ownFixedKw(node));
  return Math.min(base + credit, Math.max(base, fed));
}

/** The highest current an AC EVSE limit takes, A per phase (the tariff field's maximum). */
const EVSE_LIMIT_MAX_A = 500;
/** The demand of an AC EVSE without a rating, A per phase (a 22 kW Type 2 point). */
export const UNRATED_AC_EVSE_A = 32;
/** A session's draw counts toward its demand only once it has charged this long. */
export const EVSE_DEMAND_SETTLE_MS = 60_000;
/** A draw below this share of the limit it holds caps the session's demand. */
const EVSE_DEMAND_LOW_SHARE = 0.8;
/** A capped session keeps its cap while it draws below this share of it. */
const EVSE_DEMAND_KEEP_SHARE = 0.95;
/** Without measured current, a measured-draw cap is lifted once in every period to probe. */
export const EVSE_DEMAND_PROBE_PERIOD_MS = 10 * 60_000;
/** How long each probe lifts the cap: long enough for two meter readings at a 60 s interval. */
export const EVSE_DEMAND_PROBE_MS = 2 * 60_000;

/**
 * The measured current and the current limit of a session, A per phase, when
 * the station reports `Current.Import` per phase and the EVSE limit went in A.
 * Current does not depend on the supply voltage or the power factor, so the
 * cap compares it when it is known.
 */
export interface MeasuredCurrent {
  /** The highest measured phase current of the EVSE, A. */
  drawA?: number | null;
  /** The EVSE limit last sent in A per phase. */
  heldLimitA?: number | null;
}

/**
 * Whether the measured-draw cap is lifted at `nowMs` to probe the car: the
 * last `EVSE_DEMAND_PROBE_MS` of every `EVSE_DEMAND_PROBE_PERIOD_MS` after the
 * settle time, counted from the session start, so every worker agrees without
 * stored state. A real power draw read against a limit in kW at the nominal
 * voltage reads low at a lower supply voltage or power factor (220 V and PF
 * 0.99 on a 230 V limit read 94.7 percent), so without measured current the
 * keep rule alone could hold a car at its cap for good.
 */
export function measuredDemandProbing(startedAtMs: number, nowMs: number): boolean {
  const elapsed = nowMs - startedAtMs - EVSE_DEMAND_SETTLE_MS;
  if (elapsed < 0) return false;
  return (
    elapsed % EVSE_DEMAND_PROBE_PERIOD_MS >= EVSE_DEMAND_PROBE_PERIOD_MS - EVSE_DEMAND_PROBE_MS
  );
}

/**
 * The demand cap a session's measured draw sets, in kW (the plan measurement's
 * rule, owner finding M3): once the session has charged `EVSE_DEMAND_SETTLE_MS`
 * and holds an EVSE limit, a draw under 80 percent of that limit caps its
 * demand at the draw plus 10 percent (at least 1 kW above the draw), so the
 * power it does not use goes to the others. A session already held at such a
 * cap keeps it while it draws under 95 percent of it, and loses it once it
 * draws at the cap, so it is raised again. With measured current both shares
 * compare current against the current limit; without it the cap is lifted
 * during each probe window (`measuredDemandProbing`). Null: no cap.
 */
export function measuredDemandCapKw(
  session: EvseSessionInfo & MeasuredCurrent,
  nowMs: number,
): number | null {
  const draw = session.drawKw;
  const held = session.heldLimitKw;
  if (draw == null || held == null || !(held > 0) || !(draw >= 0)) return null;
  const startedAtMs = session.startedAt.getTime();
  if (nowMs - startedAtMs < EVSE_DEMAND_SETTLE_MS) return null;
  const cap = Math.max(draw * 1.1, draw + 1);
  const drawA = session.drawA;
  const heldA = session.heldLimitA;
  if (drawA != null && heldA != null && heldA > 0 && drawA >= 0) {
    if (drawA < heldA * EVSE_DEMAND_LOW_SHARE) return cap;
    if (held <= cap * 1.05 && drawA < heldA * EVSE_DEMAND_KEEP_SHARE) return Math.min(cap, held);
    return null;
  }
  if (measuredDemandProbing(startedAtMs, nowMs)) return null;
  if (draw < held * EVSE_DEMAND_LOW_SHARE) return cap;
  if (held <= cap * 1.05 && draw < held * EVSE_DEMAND_KEEP_SHARE) return Math.min(cap, held);
  return null;
}

/** The limit load management gives one charging EVSE of a station. */
export interface EvseLimitResult {
  sessionId: string;
  transactionId: string;
  evseNumber: number;
  unitId: string | null;
  kind: 'ac' | 'dc';
  /** A per phase for an AC session (0.1 A steps); null for DC. */
  limitA: number | null;
  /** The limit in kW (an AC limit at the circuit voltage and the session's phases). */
  limitKw: number;
  /** Phases the AC limit counts (numberPhases); null for DC. */
  phases: number | null;
  reason: LoadAllocationReason;
  paused: boolean;
  /** The EVSE phase (1 to 3) the single-phase car is sent to use; null: none (K01.FR.19, K01.FR.20). */
  phaseToUse?: number | null;
  /** When `phaseToUse` was first sent for the session, ms. */
  phaseToUseSinceMs?: number | null;
  /** The station refused or did not follow a phase choice for the session. */
  phaseToUseRefused?: boolean;
  /** The window the TxProfile asks the EV to keep its battery preconditioned in, ms (OCPP 2.1). */
  preconditioning?: { fromMs: number; toMs: number };
}

/**
 * How load management limits a station this cycle: per EVSE when the operator
 * chose it or an AC session has a tariff current limit, unless the station is
 * on connector defaults. A refused EVSE limit backs off like every refusal (R6).
 */
export function effectiveBalancingMode(station: StationPowerInfo): LoadBalancingMode {
  // A station on EVSE defaults is held by its TxDefaultProfiles, never TxProfiles.
  if (isEvseDefaultsMethod(station.limitMethod)) return 'station';
  if (station.balancingMode === 'evse') return 'evse';
  // Sessions the Priority strategy ranks apart need a limit each.
  if (station.tariffRanked === true) return 'evse';
  const capped = (station.sessions ?? []).some(
    (s) => s.kind === 'ac' && s.tariffMaxCurrentA != null,
  );
  return capped ? 'evse' : 'station';
}

const PHASES = ['L1', 'L2', 'L3'] as const;

/**
 * Voltage factor of a unit's current: a three-phase unit follows the circuit
 * conductors; a single-phase unit draws line to neutral, or line to line on a
 * two-conductor circuit.
 */
export function unitPhaseFactor(unitPhases: number | null, circuitPhases: number): number {
  if (unitPhases != null && unitPhases >= 3) return conductorFactor(circuitPhases);
  return circuitPhases === 2 ? conductorFactor(2) : 1;
}

/**
 * A unit budget is the rating of the box's fuse or breaker: load management
 * holds a continuous load to its Continuous Load (%) of it, like a circuit
 * (R11): the percent set on the box, else the site country default (80 in
 * North America and for an unknown country, 100 in IEC countries).
 */
export function unitContinuousPercent(budget: UnitBudgetInfo): number {
  return budget.continuousLoad?.percent ?? continuousLoad(null, null).percent;
}

/** The share of its rating a unit budget carries continuously, as a factor. */
export function unitContinuousFactor(budget: UnitBudgetInfo): number {
  return continuousRating(1, unitContinuousPercent(budget));
}

export function unitContinuousA(budget: UnitBudgetInfo): number | null {
  return budget.maxCurrentA == null
    ? null
    : continuousRating(budget.maxCurrentA, unitContinuousPercent(budget));
}

/** The continuous kW of a DC unit budget, at its Continuous Load (%). */
export function unitContinuousKw(budget: UnitBudgetInfo): number | null {
  return budget.maxPowerKw == null
    ? null
    : continuousRating(budget.maxPowerKw, unitContinuousPercent(budget));
}

/** The most a unit budget lets its EVSEs draw together in kW; null when it cannot be told. */
export function unitBudgetKw(
  budget: UnitBudgetInfo,
  voltageV: number | undefined,
  circuitPhases: number,
): number | null {
  if (budget.kind === 'dc') return unitContinuousKw(budget);
  const amps = unitContinuousA(budget);
  if (amps == null || voltageV == null || !(voltageV > 0)) return null;
  return (amps * voltageV * unitPhaseFactor(budget.phases, circuitPhases)) / 1000;
}

function floorTenth(value: number): number {
  return Math.floor(value * 10 + 1e-6) / 10;
}

/** The phases a session charges on: its known phases, else every phase of the circuit. */
export function sessionPhaseLabels(session: EvseSessionInfo, circuitPhases: number): string[] {
  const circuit = PHASES.slice(0, Math.max(1, Math.min(3, circuitPhases)));
  if (circuitPhases < 3 || phaseCountOf(session.phases) == null) return [...circuit];
  return circuit.filter((p) => session.phases?.includes(p) === true);
}

/**
 * How much of a station's allocation its sessions can receive: an allocation
 * spread evenly over a three-phase circuit reaches the sessions only on the
 * phases they charge on (a one-phase car gets a third), shared on a phase
 * they share (`deliveredShare`). 1 when the limit
 * counts in full on every phase, on a circuit of fewer than three phases, or
 * with a DC session.
 */
export function sessionShareOfAllocation(
  station: Pick<StationPowerInfo, 'sessions' | 'circuitPhases'>,
  countedInFull = false,
): number {
  const sessions = station.sessions ?? [];
  const circuitPhases = station.circuitPhases ?? 1;
  if (countedInFull || circuitPhases < 3 || sessions.length === 0) return 1;
  if (sessions.some((s) => s.kind !== 'ac')) return 1;
  return deliveredShare(sessions, circuitPhases);
}

/**
 * The share of a limit spread evenly over three phases that its sessions
 * receive: the station shares each phase evenly between the sessions on it,
 * and a car draws the same current on each of its phases, so each session
 * gets its smallest share. Sessions known only by their phase count (wiring
 * not aligned) are placed from L1, where they overlap the most.
 */
export function deliveredShare(
  sessions: readonly EvseSessionInfo[],
  circuitPhases: number,
): number {
  if (sessions.length === 0) return 1;
  const aligned = sessions.every((s) => phaseCountOf(s.phases) != null);
  const phasesOf = (s: EvseSessionInfo): string[] => {
    if (aligned) return sessionPhaseLabels(s, circuitPhases);
    const count = phaseCountOf(s.phases) ?? phaseCountOf(s.measuredPhases ?? null) ?? 3;
    return PHASES.slice(0, Math.min(3, count));
  };
  const onPhase = new Map<string, number>();
  for (const s of sessions) for (const p of phasesOf(s)) onPhase.set(p, (onPhase.get(p) ?? 0) + 1);
  let share = 0;
  for (const s of sessions) {
    const phases = phasesOf(s);
    share += Math.min(...phases.map((p) => 1 / (onPhase.get(p) ?? 1))) * phases.length;
  }
  return Math.min(1, share / 3);
}

/**
 * A session's 6 A floor under a W limit on a three-phase circuit, kW: 6 A on
 * each of its phases, on one phase when they are unknown (lead decision
 * 2026-11-27). A W limit counts in full on every phase, so one phase's floor
 * bounds a car of any phase count.
 */
export function wattSessionFloorKw(
  session: Pick<EvseSessionInfo, 'phases' | 'measuredPhases'> | undefined,
  voltageV: number,
): number {
  const count =
    phaseCountOf(session?.phases ?? null) ?? phaseCountOf(session?.measuredPhases ?? null) ?? 1;
  return (AC_MIN_CURRENT_A * voltageV * count) / 1000;
}

/**
 * The kW a station must be given so each of its AC sessions gets 6 A on the
 * phases it charges on, counted the way the hierarchy counts the station; its
 * DC sessions share the limit at the same current. A
 * limit counted in full on every phase (a W limit, a single-phase charger)
 * needs each session's own 6 A power. Otherwise on a three-phase circuit the
 * allocation spreads evenly over the phases, so it is three times the busiest
 * phase's floor; else 6 A per session on the circuit's conductors. 0 without
 * an AC session or a circuit voltage.
 */
export function acSessionFloorKw(
  station: Pick<StationPowerInfo, 'sessions' | 'circuitVoltageV' | 'circuitPhases'>,
  countedInFull = false,
  inW = false,
): number {
  const voltageV = station.circuitVoltageV;
  const sessions = station.sessions ?? [];
  const ac = sessions.filter((s) => s.kind === 'ac');
  if (ac.length === 0 || voltageV == null || !(voltageV > 0)) return 0;
  // The station shares one limit between all its sessions, a DC session too
  // (its rectifier draws on every phase), so each needs 6 A for the AC ones
  // to reach theirs.
  const dc = sessions.filter((s) => s.kind !== 'ac');
  const circuitPhases = station.circuitPhases ?? 1;
  const dcPhases = (s: EvseSessionInfo): number => sessionPhaseLabels(s, circuitPhases).length;
  const dcFullKw = dc.reduce(
    (sum, s) => sum + (AC_MIN_CURRENT_A * voltageV * dcPhases(s)) / 1000,
    0,
  );
  if (countedInFull && inW && circuitPhases >= 3) {
    return ac.reduce((sum, s) => sum + wattSessionFloorKw(s, voltageV), 0) + dcFullKw;
  }
  if (countedInFull) {
    // Only the phase count matters here: the measured count when the phases
    // could not be aligned to the panel, else all the circuit's phases.
    const count = (s: EvseSessionInfo): number =>
      circuitPhases < 3
        ? sessionPhaseLabels(s, circuitPhases).length
        : (phaseCountOf(s.phases) ?? phaseCountOf(s.measuredPhases ?? null) ?? circuitPhases);
    return (
      ac.reduce((sum, s) => sum + (AC_MIN_CURRENT_A * voltageV * count(s)) / 1000, 0) + dcFullKw
    );
  }
  if (circuitPhases < 3) {
    return (ac.length + dc.length) * acMinimumKw(voltageV, circuitPhases);
  }
  const perPhase = new Map<string, number>();
  for (const s of sessions) {
    for (const p of sessionPhaseLabels(s, circuitPhases)) {
      perPhase.set(p, (perPhase.get(p) ?? 0) + AC_MIN_CURRENT_A);
    }
  }
  return (3 * Math.max(0, ...perPhase.values()) * voltageV) / 1000;
}

/**
 * How a station limited per EVSE on a three-phase circuit splits its
 * allocation over the phases: each AC session
 * asks for its highest current (tariff limit, EVSE rating) on each phase it
 * charges on, and a phase takes the share of the station's power its demand
 * holds. Null for a balanced station (every session on all three phases, or
 * phases not known), a DC session, a station limited as a whole or a circuit
 * of fewer phases: those keep an even spread (P / 3 per phase). The cycle
 * applies it only to a station alone on its circuit (`withPhaseWeights`).
 */
export function stationPhaseWeights(station: StationPowerInfo): PhaseLoad | null {
  if (effectiveBalancingMode(station) !== 'evse') return null;
  if ((station.circuitPhases ?? 1) < 3) return null;
  const sessions = station.sessions ?? [];
  if (sessions.length === 0 || sessions.some((s) => s.kind !== 'ac')) return null;
  const voltageV = station.circuitVoltageV;
  const demand: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
  for (const s of sessions) {
    const labels = sessionPhaseLabels(s, 3) as (keyof PhaseLoad)[];
    const ratingA =
      s.ratingA ??
      (s.ratingKw != null && voltageV != null && voltageV > 0
        ? (s.ratingKw * 1000) / (voltageV * labels.length)
        : UNRATED_AC_EVSE_A);
    const level = Math.min(
      s.tariffMaxCurrentA ?? Number.POSITIVE_INFINITY,
      ratingA,
      EVSE_LIMIT_MAX_A,
    );
    for (const p of labels) demand[p] += Math.max(0, level);
  }
  const total = demand.L1 + demand.L2 + demand.L3;
  if (!(total > 0)) return null;
  if (demand.L1 === demand.L2 && demand.L2 === demand.L3) return null;
  return { L1: demand.L1 / total, L2: demand.L2 / total, L3: demand.L3 / total };
}

/**
 * The watts of a station limit profile: the allocation, or for a station
 * split per phase three times its highest phase, so the station's own even
 * spread of a W or A limit (K01.FR.50) leaves that phase its share. The EVSE
 * limits hold every session within its phase share.
 */
export function stationProfileWatts(
  allocationKw: number,
  weights: PhaseLoad | null | undefined,
): number {
  // Rounded down (a limit is never sent above the allocation), past float noise:
  // 3.68 kW is 3680 W, not 3679.
  if (weights == null) return Math.floor(allocationKw * 1000 + 1e-6);
  const top = Math.max(weights.L1, weights.L2, weights.L3);
  return Math.floor(allocationKw * 1000 * 3 * top + 1e-6);
}

/**
 * Splits a station's allocation between its charging EVSEs (`allocateEvseLimits`):
 * per phase in A when every session is AC on a circuit of two or three
 * conductor phases (or the station takes A), else in one kW budget with AC
 * levels converted at the circuit voltage. Each AC session is held to its
 * tariff limit and its EVSE rating, the sessions of a unit with a budget to
 * that budget together, and each AC session gets at least 6 A (floors that do
 * not fit pause a session before this split, R3); a DC session gets a kW share. Empty without a circuit
 * voltage or a session: the station limit alone applies.
 */
export function computeEvseLimits(
  station: StationPowerInfo,
  allocationKw: number,
  rate: StationRate | undefined,
  strategy: EvseLimitStrategy = 'equal_share',
  phaseWeights: PhaseLoad | null,
  nowMs: number,
): EvseLimitResult[] {
  const voltageV = rate?.voltageV ?? station.circuitVoltageV;
  const circuitPhases = rate?.phases ?? station.circuitPhases ?? 1;
  const boxOf = new Map((station.unitBudgets ?? []).map((b) => [b.unitId, b]));
  // A session of unknown phases in a single-phase box charges on the box's one phase.
  const sessions = (station.sessions ?? []).map((s) => {
    const box = s.unitId != null ? boxOf.get(s.unitId) : undefined;
    const onOnePhase = box?.kind === 'ac' && unitPhaseFactor(box.phases, circuitPhases) !== 3;
    return onOnePhase && s.kind === 'ac' && phaseCountOf(s.phases) == null
      ? { ...s, measuredPhases: s.measuredPhases ?? 'L1' }
      : s;
  });
  if (sessions.length === 0 || voltageV == null || !(voltageV > 0)) return [];
  const allocation = Math.max(0, allocationKw);
  const hasDc = sessions.some((s) => s.kind === 'dc');
  const perPhase = !hasDc && (circuitPhases >= 2 || rate?.rateUnit === 'A');

  // The phases a session charges on: aligned to the panel, else as the station measured them.
  const phaseCount = (s: EvseSessionInfo): number | null =>
    phaseCountOf(s.phases) ?? phaseCountOf(s.measuredPhases ?? null);
  const phaseFactor = (s: EvseSessionInfo): number => {
    const count = phaseCount(s);
    return circuitPhases >= 3 && count != null ? count : conductorFactor(circuitPhases);
  };
  // An AC limit goes out in W when the station takes W only (K01.FR.50). A W
  // limit for a session of unknown phases may all land on one phase, so each
  // phase and box counts the whole of it (the single-phase worst case).
  const units = station.supportedRateUnits ?? [];
  const acInW = units.length > 0 && !units.includes('A');
  const worstCase = (s: EvseSessionInfo): number =>
    acInW && circuitPhases >= 3 && phaseCount(s) == null ? conductorFactor(circuitPhases) : 1;
  const kwPerAmp = (s: EvseSessionInfo): number => (voltageV * phaseFactor(s)) / 1000;

  const weights = perPhase && circuitPhases >= 3 ? phaseWeights : null;
  // A W limit on a three-phase circuit is counted in full on every phase (it
  // bounds the total only), so any one phase may carry all of it.
  const inFull = circuitPhases >= 3 && (station.rateUnit === 'W' || station.heldWattLimit === true);
  const constraints: EvseConstraint[] = perPhase
    ? PHASES.slice(0, Math.max(1, Math.min(3, circuitPhases))).map((p) => ({
        id: `station:${p}`,
        capacity: inFull
          ? (allocation * 1000) / voltageV
          : weights != null
            ? (allocation * 1000 * weights[p]) / voltageV
            : (allocation * 1000) / (voltageV * conductorFactor(circuitPhases)),
      }))
    : [{ id: 'station:kw', capacity: allocation }];
  // The W limit still bounds the total, so the sessions together stay within it.
  if (perPhase && inFull) constraints.push({ id: 'station:kw', capacity: allocation });

  const budgets = new Map((station.unitBudgets ?? []).map((b) => [b.unitId, b]));
  const unitPhaseIds = (budget: UnitBudgetInfo, s: EvseSessionInfo): string[] =>
    budget.phases != null && budget.phases >= 3
      ? sessionPhaseLabels(s, circuitPhases).map((p) => `unit:${budget.unitId}:${p}`)
      : [`unit:${budget.unitId}:L1`];
  const usedUnits = new Set<string>();
  for (const s of sessions) {
    if (s.unitId != null && budgets.has(s.unitId)) usedUnits.add(s.unitId);
  }
  for (const unitId of usedUnits) {
    const budget = budgets.get(unitId);
    if (budget == null) continue;
    if (budget.kind === 'dc') {
      const kw = unitContinuousKw(budget);
      if (kw != null) constraints.push({ id: `unit:${unitId}:kw`, capacity: kw });
      continue;
    }
    const amps = unitContinuousA(budget);
    if (amps == null) continue;
    const labels = budget.phases != null && budget.phases >= 3 ? PHASES : (['L1'] as const);
    for (const p of labels) {
      constraints.push({ id: `unit:${unitId}:${p}`, capacity: amps });
    }
  }
  const unitWeights = (s: EvseSessionInfo): Record<string, number> => {
    const budget = s.unitId != null ? budgets.get(s.unitId) : undefined;
    if (budget == null) return {};
    if (budget.kind === 'dc') {
      if (budget.maxPowerKw == null) return {};
      return { [`unit:${budget.unitId}:kw`]: s.kind === 'dc' ? 1 : kwPerAmp(s) };
    }
    if (budget.maxCurrentA == null) return {};
    const perLevel =
      s.kind === 'dc'
        ? 1000 / (voltageV * unitPhaseFactor(budget.phases, circuitPhases))
        : worstCase(s);
    return Object.fromEntries(unitPhaseIds(budget, s).map((id) => [id, perLevel]));
  };

  const tariffBound = new Map<string, boolean>();
  const drawBound = new Map<string, boolean>();
  // The depot plan's slot power and the EV's ISO 15118 limit, which the station
  // gets in this TxProfile only (one TxProfile per session, K01.FR.06).
  const ownCapOf = (s: EvseSessionInfo): { kw: number; reason: LoadAllocationReason } | null => {
    let cap: { kw: number; reason: LoadAllocationReason } | null = null;
    for (const [kw, reason] of [
      [s.planKw, 'depot_plan'],
      [s.evNeedsKw, 'connector_max'],
    ] as const) {
      if (kw == null || !Number.isFinite(kw) || kw < 0) continue;
      if (cap == null || kw < cap.kw) cap = { kw, reason };
    }
    return cap;
  };
  const ownBound = new Map<string, LoadAllocationReason>();
  const demands: EvseDemand[] = sessions.map((s, index) => {
    const drawCapKw = measuredDemandCapKw(s, nowMs);
    const own = ownCapOf(s);
    if (s.kind === 'dc') {
      const rating = s.ratingKw ?? Number.POSITIVE_INFINITY;
      const level = Math.min(rating, allocation, own?.kw ?? Number.POSITIVE_INFINITY);
      if (own != null && own.kw <= Math.min(rating, allocation))
        ownBound.set(s.sessionId, own.reason);
      drawBound.set(s.sessionId, drawCapKw != null && drawCapKw < level);
      return {
        key: s.sessionId,
        kind: 'dc',
        maxLevel: drawCapKw != null ? Math.min(level, drawCapKw) : level,
        weights: { 'station:kw': 1, ...unitWeights(s) },
        priority: strategy === 'priority_based' ? s.tariffLoadPriority : station.loadPriority,
        order: index,
      };
    }
    const ratingA = s.ratingA ?? (s.ratingKw != null ? s.ratingKw / kwPerAmp(s) : null);
    const tariffA = s.tariffMaxCurrentA;
    // Never below 6 A: an AC session held by its plan or its EV keeps its floor (the
    // station limit, the sum of the plan, holds the station; a pause is decided before, R3).
    const ownA = own != null ? Math.max(AC_MIN_CURRENT_A, own.kw / kwPerAmp(s)) : null;
    const maxLevel = Math.min(
      tariffA ?? Number.POSITIVE_INFINITY,
      ratingA ?? Number.POSITIVE_INFINITY,
      ownA ?? Number.POSITIVE_INFINITY,
      EVSE_LIMIT_MAX_A,
    );
    tariffBound.set(s.sessionId, tariffA != null && tariffA <= maxLevel);
    if (own != null && ownA != null && ownA <= maxLevel && !(tariffA != null && tariffA < ownA)) {
      ownBound.set(s.sessionId, own.reason);
    }
    // Never below 6 A: the minimum share of an AC session stays its to take.
    const drawCapA = drawCapKw != null ? Math.max(6, drawCapKw / kwPerAmp(s)) : null;
    drawBound.set(s.sessionId, drawCapA != null && drawCapA < maxLevel);
    const weights: Record<string, number> = {
      ...(perPhase
        ? Object.fromEntries(
            sessionPhaseLabels(s, circuitPhases).map((p) => [`station:${p}`, worstCase(s)]),
          )
        : { 'station:kw': kwPerAmp(s) }),
      ...(perPhase && inFull ? { 'station:kw': kwPerAmp(s) } : {}),
      ...unitWeights(s),
    };
    return {
      key: s.sessionId,
      kind: 'ac',
      maxLevel: drawCapA != null ? Math.min(maxLevel, drawCapA) : maxLevel,
      weights,
      priority: strategy === 'priority_based' ? s.tariffLoadPriority : station.loadPriority,
      order: index,
    };
  });

  const limits = allocateEvseLimits({ constraints, demands, strategy });
  return sessions.map((s) => {
    const limit = limits.get(s.sessionId);
    const level = limit?.level ?? 0;
    const reason: LoadAllocationReason =
      limit == null || limit.limitedBy === 'ac_min_pause'
        ? 'station_share'
        : limit.limitedBy === 'own_max'
          ? drawBound.get(s.sessionId) === true
            ? 'measured_draw'
            : ownBound.get(s.sessionId) != null
              ? (ownBound.get(s.sessionId) as LoadAllocationReason)
              : tariffBound.get(s.sessionId) === true
                ? 'tariff_limit'
                : 'connector_max'
          : limit.constraintId?.startsWith('unit:') === true
            ? 'unit_budget'
            : 'station_share';
    if (s.kind === 'dc') {
      return {
        sessionId: s.sessionId,
        transactionId: s.transactionId,
        evseNumber: s.evseNumber,
        unitId: s.unitId,
        kind: 'dc',
        limitA: null,
        limitKw: level,
        phases: null,
        reason: limit == null ? 'station_share' : reason,
        paused: false,
        ...(s.preconditioning != null ? { preconditioning: { ...s.preconditioning } } : {}),
      };
    }
    const limitA = Math.max(AC_MIN_CURRENT_A, floorTenth(level));
    const phases = circuitPhases >= 3 ? (phaseCount(s) ?? 3) : 1;
    // phaseToUse only with numberPhases 1 (K01.FR.19).
    const phaseToUse = phases === 1 && s.phaseToUse != null ? s.phaseToUse : null;
    return {
      ...(phaseToUse != null ? { phaseToUse, phaseToUseSinceMs: s.phaseToUseSinceMs ?? null } : {}),
      ...(s.phaseToUseRefused === true ? { phaseToUseRefused: true } : {}),
      ...(s.preconditioning != null ? { preconditioning: { ...s.preconditioning } } : {}),
      sessionId: s.sessionId,
      transactionId: s.transactionId,
      evseNumber: s.evseNumber,
      unitId: s.unitId,
      kind: 'ac',
      limitA,
      limitKw: (limitA * voltageV * phaseFactor(s)) / 1000,
      phases,
      reason,
      paused: false,
    };
  });
}

/** The station-wide cap of one station's unit boxes for a cycle (`unitBoxPlan`). */
export interface UnitBoxPlan {
  /** The most the station limit may be (the smallest box that may pass its budget), kW; null: none. */
  capKw: number | null;
  /**
   * The least any box that may pass its budget delivers to its sessions, kW at 80 percent of its budget on the phases
   * those sessions charge on (`boxDeliveredKw`).
   */
  capBoxKw: number | null;
  /**
   * False when a box that may pass its budget cannot carry the 6 A floors of
   * its own sessions (`boxDeliveredKw`), the station's session floors pass the
   * box cap its one station limit reaches (`capKw`: sessions outside the box
   * count too), or the boxes together cannot carry the station's own minimum
   * while every session charges in one: the station is short and sessions are
   * paused until the floors fit (R3).
   */
  carriesMinimum: boolean;
}

/**
 * True when unit box `budget` may carry more than its continuous limit: the
 * ratings of its EVSEs (`evses`, the box's own) together pass it (an unrated
 * DC EVSE counts as unlimited). A box without a budget or an EVSE never does.
 * The current rating of a DC EVSE is its output: against an AC budget it counts
 * at least at what its kW rating draws from the phases of the box.
 */
export function boxMayPassBudget(
  budget: UnitBudgetInfo,
  evses: readonly UnitEvseInfo[],
  supply: { voltageV: number; circuitPhases: number },
): boolean {
  const budgetUnits = budget.kind === 'dc' ? unitContinuousKw(budget) : unitContinuousA(budget);
  if (budgetUnits == null || evses.length === 0) return false;
  const kwPerAmp = (supply.voltageV * unitPhaseFactor(budget.phases, supply.circuitPhases)) / 1000;
  const rating = (e: UnitEvseInfo): number => {
    const kw = e.ratingKw ?? Number.POSITIVE_INFINITY;
    if (budget.kind === 'dc') return kw;
    return e.kind === 'dc' ? Math.max(e.ratingA, kw / kwPerAmp) : e.ratingA;
  };
  const ratings = evses.reduce((sum, e) => sum + rating(e), 0);
  return ratings > budgetUnits + 1e-9;
}

/**
 * The unit box cap of one station on a station limit (I2): it is sent at most
 * a box budget as its station limit while that box may carry more than its
 * budget: its EVSE ratings together pass it. `floorsKw` is the station's
 * session floors in the terms its limit goes out in. A station on EVSE Default
 * Limits is held per EVSE instead (`evseDefaultLimits`); one balanced per EVSE
 * whose method is unconfirmed runs on one station limit and is held here.
 */
export function unitBoxPlan(
  station: StationPowerInfo,
  rate: StationRate | undefined,
  floorsKw: number,
): UnitBoxPlan {
  const voltageV = rate?.voltageV ?? station.circuitVoltageV ?? 230;
  let capKw: number | null = null;
  let capBoxKw: number | null = null;
  let carriesMinimum = true;
  let boxedKw = 0;
  const boxedEvses = new Set<number>();
  for (const budget of station.unitBudgets ?? []) {
    const evses = (station.unitEvses ?? []).filter((e) => e.unitId === budget.unitId);
    const circuitPhases = rate?.phases ?? station.circuitPhases ?? 1;
    if (!boxMayPassBudget(budget, evses, { voltageV, circuitPhases })) continue;
    const boxKw = boxDeliveredKw(budget, station, evses, voltageV, circuitPhases);
    if (boxKw != null && (capBoxKw == null || boxKw < capBoxKw)) capBoxKw = boxKw;
    if (boxKw != null) {
      const numbers = new Set(evses.map((e) => e.evseNumber));
      const onOnePhase =
        budget.kind === 'ac' && unitPhaseFactor(budget.phases, circuitPhases) !== 3;
      // A single-phase box carries each of its sessions on its one phase, whatever the car.
      const boxSessions = (station.sessions ?? [])
        .filter((s) => numbers.has(s.evseNumber))
        .map((s) => (onOnePhase ? { ...s, phases: 'L1', measuredPhases: 'L1' } : s));
      const needKw = acSessionFloorKw({ ...station, sessions: boxSessions }, true);
      if (boxKw < needKw - 1e-6) carriesMinimum = false;
      boxedKw += boxKw;
      for (const n of numbers) boxedEvses.add(n);
    }
    const kw = unitBoxKw(budget, station, rate);
    if (kw != null && (capKw == null || kw < capKw)) capKw = kw;
  }
  // One station limit reaches every box: the floors of all the station's sessions,
  // in the terms the limit goes out in (`floorsKw`), must fit the smallest cap (I2, R3).
  if (capKw != null && floorsKw > capKw + 1e-6) carriesMinimum = false;
  // The own minimum is the station's: only boxes holding every session bound it.
  const sessions = station.sessions ?? [];
  const own = Math.max(0, station.minPowerKw);
  const ownKw = station.maxPowerKw > 0 ? Math.min(own, station.maxPowerKw) : own;
  if (
    sessions.length > 0 &&
    sessions.every((s) => boxedEvses.has(s.evseNumber)) &&
    boxedKw < ownKw - 1e-6
  ) {
    carriesMinimum = false;
  }
  return {
    capKw,
    capBoxKw,
    carriesMinimum,
  };
}

/**
 * What a unit box delivers to the sessions on it, kW at 80 percent of its
 * budget: a three-phase box gives each phase its budget, so its sessions get
 * it only on the phases they charge on (two single-phase cars on L1 share one
 * phase's budget), each session at its smallest share of a phase it charges
 * on; with the wiring unknown, sessions overlap from L1. A box without a session
 * counts on all its phases.
 */
function boxDeliveredKw(
  budget: UnitBudgetInfo,
  station: StationPowerInfo,
  evses: ReadonlyArray<{ evseNumber: number }>,
  voltageV: number,
  circuitPhases: number,
): number | null {
  const kw = unitBudgetKw(budget, voltageV, circuitPhases);
  if (kw == null || budget.kind === 'dc' || unitPhaseFactor(budget.phases, circuitPhases) !== 3) {
    return kw;
  }
  const numbers = new Set(evses.map((e) => e.evseNumber));
  const sessions = (station.sessions ?? []).filter((s) => numbers.has(s.evseNumber));
  if (sessions.length === 0) return kw;
  return kw * deliveredShare(sessions, circuitPhases);
}

/**
 * One unit box in the station's limit terms, kW at 80 percent of its budget.
 * An A limit bounds every phase current, so the box budget is the station's A
 * limit, in kW at the station's phases (a single-phase box on a three-phase
 * station too); a W limit bounds the total only, so an AC box takes its
 * single-phase worst case (budget x circuit voltage). A DC-only station that
 * takes A as well keeps what an A limit gave it: its EVSEs draw evenly from the
 * phases the box has. One that never took A stays at the worst case.
 */
export function unitBoxKw(
  budget: UnitBudgetInfo,
  station: StationPowerInfo,
  rate: StationRate | undefined,
): number | null {
  const voltageV = rate?.voltageV ?? station.circuitVoltageV;
  const phases = rate?.phases ?? station.circuitPhases ?? 1;
  if (budget.kind === 'dc') return unitBudgetKw(budget, voltageV, phases);
  const amps = unitContinuousA(budget);
  if (amps == null || voltageV == null || !(voltageV > 0)) return null;
  if ((rate?.rateUnit ?? station.rateUnit) === 'W') {
    return hasOnlyDcEvses(station) && evseDefaultsRateUnit(station) === 'A'
      ? unitBudgetKw(budget, voltageV, phases)
      : (amps * voltageV) / 1000;
  }
  return (amps * voltageV * conductorFactor(phases)) / 1000;
}

/** A node whose busiest phase cannot carry a station's minimum. */
export interface PhaseFitProblem {
  nodeId: string;
  nodeName: string;
  nodeType: HierarchyNode['type'] | 'unit';
  /** What one phase of the node carries, kW. */
  perPhaseKw: number;
}

/** What one phase of `node` carries, kW: its continuous capacity over its conductor phases. */
export function nodePerPhaseKw(node: HierarchyNode): number {
  if (node.perPhaseCapacityKw != null) return node.perPhaseCapacityKw;
  return node.maxContinuousKw / nodePhases(node);
}

function nodePhases(node: HierarchyNode): number {
  return node.type === 'circuit'
    ? circuitConductorPhases(node.phaseConnections, node.phases)
    : Math.max(1, node.phases);
}

/** A stored minimum power as it counts: at most the known maximum power of its station (`ownMinimumKw`). */
function countedMinimumKw(station: Pick<StationPowerInfo, 'configuredMinPowerKw' | 'maxPowerKw'>) {
  const kw = Math.max(0, station.configuredMinPowerKw ?? 0);
  return station.maxPowerKw > 0 ? Math.min(kw, station.maxPowerKw) : kw;
}

/** The DC minimums of the stations under `node` other than `exceptId`, kW. */
function otherDcMinimumsKw(node: HierarchyNode, exceptId: string): number {
  let sum = 0;
  for (const s of node.stations) {
    if (s.id !== exceptId && s.hasDcEvse === true) sum += countedMinimumKw(s);
  }
  for (const child of node.children) sum += otherDcMinimumsKw(child, exceptId);
  return sum;
}

function pathTo(nodes: readonly HierarchyNode[], stationId: string): HierarchyNode[] | null {
  for (const node of nodes) {
    if (node.stations.some((s) => s.id === stationId)) return [node];
    const below = pathTo(node.children, stationId);
    if (below != null) return [node, ...below];
  }
  return null;
}

/**
 * The minimum power a station is held at: it
 * applies to DC EVSEs only, so 0 on a station without one, and on a mixed
 * station 0 while it charges with no DC session (an AC session keeps its 6 A floor).
 */
export function dcMinimumPowerKw(
  storedKw: number,
  hasDcEvse: boolean,
  sessions: readonly Pick<EvseSessionInfo, 'kind'>[],
): number {
  if (!hasDcEvse || !(storedKw > 0)) return 0;
  if (sessions.length > 0 && !sessions.some((s) => s.kind === 'dc')) return 0;
  return storedKw;
}

/**
 * Why a DC minimum power of `kw` cannot be saved for `station`:
 * `no_dc` for a station without a DC EVSE, `station_max` above the known
 * maximum power of the station (`maxPowerKw`, 0: not known), else the
 * tightest circuit, panel, transformer or DC unit box whose continuous
 * capacity it does not fit, together with the DC minimums of the other
 * stations under that node, a DC charger drawing it evenly over the node's
 * phases; null when it fits. A station on no circuit is checked for its boxes only.
 */
export function dcMinimumSaveProblem(
  roots: readonly HierarchyNode[],
  station: Pick<StationPowerInfo, 'id' | 'hasDcEvse' | 'unitBudgets' | 'maxPowerKw'>,
  kw: number,
):
  | { kind: 'no_dc' }
  | { kind: 'station_max'; maxKw: number }
  | ({ kind: 'capacity'; capacityKw: number } & PhaseFitProblem)
  | null {
  if (station.hasDcEvse !== true) return { kind: 'no_dc' };
  if (station.maxPowerKw > 0 && kw > station.maxPowerKw + EPSILON_KW) {
    return { kind: 'station_max', maxKw: station.maxPowerKw };
  }
  const problems: Array<PhaseFitProblem & { capacityKw: number }> = [];
  const consider = (problem: PhaseFitProblem & { capacityKw: number }): void => {
    problems.push(problem);
  };
  for (const node of pathTo(roots, station.id) ?? []) {
    const perPhaseKw = nodePerPhaseKw(node);
    // Summed with the DC minimums of every other station under the node.
    const totalKw = kw + otherDcMinimumsKw(node, station.id);
    if (totalKw / nodePhases(node) > perPhaseKw + EPSILON_KW) {
      consider({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        perPhaseKw,
        capacityKw: perPhaseKw * nodePhases(node),
      });
    }
  }
  for (const budget of station.unitBudgets ?? []) {
    const boxKw = budget.kind === 'dc' ? unitContinuousKw(budget) : null;
    if (boxKw != null && kw > boxKw + EPSILON_KW) {
      consider({
        nodeId: budget.unitId,
        nodeName: budget.unitName ?? budget.unitId,
        nodeType: 'unit',
        perPhaseKw: boxKw,
        capacityKw: boxKw,
      });
    }
  }
  const [found] = problems.sort((a, b) => a.capacityKw - b.capacityKw);
  return found == null ? null : { kind: 'capacity', ...found };
}

const EPSILON = 1e-9;

/** The limit method load management uses for a station: its confirmed one, else one station limit. */
export function effectiveLimitMethod(
  station: Pick<StationPowerInfo, 'limitMethod'>,
): LoadLimitMethod {
  return station.limitMethod ?? 'station_max';
}

/**
 * The unit of an AC connector default: A once the station accepted A, else the
 * station limit rule (`chargingRateUnitFor`): A when it reports A, or reports no
 * unit and has a typed AC connector; W otherwise, so an EVSE with no typed
 * connector (possibly DC, which may apply A to its output current) is bounded in W.
 */
export function evseDefaultsRateUnit(
  station: Pick<StationPowerInfo, 'supportedRateUnits' | 'provenRateUnits' | 'stationEvses'>,
): 'A' | 'W' {
  // Any accepted A counts here, on a DC-only station too: only its station limit moved to W.
  if (station.provenRateUnits?.includes('A') === true) return 'A';
  return chargingRateUnitFor(station.supportedRateUnits ?? [], hasKnownAcEvse(station));
}

/** True for a station held to its allocation by EVSE defaults (safety spec I8). */
export function onEvseDefaultsMethod(station: Pick<StationPowerInfo, 'limitMethod'>): boolean {
  return isEvseDefaultsMethod(effectiveLimitMethod(station));
}

interface Slot {
  evse: StationEvseInfo;
  /** kW per A on every phase of the circuit (AC); null for DC. */
  perA: number | null;
  capKw: number;
  kw: number;
  boxKey: string | null;
  /**
   * What one kW of this EVSE takes from its box, in the box's terms: 1, and more for a
   * DC EVSE in a box of fewer phases than the circuit (its W limit all goes through them).
   */
  boxWeight: number;
  session: boolean;
  /** Its 6 A floor in the default's terms: a W default of a single-phase box reaches one phase. */
  floorKw: number;
  /** Its car's latest reading in the box's terms: what a paused car counts at in its box. */
  readingKw: number;
  /** What holds the EVSE below its rating: its tariff, the depot plan or the EV's own needs. */
  cappedBy: 'tariff_limit' | 'depot_plan' | 'connector_max' | null;
  /** Its session's tariff load priority; the default without a session. */
  tariffPriority: number;
}

interface DefaultSlots {
  slots: Slot[];
  /** What each unit box may still carry, in the default's terms. */
  boxLeft: Map<string, number>;
  acInW: boolean;
}

/** The EVSE slots of a station on the connector method and its box room; null without a circuit voltage. */
function defaultSlots(
  station: StationPowerInfo,
  rate: StationRate | undefined,
): DefaultSlots | null {
  const voltageV = rate?.voltageV ?? station.circuitVoltageV;
  if (voltageV == null || !(voltageV > 0)) return null;
  const phases = rate?.phases ?? station.circuitPhases ?? 1;
  const perA = (voltageV * conductorFactor(phases)) / 1000;
  const sessions = new Map((station.sessions ?? []).map((s) => [s.evseNumber, s]));
  const acInW = evseDefaultsRateUnit(station) === 'W';
  // A W default bounds the total only: a single-phase car may draw all of it on one phase.
  const boxPerA = acInW ? voltageV / 1000 : perA;
  const budgets = new Map((station.unitBudgets ?? []).map((b) => [b.unitId, b]));
  const boxLeft = new Map<string, number>();
  for (const budget of budgets.values()) {
    const units = budget.kind === 'dc' ? unitContinuousKw(budget) : unitContinuousA(budget);
    if (units == null) continue;
    boxLeft.set(budget.unitId, budget.kind === 'dc' ? units : units * boxPerA);
  }
  const floorKw = AC_MIN_CURRENT_A * perA;
  const unbound = new Set(station.unboundEvseNumbers ?? []);
  const slots: Slot[] = (station.stationEvses ?? []).map((evse) => {
    const session = sessions.get(evse.evseNumber);
    const budget = evse.unitId != null ? budgets.get(evse.unitId) : undefined;
    const boxFactor =
      budget?.kind === 'ac' ? unitPhaseFactor(budget.phases, phases) : conductorFactor(phases);
    const slotFloorKw = !acInW
      ? floorKw
      : boxFactor !== conductorFactor(phases)
        ? // A car on more phases than its box spreads a W limit over them: 6 A on each.
          Math.max(
            (AC_MIN_CURRENT_A * voltageV * boxFactor) / 1000,
            session != null ? wattSessionFloorKw(session, voltageV) : 0,
          )
        : phases >= 3
          ? wattSessionFloorKw(session, voltageV)
          : floorKw;
    const tariffA = evse.kind === 'ac' ? (session?.tariffMaxCurrentA ?? null) : null;
    const amps = tariffA != null ? Math.min(evse.ratingA, tariffA) : evse.ratingA;
    let capKw =
      evse.kind === 'dc' ? (evse.ratingKw ?? Number.POSITIVE_INFINITY) : Math.max(0, amps) * perA;
    let cappedBy: Slot['cappedBy'] =
      tariffA != null && tariffA < evse.ratingA ? 'tariff_limit' : null;
    // The depot plan's power and the EV's ISO 15118 limit go into the default, since the
    // station gets no TxProfile; an AC cap above 0 never goes below the 6 A floor.
    const lower = (kw: number | null | undefined, by: 'depot_plan' | 'connector_max'): void => {
      if (session == null || kw == null || !Number.isFinite(kw) || kw < 0) return;
      const held = kw <= EPSILON || evse.kind === 'dc' ? kw : Math.max(kw, slotFloorKw);
      if (held < capKw - EPSILON) {
        capKw = held;
        cappedBy = by;
      }
    };
    lower(session?.planKw, 'depot_plan');
    lower(session?.evNeedsKw, 'connector_max');
    // Never below 1: a DC EVSE on W defaults keeps the worst case of the box.
    const boxWeight =
      evse.kind === 'dc' && budget?.kind === 'ac'
        ? Math.max(1, (boxPerA * 1000) / (voltageV * boxFactor))
        : 1;
    let boxKey = evse.unitId != null && boxLeft.has(evse.unitId) ? evse.unitId : null;
    // An unbound default may not take what it is sent: its rating stays held in its box
    // for the other EVSEs, and its own send fits in that share (I8, I2).
    if (boxKey != null && unbound.has(evse.evseNumber)) {
      const ratingKw =
        evse.kind === 'dc'
          ? (evse.ratingKw ?? Number.POSITIVE_INFINITY) * boxWeight
          : evse.ratingA * boxPerA;
      const left = boxLeft.get(boxKey) ?? 0;
      const held = Math.min(left, ratingKw);
      boxLeft.set(boxKey, left - held);
      boxKey = `${boxKey}#unbound-${String(evse.evseNumber)}`;
      boxLeft.set(boxKey, held);
    }
    return {
      evse,
      perA: evse.kind === 'dc' ? null : perA,
      capKw,
      kw: 0,
      boxKey,
      boxWeight,
      session: session != null,
      floorKw: slotFloorKw,
      readingKw: Math.max(
        0,
        session?.drawKw ?? 0,
        evse.kind === 'dc' || session?.drawA == null ? 0 : session.drawA * boxPerA,
      ),
      cappedBy,
      tariffPriority: session?.tariffLoadPriority ?? DEFAULT_TARIFF_LOAD_PRIORITY,
    };
  });
  return { slots, boxLeft, acInW };
}

/**
 * False when a unit box of a station on the connector method cannot carry the
 * 6 A floors of its charging EVSEs on each of its phases: a W default counts in
 * full on every phase, an A default on its session's phases (a single-phase box
 * on its one phase). A session there is then paused (R3).
 */
export function connectorFloorsFitBoxes(
  station: StationPowerInfo,
  rate: StationRate | undefined,
): boolean {
  return shortConnectorBoxes(station, rate).length === 0;
}

/**
 * The unit boxes of a station on the connector method that cannot carry the
 * 6 A floors of their charging EVSEs (see `connectorFloorsFitBoxes`).
 * `countUnbound` false leaves out an unbound default's rating: the capacity
 * view of a pause decision reads no send state (I5).
 */
export function shortConnectorBoxes(
  station: StationPowerInfo,
  rate: StationRate | undefined,
  options: { countUnbound?: boolean } = {},
): string[] {
  return [...shortConnectorBoxesA(station, rate, options).keys()];
}

/**
 * The unit boxes of `shortConnectorBoxes`, each with the amperes its phases
 * need above its budget, summed over its phases: the size of its shortfall
 * (D12a), which a pause lowers only when it frees a phase that is over.
 */
export function shortConnectorBoxesA(
  station: StationPowerInfo,
  rate: StationRate | undefined,
  options: { countUnbound?: boolean } = {},
): Map<string, number> {
  if (!isEvseDefaultsMethod(effectiveLimitMethod(station))) return new Map();
  const shape = defaultSlots(station, rate);
  if (shape == null) return new Map();
  const voltageV = rate?.voltageV ?? station.circuitVoltageV ?? 0;
  const phases = rate?.phases ?? station.circuitPhases ?? 1;
  const sessions = new Map((station.sessions ?? []).map((s) => [s.evseNumber, s]));
  const budgets = new Map((station.unitBudgets ?? []).map((b) => [b.unitId, b]));
  const need = new Map<string, Map<string, number>>();
  const unbound = new Set(options.countUnbound === false ? [] : (station.unboundEvseNumbers ?? []));
  for (const slot of shape.slots) {
    const session = sessions.get(slot.evse.evseNumber);
    const unitId = slot.evse.unitId;
    const budget = unitId != null ? budgets.get(unitId) : undefined;
    if (slot.perA == null || unitId == null || budget == null) continue;
    const onePhase = unitPhaseFactor(budget.phases, phases) !== conductorFactor(phases);
    const box = need.get(unitId) ?? new Map<string, number>();
    // An unbound default holds its rating on every phase of the box (I8, I2).
    if (unbound.has(slot.evse.evseNumber)) {
      for (const p of onePhase ? ['L1'] : ['L1', 'L2', 'L3']) {
        box.set(p, (box.get(p) ?? 0) + slot.evse.ratingA);
      }
      need.set(unitId, box);
      continue;
    }
    if (session == null) continue;
    const labels = onePhase
      ? ['L1']
      : shape.acInW
        ? ['L1', 'L2', 'L3']
        : sessionPhaseLabels(session, phases);
    const amps = shape.acInW ? (slot.floorKw * 1000) / voltageV : AC_MIN_CURRENT_A;
    for (const p of labels) box.set(p, (box.get(p) ?? 0) + amps);
    need.set(unitId, box);
  }
  const out = new Map<string, number>();
  for (const [key, onPhase] of need) {
    const budget = budgets.get(key);
    const room = budget == null ? null : unitContinuousA(budget);
    if (room == null) continue;
    const over = [...onPhase.values()].filter((a) => a > room + EPSILON);
    if (over.length > 0)
      out.set(
        key,
        over.reduce((sum, a) => sum + a - room, 0),
      );
  }
  return out;
}

function fillDefaults(
  station: StationPowerInfo,
  kw: number,
  rate: StationRate | undefined,
  paused: ReadonlySet<number>,
  strategy: LoadAllocationStrategy,
): DefaultSlots | null {
  const shape = defaultSlots(station, rate);
  if (shape == null) return null;
  const { slots, boxLeft } = shape;
  let left = Math.max(0, kw);
  const give = (slot: Slot, want: number): void => {
    const box = slot.boxKey != null ? (boxLeft.get(slot.boxKey) ?? 0) : Number.POSITIVE_INFINITY;
    const amount = Math.max(0, Math.min(want, slot.capKw - slot.kw, box / slot.boxWeight, left));
    if (amount <= EPSILON) return;
    slot.kw += amount;
    left -= amount;
    if (slot.boxKey != null) boxLeft.set(slot.boxKey, box - amount * slot.boxWeight);
  };
  const charging = slots.filter((s) => s.session);
  // A charging AC EVSE holds its whole 6 A floor; a paused one gets 0 A (0 W), takes no
  // share and counts at its reading inside its box.
  for (const slot of charging) {
    if (paused.has(slot.evse.evseNumber)) {
      slot.capKw = 0;
      if (slot.boxKey != null) {
        boxLeft.set(slot.boxKey, (boxLeft.get(slot.boxKey) ?? 0) - slot.readingKw * slot.boxWeight);
      }
      continue;
    }
    if (slot.perA == null) {
      give(slot, slot.floorKw);
      continue;
    }
    slot.kw = slot.floorKw;
    left -= slot.floorKw;
    if (slot.boxKey != null) {
      boxLeft.set(slot.boxKey, (boxLeft.get(slot.boxKey) ?? 0) - slot.floorKw);
    }
  }
  left = Math.max(0, left);
  // The cars fill up to their caps, under the Priority strategy the higher tariff
  // priority first; an idle EVSE (no car) holds 0 A.
  const groups =
    strategy === 'priority_based'
      ? [...new Set(charging.map((s) => s.tariffPriority))]
          .sort((a, b) => b - a)
          .map((p) => charging.filter((s) => s.tariffPriority === p))
      : [charging];
  for (const group of groups) {
    for (let round = 0; round < 50 && left > EPSILON; round++) {
      const open = group.filter((s) => s.capKw - s.kw > EPSILON);
      if (open.length === 0) break;
      const before = left;
      const share = left / open.length;
      // A box's room is shared evenly by its open EVSEs, so one never takes another's.
      const openInBox = new Map<string, number>();
      for (const slot of open) {
        if (slot.boxKey != null) openInBox.set(slot.boxKey, (openInBox.get(slot.boxKey) ?? 0) + 1);
      }
      const boxShare = new Map(
        [...openInBox].map(([key, count]) => [key, (boxLeft.get(key) ?? 0) / count] as const),
      );
      for (const slot of open) {
        const inBox = (boxShare.get(slot.boxKey ?? '') ?? 0) / slot.boxWeight;
        give(slot, slot.boxKey != null ? Math.min(share, inBox) : share);
      }
      if (before - left <= EPSILON) break;
    }
  }
  return shape;
}

/**
 * The EVSE defaults of a station on the connector method (safety spec
 * I8): one TxDefaultProfile per EVSE whose values add up to at most `kw`, in
 * the station limit terms (an AC EVSE counts its A on every phase of its
 * circuit, so a car of any phase count stays within it), each unit box at most
 * 80 percent of its budget. Charging EVSEs get 6 A first (an AC one always,
 * never 0 A, its floor counted against the share and its box), then share the
 * rest up to their rating and tariff current limit; an idle EVSE (no car)
 * holds 0 A. `paused` holds the EVSE numbers whose session is paused: each gets
 * 0 A (0 W) and takes no share. AC in A, unless the station reports W only and
 * never accepted A; DC in W. Empty for a station not on the method or without
 * a circuit voltage.
 */
export function evseDefaultLimits(
  station: StationPowerInfo,
  kw: number,
  rate: StationRate | undefined,
  paused: ReadonlySet<number> = new Set(),
  strategy: LoadAllocationStrategy = 'equal_share',
): EvseDefaultValue[] {
  const method = effectiveLimitMethod(station);
  if (!isEvseDefaultsMethod(method)) return [];
  const shape = fillDefaults(station, kw, rate, paused, strategy);
  if (shape == null) return [];
  const { slots, boxLeft, acInW } = shape;
  const stackLevel = evseDefaultsStackLevel(method);
  return slots.map((slot): EvseDefaultValue => {
    const boxBound =
      slot.boxKey != null && (boxLeft.get(slot.boxKey) ?? 0) <= EPSILON && slot.kw < slot.capKw;
    const reason = boxBound ? 'unit_budget' : (slot.cappedBy ?? 'station_share');
    // An AC rating counts at least its current on every circuit phase, as its default does;
    // an unrated EVSE counts at its circuit's capacity, which bounds what it may draw.
    const ratedKw = slot.evse.ratingKw ?? station.circuitCapacityKw ?? null;
    const ratingKw =
      ratedKw == null || slot.perA == null
        ? ratedKw
        : Math.max(ratedKw, slot.evse.ratingA * slot.perA);
    if (slot.perA == null) {
      return {
        evseNumber: slot.evse.evseNumber,
        unitId: slot.evse.unitId,
        kind: 'dc',
        limitA: null,
        limitKw: Math.floor(slot.kw * 1000) / 1000,
        rateUnit: 'W',
        stackLevel,
        ratingKw,
        reason,
      };
    }
    const limitA = Math.floor((slot.kw / slot.perA) * 10 + 1e-6) / 10;
    return {
      evseNumber: slot.evse.evseNumber,
      unitId: slot.evse.unitId,
      kind: 'ac',
      limitA,
      // What the EVSE may draw at that A on every phase, kW, never rounded below it.
      limitKw: limitA * slot.perA,
      rateUnit: acInW ? 'W' : 'A',
      stackLevel,
      ratingKw,
      reason,
    };
  });
}

/**
 * Order in which stations keep power: higher `loadPriority` first, then the
 * earlier departure, then the input order. The last one stops first when the
 * minimums do not fit.
 */
function byPriority(stations: readonly StationPowerInfo[]): StationPowerInfo[] {
  return stations
    .map((station, index) => ({ station, index }))
    .sort((a, b) => {
      if (b.station.loadPriority !== a.station.loadPriority) {
        return b.station.loadPriority - a.station.loadPriority;
      }
      const ad = a.station.departureTime;
      const bd = b.station.departureTime;
      if (ad != null && bd != null && ad.getTime() !== bd.getTime()) {
        return ad.getTime() - bd.getTime();
      }
      if (ad != null && bd == null) return -1;
      if (bd != null && ad == null) return 1;
      return a.index - b.index;
    })
    .map((entry) => entry.station);
}

/**
 * A session's rank: its station's priority, then under the Priority strategy its
 * tariff's priority. Every ordering of sessions reads the rank through this.
 */
export function sessionRank(
  station: Pick<StationPowerInfo, 'loadPriority'>,
  session: Pick<EvseSessionInfo, 'tariffLoadPriority'>,
  strategy: LoadAllocationStrategy | EvseLimitStrategy,
): readonly number[] {
  return strategy === 'priority_based'
    ? [station.loadPriority, session.tariffLoadPriority]
    : [station.loadPriority];
}

/** Positive when rank `a` comes before rank `b`, negative when after, 0 on a tie. */
export function compareRank(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? DEFAULT_TARIFF_LOAD_PRIORITY) - (b[i] ?? DEFAULT_TARIFF_LOAD_PRIORITY);
    if (d !== 0) return d;
  }
  return 0;
}

/** True when the Priority strategy ranks this station's sessions apart: their tariff priorities differ. */
export function tariffRanked(station: StationPowerInfo, strategy: LoadAllocationStrategy): boolean {
  if (strategy !== 'priority_based') return false;
  const ranks = (station.sessions ?? []).map((s) => sessionRank(station, s, strategy)[1]);
  return new Set(ranks).size > 1;
}

/** One block of a station's room under the Priority strategy (`stationPriorityBlocks`). */
export interface PriorityBlock {
  tariffPriority: number;
  /** The station's held minimum for its first block, 0 for the others. */
  lo: number;
  /** The most this block alone may take; null: unknown station maximum, set from its group's share. */
  hi: number | null;
}

/** The station with every session below tariff priority `p` held at its floor (AC 6 A, DC 0 kW). */
function withLowerAtFloor(station: StationPowerInfo, p: number): StationPowerInfo {
  return {
    ...station,
    sessions: (station.sessions ?? []).map((s) => {
      if (s.tariffLoadPriority >= p) return s;
      return s.kind === 'ac'
        ? {
            ...s,
            tariffMaxCurrentA: Math.min(s.tariffMaxCurrentA ?? AC_MIN_CURRENT_A, AC_MIN_CURRENT_A),
          }
        : { ...s, ratingKw: 0 };
    }),
  };
}

/** What a station may take with its sessions as given: its maximum, held to the sum of their caps. */
function blockCeilingKw(station: StationPowerInfo): number {
  const max = station.maxPowerKw > 0 ? station.maxPowerKw : Number.POSITIVE_INFINITY;
  const limit = Math.min(max, sessionCapKw(station, { always: true }) ?? Number.POSITIVE_INFINITY);
  return Number.isFinite(limit) ? limit : 0;
}

/**
 * A station's room under the Priority strategy, one block per tariff priority of its
 * sessions, highest first. Block k may take what the station's demand limit allows with
 * every session below it at its floor, less what the blocks above it may take, so the
 * higher sessions take box room first and the blocks add up to the demand limit. One
 * block when the sessions tie or the station's maximum is unknown.
 */
export function stationPriorityBlocks(station: StationPowerInfo, heldKw: number): PriorityBlock[] {
  const levels = [...new Set((station.sessions ?? []).map((s) => s.tariffLoadPriority))].sort(
    (a, b) => b - a,
  );
  const limit = stationDemandLimitKw(station);
  const top = levels[0] ?? DEFAULT_TARIFF_LOAD_PRIORITY;
  if (levels.length <= 1 || limit <= 0) {
    return [{ tariffPriority: top, lo: heldKw, hi: limit > 0 ? Math.max(heldKw, limit) : null }];
  }
  const all = Math.max(heldKw, limit);
  const blocks: PriorityBlock[] = [];
  let reached = heldKw;
  levels.forEach((p, i) => {
    const upTo =
      i === levels.length - 1
        ? all
        : Math.min(all, Math.max(heldKw, blockCeilingKw(withLowerAtFloor(station, p))));
    const next = Math.max(reached, upTo);
    blocks.push({
      tariffPriority: p,
      lo: i === 0 ? heldKw : 0,
      hi: i === 0 ? next : next - reached,
    });
    reached = next;
  });
  return blocks;
}

/**
 * Power in kW one AC session draws at `amps` per phase on the station's
 * circuit: the session's own phases on a three-phase circuit (unknown counts
 * on all of them), else the circuit's conductors. Null without a circuit.
 */
export function acSessionKwAt(
  station: Pick<StationPowerInfo, 'circuitVoltageV' | 'circuitPhases'>,
  phases: string | null,
  amps: number,
): number | null {
  const voltageV = station.circuitVoltageV;
  if (voltageV == null || !(voltageV > 0)) return null;
  const circuitPhases = station.circuitPhases ?? 1;
  const sessionPhases = phaseCountOf(phases);
  const factor =
    circuitPhases >= 3 && sessionPhases != null ? sessionPhases : conductorFactor(circuitPhases);
  return (amps * voltageV * factor) / 1000;
}

/**
 * The most a station's sessions can draw under their tariff current limits and
 * unit budgets: the sum over its sessions of the EVSE rating (else the station
 * maximum), held to the tariff limit of an AC session, with the sessions of a
 * unit with a budget held to that budget together (on EVSE defaults in
 * the unit of its defaults). Undefined while no session has a limit or a
 * budgeted unit, so such a station allocates as before.
 */
export function sessionCapKw(
  station: StationPowerInfo,
  options: { always?: boolean } = {},
): number | undefined {
  const sessions = station.sessions ?? [];
  const budgets = new Map((station.unitBudgets ?? []).map((b) => [b.unitId, b]));
  const inBudget = (s: EvseSessionInfo): boolean => s.unitId != null && budgets.has(s.unitId);
  // `always`: the sum of the sessions' caps even without a tariff limit or a budget
  // (the priority blocks need it for a DC or unlimited station).
  if (
    options.always !== true &&
    !sessions.some((s) => (s.kind === 'ac' && s.tariffMaxCurrentA != null) || inBudget(s))
  ) {
    return undefined;
  }
  let total = 0;
  const unitTotals = new Map<string, number>();
  for (const session of sessions) {
    const rating =
      session.ratingKw ?? (station.maxPowerKw > 0 ? station.maxPowerKw : Number.POSITIVE_INFINITY);
    let kw = rating;
    if (session.kind === 'ac' && session.tariffMaxCurrentA != null) {
      const capKw = acSessionKwAt(station, session.phases, session.tariffMaxCurrentA);
      if (capKw != null) kw = Math.min(kw, capKw);
    }
    if (session.unitId != null && budgets.has(session.unitId)) {
      unitTotals.set(session.unitId, (unitTotals.get(session.unitId) ?? 0) + kw);
    } else {
      total += kw;
    }
  }
  const onDefaults = onEvseDefaultsMethod(station);
  const terms = { ...station, rateUnit: evseDefaultsRateUnit(station) };
  for (const [unitId, unitKw] of unitTotals) {
    const budget = budgets.get(unitId);
    const capKw =
      budget == null
        ? null
        : onDefaults
          ? unitBoxKw(budget, terms, undefined)
          : unitBudgetKw(budget, station.circuitVoltageV, station.circuitPhases ?? 1);
    total += capKw == null ? unitKw : Math.min(unitKw, capKw);
  }
  return Number.isFinite(total) ? total : undefined;
}

/** The most a station takes: its maximum power, held to its sessions' tariff limits. */
export function stationDemandLimitKw(station: StationPowerInfo): number {
  const cap = sessionCapKw(station);
  const max = station.maxPowerKw > 0 ? station.maxPowerKw : Number.POSITIVE_INFINITY;
  const limit = cap != null ? Math.min(max, cap) : max;
  return Number.isFinite(limit) ? limit : 0;
}

// The upper bound of a station in the equal share: its demand limit, else
// (unknown maximum, no capped session) the equal share.
function stationHiKw(station: StationPowerInfo, unknownCap: number): number {
  const limit = stationDemandLimitKw(station);
  return limit > 0 ? limit : unknownCap;
}

/**
 * A station held to a unit box: the box cap (`capKw`, in the station's limit
 * terms; a W cap of a box is its single-phase worst case), or 0 when that cap
 * cannot reach the station's minimum as the station counts it.
 */
export function boxCappedKw(station: StationPowerInfo, capKw: number): number {
  return capKw < stationMinKw(station) - EPSILON_KW ? 0 : capKw;
}

/**
 * A station's minimum: its own minimum (never above its known maximum) and
 * 6 A for each AC session, so a session is never left between 0 and its floor.
 * A limit spread evenly reaches the sessions only on their phases; one split
 * per phase (`phaseSplit`) reaches them whole. The cuts keep it while it fits.
 */
export function stationMinKw(station: StationPowerInfo): number {
  return Math.max(ownMinimumKw(station), sessionFloorsKw(station));
}

/** The 6 A floors of every AC session of a station, in the unit its next limit goes out in. */
export function sessionFloorsKw(station: StationPowerInfo): number {
  return (
    splitFloorKw(station, station.sessions ?? []) ??
    acSessionFloorKw(station, countsInFull(station), sentWattLimit(station))
  );
}

/**
 * The floor of a station split per phase: phase p gets its weight of the
 * allocation, so it needs 6 A for each of `sessions` on it divided by that
 * weight. Null when the station is not split.
 */
function splitFloorKw(
  station: StationPowerInfo,
  sessions: readonly EvseSessionInfo[],
): number | null {
  if (station.phaseSplit !== true) return null;
  const voltageV = station.circuitVoltageV;
  const weights = stationPhaseWeights(withPendingPhases(station));
  const ac = sessions.filter((s) => s.kind === 'ac');
  if (weights == null || voltageV == null || !(voltageV > 0) || ac.length === 0) return null;
  const pending = withPendingPhases({ ...station, sessions: ac }).sessions ?? [];
  const onPhase: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
  for (const s of pending) {
    for (const p of sessionPhaseLabels(s, 3) as (keyof PhaseLoad)[]) onPhase[p] += 1;
  }
  let floor = 0;
  for (const p of ALL_PHASES) {
    if (onPhase[p] === 0) continue;
    if (!(weights[p] > 0)) return Number.POSITIVE_INFINITY;
    floor = Math.max(floor, (AC_MIN_CURRENT_A * voltageV * onPhase[p]) / 1000 / weights[p]);
  }
  return floor;
}

// A W limit the station holds does not carry the next limit: one sent in A spreads evenly.
function sentWattLimit(station: StationPowerInfo): boolean {
  return wattLimitPhaseLoad({ ...station, heldWattLimit: false }) != null;
}

function countsInFull(station: StationPowerInfo): boolean {
  return (
    station.phaseSplit === true || sentWattLimit(station) || singlePhaseChargerLoad(station) != null
  );
}

// The station's own minimum as the allocation counts it: an even spread
// reaches the sessions only on their phases.
function ownMinimumKw(station: StationPowerInfo): number {
  const own = Math.max(0, station.minPowerKw);
  const share = sessionShareOfAllocation(station, countsInFull(station));
  const needed = share > 0 ? own / share : own;
  return station.maxPowerKw > 0 ? Math.min(needed, station.maxPowerKw) : needed;
}

/**
 * The minimum each admitted station is held at: its stop floor, raised
 * toward its minimum by one factor as far as `availableKw` allows.
 */
function heldMinimums(
  stations: readonly StationPowerInfo[],
  availableKw: number,
): Map<string, number> {
  const stop = stations.map(stationMinKw);
  const full = stations.map((st, i) => Math.max(stationMinKw(st), stop[i] ?? 0));
  const base = stop.reduce((sum, v) => sum + v, 0);
  const extra = full.reduce((sum, v, i) => sum + v - (stop[i] ?? 0), 0);
  const factor = extra > 0 ? Math.min(1, Math.max(0, availableKw - base) / extra) : 1;
  return new Map(
    stations.map((st, i) => [st.id, (stop[i] ?? 0) + ((full[i] ?? 0) - (stop[i] ?? 0)) * factor]),
  );
}

/**
 * Water-filling: the level L with sum(clamp(L, lo, hi)) = budget, each item
 * getting clamp(L, lo, hi). Assumes sum(lo) <= budget.
 */
function waterFill(items: ReadonlyArray<{ lo: number; hi: number }>, budget: number): number[] {
  const totalHi = items.reduce((sum, i) => sum + i.hi, 0);
  if (totalHi <= budget) return items.map((i) => i.hi);
  const used = (level: number): number =>
    items.reduce((sum, i) => sum + Math.min(i.hi, Math.max(i.lo, level)), 0);
  // f(level) is piecewise linear between the item bounds: find the segment
  // that reaches the budget and solve on it, exactly.
  const points = [...new Set(items.flatMap((i) => [i.lo, i.hi]))].sort((a, b) => a - b);
  let level = points[0] ?? 0;
  for (let k = 0; k < points.length - 1; k++) {
    const start = points[k] ?? 0;
    const end = points[k + 1] ?? start;
    if (used(end) >= budget) {
      const slope = items.filter((i) => i.lo <= start && i.hi >= end).length;
      level = slope > 0 ? start + (budget - used(start)) / slope : start;
      break;
    }
  }
  return items.map((i) => Math.min(i.hi, Math.max(i.lo, level)));
}

/**
 * Stations whose minimums fit in `availableKw`, in priority order. The rest
 * stop (limit 0), lowest priority first.
 */
function admitByMinimum(
  stations: readonly StationPowerInfo[],
  availableKw: number,
): { admitted: StationPowerInfo[]; stopped: StationPowerInfo[] } {
  const admitted: StationPowerInfo[] = [];
  const stopped: StationPowerInfo[] = [];
  let minTotal = 0;
  for (const station of byPriority(stations)) {
    const min = stationMinKw(station);
    if (minTotal + min <= availableKw + EPSILON_KW) {
      admitted.push(station);
      minTotal += min;
    } else {
      stopped.push(station);
    }
  }
  return { admitted, stopped };
}

export function toResult(
  station: StationPowerInfo,
  allocatedKw: number,
  limitedBy?: LoadAllocationReason,
): AllocationResult {
  return {
    stationId: station.stationId,
    stationDbId: station.id,
    allocatedKw,
    currentDrawKw: station.currentDrawKw,
    ...(limitedBy != null ? { limitedBy } : {}),
  };
}

/**
 * What holds a station at its demand limit: its own maximum, or its sessions'
 * tariff current limits, or a unit budget when the budgets hold it lower.
 */
export function demandLimitReason(station: StationPowerInfo): LoadAllocationReason {
  const max = station.maxPowerKw > 0 ? station.maxPowerKw : Number.POSITIVE_INFINITY;
  const cap = sessionCapKw(station);
  if (cap == null || cap >= max - EPSILON_KW) return 'station_max';
  const tariffOnly = sessionCapKw({ ...station, unitBudgets: [] });
  return tariffOnly != null && tariffOnly <= cap + EPSILON_KW ? 'tariff_limit' : 'unit_budget';
}

// A station's share of a circuit: held by its demand limit when it got all of
// it, else by the circuit's capacity.
function shareReason(station: StationPowerInfo, kw: number, hi: number): LoadAllocationReason {
  return stationDemandLimitKw(station) > 0 && kw >= hi - EPSILON_KW
    ? demandLimitReason(station)
    : 'circuit_limit';
}

/**
 * Distribute available power equally among active online stations within a
 * circuit. Each station gets at least its minimum and at most its maximum
 * (a station of unknown maximum is capped at its equal share); the surplus of
 * capped stations goes to the others. When the minimums do not fit, the
 * lowest priority stations stop (allocation 0).
 */
export function computeEqualShareAllocation(
  stations: StationPowerInfo[],
  availableKw: number,
): AllocationResult[] {
  const active = stations.filter((s) => s.hasActiveSession && s.isOnline);
  if (active.length === 0) return [];
  const available = Math.max(0, availableKw);
  const { admitted, stopped } = admitByMinimum(active, available);
  const unknownCap = admitted.length > 0 ? available / admitted.length : 0;
  const held = heldMinimums(admitted, available);
  const bounds = admitted.map((s) => {
    const lo = held.get(s.id) ?? 0;
    return { lo, hi: Math.max(lo, stationHiKw(s, unknownCap)) };
  });
  const levels = waterFill(bounds, available);
  return [
    ...admitted.map((s, i) => {
      const kw = levels[i] ?? 0;
      return toResult(s, kw, shareReason(s, kw, bounds[i]?.hi ?? 0));
    }),
    ...stopped.map((s) => toResult(s, 0, 'min_power_stop')),
  ];
}

/**
 * Distribute available power by priority among active online stations. Every
 * admitted station first gets its minimum; higher priority groups then take
 * the rest first, equal share within a group (secondary order: earlier
 * departure). When the minimums do not fit, the lowest priority stations stop.
 */
export function computePriorityAllocation(
  stations: StationPowerInfo[],
  availableKw: number,
): AllocationResult[] {
  const active = stations.filter((s) => s.hasActiveSession && s.isOnline);
  if (active.length === 0) return [];
  const available = Math.max(0, availableKw);
  const { admitted, stopped } = admitByMinimum(active, available);

  const held = heldMinimums(admitted, available);
  // Each station's room in blocks by tariff priority; one block on a tie, as before.
  const units = admitted.flatMap((station) =>
    stationPriorityBlocks(station, held.get(station.id) ?? 0).map((block) => ({
      station,
      block,
      rank: [station.loadPriority, block.tariffPriority] as const,
    })),
  );
  let remaining = available - units.reduce((sum, u) => sum + u.block.lo, 0);

  const groups = new Map<string, typeof units>();
  for (const unit of units) {
    const key = `${String(unit.rank[0])}:${String(unit.rank[1])}`;
    const group = groups.get(key) ?? [];
    group.push(unit);
    groups.set(key, group);
  }
  const levelOf = new Map<(typeof units)[number], number>();
  const allocated = new Map<string, number>();
  const hiById = new Map<string, number>();
  const ordered = [...groups.values()].sort((a, b) =>
    compareRank(b[0]?.rank ?? [], a[0]?.rank ?? []),
  );
  for (const group of ordered) {
    const groupMin = group.reduce((sum, u) => sum + u.block.lo, 0);
    const budget = Math.max(0, remaining) + groupMin;
    const unknownCap = budget / group.length;
    const bounds = group.map((u) => ({
      lo: u.block.lo,
      hi: Math.max(u.block.lo, u.block.hi ?? unknownCap),
    }));
    const levels = waterFill(bounds, budget);
    group.forEach((u, i) => {
      levelOf.set(u, levels[i] ?? 0);
      hiById.set(u.station.id, (hiById.get(u.station.id) ?? 0) + (bounds[i]?.hi ?? 0));
    });
    remaining = budget - levels.reduce((sum, v) => sum + v, 0);
  }
  for (const unit of units) {
    allocated.set(
      unit.station.id,
      (allocated.get(unit.station.id) ?? 0) + (levelOf.get(unit) ?? unit.block.lo),
    );
  }

  return [
    ...admitted.map((s) => {
      const kw = allocated.get(s.id) ?? 0;
      return toResult(s, kw, shareReason(s, kw, hiById.get(s.id) ?? 0));
    }),
    ...stopped.map((s) => toResult(s, 0, 'min_power_stop')),
  ];
}

/**
 * Bring the allocations of `entries` down to `targetKw` in total. Above their
 * minimums they shrink proportionally; when the minimums alone exceed the
 * target, the lowest priority stations stop first (allocation 0). With no
 * minimums this is a proportional scale. A cut station takes `reason`, a
 * stopped one `min_power_stop`.
 */
export function reduceAllocations(
  entries: ReadonlyArray<{ station: StationPowerInfo; alloc: AllocationResult }>,
  targetKw: number,
  reason: LoadAllocationReason = 'circuit_limit',
  weightOf: (station: StationPowerInfo) => number = () => 1,
): void {
  const target = Math.max(0, targetKw);
  const live = entries.filter((e) => e.alloc.allocatedKw > 0 && weightOf(e.station) > 0);
  // In the node's terms: each station loads it by its weight per kW of its
  // allocation (on a phase node: the share of the allocation that phase carries).
  const loadOf = (e: { station: StationPowerInfo; alloc: AllocationResult }): number =>
    e.alloc.allocatedKw * weightOf(e.station);
  // Two floors: the station's minimum, kept while the minimums fit, and the
  // floor below which it stops (`stationMinKw`).
  const fullOf = (e: { station: StationPowerInfo; alloc: AllocationResult }): number =>
    Math.min(stationMinKw(e.station), e.alloc.allocatedKw);
  const stopOf = (e: { station: StationPowerInfo; alloc: AllocationResult }): number =>
    Math.min(stationMinKw(e.station), fullOf(e));
  let total = live.reduce((sum, e) => sum + loadOf(e), 0);
  if (total <= target + EPSILON_KW) return;

  const keep = new Set(live);
  let stopTotal = live.reduce((sum, e) => sum + stopOf(e) * weightOf(e.station), 0);
  const order = byPriority(live.map((e) => e.station));
  for (let i = order.length - 1; i >= 0 && stopTotal > target + EPSILON_KW; i--) {
    const entry = live.find((e) => e.station === order[i]);
    // Stopping a station with no floor frees no minimum: the cut below takes its share.
    if (entry == null || stopOf(entry) * weightOf(entry.station) <= EPSILON_KW) continue;
    stopTotal -= stopOf(entry) * weightOf(entry.station);
    total -= loadOf(entry);
    entry.alloc.allocatedKw = 0;
    entry.alloc.limitedBy = 'min_power_stop';
    keep.delete(entry);
  }
  if (total <= target + EPSILON_KW) return;

  const kept = [...keep];
  const fullTotal = kept.reduce((sum, e) => sum + fullOf(e) * weightOf(e.station), 0);
  if (fullTotal > target + EPSILON_KW) {
    // The minimums do not all fit: every station from its stop floor toward its minimum.
    const span = fullTotal - stopTotal;
    const factor = span > 0 ? Math.max(0, target - stopTotal) / span : 0;
    for (const e of kept) {
      const stop = stopOf(e);
      const kw = stop + (fullOf(e) - stop) * factor;
      if (kw < e.alloc.allocatedKw - EPSILON_KW) e.alloc.limitedBy = reason;
      e.alloc.allocatedKw = kw;
    }
    return;
  }
  const mins = kept.map(fullOf);
  const extra = total - kept.reduce((sum, e, i) => sum + (mins[i] ?? 0) * weightOf(e.station), 0);
  const factor = extra > 0 ? Math.max(0, target - (total - extra)) / extra : 0;
  kept.forEach((e, i) => {
    const min = mins[i] ?? 0;
    const kw = min + (e.alloc.allocatedKw - min) * factor;
    if (kw < e.alloc.allocatedKw - EPSILON_KW) e.alloc.limitedBy = reason;
    e.alloc.allocatedKw = kw;
  });
}

/**
 * Load that the allocation cannot change, in kW: the unmanaged loads of the
 * node and of every node below it, plus the reservation of each offline
 * station that still has an active session (it keeps charging at the limit it
 * last received, so its power is not free for the others).
 */
export function fixedLoadKw(node: HierarchyNode, reservedKw: ReadonlyMap<string, number>): number {
  let fixed = ownFixedKw(node);
  for (const station of node.stations) {
    fixed += reservedKw.get(station.id) ?? 0;
  }
  for (const child of node.children) {
    fixed += fixedLoadKw(child, reservedKw);
  }
  return fixed;
}

// Fixed load per phase below a three-phase panel. A circuit's fixed load is
// shared over the phases it uses like its station load (circuitPhaseShare).
// A three-phase battery's load is spread like the panel's own load, a
// single-phase one counts in full on every phase; a step-down transformer's
// secondary phases map onto the panel's phases (`stepDownPrimaryPhases`).
/**
 * How a single-phase charger on a three-phase circuit loads the phases: in
 * full on the circuit phase it is wired to, in full on every phase when that
 * is not known. Null for every other station (it loads its circuit's share).
 */
export function singlePhaseChargerLoad(station: StationPowerInfo): PhaseLoad | null {
  if (station.singlePhaseOnThreePhase !== true) return null;
  const phase = station.supplyPanelPhase ?? null;
  if (phase == null) return { L1: 1, L2: 1, L3: 1 };
  return { L1: phase === 'L1' ? 1 : 0, L2: phase === 'L2' ? 1 : 0, L3: phase === 'L3' ? 1 : 0 };
}

/**
 * How one kW of a station limit in W loads the phases of a three-phase
 * circuit: in full on every phase, for a station with an AC EVSE
 * (`hasAcEvse`; a DC-only station spreads it evenly). A W limit bounds the total power only, so
 * a single-phase car, one that starts on a free EVSE before the next cycle
 * included, may draw all of it on any phase. A station counts so while it is
 * sent W (a W-only station, `chargingRateUnitFor`) and while it may still
 * enforce a W limit (`heldWattLimit`), whatever unit its next limit goes out
 * in. Null for a station limited in A and on a circuit of fewer than three
 * phases.
 */
export function wattLimitPhaseLoad(station: StationPowerInfo): PhaseLoad | null {
  const watts = station.rateUnit === 'W' || station.heldWattLimit === true;
  if (!watts || (station.circuitPhases ?? 1) < 3) return null;
  // A DC charger's rectifier draws its power evenly from the three phases.
  if (station.hasAcEvse === false) return null;
  return { L1: 1, L2: 1, L3: 1 };
}

/**
 * The station as the phase accounting counts it: a session still measured on
 * its own phase after a phase choice counts on that phase and the chosen one
 * until the car moves.
 */
export function withPendingPhases(station: StationPowerInfo): StationPowerInfo {
  const sessions = station.sessions;
  if (sessions == null || !sessions.some((s) => s.pendingPhases != null)) return station;
  return {
    ...station,
    sessions: sessions.map((s) => {
      if (s.pendingPhases == null || s.phases == null) return s;
      const both = ALL_PHASES.filter(
        (p) => s.phases?.includes(p) === true || s.pendingPhases?.includes(p) === true,
      ).join('');
      return { ...s, phases: both };
    }),
  };
}

/**
 * The fixed load of `node` on each phase. Each station of `reservedKw` counts
 * in the unit it holds: a single-phase charger and a W limit in full on every
 * phase they might use (`singlePhaseChargerLoad`, `wattLimitPhaseLoad`), an A
 * limit at its circuit's share. A station split per phase counts at its
 * circuit's share too: its limit was sent at three times its busiest share. A
 * zone counts as its reservation says (`reservedPhaseShare`).
 */
export function fixedPhaseLoad(
  node: HierarchyNode,
  reservedKw: ReadonlyMap<string, number>,
  into: PhaseLoad,
): void {
  const single = node.supplySinglePhaseLoadKw ?? 0;
  const spread = node.unmanagedLoadKw + (node.supplyLoadKw ?? 0) - single;
  if (spread > 0 || single > 0) {
    for (const phase of ALL_PHASES) {
      into[phase] += spread * panelOwnPhaseShare(node.phases) + single;
    }
  }
  for (const child of node.children) {
    if (mapsThroughStepDown(node, child)) {
      const secondary: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
      fixedPhaseLoad(child, reservedKw, secondary);
      const primary = stepDownPrimaryPhases(secondary);
      for (const phase of ALL_PHASES) into[phase] += primary[phase];
    } else if (child.type === 'circuit') {
      const { phases, share } = circuitPhaseShare(child.phaseConnections, node.phases);
      let fixed = fixedLoadKw(child, reservedKw);
      for (const station of child.stations) {
        const kw = reservedKw.get(station.id);
        if (kw == null || phases.length !== 3) continue;
        const load =
          station.reservedPhaseShare ??
          singlePhaseChargerLoad(station) ??
          wattLimitPhaseLoad(station);
        if (load == null) continue;
        fixed -= kw;
        for (const phase of ALL_PHASES) into[phase] += kw * load[phase];
      }
      for (const phase of phases) into[phase] += fixed * share;
    } else if (node.phases === 3 && child.phases !== 3 && child.phaseConnections != null) {
      // A single-phase sub-panel that names its feeding phases loads only those.
      const { phases, share } = subPanelPhaseShare(node, child);
      const fixed = fixedLoadKw(child, reservedKw);
      for (const phase of phases) into[phase] += fixed * share;
    } else {
      fixedPhaseLoad(child, reservedKw, into);
    }
  }
}

/**
 * What the stations of a zone load together at `stationKw`, by station database id: in all and
 * on each phase, without the fixed loads. A zone without three phases counts evenly.
 */
export function zoneLoad(root: HierarchyNode, stationKw: ReadonlyMap<string, number>): ZoneLoad {
  const kw = [...stationKw.values()].reduce((sum, v) => sum + v, 0);
  if (root.phases !== 3) return evenLoad(kw);
  const fixed: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
  const all: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
  fixedPhaseLoad(root, new Map(), fixed);
  fixedPhaseLoad(root, stationKw, all);
  return { kw, L1: all.L1 - fixed.L1, L2: all.L2 - fixed.L2, L3: all.L3 - fixed.L3 };
}

/**
 * The circuit phases a session draws on and the share of its draw each carries. A session
 * whose phases are not known takes the circuit's share (`circuitPhaseShare`). On a circuit
 * of two phases a single-phase car draws on one of them: the one it names, else (the
 * station counts its own lines from L1) the one in that place.
 */
function measuredSessionPhases(
  session: EvseSessionInfo,
  circuit: { phases: readonly Phase[]; share: number },
): { phases: readonly Phase[]; share: number } {
  if (circuit.phases.length === 3) {
    const labels = sessionPhaseLabels(session, 3) as Phase[];
    return { phases: labels, share: 1 / labels.length };
  }
  if (circuit.phases.length !== 2 || phaseCountOf(session.phases) !== 1) return circuit;
  const line = session.phases as Phase;
  const phase = circuit.phases.includes(line) ? line : circuit.phases[ALL_PHASES.indexOf(line)];
  return phase == null ? circuit : { phases: [phase], share: 1 };
}

/** Adds the measured draw of a station to the phases of its circuit. */
function addStationDraw(
  station: StationPowerInfo,
  circuit: { phases: readonly Phase[]; share: number },
  into: PhaseLoad,
): void {
  const wired = singlePhaseChargerLoad(station);
  const [first, ...others] = wired == null ? (station.sessions ?? []) : [];
  // The only session draws all the station draws, with or without a reading of its EVSE.
  const sessions =
    first == null
      ? []
      : others.length === 0
        ? [{ ...first, drawKw: station.currentDrawKw }]
        : [first, ...others];
  const sessionsKw = sessions.reduce((sum, s) => sum + Math.max(0, s.drawKw ?? 0), 0);
  // The station reading is what the node's total counts: the sessions share it.
  const scale = sessionsKw > 0 ? Math.min(1, station.currentDrawKw / sessionsKw) : 0;
  for (const session of sessions) {
    const kw = Math.max(0, session.drawKw ?? 0) * scale;
    // After a phase choice the car is still measured on its own phase until it moves.
    const phases = session.pendingPhases ?? session.phases;
    const on = measuredSessionPhases({ ...session, phases }, circuit);
    for (const phase of on.phases) into[phase] += kw * on.share;
  }
  const rest = Math.max(0, station.currentDrawKw - sessionsKw * scale);
  for (const phase of circuit.phases) into[phase] += rest * (wired?.[phase] ?? circuit.share);
}

/**
 * What the load management page shows on each phase of a node: the measured
 * draw of every session on the phases it charges on, as the limits count it,
 * and the fixed loads (`fixedPhaseLoad`). A draw whose phases are not known
 * takes its circuit's share. Shown only: no limit is decided from it.
 */
export function measuredPhaseLoad(node: HierarchyNode): PhaseLoad {
  const load: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
  fixedPhaseLoad(node, new Map(), load);
  addMeasuredDraw(node, load);
  return load;
}

function addMeasuredDraw(node: HierarchyNode, into: PhaseLoad): void {
  for (const child of node.children) {
    if (mapsThroughStepDown(node, child)) {
      const secondary: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
      addMeasuredDraw(child, secondary);
      const primary = stepDownPrimaryPhases(secondary);
      for (const phase of ALL_PHASES) into[phase] += primary[phase];
    } else if (child.type === 'circuit') {
      const wiring = circuitPhaseShare(child.phaseConnections, node.phases);
      for (const station of child.stations) {
        if (node.phases === 3) addStationDraw(station, wiring, into);
        else for (const phase of wiring.phases) into[phase] += station.currentDrawKw * wiring.share;
      }
    } else if (node.phases === 3 && child.phases !== 3 && child.phaseConnections != null) {
      const { phases, share } = subPanelPhaseShare(node, child);
      const drawKw = child.currentDrawKw - fixedLoadKw(child, new Map());
      for (const phase of phases) into[phase] += drawKw * share;
    } else {
      addMeasuredDraw(child, into);
    }
  }
}

/**
 * The per-phase split of a station alone on a three-phase circuit
 * (`stationPhaseWeights`), null when it keeps the even spread. The one test of
 * "split per phase" for the allocation and the send (`withPhaseWeights`). A
 * station limited in W is never split: its limit counts in full on every
 * phase (`wattLimitPhaseLoad`), so a split would only raise it.
 */
export function stationSplitWeights(
  circuit: HierarchyNode,
  station: StationPowerInfo,
): PhaseLoad | null {
  if (station.rateUnit === 'W') return null;
  if (circuit.type !== 'circuit' || circuit.stations.length !== 1) return null;
  if (getCircuitPhases(circuit.phaseConnections).length !== 3) return null;
  return stationPhaseWeights(withPendingPhases(station));
}

/** Marks every station whose limit is split per phase (`stationSplitWeights`). */
function markPhaseSplitStations(nodes: readonly HierarchyNode[]): void {
  for (const node of nodes) {
    for (const station of node.stations) {
      station.phaseSplit = stationSplitWeights(node, station) != null;
    }
    markPhaseSplitStations(node.children);
  }
}

/**
 * Sets each station's `rateUnit` to the unit it is sent its limit in, so the
 * phase accounting counts the limit the station holds: the unit it proved
 * (`provenRateUnit`: A once it accepted an A limit, kept on a refusal), else
 * `sendRateUnit` with the units it refused (after a refused W limit the
 * station is sent and holds A).
 */
export function withSendRateUnits(
  stations: StationPowerInfo[],
  previous: readonly AppliedAllocation[] | null,
): void {
  const byId = new Map((previous ?? []).map((a) => [a.stationDbId, a]));
  for (const station of stations) {
    const entry = byId.get(station.id);
    // A unit the station proved is kept: no swap on a refusal.
    const proven = provenRateUnit(station, entry?.acceptedUnits ?? [], entry?.rejectedUnits ?? []);
    if (proven != null) {
      station.rateUnit = proven;
      continue;
    }
    if (entry == null) continue;
    const units = entry.rejectedUnits ?? [];
    if (units.length > 0) station.rateUnit = sendRateUnit(station, units);
  }
}

/**
 * Fixed load of a panel for its capacity check, in kW at the panel voltage:
 * like `fixedLoadKw`, with each circuit weighted by `legWeight`.
 */
export function weightedFixedKw(
  node: HierarchyNode,
  reservedKw: ReadonlyMap<string, number>,
): number {
  let fixed = ownFixedKw(node);
  for (const station of node.stations) {
    fixed += reservedKw.get(station.id) ?? 0;
  }
  for (const child of node.children) {
    fixed +=
      child.type === 'circuit'
        ? fixedLoadKw(child, reservedKw) * legWeight(node, child)
        : weightedFixedKw(child, reservedKw);
  }
  return fixed;
}

/**
 * Compute hierarchical allocation respecting panel and circuit constraints.
 *
 * Algorithm:
 * 1. For each leaf circuit: allocate among active online stations using the
 *    strategy, within the circuit capacity minus its fixed load (unmanaged
 *    loads and the reservations of offline stations).
 * 2. For each panel (bottom-up): the stations get at most the panel capacity
 *    minus the safety margin and every fixed load below the panel (its own
 *    unmanaged loads, those of its circuits and sub-panels, and the
 *    reservations). Above that, scale all station allocations down
 *    proportionally. On a three-phase panel, then scale the circuits of each
 *    overloaded phase.
 * 3. Return final per-station allocations, never negative.
 *
 * `reservedKw` maps a station database id to the power kept for it while it
 * is offline with an active session.
 *
 * `planned` (departure-aware sites): `kw` maps a station to the power the depot
 * plan gives its planned sessions in the current slot, capped at the station
 * maximum. Such a station gets that power first; the other stations of the
 * circuit share what is left, and a planned station in `sharing` (it also has
 * an unplanned session) takes part in that share on top of its planned power.
 * `minKw` raises the planned station's minimum (the 6 A floor of its AC
 * sessions), so the panel and phase limits, which cut everything alike, never
 * cut a planned session below it: they stop the station instead.
 */
export function computeHierarchicalAllocation(
  roots: HierarchyNode[],
  strategy: LoadAllocationStrategy,
  reservedKw: ReadonlyMap<string, number> = new Map(),
  planned: PlannedAllocationInput = {},
): AllocationResult[] {
  markPhaseSplitStations(roots);
  const plannedKw = planned.kw ?? new Map<string, number>();
  const sharingPlanned = planned.sharing ?? new Set<string>();
  const plannedMinKw = planned.minKw ?? new Map<string, number>();
  // Mutable map: stationDbId -> allocatedKw
  const allocationMap = new Map<string, AllocationResult>();
  // Planned stations as the reductions see them: their minimum raised.
  const effective = new Map<string, StationPowerInfo>();
  const effectiveStation = (station: StationPowerInfo): StationPowerInfo =>
    effective.get(station.id) ?? station;
  // The phase shares of a station split per phase: only a station alone on a
  // three-phase circuit, so its circuit's phases are its own.
  const splitWeights = (circuit: HierarchyNode, station: StationPowerInfo): PhaseLoad | null =>
    stationSplitWeights(circuit, effectiveStation(station));
  // What one kW of a station's allocation puts on each phase of its
  // three-phase circuit: a station split per phase its busiest share on every
  // phase (one limit for all phases, K01.FR.51), a single-phase charger its
  // full power on its phase, and a W station limit its whole power on every
  // phase (`wattLimitPhaseLoad`). Null: its circuit's share (P / 3).
  const phaseMultipliers = (
    circuit: HierarchyNode,
    station: StationPowerInfo,
  ): PhaseLoad | null => {
    const single = singlePhaseChargerLoad(station);
    if (single != null) return single;
    const weights = splitWeights(circuit, station);
    if (weights != null) {
      const top = Math.max(weights.L1, weights.L2, weights.L3);
      return { L1: top, L2: top, L3: top };
    }
    return wattLimitPhaseLoad(station);
  };

  // Pass 1: Allocate within each circuit
  function allocateCircuit(circuit: HierarchyNode): void {
    const capacity = Math.max(0, circuit.maxContinuousKw - fixedLoadKw(circuit, reservedKw));
    // A station with a reservation (offline, or a limit it has not accepted)
    // is a fixed load and gets no allocation.
    const allocatable = circuit.stations.filter((s) => !reservedKw.has(s.id));
    const plannedStations = allocatable.filter(
      (s) => plannedKw.has(s.id) && s.isOnline && s.hasActiveSession,
    );
    const plannedIds = new Set(plannedStations.map((s) => s.id));
    const plannedEntries = plannedStations.map((station) => {
      const raised = {
        ...station,
        minPowerKw: Math.max(station.minPowerKw, plannedMinKw.get(station.id) ?? 0),
      };
      effective.set(station.id, raised);
      const kw = Math.max(0, plannedKw.get(station.id) ?? 0);
      return {
        station: raised,
        alloc: toResult(
          station,
          station.maxPowerKw > 0 ? Math.min(kw, station.maxPowerKw) : kw,
          'depot_plan',
        ),
      };
    });
    // A plan read before a capacity change can ask for more than the circuit holds.
    reduceAllocations(plannedEntries, capacity);
    const plannedTotal = plannedEntries.reduce((sum, e) => sum + e.alloc.allocatedKw, 0);
    const available = Math.max(0, capacity - plannedTotal);
    const plannedPartKw = new Map(plannedEntries.map((e) => [e.station.id, e.alloc.allocatedKw]));

    const sharers: StationPowerInfo[] = [];
    for (const station of allocatable) {
      if (!plannedIds.has(station.id)) {
        sharers.push(station);
        continue;
      }
      if (!sharingPlanned.has(station.id)) continue;
      const plannedPart = plannedPartKw.get(station.id) ?? 0;
      if (station.maxPowerKw <= 0) {
        sharers.push({ ...station, minPowerKw: 0 });
      } else if (station.maxPowerKw - plannedPart > EPSILON_KW) {
        sharers.push({ ...station, maxPowerKw: station.maxPowerKw - plannedPart, minPowerKw: 0 });
      }
    }
    const circuitAllocations =
      strategy === 'priority_based'
        ? computePriorityAllocation(sharers, available)
        : computeEqualShareAllocation(sharers, available);

    for (const entry of plannedEntries) {
      allocationMap.set(entry.station.id, entry.alloc);
    }
    for (const alloc of circuitAllocations) {
      const plannedAlloc = allocationMap.get(alloc.stationDbId);
      if (plannedAlloc != null && plannedIds.has(alloc.stationDbId)) {
        plannedAlloc.allocatedKw += alloc.allocatedKw;
      } else {
        allocationMap.set(alloc.stationDbId, alloc);
      }
    }
    // On a three-phase circuit each phase stays within a third of it, its
    // breaker per phase: a station split per phase, a single-phase charger or
    // a reserved station's W limit puts more than a third of its power on one
    // phase.
    const threePhase =
      circuit.phaseConnections != null
        ? getCircuitPhases(circuit.phaseConnections).length === 3
        : circuit.phases === 3;
    if (threePhase) {
      const fixedPhases: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
      fixedPhaseLoad(
        {
          ...circuit,
          type: 'panel',
          children: [circuit],
          unmanagedLoadKw: 0,
          supplyLoadKw: 0,
          supplySinglePhaseLoadKw: 0,
        },
        reservedKw,
        fixedPhases,
      );
      for (const phase of ALL_PHASES) {
        const limit = Math.max(0, circuit.maxContinuousKw / 3 - fixedPhases[phase]);
        const weights = new Map<string, number>();
        for (let attempt = 0; attempt < 10; attempt++) {
          let load = 0;
          const entries: Array<{ station: StationPowerInfo; alloc: AllocationResult }> = [];
          for (const st of circuit.stations) {
            const alloc = allocationMap.get(st.id);
            if (alloc == null) continue;
            const m = phaseMultipliers(circuit, st)?.[phase] ?? 1 / 3;
            if (m <= 0) continue;
            load += alloc.allocatedKw * m;
            const station = effectiveStation(st);
            weights.set(station.id, m);
            entries.push({ station, alloc });
          }
          if (load <= limit + 1e-9 || load <= 0) break;
          reduceAllocations(entries, limit, 'circuit_limit', (st) => weights.get(st.id) ?? 0);
        }
      }
    }
  }

  // What a station may draw on its allocation: a station split per phase is
  // sent three times its busiest phase share (its station limit applies to
  // every phase, K01.FR.51), so it counts at that limit.
  function heldAllocationKw(
    circuit: HierarchyNode,
    station: StationPowerInfo,
    allocatedKw: number,
  ): number {
    const weights = circuit.type === 'circuit' ? splitWeights(circuit, station) : null;
    if (weights == null) return allocatedKw;
    return allocatedKw * 3 * Math.max(weights.L1, weights.L2, weights.L3);
  }

  // Station allocations below a panel, in kW at the panel voltage: each
  // circuit weighted by `legWeight` (1 unless it runs below the voltage of
  // its single-phase panel).
  function stationAllocatedKw(node: HierarchyNode): number {
    let total = 0;
    for (const station of node.stations) {
      total += heldAllocationKw(node, station, allocationMap.get(station.id)?.allocatedKw ?? 0);
    }
    for (const child of node.children) {
      total += stationAllocatedKw(child) * legWeight(node, child);
    }
    return total;
  }

  // Pass 2: Enforce panel constraints bottom-up
  function enforcePanel(panel: HierarchyNode): void {
    for (const child of panel.children) {
      if (child.type === 'circuit') {
        allocateCircuit(child);
      } else {
        enforcePanel(child);
      }
    }

    // A panel or a transformer: its capacity plus any supply credit
    // (`nodeCapacityKw`), less every fixed load below it.
    const panelAvailable = Math.max(0, nodeCapacityKw(panel) - weightedFixedKw(panel, reservedKw));
    const nodeReason: LoadAllocationReason =
      panel.type === 'transformer' ? 'transformer_limit' : 'panel_limit';
    // Without lower-voltage circuits the weighted demand is the plain total
    // and one cut fits. With them, a cut changes the mix, so measure again.
    for (let attempt = 0; attempt < 10; attempt++) {
      const stationDemand = stationAllocatedKw(panel);
      if (stationDemand <= panelAvailable + EPSILON_KW || stationDemand <= 0) break;
      const entries = entriesUnder(panel, null);
      const total = entries.reduce((sum, e) => sum + e.alloc.allocatedKw, 0);
      reduceAllocations(entries, (total * panelAvailable) / stationDemand, nodeReason);
    }

    // For three-phase panels, check per-phase constraints on the scaled
    // allocations. Each phase is measured again after the previous phase's
    // scaling, so a circuit on two overloaded phases is not cut twice.
    if (panel.phases === 3 && panel.perPhaseCapacityKw != null) {
      const fixedPhases: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
      fixedPhaseLoad(panel, reservedKw, fixedPhases);
      for (const phase of ['L1', 'L2', 'L3'] as const) {
        const perPhaseLimit = Math.max(
          0,
          panel.perPhaseCapacityKw -
            panel.safetyMarginKw / 3 -
            fixedPhases[phase] +
            (panel.supplyPhaseCreditKw?.[phase] ?? 0),
        );
        // Reduce only the circuits on this overloaded phase. A circuit on two
        // or three phases loads this one with part of its power, so measure
        // again until the phase fits (stopping a station changes the mix).
        // Each station's load on this phase per kW of its allocation, as the
        // phase accounting counts it (it does not depend on the allocations).
        const weights = new Map<string, number>();
        const weightOn = (station: StationPowerInfo): number => {
          const known = weights.get(station.id);
          if (known != null) return known;
          const one = new Map([[station.id, { allocatedKw: 1 } as AllocationResult]]);
          const load: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
          computePhaseAllocations(panel, load, one);
          weights.set(station.id, load[phase]);
          return load[phase];
        };
        for (let attempt = 0; attempt < 10; attempt++) {
          const phaseAllocated: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
          computePhaseAllocations(panel, phaseAllocated, allocationMap);
          if (phaseAllocated[phase] <= perPhaseLimit + 1e-9 || phaseAllocated[phase] <= 0) break;
          reduceAllocations(entriesUnder(panel, phase), perPhaseLimit, nodeReason, weightOn);
        }
      }
    }
  }

  // The allocated stations under a node, only those on circuits using
  // `phase` when one is given.
  function entriesUnder(
    node: HierarchyNode,
    phase: 'L1' | 'L2' | 'L3' | null,
    allocMap: ReadonlyMap<string, AllocationResult> = allocationMap,
  ): Array<{ station: StationPowerInfo; alloc: AllocationResult }> {
    const result: Array<{ station: StationPowerInfo; alloc: AllocationResult }> = [];
    for (const child of node.children) {
      if (phase != null && mapsThroughStepDown(node, child)) {
        // A primary phase carries two secondary phases of a step-down unit.
        const seen = new Set<string>();
        for (const secondary of STEP_DOWN_SECONDARY_OF[phase]) {
          for (const entry of entriesUnder(child, secondary, allocMap)) {
            if (seen.has(entry.alloc.stationDbId)) continue;
            seen.add(entry.alloc.stationDbId);
            result.push(entry);
          }
        }
      } else if (child.type === 'circuit') {
        if (
          phase != null &&
          !circuitPhaseShare(child.phaseConnections, node.phases).phases.includes(phase)
        ) {
          continue;
        }
        for (const station of child.stations) {
          const alloc = allocMap.get(station.id);
          if (alloc == null) continue;
          // A station split per phase loads every phase at its busiest share,
          // so it is cut for every phase; a single-phase charger only for its own.
          const m = phase != null && node.phases === 3 ? phaseMultipliers(child, station) : null;
          if (m != null && phase != null && m[phase] <= 0) continue;
          result.push({ station: effectiveStation(station), alloc });
        }
      } else {
        // A single-phase sub-panel that names its feeding phases loads only those.
        if (
          phase != null &&
          node.phases === 3 &&
          child.phases !== 3 &&
          !subPanelPhaseShare(node, child).phases.includes(phase)
        ) {
          continue;
        }
        result.push(...entriesUnder(child, phase, allocMap));
      }
    }
    return result;
  }

  // Compute per-phase allocated power from circuits under a panel
  function computePhaseAllocations(
    node: HierarchyNode,
    phaseAllocated: PhaseLoad,
    allocMap: Map<string, AllocationResult>,
  ): void {
    for (const child of node.children) {
      if (mapsThroughStepDown(node, child)) {
        const secondary: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
        computePhaseAllocations(child, secondary, allocMap);
        const primary = stepDownPrimaryPhases(secondary);
        for (const phase of ALL_PHASES) phaseAllocated[phase] += primary[phase];
      } else if (child.type === 'circuit') {
        const { phases, share } = circuitPhaseShare(child.phaseConnections, node.phases);
        let circuitTotal = 0;
        for (const station of child.stations) {
          const alloc = allocMap.get(station.id);
          if (alloc == null) continue;
          // A station split per phase is sent one limit for every phase at its
          // busiest share (a station limit carries no per-phase values,
          // K01.FR.143), so it loads every phase at that share.
          const m = phases.length === 3 ? phaseMultipliers(child, station) : null;
          if (m != null) {
            for (const phase of ALL_PHASES) phaseAllocated[phase] += alloc.allocatedKw * m[phase];
          } else {
            circuitTotal += alloc.allocatedKw;
          }
        }
        for (const phase of phases) {
          phaseAllocated[phase] += circuitTotal * share;
        }
      } else if (node.phases === 3 && child.phases !== 3 && child.phaseConnections != null) {
        // A single-phase sub-panel that names its feeding phases loads only those.
        const { phases, share } = subPanelPhaseShare(node, child);
        let subTotal = 0;
        for (const entry of entriesUnder(child, null, allocMap))
          subTotal += entry.alloc.allocatedKw;
        for (const phase of phases) phaseAllocated[phase] += subTotal * share;
      } else {
        computePhaseAllocations(child, phaseAllocated, allocMap);
      }
    }
  }

  // Process all root panels
  for (const root of roots) {
    enforcePanel(root);
  }

  return [...allocationMap.values()].map((a) => ({
    ...a,
    allocatedKw: Math.max(0, a.allocatedKw),
  }));
}

/**
 * Site capacity for the allocation log: `siteLimitKw` is the capacity of the
 * roots (service transformers where they exist, else top-level panels) after
 * their safety margin plus their supply credit (`nodeCapacityKw`),
 * `availableKw` what is left of it for the managed stations after every fixed
 * load, and `supplyCreditKw` the battery and solar credit the tree used (each
 * asset once, where some node took it).
 */
export function summarizeSiteCapacity(
  roots: HierarchyNode[],
  reservedKw: ReadonlyMap<string, number>,
): { siteLimitKw: number; availableKw: number; supplyCreditKw: number } {
  let siteLimitKw = 0;
  let availableKw = 0;
  for (const root of roots) {
    const capacity = Math.max(0, nodeCapacityKw(root));
    siteLimitKw += capacity;
    availableKw += Math.max(0, capacity - fixedLoadKw(root, reservedKw));
  }
  let supplyCreditKw = 0;
  const walk = (nodes: readonly HierarchyNode[]): void => {
    for (const node of nodes) {
      for (const asset of node.energyAssets ?? []) {
        if (asset.creditApplied) supplyCreditKw += asset.creditKw;
      }
      walk(node.children);
    }
  };
  walk(roots);
  return { siteLimitKw, availableKw, supplyCreditKw };
}

/** A session that has been sent a phase follows it after this long, or keeps its own. */
export const PHASE_TO_USE_SETTLE_MS = 60_000;

/** Another phase is taken only with at least this much more headroom, kW (else the choice stays). */
export const PHASE_SELECTION_MARGIN_KW = 1.5;

/** ...and at least this share of the phase capacity more. */
export const PHASE_SELECTION_MARGIN_SHARE = 0.1;

/**
 * Phase selection (OCPP 2.x K01.FR.19, K01.FR.20, K01.FR.46): a single-phase
 * car on a three-phase charger whose EVSE reports
 * SmartChargingCtrlr.ACPhaseSwitchingSupported, limited per EVSE on a
 * three-phase circuit with a known phase rotation, is sent the phase of the
 * nearest three-phase panel above it with the most headroom (its capacity per
 * phase less the measured load, the car's own draw taken off its phase now).
 * The choice stays for the session unless another phase has clearly more
 * headroom (`PHASE_SELECTION_MARGIN_KW`, `PHASE_SELECTION_MARGIN_SHARE`). The
 * session is counted on that phase, and also on the phase it is measured on
 * until the car moves (`pendingPhases`); `phaseToUse` is the EVSE's phase
 * wired to it. A station that refused a choice, or still measures the car on
 * another phase `PHASE_TO_USE_SETTLE_MS` after it, keeps the measured phase
 * for the session (`phaseToUseRefused`).
 */
export function selectSessionPhases(roots: readonly HierarchyNode[], nowMs: number): void {
  const visit = (node: HierarchyNode, panel: HierarchyNode | null): void => {
    const threePhasePanel =
      node.type !== 'circuit' && node.phases === 3 && node.perPhaseCapacityKw != null
        ? node
        : panel;
    if (
      node.type === 'circuit' &&
      threePhasePanel != null &&
      circuitConductorPhases(node.phaseConnections, node.phases) === 3
    ) {
      for (const station of node.stations) selectStationPhases(station, threePhasePanel, nowMs);
    }
    for (const child of node.children) visit(child, threePhasePanel);
  };
  for (const root of roots) visit(root, null);
}

function selectStationPhases(station: StationPowerInfo, panel: HierarchyNode, nowMs: number): void {
  if (
    !station.isOnline ||
    station.singlePhaseOnThreePhase === true ||
    (station.circuitPhases ?? 1) < 3 ||
    effectiveBalancingMode(station) !== 'evse' ||
    station.sessions == null
  ) {
    return;
  }
  station.sessions = station.sessions.map((s) => {
    const cleared = { ...s, phaseToUse: null, phaseToUseSinceMs: null, pendingPhases: null };
    if (s.kind !== 'ac' || s.phaseSwitching !== true || s.rotation == null) return cleared;
    if (s.phaseToUseRefused === true) return cleared;
    const measured = s.measuredPhases;
    if (measured == null || phaseCountOf(measured) !== 1) return cleared;
    // A choice the car still does not follow after the settle time: keep its own phase.
    if (
      s.phaseToUse != null &&
      s.phaseToUseSinceMs != null &&
      nowMs - s.phaseToUseSinceMs >= PHASE_TO_USE_SETTLE_MS &&
      measured !== `L${String(s.phaseToUse)}`
    ) {
      return { ...cleared, phaseToUseRefused: true };
    }
    const capacity = panel.perPhaseCapacityKw ?? 0;
    const load = panel.phaseLoad ?? { L1: 0, L2: 0, L3: 0 };
    const own = phasesThroughRotation(measured as EvPhases, s.rotation) as Phase;
    const headroom = (p: Phase): number =>
      capacity - load[p] + (p === own ? Math.max(0, s.drawKw ?? 0) : 0);
    let best: Phase = ALL_PHASES.reduce((a, b) => (headroom(b) > headroom(a) ? b : a));
    const held =
      s.phaseToUse != null
        ? (phasesThroughRotation(`L${String(s.phaseToUse)}` as EvPhases, s.rotation) as Phase)
        : null;
    const margin = Math.max(PHASE_SELECTION_MARGIN_KW, capacity * PHASE_SELECTION_MARGIN_SHARE);
    if (held != null && headroom(best) - headroom(held) < margin) best = held;
    const phaseToUse = componentPhaseOn(s.rotation, best);
    if (phaseToUse == null) return cleared;
    return {
      ...s,
      phases: best,
      pendingPhases: own === best ? null : own,
      phaseToUse,
      phaseToUseSinceMs: s.phaseToUse === phaseToUse ? (s.phaseToUseSinceMs ?? nowMs) : nowMs,
    };
  });
}

/**
 * The per-EVSE limits of the managed stations limited per EVSE this cycle. The
 * charging sessions share the allocation; a session in `paused` takes no share
 * and gets 0 A (0 W).
 */
export function siteEvseLimits(
  managed: readonly StationPowerInfo[],
  allocations: readonly AllocationResult[],
  rates: ReadonlyMap<string, StationRate>,
  strategy: LoadAllocationStrategy,
  nowMs: number,
  paused: ReadonlySet<string> = new Set(),
): Map<string, EvseLimitResult[]> {
  const byStation = new Map(allocations.map((a) => [a.stationDbId, a]));
  const result = new Map<string, EvseLimitResult[]>();
  const split = strategy === 'priority_based' ? 'priority_based' : 'equal_share';
  for (const station of managed) {
    if (!station.isOnline || effectiveBalancingMode(station) !== 'evse') continue;
    const allocation = byStation.get(station.id);
    if (allocation == null) continue;
    const rate = rates.get(station.id);
    const sessions = station.sessions ?? [];
    const charging = sessions.filter((s) => !paused.has(s.sessionId));
    const limitsOf = (of: StationPowerInfo): EvseLimitResult[] => {
      const counted = withPendingPhases(of);
      const limits = computeEvseLimits(
        counted,
        allocation.allocatedKw,
        rate,
        split,
        allocation.phaseWeights ?? null,
        nowMs,
      );
      return counted === of ? limits : limits.map((l) => withChosenPhase(l, of, rate));
    };
    const shared = charging.length > 0 ? limitsOf({ ...station, sessions: charging }) : [];
    const pausedLimits =
      charging.length === sessions.length
        ? []
        : limitsOf(station)
            .filter((l) => paused.has(l.sessionId))
            .map(pausedSessionLimit);
    const sent = [...shared, ...pausedLimits];
    if (sent.length > 0) result.set(station.id, sent);
  }
  return result;
}

/** The EVSE limit of a paused session: 0 A for AC, 0 W for DC. */
function pausedSessionLimit(limit: EvseLimitResult): EvseLimitResult {
  return {
    ...limit,
    limitA: limit.limitA == null ? null : 0,
    limitKw: 0,
    paused: true,
    reason: 'ac_min_pause',
  };
}

/**
 * The EVSE limit of a session counted on its own and its chosen phase
 * (`withPendingPhases`) as it is sent: one phase, the chosen one.
 */
function withChosenPhase(
  limit: EvseLimitResult,
  station: StationPowerInfo,
  rate: StationRate | undefined,
): EvseLimitResult {
  const session = station.sessions?.find((s) => s.sessionId === limit.sessionId);
  if (session?.pendingPhases == null || limit.kind !== 'ac' || limit.limitA == null) return limit;
  const voltageV = rate?.voltageV ?? station.circuitVoltageV ?? 0;
  return {
    ...limit,
    phases: 1,
    limitKw: (limit.limitA * voltageV) / 1000,
    ...(session.phaseToUse != null
      ? { phaseToUse: session.phaseToUse, phaseToUseSinceMs: session.phaseToUseSinceMs ?? null }
      : {}),
  };
}

/**
 * A copy of the tree as it counts once every battery and solar reading is
 * stale: no credit, and every asset load as without a reading (a battery that
 * may charge from the grid at its rating, D9). The limits a station holds
 * without an end date are computed on it (security case 334).
 */
export function withoutAssetReadings(roots: readonly HierarchyNode[]): HierarchyNode[] {
  const copy = structuredClone(roots) as HierarchyNode[];
  const walk = (nodes: HierarchyNode[]): void => {
    for (const node of nodes) {
      delete node.supplyCreditKw;
      delete node.supplyPhaseCreditKw;
      if (node.fallbackSupplyLoadKw != null) node.supplyLoadKw = node.fallbackSupplyLoadKw;
      else delete node.supplyLoadKw;
      if (node.fallbackSupplySinglePhaseLoadKw != null) {
        node.supplySinglePhaseLoadKw = node.fallbackSupplySinglePhaseLoadKw;
      } else {
        delete node.supplySinglePhaseLoadKw;
      }
      walk(node.children);
    }
  };
  walk(copy);
  return copy;
}

/** The earliest end of a fresh battery or solar reading on the tree, ms; null without one. */
export function assetReadingsFreshUntilMs(roots: readonly HierarchyNode[]): number | null {
  let earliest: number | null = null;
  const walk = (nodes: readonly HierarchyNode[]): void => {
    for (const node of nodes) {
      for (const asset of node.energyAssets ?? []) {
        const until = asset.freshUntil?.getTime();
        if (until != null && (earliest == null || until < earliest)) earliest = until;
      }
      walk(node.children);
    }
  };
  walk(roots);
  return earliest;
}

/**
 * Splits the limits that rest on battery and solar readings (security case
 * 334): each station's limit computed on the tree without readings
 * (`withoutAssetReadings`; a departure-aware site shares it equally, as when
 * its plan fails) becomes its limit without an end date, capped at its
 * allocation. A station whose allocation is higher keeps it as a credit
 * limit until `validToMs`, one clock margin before the earliest end of a fresh
 * reading; one that takes no credit profile (`takesCreditProfile`) gets the
 * lower limit only.
 */
export function splitCreditLimits(
  hierarchy: HierarchyNode[],
  strategy: LoadAllocationStrategy,
  reservedKw: ReadonlyMap<string, number>,
  allocations: AllocationResult[],
  managed: readonly StationPowerInfo[],
  nowMs: number,
): { allocations: AllocationResult[]; baseKw: Map<string, number>; validToMs: number | null } {
  const baseKw = new Map<string, number>();
  const freshUntil = assetReadingsFreshUntilMs(hierarchy);
  if (freshUntil == null || allocations.length === 0) {
    return { allocations, baseKw, validToMs: null };
  }
  const without = computeHierarchicalAllocation(
    withoutAssetReadings(hierarchy),
    strategy === 'departure_aware' ? 'equal_share' : strategy,
    reservedKw,
  );
  const withoutById = new Map(without.map((a) => [a.stationDbId, a.allocatedKw]));
  // A station whose clock runs behind keeps a credit profile up to the clock
  // margin past its end, so the profile ends one margin before the readings do,
  // and a credit that would last less than one cycle is not sent at all.
  const creditEndMs = freshUntil - CREDIT_CLOCK_MARGIN_MS;
  if (creditEndMs - nowMs <= LOAD_MANAGEMENT_CYCLE_MS) {
    return {
      allocations: allocations.map((a) => ({
        ...a,
        allocatedKw: Math.min(a.allocatedKw, withoutById.get(a.stationDbId) ?? 0),
      })),
      baseKw,
      validToMs: null,
    };
  }
  const stations = new Map(managed.map((s) => [s.id, s]));
  const split = allocations.map((a) => {
    const base = Math.min(a.allocatedKw, withoutById.get(a.stationDbId) ?? 0);
    if (base >= a.allocatedKw - EPSILON_KW) return a;
    const station = stations.get(a.stationDbId);
    if (station != null && !takesCreditProfile(station)) return { ...a, allocatedKw: base };
    baseKw.set(a.stationDbId, base);
    return a;
  });
  return { allocations: split, baseKw, validToMs: baseKw.size > 0 ? creditEndMs : null };
}

/**
 * A node the charging stations no limit bounds put over its limit (I1
 * unavoidable breach): a circuit, panel or transformer, or a Station Unit box
 * (`unit`, its id the unit's).
 */
export interface UnboundBreachNode {
  nodeId: string;
  nodeName: string;
  nodeType: HierarchyNode['type'] | 'unit';
  /** The stations no limit bounds below the node (one for a unit box), sorted. */
  stationDbIds: string[];
  /** Why each of them is unbound, by station id (the operator alert names it). */
  reasons?: Record<string, UnboundBreachReason>;
}

/**
 * Why load management cannot bound a station: it counts with no bound (a
 * refusal, a cut it never answered, no limit known), or it holds a charging
 * profile set outside load management.
 */
export type UnboundBreachReason = 'no_answer' | 'foreign_profile';

const BREACH_TOLERANCE_KW = 1e-3;

function threePhaseCircuit(node: HierarchyNode): boolean {
  return node.phaseConnections != null
    ? getCircuitPhases(node.phaseConnections).length === 3
    : node.phases === 3;
}

function overPhase(node: HierarchyNode, held: ReadonlyMap<string, number>): boolean {
  const load: PhaseLoad = { L1: 0, L2: 0, L3: 0 };
  if (node.type === 'circuit') {
    if (!threePhaseCircuit(node)) return false;
    fixedPhaseLoad(
      {
        ...node,
        type: 'panel',
        children: [node],
        unmanagedLoadKw: 0,
        supplyLoadKw: 0,
        supplySinglePhaseLoadKw: 0,
      },
      held,
      load,
    );
    return ALL_PHASES.some((p) => load[p] > node.maxContinuousKw / 3 + BREACH_TOLERANCE_KW);
  }
  if (node.phases !== 3 || node.perPhaseCapacityKw == null) return false;
  const perPhase = node.perPhaseCapacityKw;
  fixedPhaseLoad(node, held, load);
  return ALL_PHASES.some(
    (p) =>
      load[p] >
      perPhase -
        node.safetyMarginKw / 3 +
        (node.supplyPhaseCreditKw?.[p] ?? 0) +
        BREACH_TOLERANCE_KW,
  );
}

function stationsBelow(node: HierarchyNode, ids: ReadonlySet<string>, into: string[]): void {
  for (const s of node.stations) if (ids.has(s.id)) into.push(s.id);
  for (const child of node.children) stationsBelow(child, ids, into);
}

/**
 * The nodes whose fixed loads and the reservations of the charging stations no
 * limit bounds (`unboundIds`, reserved at `reservedKw`) alone exceed their
 * limit, as the allocation measures it: no other station's cut or stop can
 * bring them back (I1 unavoidable breach).
 */
export function unboundBreaches(
  roots: readonly HierarchyNode[],
  reservedKw: ReadonlyMap<string, number>,
  unboundIds: ReadonlySet<string>,
): UnboundBreachNode[] {
  const held = new Map([...reservedKw].filter(([id]) => unboundIds.has(id)));
  const found: UnboundBreachNode[] = [];
  if (held.size === 0) return found;
  const visit = (node: HierarchyNode): void => {
    for (const child of node.children) visit(child);
    const stationDbIds: string[] = [];
    stationsBelow(node, unboundIds, stationDbIds);
    if (stationDbIds.length === 0) return;
    const over =
      node.type === 'circuit'
        ? fixedLoadKw(node, held) > node.maxContinuousKw + BREACH_TOLERANCE_KW
        : weightedFixedKw(node, held) > nodeCapacityKw(node) + BREACH_TOLERANCE_KW;
    // A station no limit bounds and of no known maximum is counted at its circuit's
    // capacity, which never passes the circuit, yet it may draw more (fail closed).
    const unrated =
      node.type === 'circuit' &&
      node.stations.some((s) => unboundIds.has(s.id) && held.has(s.id) && s.maxPowerKw <= 0);
    if (over || unrated || overPhase(node, held)) {
      found.push({
        nodeId: node.id,
        nodeName: node.name,
        nodeType: node.type,
        stationDbIds: stationDbIds.sort(),
      });
    }
  };
  for (const root of roots) visit(root);
  return found.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
}

/**
 * The EVSEs of a station on EVSE defaults with only some defaults unbound: the
 * unbound EVSE numbers, and what each bounded default might enforce in box terms.
 */
export interface PartlyUnboundEvses {
  unbound: ReadonlySet<number>;
  bounded: ReadonlyMap<number, { a: number; kw: number }>;
}

/**
 * The unit boxes of the stations no limit bounds (`unboundIds`) whose EVSE
 * ratings together pass the box's continuous limit (`boxMayPassBudget`): no
 * limit of load management bounds what such a box carries, so it is recorded
 * and alerted like a node (I1 unavoidable breach).
 */
export function unitBoxBreaches(
  stations: readonly StationPowerInfo[],
  unboundIds: ReadonlySet<string>,
  partlyUnbound: ReadonlyMap<string, PartlyUnboundEvses> = new Map(),
): UnboundBreachNode[] {
  const found: UnboundBreachNode[] = [];
  for (const station of stations) {
    const partly = unboundIds.has(station.id) ? null : partlyUnbound.get(station.id);
    if (!unboundIds.has(station.id) && partly == null) continue;
    for (const budget of station.unitBudgets ?? []) {
      const inBox = (station.unitEvses ?? []).filter((e) => e.unitId === budget.unitId);
      // Partly unbound: the unbound EVSEs at their ratings, the others at
      // what their defaults might enforce; a box with no unbound EVSE is bounded.
      const evses =
        partly == null
          ? inBox
          : inBox.some((e) => partly.unbound.has(e.evseNumber))
            ? inBox.map((e) => {
                if (partly.unbound.has(e.evseNumber)) return e;
                const bounded = partly.bounded.get(e.evseNumber);
                return bounded == null ? e : { ...e, ratingA: bounded.a, ratingKw: bounded.kw };
              })
            : [];
      const supply = {
        voltageV: station.circuitVoltageV ?? 230,
        circuitPhases: station.circuitPhases ?? 1,
      };
      if (!boxMayPassBudget(budget, evses, supply)) continue;
      found.push({
        nodeId: budget.unitId,
        nodeName: budget.unitName ?? budget.unitId,
        nodeType: 'unit',
        stationDbIds: [station.id],
      });
    }
  }
  return found.sort((a, b) => a.nodeId.localeCompare(b.nodeId));
}

/** R3: a paused session stays paused at least this long, unless a session on its root ended. */
export const PAUSE_HOLD_MS = 15 * 60_000;
/** R4: a paused AC car still draws above this current on any phase. */
export const PAUSE_IGNORED_A = 1;
/** R4: a paused DC car still draws above this power. */
export const PAUSE_IGNORED_DC_KW = 1;
/** R4 for an AC reading in power only: 1 A on one phase at this voltage when the circuit has none. */
const FALLBACK_VOLTAGE_V = 230;

/** One session load management ends (R4): its station kept it drawing after accepting its pause. */
export interface SessionEndChoice {
  stationDbId: string;
  stationId: string;
  sessionId: string;
  transactionId: string;
}

// ---------------------------------------------------------------------------
// R1: current floor
// ---------------------------------------------------------------------------

/**
 * R1: the floors of a station's charging sessions (6 A on each AC session's
 * phases in its limit's terms) when `sentKw` is below them, else null.
 */
export function belowFloorsKw(station: StationPowerInfo, sentKw: number): number | null {
  const floors = sessionFloorsKw(station);
  if (!(floors > EPSILON_KW)) return null;
  return sentKw < floors - EPSILON_KW ? floors : null;
}

/**
 * R1: a limit for `station` (its paused sessions left out) is 0 or at least
 * the floors of the sessions it carries, never in between.
 */
export function withinFloor(station: StationPowerInfo, kw: number): number {
  return belowFloorsKw(station, kw) == null ? kw : 0;
}

// ---------------------------------------------------------------------------
// R2, R3: sharing and pauses
// ---------------------------------------------------------------------------

/** The tree with the `paused` sessions taken out: a paused session takes no share (R2). */
export function withoutPausedSessions(
  nodes: readonly HierarchyNode[],
  paused: ReadonlySet<string>,
): HierarchyNode[] {
  return nodes.map((node) => ({
    ...node,
    stations: node.stations.map((station) => {
      const sessions = station.sessions ?? [];
      if (!sessions.some((s) => paused.has(s.sessionId))) return { ...station };
      const kept = sessions.filter((s) => !paused.has(s.sessionId));
      return {
        ...station,
        sessions: kept,
        ...(kept.length === 0 ? { hasActiveSession: false } : {}),
      };
    }),
    children: withoutPausedSessions(node.children, paused),
  }));
}

interface Candidate {
  station: StationPowerInfo;
  session: EvseSessionInfo;
}

/**
 * R3 pause order: lowest rank first (station priority, then under the Priority strategy
 * tariff priority), then the session that started last, ties by station id.
 */
function pauseFirst(strategy: LoadAllocationStrategy): (a: Candidate, b: Candidate) => number {
  return (a, b) =>
    compareRank(
      sessionRank(a.station, a.session, strategy),
      sessionRank(b.station, b.session, strategy),
    ) ||
    b.session.startedAt.getTime() - a.session.startedAt.getTime() ||
    b.station.stationId.localeCompare(a.station.stationId) ||
    b.session.sessionId.localeCompare(a.session.sessionId);
}

/** R3 resume order: highest rank first, then the session that started first, ties by station id. */
function resumeFirst(strategy: LoadAllocationStrategy): (a: Candidate, b: Candidate) => number {
  const pause = pauseFirst(strategy);
  return (a, b) => -pause(a, b);
}

/**
 * One node whose floors do not fit (R3): a station allocated below the floors
 * of its sessions (its circuit is short, `unitId` null), or a unit box of a
 * station on EVSE Default Limits that cannot carry its sessions' floors.
 */
export interface Shortfall {
  stationDbId: string;
  unitId: string | null;
  /** A reserved station whose retry room cannot carry its floors: only its own sessions wait. */
  ownSessions?: boolean;
  /**
   * The size of the shortfall (D12a): the floors above what the station is
   * given (kW), or for a unit box the amperes its phases need above its budget.
   * A pause is kept only when it lowers the size of the shortfalls of its scope.
   */
  shortKw: number;
  /**
   * The node whose limit makes this shortfall (D10b): its id and
   * the stations under it. A new pause for it holds 15 minutes only when every
   * one was in force. Absent: not known, every station under the root.
   */
  node?: ShortNode;
}

/** The node that binds a shortfall: a circuit, panel, transformer or root, or a station for its own boxes or room. */
export interface ShortNode {
  id: string;
  stationIds: readonly string[];
}

/**
 * The shortfalls of one allocation in two views. `capacity`: the floors
 * against what the nodes carry, each station counted at the highest limit it
 * might enforce (I1), with no send state read as a shortage (I5): no room
 * capped at a reservation, no unbound EVSE rating in its box. Only this view
 * pauses (R3). `send`: today's limits as they may go out, a reserved station
 * at the room its retry is fitted to and an unbound EVSE at its rating in its
 * box (I1, R8): a session that does not fit there waits at 0 A this cycle with
 * no pause record.
 */
export interface PauseShortfalls {
  capacity: readonly Shortfall[];
  send: readonly Shortfall[];
}

/** What `decidePauses` returns: the sessions sent 0 A this cycle and the pause records. */
export interface PauseDecision {
  /** Sessions paused (R3), each with a pause record. */
  paused: Set<string>;
  /** Sessions sent 0 A this cycle only, no pause record (I5): their limit waits for a reply. */
  waiting: Set<string>;
  /** The pause records of each station, by station database id. */
  records: Map<string, AppliedPause[]>;
}

/**
 * R3: the next session to pause while `short` names nodes whose floors do not
 * fit, only from the sessions under a short node (I3): the sessions of a short
 * unit box, or of the stations on the circuit of a short station. Never one of
 * a station a Charging Limit Check holds (`held`) and never one paused already.
 */
export function nextPause(
  stations: readonly StationPowerInfo[],
  short: readonly Shortfall[],
  held: ReadonlySet<string>,
  paused: ReadonlySet<string>,
  strategy: LoadAllocationStrategy = 'equal_share',
): Candidate | null {
  const [pick] = stations
    .filter((s) => !held.has(s.id))
    .flatMap((station) =>
      (station.sessions ?? [])
        .filter(
          (session) =>
            !paused.has(session.sessionId) &&
            pauseScope(stations, short, { station, session }) != null,
        )
        .map((session) => ({ station, session })),
    )
    .sort(pauseFirst(strategy));
  return pick ?? null;
}

const circuitOf = (s: Pick<StationPowerInfo, 'circuitId' | 'id'>): string => s.circuitId ?? s.id;

/**
 * The short nodes a session sits under (I3), by kind: its station's own room
 * (`ownSessions`), its circuit (a station on its circuit below its floors), its
 * unit box. Null when it sits under none. Each kind is sized in its own unit.
 */
function pauseScope(
  stations: readonly StationPowerInfo[],
  short: readonly Shortfall[],
  pick: Candidate,
): { own: Shortfall[]; circuit: Shortfall[]; box: Shortfall[] } | null {
  const byId = new Map(stations.map((s) => [s.id, s]));
  const scope = { own: [] as Shortfall[], circuit: [] as Shortfall[], box: [] as Shortfall[] };
  for (const node of short) {
    const station = byId.get(node.stationDbId);
    if (station == null) continue;
    if (node.ownSessions === true) {
      if (station.id === pick.station.id) scope.own.push(node);
    } else if (node.unitId == null) {
      if (circuitOf(station) === circuitOf(pick.station)) scope.circuit.push(node);
    } else if (station.id === pick.station.id && node.unitId === pick.session.unitId) {
      scope.box.push(node);
    }
  }
  return scope.own.length + scope.circuit.length + scope.box.length > 0 ? scope : null;
}

/**
 * I2 (D12a): true when pausing `pick` lowers a shortfall it was picked for:
 * the summed size of the short nodes of one of its kinds (its own room, its
 * circuit, its unit box) is smaller with it paused (`after`) than without.
 */
export function pauseLowersShortfall(
  stations: readonly StationPowerInfo[],
  before: readonly Shortfall[],
  after: readonly Shortfall[],
  pick: Candidate,
): boolean {
  const was = pauseScope(stations, before, pick);
  if (was == null) return false;
  const now = pauseScope(stations, after, pick);
  const size = (nodes: readonly Shortfall[]): number => nodes.reduce((t, n) => t + n.shortKw, 0);
  return (['own', 'circuit', 'box'] as const).some(
    (kind) => was[kind].length > 0 && size(now?.[kind] ?? []) < size(was[kind]) - EPSILON_KW,
  );
}

/**
 * D10b: the stations under the short nodes a pause was picked for
 * (`Shortfall.node` of each shortfall of its scope; one without a node: every
 * station under its station's root), and the pick's own station. Its
 * 15-minute hold needs every one in force (I4).
 */
export function pauseScopeStations(
  stations: readonly StationPowerInfo[],
  short: readonly Shortfall[],
  pick: Candidate,
  rootOf: (stationDbId: string) => string,
): string[] {
  const ids = new Set([pick.station.id]);
  const scope = pauseScope(stations, short, pick);
  for (const node of scope == null ? [] : [...scope.own, ...scope.circuit, ...scope.box]) {
    if (node.node != null) {
      for (const id of node.node.stationIds) ids.add(id);
      continue;
    }
    const root = rootOf(node.stationDbId);
    for (const s of stations) if (rootOf(s.id) === root) ids.add(s.id);
  }
  return stations.filter((s) => ids.has(s.id)).map((s) => s.id);
}

/** Each station's path from its root down to its circuit. */
function stationPaths(tree: readonly HierarchyNode[]): Map<string, HierarchyNode[]> {
  const out = new Map<string, HierarchyNode[]>();
  const walk = (node: HierarchyNode, path: HierarchyNode[]): void => {
    const here = [...path, node];
    for (const s of node.stations) out.set(s.id, here);
    for (const child of node.children) walk(child, here);
  };
  for (const root of tree) walk(root, []);
  return out;
}

function stationsUnder(node: HierarchyNode): string[] {
  return [...node.stations.map((s) => s.id), ...node.children.flatMap(stationsUnder)];
}

/**
 * The node that binds a station short of its floors: the lowest
 * node on its path, from its circuit up, whose capacity less its fixed loads
 * (reservations included, as the allocation counts them) cannot carry the
 * floors of the stations allocated under it. Its root when no node shows it in
 * kW (a phase or a lower-voltage leg binds): a larger scope only drops a hold.
 * Null when the station is not in the tree.
 */
export function bindingNode(
  paths: ReadonlyMap<string, readonly HierarchyNode[]>,
  stationDbId: string,
  reservedKw: ReadonlyMap<string, number>,
  floorsKw: (stationDbId: string) => number,
): ShortNode | null {
  const path = paths.get(stationDbId);
  const root = path?.[0];
  if (path == null || root == null) return null;
  const binds = (node: HierarchyNode): boolean => {
    const room =
      node.type === 'circuit'
        ? node.maxContinuousKw - fixedLoadKw(node, reservedKw)
        : nodeCapacityKw(node) - weightedFixedKw(node, reservedKw);
    const floors = stationsUnder(node)
      .filter((id) => !reservedKw.has(id))
      .reduce((sum, id) => sum + floorsKw(id), 0);
    return floors > room + EPSILON_KW;
  };
  const binding = [...path].reverse().find(binds) ?? root;
  return { id: binding.id, stationIds: stationsUnder(binding) };
}

/**
 * R3: a pause may lift once it is 15 minutes old, or at once when a session
 * under its root node ended since, or at once when it was decided while a limit
 * of its station was not in force (`held` false, I4); never while its session
 * is being ended (R4, I7).
 */
export function pauseMayLift(
  pause: AppliedPause,
  activeSessionIds: ReadonlySet<string>,
  nowMs: number,
): boolean {
  if (pause.verdict === 'ignored') return false;
  if (pause.held === false) return true;
  if (nowMs - pause.pausedAtMs >= PAUSE_HOLD_MS) return true;
  return pause.rootSessionIds.some((id) => !activeSessionIds.has(id));
}

/**
 * R3: until when a pause holds even when there is room again, for the page that
 * explains it; null when it lifts as soon as the floors fit (`pauseMayLift`).
 */
export function pauseHeldUntilMs(pause: AppliedPause, nowMs: number): number | null {
  if (pause.verdict === 'ignored') return null;
  const mayLift = pauseMayLift(pause, new Set(pause.rootSessionIds), nowMs);
  return mayLift ? null : pause.pausedAtMs + PAUSE_HOLD_MS;
}

/**
 * R3: the paused and waiting sessions of this cycle. It starts from the pauses
 * held (their sessions still active), lifts each that may lift in the resume
 * order when the floors fit without it in the capacity view, then pauses in the
 * pause order, from the sessions under a short node, until the capacity view
 * has no shortfall (I3), each pause lowering the shortfall it was picked for
 * (I2). Then every session the send view still cannot carry waits at 0 A, in
 * the same order and scope, with no pause record (I5). A new pause holds 15 minutes only
 * when every limit of every station under its short node was in force
 * (`inForce`, I4, D10b). `shortWith` allocates with a set of sessions at 0 A
 * and names the shortfalls of both views.
 */
export async function decidePauses(input: {
  stations: readonly StationPowerInfo[];
  /** Stations a Charging Limit Check holds: none of their sessions is paused. */
  limitCheckHeld: ReadonlySet<string>;
  pauses: readonly AppliedPause[];
  nowMs: number;
  shortWith: (atZero: ReadonlySet<string>) => Promise<PauseShortfalls>;
  /** The site strategy: under `priority_based` the pause and resume order use the tariff priority. */
  strategy: LoadAllocationStrategy;
  /** True when every limit record of the station is in force as sent. */
  inForce: (stationDbId: string) => boolean;
  /** The root node of each station: a new pause names the other sessions under it. */
  rootOf: (stationDbId: string) => string;
}): Promise<PauseDecision> {
  const { stations, limitCheckHeld, nowMs, shortWith, strategy } = input;
  const active = new Set(stations.flatMap((s) => (s.sessions ?? []).map((x) => x.sessionId)));
  const pauses = input.pauses.filter((p) => active.has(p.sessionId));
  const paused = new Set(pauses.map((p) => p.sessionId));
  const candidates = new Map<string, Candidate>();
  for (const station of stations) {
    for (const session of station.sessions ?? []) {
      candidates.set(session.sessionId, { station, session });
    }
  }
  const liftable = pauses
    .filter((p) => pauseMayLift(p, active, nowMs))
    .flatMap((p) => {
      const c = candidates.get(p.sessionId);
      return c != null && !limitCheckHeld.has(c.station.id) ? [c] : [];
    })
    .sort(resumeFirst(strategy));
  for (const c of liftable) {
    const trial = new Set(paused);
    trial.delete(c.session.sessionId);
    if ((await shortWith(trial)).capacity.length === 0) paused.delete(c.session.sessionId);
  }
  const limit = candidates.size;
  // I2 (D12a): a pause is added only when it lowers the shortfall it was picked
  // for; a candidate that lowers nothing is passed over.
  const passed = new Set<string>();
  const scopes = new Map<string, string[]>();
  let short = (await shortWith(paused)).capacity;
  for (let i = 0; i <= limit && short.length > 0; i++) {
    const skip = new Set([...paused, ...passed]);
    const pick = nextPause(stations, short, limitCheckHeld, skip, strategy);
    if (pick == null) break;
    const id = pick.session.sessionId;
    const trial = new Set(paused);
    trial.add(id);
    const after = (await shortWith(trial)).capacity;
    if (!pauseLowersShortfall(stations, short, after, pick)) {
      passed.add(id);
      continue;
    }
    paused.add(id);
    scopes.set(id, pauseScopeStations(stations, short, pick, input.rootOf));
    short = after;
  }
  const atZero = new Set(paused);
  const waiting = new Set<string>();
  for (let i = 0; i <= limit; i++) {
    const sendShort = (await shortWith(atZero)).send;
    if (sendShort.length === 0) break;
    const pick = nextPause(stations, sendShort, limitCheckHeld, atZero, strategy);
    if (pick == null) break;
    atZero.add(pick.session.sessionId);
    waiting.add(pick.session.sessionId);
  }
  const records = pauseRecords(stations, paused, pauses, input.rootOf, nowMs, (sessionId, id) =>
    (scopes.get(sessionId) ?? [id]).every((stationDbId) => input.inForce(stationDbId)),
  );
  return { paused, waiting, records };
}

/**
 * The pause records of each station after this cycle: a held pause keeps its
 * time, verdict and hold, a new one is stamped now with the sessions under its
 * root and holds 15 minutes only when every limit of every station under the
 * short node it was picked for was in force (`inForce`, I4, D10b).
 */
export function pauseRecords(
  stations: readonly StationPowerInfo[],
  paused: ReadonlySet<string>,
  held: readonly AppliedPause[],
  rootOf: (stationDbId: string) => string,
  nowMs: number,
  inForce: (sessionId: string, stationDbId: string) => boolean,
): Map<string, AppliedPause[]> {
  const heldById = new Map(held.map((p) => [p.sessionId, p]));
  const sessionsOfRoot = new Map<string, string[]>();
  for (const station of stations) {
    const root = rootOf(station.id);
    const list = sessionsOfRoot.get(root) ?? [];
    list.push(...(station.sessions ?? []).map((s) => s.sessionId));
    sessionsOfRoot.set(root, list);
  }
  const out = new Map<string, AppliedPause[]>();
  for (const station of stations) {
    const records = (station.sessions ?? [])
      .filter((s) => paused.has(s.sessionId))
      .map(
        (s): AppliedPause =>
          heldById.get(s.sessionId) ?? {
            sessionId: s.sessionId,
            pausedAtMs: nowMs,
            rootSessionIds: (sessionsOfRoot.get(rootOf(station.id)) ?? []).filter(
              (id) => id !== s.sessionId,
            ),
            held: inForce(s.sessionId, station.id),
          },
      );
    if (records.length > 0) out.set(station.id, records);
  }
  return out;
}

// ---------------------------------------------------------------------------
// R4: a station that ignores the pause
// ---------------------------------------------------------------------------

/**
 * R4: when the pause of a session is in force at the station, or null: the
 * limit carrying it (`sessionLimitAccepted`) accepted after the pause was
 * recorded (a TxProfile or EVSE default at 0), or one accepted before it that
 * already holds the paused share (a TxProfile or EVSE default at 0, a station
 * limit at or below `shareKw`, the sum of the shares of the sessions that
 * charge): then the pause is in force from its record time, sent or not.
 */
export function pauseInForceAtMs(
  pause: AppliedPause,
  entry: AppliedAllocation | undefined,
  session: EvseSessionInfo,
  shareKw: number,
): number | null {
  const held = sessionLimitAccepted(entry, session);
  if (held == null) return null;
  const acceptedKw = held.acceptedKw ?? Number.POSITIVE_INFINITY;
  const carries = held.own ? acceptedKw <= EPSILON_KW : acceptedKw <= shareKw + EPSILON_KW;
  if (held.acceptedAtMs >= pause.pausedAtMs) return !held.own || carries ? held.acceptedAtMs : null;
  return carries ? pause.pausedAtMs : null;
}

/**
 * R4: whether a paused car follows its pause, judged once on the first reading
 * taken after the pause is in force (`pauseInForceAtMs`): more than 1 A on any
 * phase (AC) or 1 kW (DC) is ignored. Null while no such reading exists.
 */
export function pauseVerdict(
  pause: AppliedPause,
  entry: AppliedAllocation | undefined,
  station: StationPowerInfo,
  session: EvseSessionInfo,
  shareKw = 0,
): 'followed' | 'ignored' | null {
  if (pause.verdict != null) return pause.verdict;
  const acceptedAt = pauseInForceAtMs(pause, entry, session, shareKw);
  if (acceptedAt == null) return null;
  // A credit profile carries the pause only until its end: a later reading proves nothing.
  const untilMs = sessionLimitAccepted(entry, session)?.untilMs ?? Number.POSITIVE_INFINITY;
  if (session.kind === 'ac' && session.drawA != null && session.drawAAtMs != null) {
    if (session.drawAAtMs < acceptedAt || session.drawAAtMs >= untilMs) return null;
    return session.drawA > PAUSE_IGNORED_A ? 'ignored' : 'followed';
  }
  if (
    session.drawKw == null ||
    session.drawAtMs == null ||
    session.drawAtMs < acceptedAt ||
    session.drawAtMs >= untilMs
  ) {
    return null;
  }
  const thresholdKw =
    session.kind === 'dc'
      ? PAUSE_IGNORED_DC_KW
      : (PAUSE_IGNORED_A * (station.circuitVoltageV ?? FALLBACK_VOLTAGE_V)) / 1000;
  return session.drawKw > thresholdKw ? 'ignored' : 'followed';
}

/** The pause records with this cycle's verdicts (R4). */
export function withPauseVerdicts(
  pauses: ReadonlyMap<string, AppliedPause[]>,
  entries: ReadonlyMap<string, AppliedAllocation>,
  stations: ReadonlyMap<string, StationPowerInfo>,
  shareKw: ReadonlyMap<string, number> = new Map(),
): Map<string, AppliedPause[]> {
  const out = new Map<string, AppliedPause[]>();
  for (const [stationDbId, list] of pauses) {
    const station = stations.get(stationDbId);
    out.set(
      stationDbId,
      list.map((pause) => {
        const session = station?.sessions?.find((s) => s.sessionId === pause.sessionId);
        if (station == null || session == null) return pause;
        const verdict = pauseVerdict(
          pause,
          entries.get(stationDbId),
          station,
          session,
          shareKw.get(stationDbId) ?? 0,
        );
        return verdict == null || verdict === pause.verdict ? pause : { ...pause, verdict };
      }),
    );
  }
  return out;
}

/** R4, R7: a stop refused or not answered (the station counts at its rating until it answers). */
export function stopNotInForce(stop: AppliedSessionStop): boolean {
  return stop.reply === 'rejected' || stop.reply === 'not_sent';
}

/** R7: a refused or unanswered stop goes out again after the refusal backoff (30 s doubling to 5 minutes). */
export function stopResendDue(stop: AppliedSessionStop, nowMs: number): boolean {
  if (!stopNotInForce(stop)) return false;
  const at = stop.repliedAtMs ?? stop.sentAtMs;
  return nowMs >= at + refusalBackoffMs((stop.refusals ?? 0) + 1);
}

/**
 * R4: the sessions to end this cycle: paused, judged ignored, and with no stop
 * recorded, or with a refused or unanswered stop whose backoff has passed.
 */
export function chooseSessionEnds(
  pauses: ReadonlyMap<string, AppliedPause[]>,
  entries: ReadonlyMap<string, AppliedAllocation>,
  stations: ReadonlyMap<string, StationPowerInfo>,
  nowMs: number,
): SessionEndChoice[] {
  const out: SessionEndChoice[] = [];
  for (const [stationDbId, list] of pauses) {
    const station = stations.get(stationDbId);
    if (station?.isOnline !== true) continue;
    for (const pause of list) {
      if (pause.verdict !== 'ignored') continue;
      const session = station.sessions?.find((s) => s.sessionId === pause.sessionId);
      if (session == null) continue;
      const stop = entries
        .get(stationDbId)
        ?.sessionStops?.find((s) => s.sessionId === pause.sessionId);
      if (stop != null && !stopResendDue(stop, nowMs)) continue;
      out.push({
        stationDbId,
        stationId: station.stationId,
        sessionId: session.sessionId,
        transactionId: session.transactionId,
      });
    }
  }
  return out;
}

/** R7: a station with a stop not in force counts at its rating until it answers. */
export function stationStopsNotInForce(entry: AppliedAllocation | undefined): boolean {
  return (entry?.sessionStops ?? []).some(stopNotInForce);
}

// ---------------------------------------------------------------------------
// Cut-off reserve (Local Controller, OCPP 1.6 stations)
// ---------------------------------------------------------------------------

/** The session id prefix of a cut-off reserve session (`withCutOffReserve`). */
export const CUT_OFF_RESERVE_SESSION_PREFIX = 'cutoff-reserve:';

/**
 * The station database ids whose idle connectors are reserved: OCPP 1.6
 * stations a Local Controller is about to close while the CSMS is cut off.
 * A closed station cannot take a new limit, so the limit it keeps must leave
 * room for a car that plugs in later.
 */
export type CutOffReserve = ReadonlySet<string>;

/** True for a session `withCutOffReserve` added for an idle connector. */
export function isCutOffReserveSession(sessionId: string): boolean {
  return sessionId.startsWith(CUT_OFF_RESERVE_SESSION_PREFIX);
}

/**
 * The cut-off input: each EVSE without a session of a station in
 * `reserve` counts as one session at its floor, started at `nowMs`, so the
 * floors (R1), the shares and the pauses (R3, newest first under Equal Share,
 * lowest tariff priority first under Priority) treat it as a car, and the
 * station is not idle (R5). Its phases are unknown, so it counts on every
 * phase. Stations outside `reserve`, and every station when `reserve` is
 * empty or absent, are returned as they are. A station that lists no EVSEs
 * gets no reserve.
 */
export function withCutOffReserve(
  stations: readonly StationPowerInfo[],
  reserve: CutOffReserve | undefined,
  nowMs: number,
): StationPowerInfo[] {
  if (reserve == null || reserve.size === 0) return [...stations];
  return stations.map((station) => {
    if (!reserve.has(station.id)) return station;
    const sessions = station.sessions ?? [];
    const charging = new Set(sessions.map((s) => s.evseNumber));
    const idle = (station.stationEvses ?? []).filter((e) => !charging.has(e.evseNumber));
    if (idle.length === 0) return station;
    const added: EvseSessionInfo[] = idle.map((evse) => ({
      sessionId: `${CUT_OFF_RESERVE_SESSION_PREFIX}${station.id}:${String(evse.evseNumber)}`,
      transactionId: '',
      evseDbId: `${CUT_OFF_RESERVE_SESSION_PREFIX}${station.id}:${String(evse.evseNumber)}`,
      evseNumber: evse.evseNumber,
      unitId: evse.unitId,
      kind: evse.kind,
      ratingKw: evse.ratingKw,
      ratingA: evse.ratingA,
      tariffId: null,
      tariffMaxCurrentA: null,
      tariffLoadPriority: DEFAULT_TARIFF_LOAD_PRIORITY,
      phases: null,
      startedAt: new Date(nowMs),
    }));
    return {
      ...station,
      hasActiveSession: true,
      evsesAllAvailable: false,
      sessions: [...sessions, ...added],
    };
  });
}

// ---------------------------------------------------------------------------
// R5: idle
// ---------------------------------------------------------------------------

/**
 * R5: every online managed station without a charging session that is not
 * reserved gets 0 (0 A or 0 W); a station whose every session is paused too.
 */
export function idleLimits(
  stations: readonly StationPowerInfo[],
  reservedKw: ReadonlyMap<string, number>,
  paused: ReadonlySet<string>,
): AllocationResult[] {
  return stations
    .filter((s) => s.isOnline && !reservedKw.has(s.id))
    .flatMap((s) => {
      if (!s.hasActiveSession) return [toResult(s, 0, 'idle')];
      const sessions = s.sessions ?? [];
      return sessions.length > 0 && sessions.every((x) => paused.has(x.sessionId))
        ? [toResult(s, 0, 'ac_min_pause')]
        : [];
    });
}

// ---------------------------------------------------------------------------
// R10: limits sent (retries) and the unit box hold
// ---------------------------------------------------------------------------

/**
 * The room a reserved station gets on the tree without battery and solar
 * readings (`base`): every other reserved station at its reservation, every
 * other station at the higher of this cycle's allocation and what it might
 * enforce now (`committedKw`), capped at its own reservation, a zone at the
 * capacity of its panel (its budget may go up, safety spec Z3). Null when the
 * station is not on the tree.
 */
export function reservedRoomKw(
  base: HierarchyNode[],
  strategy: LoadAllocationStrategy,
  reservedKw: ReadonlyMap<string, number>,
  allocations: readonly AllocationResult[],
  id: string,
  committedKw: ReadonlyMap<string, number>,
  options: { capAtReservation?: boolean } = {},
): {
  limit: number;
  capKw: number;
  original: StationPowerInfo;
  retried: StationPowerInfo;
} | null {
  const tree = structuredClone(base);
  const found: { original: StationPowerInfo | null; retried: StationPowerInfo | null } = {
    original: null,
    retried: null,
  };
  const walk = (nodes: HierarchyNode[]): void => {
    for (const node of nodes) {
      node.stations = node.stations.map((station) => {
        if (station.id !== id) return station;
        // Fitted at its session floors: its DC minimum is compared with the room after.
        const retried: StationPowerInfo = {
          ...station,
          isOnline: true,
          hasActiveSession: true,
          minPowerKw: 0,
        };
        found.original = station;
        found.retried = retried;
        return retried;
      });
      walk(node.children);
    }
  };
  walk(tree);
  const { original, retried } = found;
  if (original == null || retried == null) return null;
  const fixed = new Map(reservedKw);
  fixed.delete(id);
  for (const [other, kw] of committedKw) {
    if (other !== id && !reservedKw.has(other)) fixed.set(other, kw);
  }
  for (const allocation of allocations) {
    const other = allocation.stationDbId;
    if (other !== id && !reservedKw.has(other)) {
      fixed.set(other, Math.max(allocation.allocatedKw, committedKw.get(other) ?? 0));
    }
  }
  const capKw = isZone(original) ? stationMaximumKw(original) : (reservedKw.get(id) ?? 0);
  // Uncapped (the capacity view, I5): the room its sessions get beside the others.
  const capped = options.capAtReservation !== false;
  const result = computeHierarchicalAllocation(
    tree,
    strategy,
    fixed,
    capped ? { kw: new Map([[id, capKw]]) } : undefined,
  ).find((a) => a.stationDbId === id);
  const allocated = result?.allocatedKw ?? 0;
  const limit = Math.max(0, capped ? Math.min(capKw, allocated) : allocated);
  return { limit, capKw, original, retried };
}

/**
 * R6 and R8 (issue 76, D11): the stations whose raises wait this
 * cycle because a car may not follow a cut EVSE default. `countAfter` holds,
 * for each station with such a car, what it counts once its defaults went out
 * (null: no bound), whether it raises one of them, and whether only this
 * send's cuts count above (`pending`). Its own raises wait while that count is
 * above its allocation, unless `pending`: the raise claim checks those on the
 * locked records (`evseDefaultsWithinAllocation`), so a cut proven within the
 * cut wait lets them go. Every such count above its allocation weighs on the
 * others: the allocation runs again with those stations fixed at it (`fixedKw`
 * the cycle's fixed stations), and every other station that then gets less
 * than the allocation it is sent (`allocations`) waits too (I12). A count with
 * no bound, or a station whose maximum is not known, holds every raise.
 */
export function raisesHeldBesideUnfollowed(
  roots: readonly HierarchyNode[],
  strategy: LoadAllocationStrategy,
  fixedKw: ReadonlyMap<string, number>,
  allocations: readonly AllocationResult[],
  countAfter: ReadonlyMap<string, { kw: number | null; raises: boolean; pending?: true }>,
): Set<string> {
  const held = new Set<string>();
  const allocatedOf = new Map(allocations.map((a) => [a.stationDbId, a.allocatedKw]));
  const above = new Map<string, number>();
  for (const [id, { kw, raises, pending }] of countAfter) {
    if (!countsAboveAllocation(kw, allocatedOf.get(id))) continue;
    if (raises && pending !== true) held.add(id);
    const bound = kw ?? stationMaximumOnTree(roots, id);
    if (bound == null || !Number.isFinite(bound) || bound <= 0) {
      // No bound: no other station's room is known beside it (fail closed).
      for (const a of allocations) held.add(a.stationDbId);
      return held;
    }
    above.set(id, bound);
  }
  if (above.size === 0) return held;
  // The planner's slots are no plain share: the plain allocation with the excess
  // fixed is compared with what each station is actually sent.
  const plain = strategy === 'departure_aware' ? 'equal_share' : strategy;
  const withExcess = new Map(fixedKw);
  for (const [id, kw] of above) withExcess.set(id, kw);
  const after = new Map(
    computeHierarchicalAllocation(structuredClone([...roots]), plain, withExcess).map((a) => [
      a.stationDbId,
      a.allocatedKw,
    ]),
  );
  for (const a of allocations) {
    if (above.has(a.stationDbId) || fixedKw.has(a.stationDbId)) continue;
    if (a.allocatedKw <= EPSILON_KW) continue;
    if ((after.get(a.stationDbId) ?? 0) < a.allocatedKw - EPSILON_KW) held.add(a.stationDbId);
  }
  return held;
}

/** A count after the send (null: no bound) above the station's allocation. */
function countsAboveAllocation(kw: number | null, allocatedKw: number | undefined): boolean {
  // Written as the negation of "within": a count that compares as nothing (NaN) is above.
  return !(kw != null && kw <= (allocatedKw ?? 0) + EPSILON_KW);
}

/**
 * For each station `raisesHeldBesideUnfollowed` held (`held`), the stations
 * whose cars its raises wait for a reading from: each whose count after the
 * send is above its allocation (null count: no bound), under the same root of
 * the tree; the held station itself only when no other is. For the views and
 * the allocation log; it decides nothing.
 */
export function raiseHoldSources(
  roots: readonly HierarchyNode[],
  allocations: readonly AllocationResult[],
  countAfter: ReadonlyMap<string, { kw: number | null }>,
  held: ReadonlySet<string>,
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (held.size === 0) return result;
  const allocatedOf = new Map(allocations.map((a) => [a.stationDbId, a.allocatedKw]));
  const above = [...countAfter]
    .filter(([id, { kw }]) => countsAboveAllocation(kw, allocatedOf.get(id)))
    .map(([id]) => id);
  const rootOf = new Map<string, number>();
  const walk = (nodes: readonly HierarchyNode[], root: number): void => {
    for (const node of nodes) {
      for (const station of node.stations) rootOf.set(station.id, root);
      walk(node.children, root);
    }
  };
  roots.forEach((root, i) => {
    walk([root], i);
  });
  for (const id of held) {
    const sameRoot = above.filter((b) => rootOf.get(b) === rootOf.get(id));
    const others = sameRoot.filter((b) => b !== id);
    const sources = others.length > 0 ? others : sameRoot;
    if (sources.length > 0) result.set(id, sources);
  }
  return result;
}

/** The most a station on the tree may draw (`stationMaximumKw`), null when it is not on the tree. */
function stationMaximumOnTree(roots: readonly HierarchyNode[], id: string): number | null {
  const station = stationOnTree(roots, id);
  return station == null ? null : stationMaximumKw(station);
}

function stationOnTree(roots: readonly HierarchyNode[], id: string): StationPowerInfo | null {
  for (const node of roots) {
    const found = node.stations.find((x) => x.id === id) ?? stationOnTree(node.children, id);
    if (found != null) return found;
  }
  return null;
}

/**
 * R10: the retry of each reserved online station, fitted alone: every other
 * reserved station at its reservation and every other station at the higher of
 * this cycle's allocation and what it might enforce now, so a retry never rests
 * on a cut of the same cycle. It is the sum of the shares of the sessions it
 * carries (`roots` has the paused sessions taken out): its room, at most its
 * reservation and, when the station has a known bound (`mightKw`), at most
 * that, so a retry only lowers, except for a station that counts at its rating
 * whatever its limit is. Only the budget of a zone may go above its
 * reservation: it then counts at that budget for the ones fitted after it. R1: below the floors it carries it is 0. A DC
 * minimum the room cannot carry pauses the DC part (only the AC floors go out).
 * An idle station, or one whose sessions are all paused, gets 0.
 */
export function reservedStationLimitsKw(
  roots: readonly HierarchyNode[],
  strategy: LoadAllocationStrategy,
  reservedKw: ReadonlyMap<string, number>,
  allocations: readonly AllocationResult[],
  stationDbIds: readonly string[],
  committedKw: ReadonlyMap<string, number> = new Map(),
  mightKw: ReadonlyMap<string, number> = new Map(),
): Map<string, number> {
  const limits = new Map<string, number>();
  const ids = stationDbIds.filter((id) => (reservedKw.get(id) ?? 0) > 0);
  for (const id of stationDbIds) limits.set(id, 0);
  if (ids.length === 0) return limits;
  const base = withoutAssetReadings(roots);
  const counted = new Map(reservedKw);
  for (const id of ids) {
    const room = reservedRoomKw(base, strategy, counted, allocations, id, committedKw);
    if (room == null) continue;
    const { limit, capKw, original, retried } = room;
    const might = mightKw.get(id) ?? Number.POSITIVE_INFINITY;
    if (mayBeCharging(original)) {
      const floors = sessionFloorsKw(retried);
      const dcPaused =
        limit < stationMinKw({ ...retried, minPowerKw: original.minPowerKw }) - EPSILON_KW;
      const roomKw = dcPaused ? Math.min(limit, floors) : limit;
      const kw = withinFloor(retried, Math.min(capKw, roomKw, might));
      limits.set(id, kw);
      const zone = stationOnTree(base, id);
      if (zone != null && isZone(zone)) reserveAtLeast(zone, counted, evenLoad(kw));
      continue;
    }
    // A session row active while its EVSEs report Available (an Ended that was lost)
    // keeps the room it is fitted to, 0 below its minimum.
    if (!original.hasActiveSession) limits.set(id, 0);
    else limits.set(id, limit < stationMinKw(retried) - EPSILON_KW ? 0 : limit);
  }
  return limits;
}

/**
 * R1, R10: the most a reserved station's credit profile replacement may carry:
 * what the held credit profile might enforce (`mightKw`), so a retry never
 * raises it, and 0 when that is below the floors of the sessions it carries
 * (its `paused` sessions left out), never a limit between 0 and the floors.
 */
export function retryCreditCapKw(
  station: StationPowerInfo,
  mightKw: number,
  paused: ReadonlySet<string>,
): number {
  const carried = (station.sessions ?? []).filter((s) => !paused.has(s.sessionId));
  return withinFloor({ ...station, sessions: carried }, mightKw);
}

/**
 * R10, R11: an allocation held to the station's unit boxes: at most the box
 * cap (`capKw`), or 0 when its boxes cannot carry its floors (`carries`).
 */
export function holdToBoxes(
  a: AllocationResult,
  station: StationPowerInfo | undefined,
  capKw: number | undefined,
  carries: boolean,
): AllocationResult {
  // The cap holds what the station is sent: a limit split per phase goes out
  // at three times its busiest share.
  const sentKw = stationProfileWatts(a.allocatedKw, a.phaseWeights) / 1000;
  if (carries && (capKw == null || sentKw <= capKw + EPSILON_KW)) return a;
  const capped =
    capKw == null ? a.allocatedKw : station != null ? boxCappedKw(station, capKw) : capKw;
  const kw = carries ? Math.min(a.allocatedKw, capped) : 0;
  // Sent as is (no per-phase split, which would send it above the box again).
  const held: AllocationResult = { ...a, allocatedKw: kw, limitedBy: 'unit_budget' };
  delete held.phaseWeights;
  return held;
}

/** Marks the allocations of the stations split per phase with their phase shares. */
export function withPhaseWeights(
  allocations: readonly AllocationResult[],
  hierarchy: readonly HierarchyNode[],
): AllocationResult[] {
  const weightsById = new Map<string, PhaseLoad>();
  const visit = (node: HierarchyNode): void => {
    const [lone] = node.stations;
    if (lone != null) {
      const weights = stationSplitWeights(node, lone);
      if (weights != null) weightsById.set(lone.id, weights);
    }
    for (const child of node.children) visit(child);
  };
  for (const root of hierarchy) visit(root);
  return allocations.map((a) => {
    const weights = weightsById.get(a.stationDbId);
    return weights != null ? { ...a, phaseWeights: weights } : a;
  });
}

// ---------------------------------------------------------------------------
// R8: order
// ---------------------------------------------------------------------------

/**
 * R8: splits the commands of a send into cuts and raises: one whose limit (`kw`)
 * is above the limit it replaces (`previousKw`) is a raise and goes after
 * every cut; one that replaces no known limit is a cut.
 */
export function cutsBeforeRaises<T extends { previousKw?: number }>(
  commands: readonly T[],
  kw: (command: T) => number,
): { cuts: T[]; raises: T[] } {
  const cuts: T[] = [];
  const raises: T[] = [];
  for (const command of commands) {
    if (command.previousKw != null && kw(command) > command.previousKw + 1e-9) {
      raises.push(command);
    } else {
      cuts.push(command);
    }
  }
  return { cuts, raises };
}

/**
 * R8: true for a cut that lowers what its station may hold (`kw` below the
 * limit it replaces, or no known limit before it): its answer is awaited
 * before any raise. An unchanged limit lowers nothing.
 */
export function lowersLimit(kw: number, previousKw: number | undefined): boolean {
  return previousKw == null || kw < previousKw - EPSILON_KW;
}

// ---------------------------------------------------------------------------
// R9: window
// ---------------------------------------------------------------------------

/**
 * R9: a node first read over its limit by cycle `readCycle` (counted from 0)
 * may stay over while a limit, pause or stop is on its way, at most until the
 * end of the next cycle: open while no more than `readCycle + 1` cycles ended.
 */
export function breachWindowOpen(readCycle: number, cyclesEnded: number): boolean {
  return cyclesEnded <= readCycle + 1;
}

// ---------------------------------------------------------------------------
// R7: the recorded breach
// ---------------------------------------------------------------------------

/**
 * R3: the nodes whose floors do not fit this allocation (`Shortfall`): a
 * station allocated below the floors of the sessions it carries after its unit
 * box hold (`boxedKw`); a reserved, charging station given less room than its
 * floors beside the others, or whose unit boxes cannot carry its floors
 * (`floorsFitBoxes`); a unit box of a station on EVSE Default Limits that
 * cannot carry its sessions' floors (`shortBoxes`). `roomAtReservation`: the
 * send view caps a reserved station's room at its reservation (R8); the
 * capacity view does not (I5).
 */
export function shortfalls(input: {
  tree: readonly HierarchyNode[];
  stations: readonly StationPowerInfo[];
  allocations: readonly AllocationResult[];
  allowances: readonly AllocationResult[];
  reservedKw: ReadonlyMap<string, number>;
  strategy: LoadAllocationStrategy;
  boxedKw: (a: AllocationResult, station: StationPowerInfo) => number;
  floorsFitBoxes: (station: StationPowerInfo) => boolean;
  /** The short unit boxes of a station, each with its amperes above its budget. */
  shortBoxes: (station: StationPowerInfo) => ReadonlyMap<string, number>;
  roomAtReservation: boolean;
  /** The send view: each other station at what it might enforce, as its retry is fitted (R10). */
  committedKw?: ReadonlyMap<string, number>;
  /** The send view: the stack level 1 bound of each reserved station, which caps its retry. */
  retryBoundKw?: ReadonlyMap<string, number>;
}): Shortfall[] {
  const { stations, allocations, reservedKw } = input;
  const byId = new Map(stations.map((st) => [st.id, st]));
  const short = new Map<string, Shortfall>();
  const paths = stationPaths(input.tree);
  // A station's own unit boxes or retry room bind it alone.
  const own = (stationDbId: string): ShortNode => ({ id: stationDbId, stationIds: [stationDbId] });
  const floorsOf = (id: string): number => {
    const station = byId.get(id);
    return station == null ? 0 : sessionFloorsKw(station);
  };
  const atNode = (stationDbId: string): ShortNode | null =>
    bindingNode(paths, stationDbId, reservedKw, floorsOf);
  const add = (
    stationDbId: string,
    unitId: string | null,
    shortKw: number,
    node: ShortNode | null,
    ownSessions = false,
  ): void => {
    short.set(`${stationDbId}\u0000${unitId ?? ''}`, {
      stationDbId,
      unitId,
      ...(ownSessions ? { ownSessions } : {}),
      shortKw,
      ...(node != null ? { node } : {}),
    });
  };
  for (const a of allocations) {
    const station = byId.get(a.stationDbId);
    if (station == null) continue;
    const kw = input.boxedKw(a, station);
    const floors = belowFloorsKw(station, kw);
    if (floors == null) continue;
    // An allocation that carries the floors, held below them by the station's own unit boxes: those bind it.
    const node =
      belowFloorsKw(station, a.allocatedKw) == null ? own(a.stationDbId) : atNode(a.stationDbId);
    add(a.stationDbId, null, floors - kw, node);
  }
  for (const station of stations) {
    for (const [unitId, overA] of input.shortBoxes(station)) {
      add(station.id, unitId, overA, own(station.id));
    }
  }
  const base = withoutAssetReadings(input.tree);
  const others = [...allocations, ...input.allowances];
  for (const station of stations) {
    if (!station.isOnline || !reservedKw.has(station.id) || !mayBeCharging(station)) continue;
    if (!input.floorsFitBoxes(station)) {
      add(station.id, null, sessionFloorsKw(station), own(station.id));
      continue;
    }
    if (input.roomAtReservation) {
      // The room its retry gets (R10): its own sessions wait, in the pause order, until the rest fit.
      const room = reservedRoomKw(
        base,
        input.strategy,
        reservedKw,
        others,
        station.id,
        input.committedKw ?? new Map(),
      );
      const kw = Math.min(room?.limit ?? 0, input.retryBoundKw?.get(station.id) ?? Infinity);
      const floors = sessionFloorsKw(station);
      if (room != null && kw < floors - EPSILON_KW) {
        add(station.id, null, floors - kw, own(station.id), true);
      }
      continue;
    }
    const room = reservedRoomKw(base, input.strategy, reservedKw, others, station.id, new Map(), {
      capAtReservation: false,
    });
    const floors = sessionFloorsKw(station);
    if (room != null && room.limit < floors - EPSILON_KW) {
      add(station.id, null, floors - room.limit, atNode(station.id));
    }
  }
  return [...short.values()];
}

/**
 * R3: the two pause views of one allocation. Capacity (pauses, I5): no room
 * capped at a reservation, no unbound EVSE rating in its box, and the
 * allocation `capacity` made with every station reserved only for send state
 * at what it will carry (`capacityReservationsKw`, D10a). Send (waiting, I1,
 * R8): every reserved station at its reservation, a reserved station at the
 * room its retry is fitted to (every other station at what it might enforce,
 * `committedKw`, capped at its stack level 1 bound, `retryBoundKw`), an unbound
 * EVSE at its rating in its box.
 */
export function pauseShortfalls(input: {
  tree: readonly HierarchyNode[];
  stations: readonly StationPowerInfo[];
  allocations: readonly AllocationResult[];
  allowances: readonly AllocationResult[];
  reservedKw: ReadonlyMap<string, number>;
  /** The capacity view's allocation and reservations (D10a); the send view's when omitted. */
  capacity?: {
    allocations: readonly AllocationResult[];
    reservedKw: ReadonlyMap<string, number>;
  };
  strategy: LoadAllocationStrategy;
  boxedKw: (a: AllocationResult, station: StationPowerInfo) => number;
  floorsFitBoxes: (station: StationPowerInfo) => boolean;
  /** The unit boxes of a station that cannot carry its floors (amperes above the budget), unbound EVSEs at their rating or not. */
  boxesShort: (station: StationPowerInfo, countUnbound: boolean) => ReadonlyMap<string, number>;
  committedKw: ReadonlyMap<string, number>;
  retryBoundKw: ReadonlyMap<string, number>;
}): PauseShortfalls {
  const { boxesShort, committedKw, retryBoundKw, capacity, ...view } = input;
  return {
    capacity: shortfalls({
      ...view,
      ...(capacity != null
        ? { allocations: capacity.allocations, reservedKw: capacity.reservedKw }
        : {}),
      shortBoxes: (station) => boxesShort(station, false),
      roomAtReservation: false,
    }),
    send: shortfalls({
      ...view,
      shortBoxes: (station) => boxesShort(station, true),
      roomAtReservation: true,
      committedKw,
      retryBoundKw,
    }),
  };
}

/**
 * D10a: an online station reserved only for its send state (unknown, awaiting a
 * reply, lost, refusal backoff, just booted): not held by a foreign profile, no
 * test profile pending, its stops answered (`stopUnanswered`).
 */
export function reservedForSendStateOnly(
  station: StationPowerInfo,
  stopUnanswered: boolean,
): boolean {
  return (
    station.isOnline &&
    !heldByForeignProfile(station) &&
    (station.limitCheck?.pendingTestProfiles ?? 0) === 0 &&
    !stopUnanswered
  );
}

/**
 * D10a, I5: what each reserved station counts at in the capacity view of a
 * pause decision. A station reserved only for send state counts at what it
 * will carry: the higher of its session floors and its draw, capped at its
 * reservation. Every other reservation stays. `stations` are the stations of
 * the allocation, their paused sessions taken out.
 */
export function capacityReservationsKw(
  stations: readonly StationPowerInfo[],
  reservedKw: ReadonlyMap<string, number>,
  stopsUnanswered: ReadonlySet<string>,
): Map<string, number> {
  const out = new Map(reservedKw);
  for (const station of stations) {
    const reservation = reservedKw.get(station.id);
    if (reservation == null) continue;
    if (!reservedForSendStateOnly(station, stopsUnanswered.has(station.id))) continue;
    const carries = Math.max(sessionFloorsKw(station), station.currentDrawKw, 0);
    out.set(station.id, Math.min(reservation, carries));
  }
  return out;
}

/**
 * D12b: the sessions the depot plan holds at 0 kW this slot (`sessionPlanKw`):
 * a plan decision, sent 0 A like a waiting session, with no R3 pause (its
 * record only carries the R4 follow check, LM-L1).
 */
export function planZeroSessionIds(sessionPlanKw: ReadonlyMap<string, number>): Set<string> {
  return new Set([...sessionPlanKw].filter(([, kw]) => kw <= EPSILON_KW).map(([id]) => id));
}

/** D12b: the tree without the sessions the depot plan holds at 0 kW: waiting, not short. */
export function withoutPlanZeroSessions(
  nodes: readonly HierarchyNode[],
  sessionPlanKw: ReadonlyMap<string, number>,
): HierarchyNode[] {
  const zero = planZeroSessionIds(sessionPlanKw);
  return zero.size === 0 ? [...nodes] : withoutPausedSessions(nodes, zero);
}

/**
 * The stored pauses `decidePauses` starts from: every R3 pause,
 * and a plan record (`plan`) only once its car ignored its 0 (R4): it then
 * stays at 0 A while it is ended (I7). Any other plan record is a plan
 * decision, not a shortage.
 */
export function pausesForDecision(pauses: readonly AppliedPause[]): AppliedPause[] {
  return pauses.filter((p) => p.plan !== true || p.verdict === 'ignored');
}

/**
 * The pause records of the cycle with a plan record for each
 * session the depot plan holds at 0 kW (`planZero`, D12b) that has no record
 * yet, so R4 judges it like a pause (`withPauseVerdicts`, `chooseSessionEnds`).
 * A plan record of an earlier cycle keeps its time and verdict; a new one is
 * stamped now, with no R3 hold.
 */
export function withPlanZeroRecords(
  records: ReadonlyMap<string, AppliedPause[]>,
  stations: readonly StationPowerInfo[],
  planZero: ReadonlySet<string>,
  previous: readonly AppliedPause[],
  nowMs: number,
): Map<string, AppliedPause[]> {
  const out = new Map<string, AppliedPause[]>([...records].map(([id, list]) => [id, [...list]]));
  const recorded = new Set([...records.values()].flat().map((p) => p.sessionId));
  const heldPlan = new Map(previous.filter((p) => p.plan === true).map((p) => [p.sessionId, p]));
  for (const station of stations) {
    for (const session of station.sessions ?? []) {
      const id = session.sessionId;
      if (!planZero.has(id) || recorded.has(id)) continue;
      const list = out.get(station.id) ?? [];
      list.push(
        heldPlan.get(id) ?? {
          sessionId: id,
          pausedAtMs: nowMs,
          rootSessionIds: [],
          held: false,
          plan: true,
        },
      );
      out.set(station.id, list);
    }
  }
  return out;
}

/** I4: a new pause holds 15 minutes only when its station is not reserved and every limit of it is in force. */
export function pauseHeldInForce(reserved: boolean, limitsInForce: boolean): boolean {
  return !reserved && limitsInForce;
}

/**
 * The cycle's reservations (`limitReservations` and the R7 stop
 * reservations) without live draws: each station at its bound alone (what it
 * might enforce, else its maximum). The depot plan compares capacity on them,
 * so a car above its limit whose draw swings never reads as capacity returning.
 */
export function reservationBoundsKw(
  stations: readonly StationPowerInfo[],
  previous: readonly AppliedAllocation[] | null,
  entries: ReadonlyMap<string, AppliedAllocation>,
  options: { nowMs: number; storedLimits: ReadonlyMap<string, StoredLimit> },
): Map<string, number> {
  const drawFree = stations.map((s) => ({ ...s, currentDrawKw: 0 }));
  const bounds = limitReservations(drawFree, previous, options);
  for (const [id, kw] of stopReservationsKw(drawFree, entries)) {
    bounds.set(id, Math.max(bounds.get(id) ?? 0, kw));
  }
  return bounds;
}

/** R7: the rating each station with a refused or unanswered stop counts at until it answers. */
export function stopReservationsKw(
  stations: readonly StationPowerInfo[],
  entries: ReadonlyMap<string, AppliedAllocation>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const station of stations) {
    if (!stationStopsNotInForce(entries.get(station.id))) continue;
    out.set(station.id, Math.max(stationMaximumKw(station), station.currentDrawKw, 0));
  }
  return out;
}

/**
 * R7: the stations no limit bounds, each with its reason, what of each counts
 * with no bound (its reservation, or only its EVSEs counted at their rating
 * when its other EVSEs have a bound), for the recorded breach.
 */
export function breachInputs(
  stations: readonly StationPowerInfo[],
  entries: ReadonlyMap<string, AppliedAllocation>,
  reservedKw: ReadonlyMap<string, number>,
  stopsUnanswered: ReadonlySet<string>,
  options: { nowMs: number; storedLimits: ReadonlyMap<string, StoredLimit> },
): {
  reasons: Map<string, UnboundBreachReason>;
  unboundKw: Map<string, number>;
  unboundStations: Set<string>;
  partlyUnbound: Map<string, PartlyUnboundEvses>;
} {
  const reasons = new Map<string, UnboundBreachReason>();
  const unboundKw = new Map<string, number>();
  const unboundStations = new Set<string>();
  const partlyUnbound = new Map<string, PartlyUnboundEvses>();
  for (const s of stations) {
    const entry = entries.get(s.id);
    const storedLimit = options.storedLimits.get(s.id) ?? null;
    const kw = reservedKw.get(s.id);
    if (heldByForeignProfile(s)) reasons.set(s.id, 'foreign_profile');
    else if (stopsUnanswered.has(s.id) || countedUnbounded(entry, options.nowMs, storedLimit)) {
      reasons.set(s.id, 'no_answer');
    } else {
      // EVSEs with no bound make the breach whether or not their station is reserved:
      // an accepted default with no reading since, after one with no bound, is one (R6, R7).
      const evses = unboundEvseDefaults(entry, options.nowMs, storedLimit);
      if (evses.length === 0) continue;
      reasons.set(s.id, 'no_answer');
      partlyUnbound.set(s.id, partlyUnboundEvses(entry, evses));
      const ratingsKw = evses.reduce(
        (sum, d) => sum + (d.ratingKw ?? kw ?? stationMaximumKw(s)),
        0,
      );
      unboundKw.set(s.id, kw == null ? ratingsKw : Math.min(kw, ratingsKw));
      continue;
    }
    unboundStations.add(s.id);
    if (kw != null) unboundKw.set(s.id, kw);
  }
  return { reasons, unboundKw, unboundStations, partlyUnbound };
}

/** R7: each breach node with the reason of each station in it. */
export function withBreachReasons(
  nodes: UnboundBreachNode[],
  reasons: ReadonlyMap<string, UnboundBreachReason>,
): UnboundBreachNode[] {
  return nodes.map((n) => ({
    ...n,
    reasons: Object.fromEntries(n.stationDbIds.map((id) => [id, reasons.get(id) ?? 'no_answer'])),
  }));
}

// ---------------------------------------------------------------------------
// R1, R2, R10: the EVSE split, 6 A first
// ---------------------------------------------------------------------------

export { AC_MIN_CURRENT_A };

/** The kW of 6 A on `conductorPhases` conductor phases at `voltageV`. */
export function acMinimumKw(voltageV: number, conductorPhases: number): number {
  return (AC_MIN_CURRENT_A * voltageV * conductorFactor(conductorPhases)) / 1000;
}

export type EvseLimitKind = 'ac' | 'dc';
export type EvseLimitStrategy = 'equal_share' | 'priority_based';

export interface EvseConstraint {
  id: string;
  /** A per phase for a phase constraint, kW for a kW constraint. */
  capacity: number;
}

export interface EvseDemand {
  key: string;
  kind: EvseLimitKind;
  /** A per phase for AC, kW for DC. */
  maxLevel: number;
  /** Load one unit of level puts on each constraint the demand belongs to. */
  weights: Readonly<Record<string, number>>;
  priority: number;
  /** Lower started earlier; at equal priority the later session pauses first. */
  order: number;
}

export type EvseLimitedBy = 'own_max' | 'constraint' | 'ac_min_pause';

export interface EvseLimit {
  level: number;
  paused: boolean;
  limitedBy: EvseLimitedBy;
  constraintId?: string;
}

const EPS = 1e-9;

function progressiveFill(
  constraints: readonly EvseConstraint[],
  demands: readonly EvseDemand[],
  used: Map<string, number>,
  out: Map<string, EvseLimit>,
  floors: ReadonlyMap<string, number> = new Map(),
): void {
  const capacityOf = new Map(constraints.map((c) => [c.id, c.capacity]));
  const level = new Map(demands.map((d) => [d.key, floors.get(d.key) ?? 0]));
  let active = [...demands];
  while (active.length > 0) {
    let delta = Infinity;
    for (const d of active) delta = Math.min(delta, d.maxLevel - (level.get(d.key) ?? 0));
    for (const c of constraints) {
      let weight = 0;
      for (const d of active) weight += d.weights[c.id] ?? 0;
      if (weight <= EPS) continue;
      delta = Math.min(delta, (c.capacity - (used.get(c.id) ?? 0)) / weight);
    }
    delta = Math.max(0, delta);
    for (const d of active) {
      level.set(d.key, (level.get(d.key) ?? 0) + delta);
      for (const [cid, w] of Object.entries(d.weights)) {
        used.set(cid, (used.get(cid) ?? 0) + w * delta);
      }
    }
    const stillActive: EvseDemand[] = [];
    for (const d of active) {
      const lvl = level.get(d.key) ?? 0;
      if (d.maxLevel - lvl <= EPS) {
        out.set(d.key, { level: d.maxLevel, paused: false, limitedBy: 'own_max' });
        continue;
      }
      const full = Object.keys(d.weights).find((cid) => {
        const capacity = capacityOf.get(cid);
        return (
          capacity != null && (d.weights[cid] ?? 0) > EPS && capacity - (used.get(cid) ?? 0) <= EPS
        );
      });
      if (full != null) {
        out.set(d.key, { level: lvl, paused: false, limitedBy: 'constraint', constraintId: full });
        continue;
      }
      stillActive.push(d);
    }
    if (stillActive.length === active.length && delta === 0) {
      for (const d of stillActive) {
        out.set(d.key, { level: level.get(d.key) ?? 0, paused: false, limitedBy: 'constraint' });
      }
      return;
    }
    active = stillActive;
  }
}

/**
 * Splits the constraints between the demands by progressive filling (max-min fair), per
 * priority group under `priority_based`. Every AC demand first gets 6 A; while those floors do
 * not fit, one is paused at 0 A, lowest priority first, then the later session. The rest is
 * filled from the floors, so a DC demand never takes an AC session's floor.
 */
export function allocateEvseLimits(input: {
  constraints: readonly EvseConstraint[];
  demands: readonly EvseDemand[];
  strategy?: EvseLimitStrategy;
}): Map<string, EvseLimit> {
  const paused = new Map<string, EvseLimit>();
  let remaining = [...input.demands];
  for (;;) {
    const out = new Map<string, EvseLimit>();
    const used = new Map<string, number>();
    const floors = new Map<string, number>();
    for (const d of remaining) {
      if (d.kind !== 'ac') continue;
      const floor = Math.min(AC_MIN_CURRENT_A, d.maxLevel);
      floors.set(d.key, floor);
      for (const [cid, w] of Object.entries(d.weights)) {
        used.set(cid, (used.get(cid) ?? 0) + w * floor);
      }
    }
    const floorsFit = input.constraints.every((c) => (used.get(c.id) ?? 0) <= c.capacity + 1e-6);
    const groups =
      input.strategy === 'priority_based'
        ? [...new Set(remaining.map((d) => d.priority))]
            .sort((a, b) => b - a)
            .map((p) => remaining.filter((d) => d.priority === p))
        : [remaining];
    if (floorsFit) {
      for (const group of groups) progressiveFill(input.constraints, group, used, out, floors);
    }
    const below = floorsFit
      ? remaining.filter(
          (d) => d.kind === 'ac' && (out.get(d.key)?.level ?? 0) < AC_MIN_CURRENT_A - EPS,
        )
      : remaining.filter((d) => d.kind === 'ac');
    const victim = below.sort((a, b) => a.priority - b.priority || b.order - a.order)[0];
    if (victim == null) {
      for (const [k, v] of paused) out.set(k, v);
      return out;
    }
    paused.set(victim.key, { level: 0, paused: true, limitedBy: 'ac_min_pause' });
    remaining = remaining.filter((d) => d.key !== victim.key);
  }
}
