// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { limitInBackoff, limitMightKw } from './load-limit-state.js';
import { type AppliedEvseDefault, type AppliedEvseLimit } from './evse-limit-profiles.js';
import type { StationPowerInfo } from './load-management-model.js';
import { type AppliedCredit, creditMayHold } from './load-limit-credit.js';
import { clearPending, onEvseDefaults } from './load-limit-evse-records.js';
import { stationCredit, stationLimitRecord, type StoredLimit } from './load-limit-might.js';
import { type AppliedAllocation, EPSILON_KW } from './load-limit-records.js';
import { isZone } from './load-management-zone.js';
import { heldForLimitCheck, isLimitReserved, recordNotInForce } from './load-limit-reservations.js';

// Refusal backoff: which retries wait and which stations are sent again.

/** True while a credit profile that may still hold was refused and its backoff runs. */
export function creditRetryInBackoff(credit: AppliedCredit | undefined, nowMs: number): boolean {
  return (
    credit != null && creditMayHold(credit.until, nowMs) && limitInBackoff(credit.limit, nowMs)
  );
}

/**
 * True while the station waits and has nothing else to be sent: its station
 * limit was refused and its backoff runs, or its station limit is in force
 * while its credit profile waits for a backoff or for the answer to its
 * clear. It stays reserved meanwhile. A station whose credit waits but whose
 * station limit is lost or unknown is retried without the credit profile.
 * With `retryKw`, a retry below the station limit it may enforce is a cut,
 * which never waits for the credit profile. The budget of a zone
 * (`isZone`) waits for no refusal: the controller may still run a
 * higher one (safety spec Z3).
 */
export function stationRetryInBackoff(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
  retryKw: number | null = null,
  station?: Pick<StationPowerInfo, 'zone'>,
): boolean {
  // A station on EVSE defaults is retried at once: each default that waits
  // for its backoff is left out of the send on its own (`evseDefaultInBackoff`).
  if (onEvseDefaults(entry)) return false;
  const base = stationLimitRecord(entry, storedLimit);
  if (limitInBackoff(base, nowMs) && (station == null || !isZone(station))) return true;
  if (recordNotInForce(base)) return false;
  if (!creditWaitHoldsRetry(stationCredit(entry, storedLimit), nowMs)) return false;
  if (retryKw == null) return true;
  const might = limitMightKw(base);
  return might != null && retryKw >= might - EPSILON_KW;
}

/** True while a credit profile that may still hold waits for its backoff or its clear's answer. */
function creditWaitHoldsRetry(credit: AppliedCredit | undefined, nowMs: number): boolean {
  return (
    creditRetryInBackoff(credit, nowMs) ||
    (credit != null && creditMayHold(credit.until, nowMs) && clearPending(credit.limit))
  );
}

/**
 * True while only a credit profile's wait holds the station's retry: its
 * station limit is in force. The retry still goes out when it is a cut.
 */
export function retryHeldForCredit(
  entry: AppliedAllocation | undefined,
  nowMs: number,
  storedLimit: StoredLimit | null = null,
): boolean {
  if (onEvseDefaults(entry)) return false;
  const base = stationLimitRecord(entry, storedLimit);
  if (limitInBackoff(base, nowMs) || recordNotInForce(base)) return false;
  return creditWaitHoldsRetry(stationCredit(entry, storedLimit), nowMs);
}

/** True while the EVSE's TxProfile was refused and its backoff runs. */
export function evseLimitInBackoff(evse: AppliedEvseLimit | undefined, nowMs: number): boolean {
  return evse?.limit != null && limitInBackoff(evse.limit, nowMs);
}

/** True while the EVSE's TxDefaultProfile was refused and its backoff runs. */
export function evseDefaultInBackoff(
  evseDefault: AppliedEvseDefault | undefined,
  nowMs: number,
): boolean {
  return evseDefault?.limit != null && limitInBackoff(evseDefault.limit, nowMs);
}

/**
 * The online stations that are reserved and due a retry (a station whose
 * refusal backoff runs waits, still reserved): each is sent a retry limit
 * fitted with the others, at no less than its session floors.
 */
export function retryStationIds(
  stations: readonly StationPowerInfo[],
  previous: readonly AppliedAllocation[] | null,
  nowMs: number,
  storedLimits: ReadonlyMap<string, StoredLimit> = new Map(),
  options: { includeCreditHeld?: boolean } = {},
): string[] {
  const byId = new Map((previous ?? []).map((a) => [a.stationDbId, a]));
  return stations
    .filter((s) => {
      const entry = byId.get(s.id);
      const stored = storedLimits.get(s.id) ?? null;
      const held =
        stationRetryInBackoff(entry, nowMs, stored, null, s) &&
        !(options.includeCreditHeld === true && retryHeldForCredit(entry, nowMs, stored));
      return (
        s.isOnline && isLimitReserved(s, entry, nowMs, stored) && !held && !heldForLimitCheck(s)
      );
    })
    .map((s) => s.id);
}
