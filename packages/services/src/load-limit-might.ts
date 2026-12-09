// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  limitMayBeWatts,
  limitMightKw,
  limitTransition,
  UNKNOWN_LIMIT,
  type EvseReading,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import { type AppliedEvseDefault, type AppliedEvseLimit } from './evse-limit-profiles.js';
import type {
  ChargingRateUnit,
  EvseSessionInfo,
  StationPowerInfo,
} from './load-management-model.js';
import { type AppliedCredit, creditMayHold, UNKNOWN_CREDIT } from './load-limit-credit.js';
import { evseDefaultsMightKw, onEvseDefaults } from './load-limit-evse-records.js';
import { type AppliedAllocation } from './load-limit-records.js';

// The one rule that reads a station entry for what the station might enforce
// (`mightEnforceKw` and its EVSE and draw bound twins).

/**
 * What a station without an entry holds by its stored accepted profiles: the
 * stack level 1 limit (accepted) and a credit profile that may still hold, as
 * the records a first entry starts from, so the normal credit path replaces
 * or ends that credit profile.
 */
export interface StoredLimit {
  limit: LimitRecord;
  credit?: AppliedCredit;
}

export interface MightOptions {
  nowMs: number;
  /** The stored accepted profiles, used only for a station without an entry. */
  storedLimit?: StoredLimit | null;
}

/** The record of a station: its entry's, else its stored profile's, else unknown. */
export function stationLimitRecord(
  entry: AppliedAllocation | undefined,
  storedLimit?: StoredLimit | null,
): LimitRecord {
  if (entry != null) return entry.limit;
  return storedLimit?.limit ?? UNKNOWN_LIMIT;
}

/**
 * The credit profile record of a station: its entry's, else its stored credit
 * profile's, else unknown. An entry without a credit records that none may
 * hold (a cycle drops a credit only once it can no longer hold or a clear of
 * it was answered), also after a boot. A station without an entry may still
 * hold a credit profile nothing stored (its accepted reply was lost, or the
 * entries were lost with a config save), so it counts as unknown.
 */
export function stationCredit(
  entry: AppliedAllocation | undefined,
  storedLimit?: StoredLimit | null,
): AppliedCredit | undefined {
  if (entry != null) return entry.credit;
  return storedLimit?.credit ?? UNKNOWN_CREDIT;
}

/**
 * The highest stack level 1 limit the station might enforce; null: unlimited.
 * A station on EVSE defaults: what its defaults might hold.
 */
export function baseMightKw(
  entry: AppliedAllocation | undefined,
  storedLimit?: StoredLimit | null,
): number | null {
  if (entry != null && onEvseDefaults(entry)) return evseDefaultsMightKw(entry);
  return limitMightKw(stationLimitRecord(entry, storedLimit));
}

/**
 * The highest limit the station might enforce, in kW; null when it may be
 * unlimited. The one input of every safety decision about the station:
 * ordering, reservations, the retries, the claim, the views and the depot
 * interface. A credit profile that may still hold counts above the base.
 */
export function mightEnforceKw(
  entry: AppliedAllocation | undefined,
  options: MightOptions,
): number | null {
  // A station on EVSE defaults is sent no credit: its defaults bound it, and the
  // station limit of the earlier method (with a credit it may still hold) until the
  // clear of that limit is recorded (a raise, `entriesWithLimitClears`).
  if (entry != null && onEvseDefaults(entry)) {
    const defaultsKw = evseDefaultsMightKw(entry);
    const limitKw = stationLimitMightKw(entry, options);
    if (limitKw == null) return defaultsKw;
    return defaultsKw == null ? limitKw : Math.min(defaultsKw, limitKw);
  }
  return stationLimitMightKw(entry, options);
}

/** What the station limit and a credit profile that may still hold let the station enforce. */
function stationLimitMightKw(
  entry: AppliedAllocation | undefined,
  options: MightOptions,
): number | null {
  const base = limitMightKw(stationLimitRecord(entry, options.storedLimit));
  const credit = stationCredit(entry, options.storedLimit);
  if (base == null || credit == null || !creditMayHold(credit.until, options.nowMs)) return base;
  const creditKw = limitMightKw(credit.limit);
  return creditKw == null ? null : Math.max(base, creditKw);
}

/**
 * True while what `mightEnforceKw` counts may be a W limit (`limitMayBeWatts`
 * of the base record or of a credit profile that may still hold): a W limit
 * bounds the total only, so it counts in full on every phase the station may
 * use, whatever unit the next limit goes out in.
 */
export function mightEnforceInWatts(
  entry: AppliedAllocation | undefined,
  options: MightOptions,
): boolean {
  if (entry != null && onEvseDefaults(entry)) {
    return (
      (entry.evseDefaults ?? []).some((d) => d.limit != null && limitMayBeWatts(d.limit)) ||
      (entry.retiredEvses ?? []).some((e) => e.limit != null && limitMayBeWatts(e.limit)) ||
      (stationLimitMightKw(entry, options) != null &&
        (limitMayBeWatts(entry.limit) ||
          (entry.credit != null &&
            creditMayHold(entry.credit.until, options.nowMs) &&
            limitMayBeWatts(entry.credit.limit))))
    );
  }
  if (limitMayBeWatts(stationLimitRecord(entry, options.storedLimit))) return true;
  const credit = stationCredit(entry, options.storedLimit);
  return (
    credit != null && creditMayHold(credit.until, options.nowMs) && limitMayBeWatts(credit.limit)
  );
}

/** The highest limit an EVSE's TxProfile might hold; null: none known (the station limit holds). */
export function evseMightKw(evse: AppliedEvseLimit): number | null {
  return evse.limit == null ? null : limitMightKw(evse.limit);
}

/** The highest limit an EVSE's TxDefaultProfile might hold; null: none known (never sent, unknown, refused). */
export function evseDefaultMightKw(evseDefault: AppliedEvseDefault): number | null {
  return evseDefault.limit == null ? null : limitMightKw(evseDefault.limit);
}

/**
 * The EVSE's latest reading in its limit's terms, kW: the power, and for an AC
 * limit in A the highest phase current on every phase the limit counts. Null
 * without a reading or its time.
 */
export function evseReadingKw(
  session: Pick<EvseSessionInfo, 'drawKw' | 'drawAtMs' | 'drawA' | 'drawAAtMs'>,
  value: { kind: 'ac' | 'dc'; limitA: number | null; limitKw: number; rateUnit: ChargingRateUnit },
  phases: number,
  voltageV: number | undefined,
): EvseReading | null {
  let kw: number | null = null;
  let atMs: number | null = null;
  if (session.drawKw != null && session.drawAtMs != null) {
    kw = session.drawKw;
    atMs = session.drawAtMs;
  }
  if (value.kind === 'ac' && value.rateUnit === 'A' && session.drawA != null) {
    const perA =
      value.limitA != null && value.limitA > 0 && value.limitKw > 0
        ? value.limitKw / value.limitA
        : voltageV != null && voltageV > 0
          ? (voltageV * phases) / 1000
          : null;
    if (perA != null && perA > 0 && session.drawAAtMs != null) {
      kw = Math.max(kw ?? 0, session.drawA * perA);
      atMs = atMs == null ? session.drawAAtMs : Math.min(atMs, session.drawAAtMs);
    }
  }
  return kw == null || atMs == null ? null : { kw: Math.max(0, kw), atMs };
}

/**
 * The entries with each EVSE record given what this cycle read of its EVSE
 * (its session by EVSE number for a default, by transaction for a TxProfile):
 * the latest reading, or no session. Entries of stations the cycle did not read
 * stay as they are; an unchanged entry is returned as the same object.
 */
export function withEvseReadings(
  entries: readonly AppliedAllocation[],
  stations: readonly StationPowerInfo[],
  readAtMs: number,
): AppliedAllocation[] {
  const byId = new Map(stations.map((s) => [s.id, s]));
  return entries.map((entry) => {
    const station = byId.get(entry.stationDbId);
    if (station == null) return entry;
    const sessions = station.sessions ?? [];
    const phases = station.circuitPhases ?? 3;
    const read = <T extends { limit?: LimitRecord }>(
      x: T,
      session: EvseSessionInfo | undefined,
      reading: () => EvseReading | null,
    ): T => {
      if (x.limit == null) return x;
      const limit = limitTransition(x.limit, {
        type: 'read',
        session: session != null,
        reading: session == null ? null : reading(),
        atMs: readAtMs,
      });
      return limit === x.limit ? x : { ...x, limit };
    };
    const defaults = entry.evseDefaults?.map((d) => {
      const session = sessions.find((x) => x.evseNumber === d.evseNumber);
      const next = read(d, session, () =>
        session == null ? null : evseReadingKw(session, d, phases, station.circuitVoltageV),
      );
      return next;
    });
    const evses = entry.evses?.map((e) => {
      const session = sessions.find((x) => x.transactionId === e.transactionId);
      const next = read(e, session, () =>
        session == null
          ? null
          : evseReadingKw(session, e, e.phases ?? phases, station.circuitVoltageV),
      );
      return next;
    });
    const changed =
      (defaults?.some((d, i) => d !== entry.evseDefaults?.[i]) ?? false) ||
      (evses?.some((e, i) => e !== entry.evses?.[i]) ?? false);
    if (!changed) return entry;
    return {
      ...entry,
      ...(defaults != null ? { evseDefaults: defaults } : {}),
      ...(evses != null ? { evses } : {}),
    };
  });
}

/** True when `withEvseReadings` changed any entry. */
export function evseReadingsChanged(
  before: readonly AppliedAllocation[],
  after: readonly AppliedAllocation[],
): boolean {
  return after.some((entry, i) => entry !== before[i]);
}

/**
 * The most the station can draw: its rated maximum, else (no rating, common
 * on 1.6) the capacity of its circuit, the most its path lets it draw.
 */
export function stationMaximumKw(
  station: Pick<StationPowerInfo, 'maxPowerKw' | 'circuitCapacityKw'>,
): number {
  if (station.maxPowerKw > 0) return station.maxPowerKw;
  return Math.max(station.circuitCapacityKw ?? 0, 0);
}

/** What the station may draw: the limit it might enforce, else its maximum. */
export function drawBoundKw(
  station: Pick<StationPowerInfo, 'maxPowerKw' | 'currentDrawKw' | 'circuitCapacityKw'>,
  entry: AppliedAllocation | undefined,
  options: MightOptions,
): number {
  const might = mightEnforceKw(entry, options);
  return Math.max(might ?? stationMaximumKw(station), station.currentDrawKw, 0);
}

/**
 * The accepted record that carries a session's limit: its TxProfile, else its
 * EVSE default on EVSE Default Limits, else the station limit (`own` false).
 * A station limit not in force is replaced by a credit profile the station
 * accepted: the valid profile of the highest stack level applies, so it carries
 * the session until its end (`untilMs`). Null while no such record is accepted.
 */
export function sessionLimitAccepted(
  entry: AppliedAllocation | undefined,
  session: Pick<EvseSessionInfo, 'transactionId' | 'evseNumber'>,
): { own: boolean; acceptedKw: number | null; acceptedAtMs: number; untilMs?: number } | null {
  if (entry == null) return null;
  const evse = entry.evses?.find((e) => e.transactionId === session.transactionId)?.limit;
  const evseDefault = onEvseDefaults(entry)
    ? entry.evseDefaults?.find((d) => d.evseNumber === session.evseNumber)?.limit
    : undefined;
  const own = evse ?? evseDefault;
  const record = own ?? entry.limit;
  if (record.state === 'accepted' && record.acceptedAtMs != null) {
    return {
      own: own != null,
      acceptedKw: record.sentKw ?? null,
      acceptedAtMs: record.acceptedAtMs,
    };
  }
  const credit = own == null ? entry.credit : undefined;
  const untilMs = credit == null ? Number.NaN : Date.parse(credit.until);
  if (
    credit == null ||
    credit.limit.state !== 'accepted' ||
    credit.limit.acceptedAtMs == null ||
    !Number.isFinite(untilMs)
  ) {
    return null;
  }
  return {
    own: false,
    acceptedKw: credit.limit.sentKw ?? null,
    acceptedAtMs: credit.limit.acceptedAtMs,
    untilMs,
  };
}
