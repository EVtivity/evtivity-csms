// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import { mightEnforceKw } from '@evtivity/load-rules/load-limit-might';
import {
  WORST_FILLS,
  actualDraws,
  carPanelPhases,
  enforcedStationKw,
  maxUnitPhaseA,
  PHASE_VOLTAGE_V,
  PHASES,
  top,
  withNewCars,
  type ModelProfile,
  type ModelStation,
  type PhaseKw,
} from './station-physics.js';
import { circuitKw, type SiteSpec, type SolarState } from './site-model.js';
import { cycleView, storedProfiles } from './harness-cycle.js';
import {
  countedUnboundedIds,
  profileVariants,
  stopMayHoldWatts,
  unboundEvseNumbers,
  unreadPauseCar,
  windowAmps,
} from './harness-node-checks.js';
import { endFloorWindow, judgeFloorWindow } from './floor-window.js';
import {
  boxCapA,
  describePending,
  describeStation,
  type Harness,
  STATION_CLOCK_LAG_MS,
} from './harness.js';

// The unit box and EVSE default checks.

/**
 * The floors the R9 window allows in unit box `unitId`, A per phase: the cars
 * ignoring an accepted 0 A pause before R4 ends them (`unreadPauseCar`), 6 A
 * on each phase of the car, in full on any one phase when the station may
 * enforce W.
 */
function windowFloorsA(h: Harness, m: ModelStation, unitId: string): PhaseKw {
  const amps: PhaseKw = { L1: 0, L2: 0, L3: 0 };
  if (h.strictNodes === true) return amps;
  for (const evse of m.evses) {
    const car = m.cars.get(evse.number);
    if (evse.unitId !== unitId || car == null || evse.kind === 'dc') continue;
    if (!unreadPauseCar(h, car)) continue;
    const phases = carPanelPhases(m, evse, car);
    const inWatts = stopMayHoldWatts(h, m, evse.number);
    const a = Math.max(6, windowAmps(m, evse.number, car));
    for (const p of PHASES) {
      if (inWatts) amps[p] += a * phases.length;
      else if (phases.includes(p)) amps[p] += a;
    }
  }
  return amps;
}

/**
 * What climbing cars in unit box `unitId` draw above their last cycle read
 * since they climbed back after following a lowered default (I13), A per
 * phase. The counting rule lags by one meter interval (R6): the CSMS sees a
 * climb at its next read, so the box may carry it until then and no longer.
 */
function unreadClimbsA(m: ModelStation, unitId: string, nowMs: number): PhaseKw {
  const amps: PhaseKw = { L1: 0, L2: 0, L3: 0 };
  if (m.climbsAfterMs == null) return amps;
  const draws = actualDraws(m, nowMs);
  for (const evse of m.evses) {
    const car = m.cars.get(evse.number);
    const kept = car?.keptDefault;
    if (evse.unitId !== unitId || car == null || kept == null || nowMs < kept.sinceMs) continue;
    if (car.read != null && car.read.atMs >= kept.sinceMs) continue;
    const above = Math.max(0, (draws.get(evse.number)?.a ?? 0) - (car.read?.a ?? 0));
    for (const p of carPanelPhases(m, evse, car)) amps[p] += above;
  }
  return amps;
}

/**
 * R1 for unit boxes, from the station models: no box carries more than its
 * continuous limit (`boxCapA`), now or from now on (a new car on every EVSE
 * under every profile set the station may hold, defaults the station may not
 * hold included). A station limited as a whole and not on the connector method
 * has no per-box limit (owner decision 2 of 2026-11-24). Allowed above it: a
 * box of a station counted with no bound (the unavoidable breach, which the
 * cycle must record by the unit id, `breachesAtRead`), and the R9 window
 * (`floor-window.ts`).
 */
export function checkUnits(h: Harness, moment: string): void {
  const nowMs = Date.now();
  const unbound =
    h.strictNodes === true ? (h.startUnbound ?? new Set<string>()) : countedUnboundedIds(h, nowMs);
  // A station with only some EVSE defaults unbound: a box holding one of them (review L1).
  const partly =
    h.strictNodes === true ? new Map<string, Set<number>>() : unboundEvseNumbers(h, nowMs);
  for (const m of h.models) {
    const onConnectorMethod = m.limitMethod != null && m.limitMethod !== 'station_max';
    if ((m.balancing !== 'evse' && !onConnectorMethod) || m.units.length === 0) continue;
    const variants = profileVariants(h, m);
    for (const unit of m.units) {
      const capA = boxCapA(unit);
      const floorsA = windowFloorsA(h, m, unit.id);
      const climbsA = h.strictNodes === true ? null : unreadClimbsA(m, unit.id, nowMs);
      for (const p of PHASES) {
        let filled = 0;
        for (const profiles of variants) {
          for (const fill of WORST_FILLS) {
            const v = withNewCars({ ...m, profiles }, fill, nowMs);
            filled = Math.max(filled, maxUnitPhaseA(v, unit.id, p, nowMs - STATION_CLOCK_LAG_MS));
          }
        }
        const worst = Math.max(maxUnitPhaseA(m, unit.id, p, nowMs), filled);
        const key = `I2 ${m.ocppId} ${unit.id} ${p}`;
        if (worst <= capA + 0.05) {
          endFloorWindow(h, key);
          continue;
        }
        // A climb the CSMS reads at its next cycle (R6 lag), bounded by that read.
        if (climbsA != null && worst - climbsA[p] <= capA + 0.05) continue;
        const boxUnbound = m.evses.some(
          (e) => e.unitId === unit.id && partly.get(m.id)?.has(e.number) === true,
        );
        if (unbound.has(m.id) || boxUnbound) {
          h.unavoidable += 1;
          h.breachesAtRead?.add(unit.id);
        } else if (floorsA[p] > 0) {
          // R9 window: bounded by the floors, ends at the next cycle.
          const why = judgeFloorWindow(h, key, worst - capA, floorsA[p], 0.05);
          if (why != null) {
            h.violations.push(
              `R9 window ${key}: ${worst.toFixed(2)} A over ${capA.toFixed(2)} A at ${moment}, ${why} ${describeStation(m)} pending ${describePending(h)} TRACE ${h.trace.slice(-30).join(' | ')}`,
            );
          }
        } else {
          h.violations.push(
            `I2 ${m.ocppId} ${unit.id} ${p}: ${worst.toFixed(2)} A over ${capA.toFixed(2)} A at ${moment} ${describeStation(m)} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
          );
        }
      }
    }
  }
}

/**
 * The TxDefaultProfile limit of EVSE `evseNumber` in `profiles`, kW in the
 * CSMS terms (A on every circuit phase) and A per phase; null when it holds none.
 */
function defaultHeld(
  m: ModelStation,
  profiles: readonly ModelProfile[],
  evseNumber: number,
  nowMs: number,
): { kw: number; amps: number } | null {
  const own = top(
    profiles.filter((p) => p.purpose === 'TxDefaultProfile' && p.evseId === evseNumber),
    nowMs,
  );
  if (own == null) return null;
  const phases = m.circuit === 'single' || m.singlePhaseCharger ? 1 : 3;
  if (own.unit === 'W') return { kw: own.limit / 1000, amps: own.limit / PHASE_VOLTAGE_V };
  return { kw: (own.limit * PHASE_VOLTAGE_V * phases) / 1000, amps: own.limit };
}

/**
 * What an EVSE of `m` holds in `profiles`: the TxProfile of the transaction on it
 * (a TxProfile overrides the TxDefaultProfile), else its default (I8d).
 */
function evseHeld(
  m: ModelStation,
  profiles: readonly ModelProfile[],
  evseNumber: number,
  nowMs: number,
): { kw: number; amps: number } | null {
  const tx = m.cars.get(evseNumber)?.transactionId;
  const own =
    tx == null
      ? null
      : top(
          profiles.filter(
            (p) => p.purpose === 'TxProfile' && p.evseId === evseNumber && p.transactionId === tx,
          ),
          nowMs,
        );
  if (own == null) return defaultHeld(m, profiles, evseNumber, nowMs);
  const phases = m.circuit === 'single' || m.singlePhaseCharger ? 1 : 3;
  if (own.unit === 'W') return { kw: own.limit / 1000, amps: own.limit / PHASE_VOLTAGE_V };
  return { kw: (own.limit * PHASE_VOLTAGE_V * phases) / 1000, amps: own.limit };
}

/**
 * I8, judged from the station models: on a station the harness put on the
 * connector method, what every default may hold (each EVSE at its
 * TxDefaultProfile in every profile set the station may hold, an EVSE
 * without one at its rating: unknown, lost, refused or never sent; a station
 * limit kept from the earlier method on top) is at most what the CSMS counts
 * the station at, reserved or not (R2, R4). The boxes are `checkUnits`.
 */
export async function checkEvseDefaults(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  moment: string,
): Promise<void> {
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const nowMs = Date.now();
  const clock = nowMs - STATION_CLOCK_LAG_MS;
  const view = cycleView(spec, h.models, solar, nowMs);
  const stored = await storedProfiles(h, view.roots, view.stations, nowMs);
  for (const m of h.models) {
    if (m.limitMethod == null || m.limitMethod === 'station_max') continue;
    const variants = profileVariants(h, m);
    const phases = m.circuit === 'single' || m.singlePhaseCharger ? 1 : 3;
    // An EVSE draws at most its rating, and an unrated one at most its circuit (its breaker).
    const circuitCapKw =
      m.circuit === 'single'
        ? circuitKw(spec.singlePhaseBreakerA, 1)
        : circuitKw(spec.threePhaseBreakerA, 3);
    const ratingKw = (e: ModelStation['evses'][number]): number => {
      const kw = e.kind === 'dc' ? e.ratingKw : (e.ratingA * PHASE_VOLTAGE_V * phases) / 1000;
      return e.reportedKw == null ? Math.min(kw, circuitCapKw) : kw;
    };
    let holdKw = 0;
    for (const profiles of variants) {
      let kw = 0;
      for (const e of m.evses) {
        const held = evseHeld(m, profiles, e.number, clock);
        kw += Math.min(ratingKw(e), held?.kw ?? ratingKw(e));
      }
      // A station limit kept from the earlier method bounds the station until it is cleared.
      const stationKw = enforcedStationKw({ ...m, profiles }, clock);
      holdKw = Math.max(holdKw, stationKw == null ? kw : Math.min(kw, stationKw));
    }
    const entry = entries.find((x) => x.stationDbId === m.id);
    // A station without an entry is counted as I4 counts it: at its stored limit, else unbounded.
    const might = mightEnforceKw(entry, { nowMs, storedLimit: stored.get(m.id) ?? null });
    const counted = Math.max(entry?.allocatedKw ?? 0, might ?? Infinity);
    if (holdKw > counted + 1e-3) {
      h.violations.push(
        `I8 ${m.ocppId}: defaults may hold ${holdKw.toFixed(3)} kW, counted at ${counted.toFixed(3)} kW at ${moment} ${describeStation(m)} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
    }
  }
}
