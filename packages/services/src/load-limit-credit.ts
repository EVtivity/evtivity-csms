// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  acceptedLimit,
  limitInBackoff,
  limitMightKw,
  UNKNOWN_LIMIT,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import {
  ENERGY_ASSET_FUTURE_SKEW_MS,
  ENERGY_ASSET_READING_TTL_RANGE,
} from '@evtivity/lib/energy-supply';
import type { StationPowerInfo } from './load-management-model.js';
import {
  LOAD_MANAGEMENT_PROFILE_ID,
  loadManagementCreditProfileId,
} from './load-management-profiles.js';

// The credit profile record of a station entry: what a battery or solar credit
// profile may still hold and when it is cleared.

/**
 * The credit profile (stack level 2) the station may hold until `until`, with
 * its own limit record: what it may enforce above the stack level 1 limit.
 */
export interface AppliedCredit {
  limit: LimitRecord;
  until: string;
}

/** The record of a station that holds no credit profile: it adds nothing. */
export const NO_CREDIT_LIMIT: LimitRecord = acceptedLimit(0);

/**
 * A credit profile the station may hold that nothing records: unlimited until
 * one ClearChargingProfile by the credit profile id is answered (`creditClearDue`).
 */
export const UNKNOWN_CREDIT: AppliedCredit = {
  limit: UNKNOWN_LIMIT,
  until: '9999-12-31T23:59:59.000Z',
};

/**
 * How long a credit profile may still hold past its end at the station: a
 * station clock can run behind the CSMS clock (the limits start a minute back
 * for the same reason, K01.FR.40).
 */
export const CREDIT_CLOCK_MARGIN_MS = 60_000;

/**
 * The longest a credit profile can hold after it was sent: the longest reading
 * lifetime, the future skew a reading may carry and the station clock margin.
 * The allocation log of that window names every credit id a station may hold.
 */
export const CREDIT_PROFILE_MAX_HOLD_MS =
  ENERGY_ASSET_READING_TTL_RANGE.max * 1000 + ENERGY_ASSET_FUTURE_SKEW_MS + CREDIT_CLOCK_MARGIN_MS;

/** True while a credit profile ending at `until` may still hold at the station. */
export function creditMayHold(until: string, nowMs: number): boolean {
  return Date.parse(until) + CREDIT_CLOCK_MARGIN_MS > nowMs;
}

/** True when nothing bounds what a credit profile may hold (unknown, or a send in flight from unknown). */
export function creditBoundUnknown(credit: AppliedCredit): boolean {
  return limitMightKw(credit.limit) == null;
}

/**
 * True when the cycle clears this credit by its profile ids (a send of no
 * limit): no bound is known (nothing records it, a refusal, a lost cut), no
 * send of it waits for its answer, and no backoff runs. The station counts at
 * no bound until the clear is accepted.
 */
export function creditClearDue(credit: AppliedCredit | undefined, nowMs: number): boolean {
  if (credit == null || !creditMayHold(credit.until, nowMs)) return false;
  return (
    creditBoundUnknown(credit) &&
    credit.limit.state !== 'awaiting' &&
    !limitInBackoff(credit.limit, nowMs)
  );
}

/** The credit profile id of a station's default load management profile id. */
const DEFAULT_CREDIT_PROFILE_ID = loadManagementCreditProfileId(LOAD_MANAGEMENT_PROFILE_ID);

/** The most the credit profile a station may hold might enforce, kW; null: no bound. */
export function creditMightKw(credit: AppliedCredit): number | null {
  return limitMightKw(credit.limit);
}

/** True when the credit record names the profile ids it was sent with. */
export function creditSentIdKnown(credit: AppliedCredit): boolean {
  return (credit.limit.sentProfileIds ?? []).length > 0;
}

/**
 * The credit profile ids a clear of `credit` must name: the id it was sent
 * with, else every id a credit profile of load management may carry: the
 * default, the one of an OCPP 2.x station's current MaxExternalConstraintsId
 * report (the CSMS derives ids from that report only; OCPP 1.6 has none), and
 * every id the allocation log recorded for it at stack level 2 within
 * `CREDIT_PROFILE_MAX_HOLD_MS` (`loggedIds`).
 */
export function creditClearProfileIds(
  credit: AppliedCredit,
  station: Pick<StationPowerInfo, 'profileId' | 'ocpp2x' | 'profileIdReported'>,
  loggedIds: readonly number[] = [],
): number[] {
  const sent = credit.limit.sentProfileIds ?? [];
  if (sent.length > 0) return [...sent];
  const reported =
    station.ocpp2x === true && station.profileIdReported === true
      ? [loadManagementCreditProfileId(station.profileId)]
      : [];
  return [...new Set([DEFAULT_CREDIT_PROFILE_ID, ...reported, ...loggedIds])];
}
