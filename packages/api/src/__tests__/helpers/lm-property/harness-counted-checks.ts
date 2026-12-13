// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { parseAppliedAllocations } from '@evtivity/load-rules/load-limit-records';
import { isLimitReserved } from '@evtivity/load-rules/load-limit-reservations';
import { mightEnforceKw } from '@evtivity/load-rules/load-limit-might';
import { limitMightKw, type LimitRecord } from '@evtivity/load-rules/load-limit-state';
import {
  carPanelPhases,
  evseDefaultsKw,
  enforcedStationKw,
  evseCapA,
  PHASE_VOLTAGE_V,
  type ModelStation,
} from './station-physics.js';
import { type SiteSpec, type SolarState } from './site-model.js';
import { cycleView, storedProfiles } from './harness-cycle.js';
import { profileVariants } from './harness-node-checks.js';
import { describePending, describeStation, type Harness, STATION_CLOCK_LAG_MS } from './harness.js';

// The counted check: the CSMS records against the station models.

/** The highest station limit `m` may enforce from now on, kW in the CSMS terms; null: none. */
export function mayEnforceKw(h: Harness, m: ModelStation, nowMs: number): number {
  let most = 0;
  const onConnectorMethod = m.limitMethod != null && m.limitMethod !== 'station_max';
  const variants = profileVariants(h, m);
  // A station that may hold a TxDefaultProfile (one of an earlier method too) is
  // bounded per EVSE: each EVSE at its default, else its rating.
  const perEvse =
    onConnectorMethod || variants.some((v) => v.some((p) => p.purpose === 'TxDefaultProfile'));
  for (const profiles of variants) {
    const v = { ...m, profiles };
    const clock = nowMs - STATION_CLOCK_LAG_MS;
    // Without any limit a station draws at most its EVSE ratings.
    const kw = perEvse
      ? evseDefaultsKw(v, clock, true)
      : (enforcedStationKw(v, clock) ?? evseDefaultsKw(v, clock, true));
    most = Math.max(most, kw);
  }
  // A station with an unrated EVSE is installed to code: it draws at most its circuit's continuous capacity.
  if (m.installedMaxA == null) return most;
  const phases = m.circuit === 'single' ? 1 : 3;
  return Math.min(most, (m.installedMaxA * PHASE_VOLTAGE_V * phases) / 1000);
}

/**
 * I4 corollary and I7: what the CSMS counts each station at (its record, or
 * the stored profile of a station without one) never lies below what the
 * station may enforce, the calls on their way included; and each EVSE record
 * counts its EVSE at least at what its transaction's limit lets it draw.
 */
export async function checkCounted(
  h: Harness,
  spec: SiteSpec,
  solar: SolarState,
  moment: string,
): Promise<void> {
  const nowMs = Date.now();
  const entries = parseAppliedAllocations(h.row.appliedAllocations) ?? [];
  const view = cycleView(spec, h.models, solar, nowMs);
  // What each station may enforce at the moment of the check: read before the await,
  // since a cycle that starts meanwhile records new car reads the CSMS has not stored yet.
  const enforcedById = new Map(h.models.map((m) => [m.id, mayEnforceKw(h, m, nowMs)]));
  const stored = await storedProfiles(h, view.roots, view.stations, nowMs);
  for (const m of h.models) {
    const entry = entries.find((e) => e.stationDbId === m.id);
    const storedLimit = stored.get(m.id) ?? null;
    const might = mightEnforceKw(entry, { nowMs, storedLimit });
    const enforced = enforcedById.get(m.id) ?? 0;
    // A station held by a profile of another sender counts reserved at its rating,
    // unbound (review L2): only the reservation bounds what it counts.
    const status = view.stations.find((s) => s.id === m.id);
    const foreignReserved =
      status?.foreignProfile === true && isLimitReserved(status, entry, nowMs, storedLimit);
    if (might != null && !foreignReserved && enforced > might + 1e-3) {
      h.violations.push(
        `I4 ${m.ocppId} (${entry == null ? (stored.has(m.id) ? 'profiled' : 'no record') : entry.limit.state}): counted at ${might.toFixed(3)} kW, may enforce ${enforced.toFixed(3)} kW at ${moment} ${describeStation(m)} pending ${describePending(h)} rows ${JSON.stringify(h.row.appliedAllocations)} TRACE ${h.trace.slice(-30).join(' | ')}`,
      );
    }
    for (const evse of entry?.evses ?? []) {
      if (evse.limit == null) continue;
      const kw = evse.limit.state === 'unknown' ? null : mightEvse(evse);
      if (kw == null) continue;
      const evseModel = m.evses.find((e) => e.number === evse.evseNumber);
      const car = evseModel != null ? m.cars.get(evseModel.number) : undefined;
      if (evseModel == null || car == null || car.transactionId !== evse.transactionId) continue;
      const capKw =
        (evseCapA(m, evseModel, car, nowMs) *
          PHASE_VOLTAGE_V *
          carPanelPhases(m, evseModel, car).length) /
        1000;
      // The EVSE limit holds only below the station limit; compare when the TxProfile binds.
      const stationKw = enforcedStationKw(m, nowMs);
      if (capKw > kw + 0.1 && (stationKw == null || stationKw > kw + 0.1)) {
        h.violations.push(
          `I7 ${m.ocppId} EVSE ${String(evse.evseNumber)}: counted at ${kw.toFixed(3)} kW, may draw ${capKw.toFixed(3)} kW at ${moment}`,
        );
      }
    }
  }
}

/** Every limit record of an entry: the station limit, the credit and each EVSE and default record. */
function recordsIn(value: unknown, out: LimitRecord[] = []): LimitRecord[] {
  if (Array.isArray(value)) {
    for (const v of value) recordsIn(v, out);
  } else if (value != null && typeof value === 'object') {
    if ('state' in value && 'mightKw' in value) out.push(value as LimitRecord);
    else for (const v of Object.values(value)) recordsIn(v, out);
  }
  return out;
}

/**
 * R6 and R4 on a pause: a refused 0 A leaves the station at the limit it
 * accepted before, or at its rating when it never accepted one. The CSMS counts
 * every refused record with no bound (the rating), at or above both; it never
 * counts the refused 0 A itself. An accepted 0 A counts as sent (R2: the next
 * reading catches a station that ignores it).
 */
export function checkRefusedPauses(h: Harness, moment: string): void {
  for (const entry of parseAppliedAllocations(h.row.appliedAllocations) ?? []) {
    for (const record of recordsIn(entry)) {
      if (record.state !== 'refused' || record.sentKw !== 0) continue;
      h.refusedPausesChecked += 1;
      const kw = limitMightKw(record);
      if (kw != null) {
        h.violations.push(
          `R6 ${entry.stationId}: a refused 0 A counted at ${kw.toFixed(3)} kW, not at the earlier limit or the rating, at ${moment}`,
        );
      }
    }
  }
}

function mightEvse(evse: {
  limit?: { state: string; mightKw: number | null; sentKw?: number };
}): number | null {
  const r = evse.limit;
  if (r == null) return null;
  if (r.state === 'awaiting') return r.mightKw == null ? null : Math.max(r.mightKw, r.sentKw ?? 0);
  return r.mightKw;
}
