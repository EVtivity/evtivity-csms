// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { conductorFactor } from '@evtivity/lib';
import { AC_MIN_CURRENT_A } from '@evtivity/lib/evse-allocation';
import {
  evseDefaultsStackLevel,
  isEvseDefaultsMethod,
  type LoadLimitMethod,
} from '@evtivity/lib/load-allocation';
import {
  unitContinuousA,
  unitContinuousKw,
  sessionPhaseLabels,
  unitPhaseFactor,
  wattSessionFloorKw,
} from './evse-limits.js';
import type { EvseDefaultValue } from './evse-limit-profiles.js';
import type { StationPowerInfo, StationEvseInfo } from './load-management-model.js';
import type { StationRate } from './load-management-profiles.js';
import { provenRateUnit } from './load-management-rate-units.js';
import type { LostDefaultWindow } from './load-limit-entries.js';

const EPSILON = 1e-9;

/** The limit method load management uses for a station: its confirmed one, else one station limit. */
export function effectiveLimitMethod(
  station: Pick<StationPowerInfo, 'limitMethod'>,
): LoadLimitMethod {
  return station.limitMethod ?? 'station_max';
}

/** The unit of an AC connector default: A, unless the station reports W only and never accepted A. */
export function evseDefaultsRateUnit(
  station: Pick<StationPowerInfo, 'supportedRateUnits' | 'provenRateUnits'>,
): 'A' | 'W' {
  const reported = station.supportedRateUnits ?? [];
  return provenRateUnit(station) !== 'A' && reported.length > 0 && !reported.includes('A')
    ? 'W'
    : 'A';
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
  session: boolean;
  /** Its 6 A floor in the default's terms: a W default of a single-phase box reaches one phase. */
  floorKw: number;
  /** What holds the EVSE below its rating: its tariff, the depot plan or the EV's own needs. */
  cappedBy: 'tariff_limit' | 'depot_plan' | 'connector_max' | null;
}

interface DefaultSlots {
  slots: Slot[];
  /** What each unit box may still carry, in the default's terms. */
  boxLeft: Map<string, number>;
  floorKw: number;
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
  const slots: Slot[] = (station.stationEvses ?? []).map((evse) => {
    const session = sessions.get(evse.evseNumber);
    const budget = evse.unitId != null ? budgets.get(evse.unitId) : undefined;
    const boxFactor =
      budget?.kind === 'ac' ? unitPhaseFactor(budget.phases, phases) : conductorFactor(phases);
    const slotFloorKw = !acInW
      ? floorKw
      : boxFactor !== conductorFactor(phases)
        ? (AC_MIN_CURRENT_A * voltageV * boxFactor) / 1000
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
    return {
      evse,
      perA: evse.kind === 'dc' ? null : perA,
      capKw,
      kw: 0,
      boxKey: evse.unitId != null && boxLeft.has(evse.unitId) ? evse.unitId : null,
      session: session != null,
      floorKw: slotFloorKw,
      cappedBy,
    };
  });
  return { slots, boxLeft, floorKw, acInW };
}

/**
 * False when a unit box of a station on the connector method cannot carry the
 * 6 A floors of its charging EVSEs on each of its phases: a W default counts in
 * full on every phase, an A default on its session's phases (a single-phase box
 * on its one phase). D6 then ends a session there.
 */
export function connectorFloorsFitBoxes(
  station: StationPowerInfo,
  rate: StationRate | undefined,
): boolean {
  if (!isEvseDefaultsMethod(effectiveLimitMethod(station))) return true;
  const shape = defaultSlots(station, rate);
  if (shape == null) return true;
  const voltageV = rate?.voltageV ?? station.circuitVoltageV ?? 0;
  const phases = rate?.phases ?? station.circuitPhases ?? 1;
  const sessions = new Map((station.sessions ?? []).map((s) => [s.evseNumber, s]));
  const budgets = new Map((station.unitBudgets ?? []).map((b) => [b.unitId, b]));
  const need = new Map<string, Map<string, number>>();
  for (const slot of shape.slots) {
    const session = sessions.get(slot.evse.evseNumber);
    const budget = slot.boxKey != null ? budgets.get(slot.boxKey) : undefined;
    if (session == null || slot.perA == null || slot.boxKey == null || budget == null) continue;
    const onePhase = unitPhaseFactor(budget.phases, phases) !== conductorFactor(phases);
    const box = need.get(slot.boxKey) ?? new Map<string, number>();
    const labels = onePhase
      ? ['L1']
      : shape.acInW
        ? ['L1', 'L2', 'L3']
        : sessionPhaseLabels(session, phases);
    const amps = shape.acInW ? (slot.floorKw * 1000) / voltageV : AC_MIN_CURRENT_A;
    for (const p of labels) box.set(p, (box.get(p) ?? 0) + amps);
    need.set(slot.boxKey, box);
  }
  return [...need].every(([key, onPhase]) => {
    const budget = budgets.get(key);
    const room = budget == null ? null : unitContinuousA(budget);
    return room == null || [...onPhase.values()].every((a) => a <= room + EPSILON);
  });
}

/**
 * The EVSE defaults of a station on the connector method (safety spec
 * I8): one TxDefaultProfile per EVSE whose values add up to at most `kw`, in
 * the station limit terms (an AC EVSE counts its A on every phase of its
 * circuit, so a car of any phase count stays within it), each unit box at most
 * 80 percent of its budget. Charging EVSEs get 6 A first (an AC one always,
 * never 0 A, its floor counted against the share and its box), the idle EVSEs then
 * share the rest up to 6 A each (a session that starts between cycles starts
 * inside the allocation), and the charging EVSEs share what is left, each up
 * to its rating and its tariff current limit. AC in A, unless the station
 * reports W only and never accepted A; DC in W. Empty for a station not on the
 * method or without a circuit voltage.
 */
export function evseDefaultLimits(
  station: StationPowerInfo,
  kw: number,
  rate: StationRate | undefined,
  /** Per EVSE number, what a default the station keeps (its refusal backoff runs) may hold, kW. */
  pinnedKw: ReadonlyMap<number, number> = new Map(),
  /** The lost default window (`lostDefaultWindow`): resent at its last value, siblings never raised. */
  window: LostDefaultWindow = { resend: new Map(), capKw: new Map() },
): EvseDefaultValue[] {
  const method = effectiveLimitMethod(station);
  if (!isEvseDefaultsMethod(method)) return [];
  const shape = defaultSlots(station, rate);
  if (shape == null) return [];
  const { slots, boxLeft, floorKw, acInW } = shape;
  let left = Math.max(0, kw);
  // A kept default is not sent again this cycle: what it may hold comes off the allocation first.
  for (const slot of slots) {
    const held = pinnedKw.get(slot.evse.evseNumber);
    if (held == null) continue;
    left -= held;
    if (slot.boxKey != null) boxLeft.set(slot.boxKey, (boxLeft.get(slot.boxKey) ?? 0) - held);
    slot.capKw = 0;
  }
  // A lost or unknown default goes out again at its last value: it counts at its
  // rating against the allocation and at that value in its box.
  for (const slot of slots) {
    const resend = window.resend.get(slot.evse.evseNumber);
    if (resend != null) {
      left -= resend.countKw;
      if (slot.boxKey != null) {
        boxLeft.set(slot.boxKey, (boxLeft.get(slot.boxKey) ?? 0) - resend.resendKw);
      }
      slot.capKw = 0;
      continue;
    }
    const cap = window.capKw.get(slot.evse.evseNumber);
    if (cap != null) slot.capKw = Math.min(slot.capKw, cap);
  }
  left = Math.max(0, left);
  const give = (slot: Slot, want: number): void => {
    const box = slot.boxKey != null ? (boxLeft.get(slot.boxKey) ?? 0) : Number.POSITIVE_INFINITY;
    const amount = Math.max(0, Math.min(want, slot.capKw - slot.kw, box, left));
    if (amount <= EPSILON) return;
    slot.kw += amount;
    left -= amount;
    if (slot.boxKey != null) boxLeft.set(slot.boxKey, box - amount);
  };
  const charging = slots.filter((s) => s.session);
  const idle = slots.filter((s) => !s.session);
  // A charging AC EVSE always holds its whole 6 A floor, never 0 A (D6 ends a session
  // whose floor does not fit).
  for (const slot of charging) {
    const n = slot.evse.evseNumber;
    if (pinnedKw.has(n) || window.resend.has(n)) continue;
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
  // An idle EVSE holds its whole start allowance or nothing: a car that starts on it
  // between cycles never gets a limit between 0 and 6 A.
  for (const slot of idle) {
    const allowance = slot.perA == null ? Math.min(floorKw, slot.capKw) : slot.floorKw;
    const box = slot.boxKey != null ? (boxLeft.get(slot.boxKey) ?? 0) : Number.POSITIVE_INFINITY;
    if (allowance <= EPSILON || slot.capKw + EPSILON < allowance) continue;
    if (left + EPSILON < allowance || box + EPSILON < allowance) continue;
    give(slot, allowance);
  }
  for (let round = 0; round < 50 && left > EPSILON; round++) {
    const open = charging.filter((s) => s.capKw - s.kw > EPSILON);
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
      give(slot, slot.boxKey != null ? Math.min(share, boxShare.get(slot.boxKey) ?? 0) : share);
    }
    if (before - left <= EPSILON) break;
  }
  const stackLevel = evseDefaultsStackLevel(method);
  // A resend is never a raise: at most what this cycle gives the EVSE (lead decision, seed 105).
  const computed =
    window.resend.size === 0
      ? []
      : evseDefaultLimits(station, kw, rate, pinnedKw, { resend: new Map(), capKw: window.capKw });
  return slots.map((slot): EvseDefaultValue => {
    const resend = window.resend.get(slot.evse.evseNumber);
    if (resend != null) {
      const nowKw = computed.find((v) => v.evseNumber === slot.evse.evseNumber)?.limitKw;
      const sendKw = Math.min(resend.resendKw, nowKw ?? resend.resendKw);
      const limitA = slot.perA == null ? null : Math.floor((sendKw / slot.perA) * 10 + 1e-6) / 10;
      return { ...resend.value, limitA, limitKw: sendKw, stackLevel };
    }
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
