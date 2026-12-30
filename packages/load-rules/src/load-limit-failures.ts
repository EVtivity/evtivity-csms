// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  limitTransition,
  UNKNOWN_LIMIT,
  type LimitEvent,
  type LimitRecord,
} from './load-limit-state.js';
import { clearPending, retiredEvseProfileId } from './load-limit-evse-records.js';
import { UNKNOWN_CREDIT } from './load-limit-credit.js';
import { mightEnforceKw } from './load-limit-might.js';
import { type AppliedAllocation, parseAppliedAllocations } from './load-limit-records.js';
import { applyToEvse, type LimitSendFailure } from './load-limit-sends.js';

// The entries after a failed send and after a station configuration save.

/**
 * The locked entries after a send's failures: each command's record moves to
 * lost (a cut with no bound). A station whose raise was held keeps as its allocation what it may
 * still enforce, so the next cycle sees the raise as a change and sends it.
 */
export function entriesAfterFailures(
  locked: unknown,
  failures: readonly LimitSendFailure[],
  heldRaises: ReadonlySet<string> = new Set(),
  nowMs: number = Date.now(),
): AppliedAllocation[] {
  const entries = parseAppliedAllocations(locked) ?? [];
  return entries.map((entry) => {
    let next = entry;
    if (heldRaises.has(entry.stationDbId)) {
      next = { ...next, allocatedKw: mightEnforceKw(entry, { nowMs }) ?? 0 };
      delete next.allocatedBaseKw;
    }
    for (const failure of failures) {
      if (failure.stationDbId !== entry.stationDbId) continue;
      const event: LimitEvent = { type: 'timeout', commandId: failure.commandId };
      if (failure.target === 'station') {
        next = { ...next, limit: limitTransition(next.limit, event) };
      } else if (failure.target === 'credit') {
        if (next.credit != null) {
          const record = next.credit.limit;
          // A credit clear goes out as one command per id and its record waits on the
          // last: a failure of any of them lands on the record.
          const moved =
            clearPending(record) && record.commandId != null
              ? limitTransition(record, { type: 'timeout', commandId: record.commandId })
              : limitTransition(record, event);
          next = { ...next, credit: { ...next.credit, limit: moved } };
        }
      } else if (failure.target === 'retiredEvse') {
        if (next.retiredEvses != null) {
          next = {
            ...next,
            retiredEvses: next.retiredEvses.map((e) =>
              retiredEvseProfileId(entry.stationId, e) === failure.profileId &&
              e.limit?.commandId === failure.commandId
                ? { ...e, limit: limitTransition(e.limit, event) }
                : e,
            ),
          };
        }
      } else if (failure.target === 'retiredDefault') {
        if (next.retiredDefaults != null) {
          next = {
            ...next,
            retiredDefaults: next.retiredDefaults.map((d) =>
              d.evseNumber === failure.evseNumber
                ? { ...d, limit: limitTransition(d.limit ?? UNKNOWN_LIMIT, event) }
                : d,
            ),
          };
        }
      } else if (failure.target === 'evseDefault') {
        if (next.evseDefaults != null) {
          next = {
            ...next,
            evseDefaults: next.evseDefaults.map((d) =>
              d.evseNumber === failure.evseNumber
                ? { ...d, limit: limitTransition(d.limit ?? UNKNOWN_LIMIT, event) }
                : d,
            ),
          };
        }
      } else {
        const evses = applyToEvse(next.evses, failure.transactionId, (r) =>
          limitTransition(r, event),
        );
        if (evses != null) next = { ...next, evses };
      }
    }
    return next;
  });
}

/**
 * The locked entries after a send that recorded its limits and then sent
 * nothing: each record
 * that waits for one of `commandIds` moves to lost, wherever it is, so the next
 * cycle sends it again instead of holding it back as on its way. A record that
 * no longer waits for its command (a boot, a clear, a newer send, a claim that
 * did not commit) stays as it is.
 */
export function entriesAfterNothingSent(
  locked: unknown,
  commandIds: ReadonlySet<string>,
): AppliedAllocation[] {
  const lost = (record: LimitRecord): LimitRecord => {
    if (record.state !== 'awaiting' || record.commandId == null) return record;
    // A clear goes out as one command per profile id and its record waits on the last.
    const waitsFor = [record.commandId, ...(record.clearCommandIds ?? [])];
    return waitsFor.some((id) => commandIds.has(id))
      ? limitTransition(record, { type: 'timeout', commandId: record.commandId })
      : record;
  };
  const each = <T extends { limit?: LimitRecord }>(held: T[]): T[] =>
    held.map((h) => (h.limit != null ? { ...h, limit: lost(h.limit) } : h));
  return (parseAppliedAllocations(locked) ?? []).map((entry) => ({
    ...entry,
    limit: lost(entry.limit),
    ...(entry.credit != null
      ? { credit: { ...entry.credit, limit: lost(entry.credit.limit) } }
      : {}),
    ...(entry.evses != null ? { evses: each(entry.evses) } : {}),
    ...(entry.evseDefaults != null ? { evseDefaults: each(entry.evseDefaults) } : {}),
    ...(entry.retiredDefaults != null ? { retiredDefaults: each(entry.retiredDefaults) } : {}),
    ...(entry.retiredEvses != null ? { retiredEvses: each(entry.retiredEvses) } : {}),
  }));
}

/**
 * An unknown record that keeps the refusal count and backoff of `record` (and
 * the profile it last sent): only an accepted reply or a boot ends a backoff.
 */
function unknownKeepingBackoff(record: LimitRecord): LimitRecord {
  return limitTransition(record, { type: 'cleared' });
}

/**
 * The records after an operator saves the site's load management config
 * (safety spec, "Operator saves load management config"): each station keeps
 * its limit, credit and EVSE records (what it may hold does not change with a
 * save) and loses only its allocation, so the next cycle allocates and sends
 * again. A save that turns load management off sends clears that remove the
 * limits and defaults: every record becomes unknown (the credit profile too), so a
 * site turned on again counts each station unlimited until it accepts a limit.
 */
export function entriesAfterConfigSave(
  locked: unknown,
  options: { turnsOff: boolean },
): AppliedAllocation[] | null {
  const entries = parseAppliedAllocations(locked);
  if (entries == null) return null;
  return entries.map((entry) => {
    const kept: AppliedAllocation = {
      stationId: entry.stationId,
      stationDbId: entry.stationDbId,
      allocatedKw: 0,
      limit: options.turnsOff ? unknownKeepingBackoff(entry.limit) : entry.limit,
      ...(entry.rejectedUnits != null ? { rejectedUnits: entry.rejectedUnits } : {}),
      ...(entry.acceptedUnits != null ? { acceptedUnits: entry.acceptedUnits } : {}),
      ...(entry.method != null ? { method: entry.method } : {}),
      ...(entry.sessionStops != null ? { sessionStops: entry.sessionStops } : {}),
      ...(entry.pauses != null ? { pauses: entry.pauses } : {}),
      // The clears of a turn off are not confirmed: a credit profile may stay,
      // so it is unknown until a cycle's clear of it is answered (B3).
      ...(options.turnsOff
        ? {
            credit: {
              ...UNKNOWN_CREDIT,
              ...(entry.credit != null ? { limit: unknownKeepingBackoff(entry.credit.limit) } : {}),
            },
          }
        : entry.credit != null
          ? { credit: entry.credit }
          : {}),
    };
    const evses = entry.evses?.map((e) =>
      options.turnsOff ? { ...e, limit: unknownKeepingBackoff(e.limit ?? UNKNOWN_LIMIT) } : e,
    );
    const evseDefaults = entry.evseDefaults?.map((d) =>
      options.turnsOff ? { ...d, limit: unknownKeepingBackoff(d.limit ?? UNKNOWN_LIMIT) } : d,
    );
    // A retired default may still hold whatever the save: its clear is still owed.
    const retiredDefaults = entry.retiredDefaults?.map((d) =>
      options.turnsOff ? { ...d, limit: unknownKeepingBackoff(d.limit ?? UNKNOWN_LIMIT) } : d,
    );
    // A retired TxProfile may still hold whatever the save: its clear is still owed.
    const retiredEvses = entry.retiredEvses?.map((e) =>
      options.turnsOff ? { ...e, limit: unknownKeepingBackoff(e.limit ?? UNKNOWN_LIMIT) } : e,
    );
    return {
      ...kept,
      ...(retiredEvses != null && retiredEvses.length > 0 ? { retiredEvses } : {}),
      ...(evses != null && evses.length > 0 ? { evses } : {}),
      ...(evseDefaults != null && evseDefaults.length > 0 ? { evseDefaults } : {}),
      ...(retiredDefaults != null && retiredDefaults.length > 0 ? { retiredDefaults } : {}),
    };
  });
}
