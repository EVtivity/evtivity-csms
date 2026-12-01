// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { conductorFactor } from '@evtivity/lib';
import {
  acSessionFloorKw,
  deliveredShare,
  unitBudgetKw,
  unitContinuousA,
  unitContinuousKw,
  unitPhaseFactor,
} from './evse-limits.js';
import type { StationPowerInfo, UnitBudgetInfo, UnitEvseInfo } from './load-management-model.js';
import type { StationRate } from './load-management-profiles.js';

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
   * its own sessions (`boxDeliveredKw`), or the boxes together cannot carry the
   * station's own minimum while every session charges in one: the station stops.
   */
  carriesMinimum: boolean;
}

/**
 * True when unit box `budget` may carry more than its continuous limit: the
 * ratings of its EVSEs (`evses`, the box's own) together pass it (an unrated
 * DC EVSE counts as unlimited). A box without a budget or an EVSE never does.
 */
export function boxMayPassBudget(budget: UnitBudgetInfo, evses: readonly UnitEvseInfo[]): boolean {
  const budgetUnits = budget.kind === 'dc' ? unitContinuousKw(budget) : unitContinuousA(budget);
  if (budgetUnits == null || evses.length === 0) return false;
  const ratings = evses.reduce(
    (sum, e) => sum + (budget.kind === 'dc' ? (e.ratingKw ?? Number.POSITIVE_INFINITY) : e.ratingA),
    0,
  );
  return ratings > budgetUnits + 1e-9;
}

/**
 * The unit box cap of one station on a station limit (I2): it is sent at most
 * a box budget as its station limit while that box may carry more than its
 * budget: its EVSE ratings together pass it. A station with unit box budgets balanced per EVSE is
 * held by its EVSE Default Limits instead (`evseDefaultLimits`).
 */
export function unitBoxPlan(station: StationPowerInfo, rate: StationRate | undefined): UnitBoxPlan {
  const voltageV = rate?.voltageV ?? station.circuitVoltageV ?? 230;
  let capKw: number | null = null;
  let capBoxKw: number | null = null;
  let carriesMinimum = true;
  let boxedKw = 0;
  const boxedEvses = new Set<number>();
  for (const budget of station.unitBudgets ?? []) {
    const evses = (station.unitEvses ?? []).filter((e) => e.unitId === budget.unitId);
    if (!boxMayPassBudget(budget, evses)) continue;
    const boxKw = boxDeliveredKw(
      budget,
      station,
      evses,
      voltageV,
      rate?.phases ?? station.circuitPhases ?? 1,
    );
    if (boxKw != null && (capBoxKw == null || boxKw < capBoxKw)) capBoxKw = boxKw;
    if (boxKw != null) {
      const numbers = new Set(evses.map((e) => e.evseNumber));
      const circuitPhases = rate?.phases ?? station.circuitPhases ?? 1;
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
 * single-phase worst case (budget x circuit voltage).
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
  if ((rate?.rateUnit ?? station.rateUnit) === 'W') return (amps * voltageV) / 1000;
  return (amps * voltageV * conductorFactor(phases)) / 1000;
}
