// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { limitTransition, UNKNOWN_LIMIT, type LimitRecord } from '@evtivity/lib/load-limit-state';
import { creditClearDue } from './load-limit-credit.js';
import {
  retiredEvseClearable,
  retiredEvseProfileId,
  stationLimitClearDue,
} from './load-limit-evse-records.js';
import { type AppliedAllocation } from './load-limit-records.js';

// The entries a profile clear records: a clear is a send of no limit, so its
// record counts with no bound from the moment it is recorded until the
// station accepts it.

/** The ClearChargingProfiles of a send for one record, one command per profile id. */
export interface CreditClearCommand {
  stationDbId: string;
  commandIds: string[];
  /** The profile id each command clears, by position. */
  profileIds: number[];
}

/**
 * The record after its clear went out: the station answers its calls in
 * order, so the last command decides (an earlier one's failure lands on it too).
 */
export function clearSent(record: LimitRecord, commandIds: readonly string[]): LimitRecord {
  const last = commandIds[commandIds.length - 1];
  if (last == null) return record;
  const sent = limitTransition(record, { type: 'send', commandId: last });
  // The record waits on the last command; a failure of any command of this send lands on it.
  const before = commandIds.slice(0, -1);
  return before.length > 0 ? { ...sent, clearCommandIds: [...before] } : sent;
}

/**
 * The entries with the credit of each clear recorded as a send of no limit, in
 * the claim before the clears go out, for every credit still due one. Returns
 * the command ids recorded: only those are published.
 */
export function entriesWithCreditClears(
  entries: readonly AppliedAllocation[],
  clears: readonly CreditClearCommand[],
  nowMs: number,
): { entries: AppliedAllocation[]; recorded: Set<string> } {
  const recorded = new Set<string>();
  const byStation = new Map(clears.map((c) => [c.stationDbId, c]));
  const next = entries.map((entry) => {
    const clear = byStation.get(entry.stationDbId);
    if (clear == null || entry.credit == null || !creditClearDue(entry.credit, nowMs)) return entry;
    for (const commandId of clear.commandIds) recorded.add(commandId);
    return {
      ...entry,
      credit: { ...entry.credit, limit: clearSent(entry.credit.limit, clear.commandIds) },
    };
  });
  return { entries: next, recorded };
}

/**
 * The entries with the station limit of each clear (a station on EVSE
 * defaults clearing the limit of its earlier method) recorded as a send of no
 * limit, in the raise claim before the clears go out. Returns the command ids
 * recorded: only those are published.
 */
export function entriesWithLimitClears(
  entries: readonly AppliedAllocation[],
  clears: readonly CreditClearCommand[],
  nowMs: number,
): { entries: AppliedAllocation[]; recorded: Set<string> } {
  const recorded = new Set<string>();
  const byStation = new Map(clears.map((c) => [c.stationDbId, c]));
  const next = entries.map((entry) => {
    const clear = byStation.get(entry.stationDbId);
    if (clear == null || !stationLimitClearDue(entry, nowMs)) return entry;
    for (const commandId of clear.commandIds) recorded.add(commandId);
    return { ...entry, limit: clearSent(entry.limit, clear.commandIds) };
  });
  return { entries: next, recorded };
}

/** The ClearChargingProfiles of a send for the retired TxProfiles a station may still hold, by exact id. */
export interface TxProfileClearCommand {
  stationDbId: string;
  commandId: string;
  chargingProfileId: number;
}

/**
 * The entries with each retired EVSE TxProfile of a clear recorded as a send of
 * no limit, in the claim before the clears go out, for every one still due.
 * Returns the command ids recorded: only those are published.
 */
export function entriesWithTxProfileClears(
  entries: readonly AppliedAllocation[],
  clears: readonly TxProfileClearCommand[],
  nowMs: number,
): { entries: AppliedAllocation[]; recorded: Set<string> } {
  const recorded = new Set<string>();
  const next = entries.map((entry) => {
    const own = clears.filter((c) => c.stationDbId === entry.stationDbId);
    if (own.length === 0 || entry.retiredEvses == null) return entry;
    // The cycle chose the clears (by method and active transactions); the claim checks they settled.
    return {
      ...entry,
      retiredEvses: entry.retiredEvses.map((e) => {
        const profileId = retiredEvseProfileId(entry.stationId, e);
        const clear = own.find((c) => c.chargingProfileId === profileId);
        if (clear == null || !retiredEvseClearable(e, nowMs)) return e;
        recorded.add(clear.commandId);
        return { ...e, limit: clearSent(e.limit ?? UNKNOWN_LIMIT, [clear.commandId]) };
      }),
    };
  });
  return { entries: next, recorded };
}
