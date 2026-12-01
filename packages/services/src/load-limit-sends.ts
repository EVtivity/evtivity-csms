// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  limitMightKw,
  limitTransition,
  UNKNOWN_LIMIT,
  type LimitEvent,
  type LimitRecord,
} from '@evtivity/lib/load-limit-state';
import { type AppliedEvseDefault, type AppliedEvseLimit } from './evse-limit-profiles.js';
import { creditMayHold, NO_CREDIT_LIMIT } from './load-limit-credit.js';
import { clearSent } from './load-limit-clears.js';
import { withRetiredEvses } from './load-limit-evse-records.js';
import { mightEnforceKw, stationCredit } from './load-limit-might.js';
import {
  type AppliedAllocation,
  EPSILON_KW,
  parseAppliedAllocations,
} from './load-limit-records.js';
import { isLimitReserved } from './load-limit-reservations.js';

// The entries a limit send records: cuts before raises, the first claim and
// the raise claim.

/**
 * Splits the commands of a send into cuts and raises: one whose limit (`kw`)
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

/** One limit of a send, as the state model sees it. */
export interface LimitSendCommand {
  stationDbId: string;
  commandId: string;
  /** What the station enforces once it applies the command (the record's `sentKw`). */
  kw: number;
  /** `station` the stack level 1 limit, `credit` the stack level 2 profile, `evse` a TxProfile, `evseDefault` a TxDefaultProfile. */
  target: 'station' | 'credit' | 'evse' | 'evseDefault';
  transactionId?: string;
  /** The EVSE of an `evseDefault`. */
  evseNumber?: number;
  /** The credit profile's end. */
  validTo?: string;
  /** The profile id the command sends (stored on the record: a credit clear needs it). */
  profileId?: number;
  /** The limit goes out in W. */
  watts?: boolean;
  /** A reserved station's retry: fitted jointly, so the claim does not check it as a cut. */
  retry?: true;
}

/** The claim found a cut that the stored state now makes a raise: nothing was written. */
export class SendClassificationChanged extends Error {
  constructor(readonly stationDbId: string) {
    super(`Load management send of ${stationDbId} is no longer a cut`);
  }
}

/** What the allocation counted a station at: the limit it might enforce, and whether it was reserved. */
export interface CountedLimit {
  countedKw: number | null;
  reserved: boolean;
}

/** The second claim found a station counted lower than it might now enforce: no raise goes out. */
export class RaiseBasisChanged extends Error {
  constructor(
    readonly stationDbId: string,
    readonly reason: 'missing' | 'might_rose' | 'reserved',
  ) {
    super(`Load management raises held: station ${stationDbId} ${reason}`);
  }
}

export function applyToEvse(
  evses: AppliedEvseLimit[] | undefined,
  transactionId: string | undefined,
  apply: (record: LimitRecord) => LimitRecord,
): AppliedEvseLimit[] | undefined {
  if (evses == null || transactionId == null) return evses;
  return evses.map((e) =>
    e.transactionId === transactionId ? { ...e, limit: apply(e.limit ?? UNKNOWN_LIMIT) } : e,
  );
}

function sendOne(
  entry: AppliedAllocation,
  command: LimitSendCommand,
  options: { nowMs: number; checkCut: boolean },
): AppliedAllocation {
  const event: LimitEvent = {
    type: 'send',
    commandId: command.commandId,
    kw: command.kw,
    ...(command.watts === true ? { watts: true } : {}),
    ...(command.profileId != null ? { profileId: command.profileId } : {}),
    ...(command.validTo != null ? { until: command.validTo } : {}),
    // A car may keep drawing at the earlier EVSE limit after the station accepts this one.
    ...(command.target === 'evse' || command.target === 'evseDefault'
      ? { evse: true as const }
      : {}),
  };
  if (command.target === 'station') {
    if (options.checkCut && command.retry !== true) {
      // The same bound the send classified the cut against: a credit that may
      // still hold counts above the base.
      const might = mightEnforceKw(entry, { nowMs: options.nowMs });
      if (might != null && command.kw > might + EPSILON_KW) {
        throw new SendClassificationChanged(entry.stationDbId);
      }
    }
    return { ...entry, limit: limitTransition(entry.limit, event) };
  }
  if (command.target === 'credit') {
    if (options.checkCut && command.retry !== true) {
      const might = mightEnforceKw(entry, { nowMs: options.nowMs });
      if (might != null && command.kw > might + EPSILON_KW) {
        throw new SendClassificationChanged(entry.stationDbId);
      }
    }
    const until = command.validTo ?? entry.credit?.until;
    if (until == null) return entry;
    // The profile the station may hold now: an ended one adds nothing.
    const held =
      entry.credit != null && creditMayHold(entry.credit.until, options.nowMs)
        ? entry.credit
        : null;
    // Until the reply the station may hold either, so the later end counts:
    // the end is never shortened below one the station may still hold.
    const keepUntil =
      held != null && Date.parse(held.until) > Date.parse(until) ? held.until : until;
    return {
      ...entry,
      credit: { limit: limitTransition(held?.limit ?? NO_CREDIT_LIMIT, event), until: keepUntil },
    };
  }
  if (command.target === 'evseDefault') {
    const evseDefaults = entry.evseDefaults?.map((d) => {
      if (d.evseNumber !== command.evseNumber) return d;
      const record = d.limit ?? UNKNOWN_LIMIT;
      if (options.checkCut) {
        const might = limitMightKw(record);
        if (might != null && command.kw > might + EPSILON_KW) {
          throw new SendClassificationChanged(entry.stationDbId);
        }
      }
      return { ...d, limit: limitTransition(record, event) };
    });
    return evseDefaults != null ? { ...entry, evseDefaults } : entry;
  }
  const evses = entry.evses?.map((e) => {
    if (e.transactionId !== command.transactionId) return e;
    const record = e.limit ?? UNKNOWN_LIMIT;
    if (options.checkCut) {
      const might = limitMightKw(record);
      if (might != null && command.kw > might + EPSILON_KW) {
        throw new SendClassificationChanged(entry.stationDbId);
      }
    }
    return { ...e, limit: limitTransition(record, event) };
  });
  return evses != null ? { ...entry, evses } : entry;
}

/**
 * The entries a send's first claim stores: the cycle's entries with the
 * station state of the locked row (replies stored since the read win), and
 * the cuts of the send recorded as sends. A cut that the locked state makes a
 * raise throws `SendClassificationChanged`, so nothing is written and the
 * next cycle orders again. EVSE records of transactions and defaults the send
 * releases are kept until their clear goes out.
 */
export function entriesForCuts(
  applied: readonly AppliedAllocation[],
  locked: unknown,
  cuts: readonly LimitSendCommand[],
  releasing: ReadonlySet<string>,
  nowMs: number,
): AppliedAllocation[] {
  const lockedById = new Map(
    (parseAppliedAllocations(locked) ?? []).map((a) => [a.stationDbId, a]),
  );
  const byStation = new Map<string, LimitSendCommand[]>();
  for (const c of cuts) byStation.set(c.stationDbId, [...(byStation.get(c.stationDbId) ?? []), c]);
  return applied.map((entry) => {
    const current = lockedById.get(entry.stationDbId);
    let next: AppliedAllocation = entry;
    if (current != null) {
      const heldEvses = new Map((current.evses ?? []).map((e) => [e.transactionId, e]));
      const evses = (entry.evses ?? []).map((e) => {
        const held = heldEvses.get(e.transactionId);
        return held?.limit != null ? { ...e, limit: held.limit } : e;
      });
      const inNew = new Set(evses.map((e) => e.transactionId));
      const pendingRelease = (current.evses ?? []).filter(
        (e) =>
          releasing.has(`${entry.stationDbId}:${e.transactionId}`) && !inNew.has(e.transactionId),
      );
      const allEvses = [...evses, ...pendingRelease];
      const heldDefaults = new Map((current.evseDefaults ?? []).map((d) => [d.evseNumber, d]));
      const defaults = (entry.evseDefaults ?? []).map((d) => {
        const held = heldDefaults.get(d.evseNumber);
        return held?.limit != null ? { ...d, limit: held.limit } : d;
      });
      const inNewDefaults = new Set(defaults.map((d) => d.evseNumber));
      const allDefaults = [
        ...defaults,
        ...(current.evseDefaults ?? []).filter(
          (d) =>
            releasing.has(defaultReleaseKey(entry.stationDbId, d.evseNumber)) &&
            !inNewDefaults.has(d.evseNumber),
        ),
      ];
      next = {
        ...entry,
        limit: current.limit,
        ...(current.rejectedUnits != null ? { rejectedUnits: current.rejectedUnits } : {}),
        ...(current.acceptedUnits != null ? { acceptedUnits: current.acceptedUnits } : {}),
        ...(allEvses.length > 0 ? { evses: allEvses } : {}),
        ...(allDefaults.length > 0 ? { evseDefaults: allDefaults } : {}),
      };
      if (current.credit != null) next = { ...next, credit: current.credit };
      else delete next.credit;
      // The retired defaults of the locked row win: their clear answers land there.
      if (current.retiredDefaults != null) {
        next = { ...next, retiredDefaults: current.retiredDefaults };
      } else delete next.retiredDefaults;
      // The retired EVSE records of the locked row win: their clear answers land there.
      if (current.retiredEvses != null) next = { ...next, retiredEvses: current.retiredEvses };
      else delete next.retiredEvses;
      // The stop ledger of the locked row wins: its stops and replies land there.
      if (current.sessionStops != null) next = { ...next, sessionStops: current.sessionStops };
      else delete next.sessionStops;
      if (allEvses.length === 0) delete next.evses;
      if (allDefaults.length === 0) delete next.evseDefaults;
    }
    const commands = byStation.get(entry.stationDbId) ?? [];
    // A credit send to a station that may hold a credit profile nothing records
    // replaces that unknown profile: the record starts from it, not from none.
    if (next.credit == null && commands.some((c) => c.target === 'credit')) {
      const credit = stationCredit(next);
      if (credit != null) next = { ...next, credit };
    }
    for (const command of commands) {
      next = sendOne(next, command, { nowMs, checkCut: true });
    }
    return next;
  });
}

/** A ClearChargingProfile of a default the send releases, by `defaultReleaseKey`. */
export interface DefaultClearCommand {
  commandId: string;
  chargingProfileId: number;
}

/**
 * The entry with a released default moved to `retiredDefaults`, its clear
 * recorded as a send of no limit; a default already retired gets the clear
 * again. It stays counted at its EVSE rating until the clear is accepted.
 */
function retireDefault(
  entry: AppliedAllocation,
  evseNumber: number,
  clear: DefaultClearCommand,
): AppliedAllocation {
  const current = entry.evseDefaults?.find((d) => d.evseNumber === evseNumber);
  const retired = entry.retiredDefaults?.find((d) => d.evseNumber === evseNumber);
  const base = retired ?? current;
  if (base == null) return entry;
  const moved: AppliedEvseDefault = {
    ...base,
    limit: clearSent(base.limit ?? UNKNOWN_LIMIT, [clear.commandId]),
  };
  return {
    ...entry,
    retiredDefaults: [
      ...(entry.retiredDefaults ?? []).filter((d) => d.evseNumber !== evseNumber),
      moved,
    ],
  };
}

/** The locked entries with the raises of the send recorded as sends and the released EVSE records dropped. */
export function entriesForRaises(
  locked: unknown,
  raises: readonly LimitSendCommand[],
  released: ReadonlySet<string>,
  nowMs: number,
  counted: ReadonlyMap<string, CountedLimit> = new Map(),
  defaultClears: ReadonlyMap<string, DefaultClearCommand> = new Map(),
  evseReleaseClears: ReadonlyMap<string, string> = new Map(),
): AppliedAllocation[] {
  const entries = parseAppliedAllocations(locked) ?? [];
  const byId = new Map(entries.map((e) => [e.stationDbId, e]));
  // Every raise is recorded before it goes out: one without its station's entry
  // (the row was rewritten since the first claim) is held.
  for (const command of raises) {
    if (!byId.has(command.stationDbId)) {
      throw new RaiseBasisChanged(command.stationDbId, 'missing');
    }
  }
  // The raises fit what the allocation counted every other station at: a
  // station that might enforce more now (a reboot, a refusal, a clear, a reply
  // between the claims) or that became a reservation holds them back (review 9).
  for (const entry of entries) {
    const basis = counted.get(entry.stationDbId);
    if (basis == null) continue;
    const might = mightEnforceKw(entry, { nowMs });
    if (basis.countedKw != null && (might == null || might > basis.countedKw + EPSILON_KW)) {
      throw new RaiseBasisChanged(entry.stationDbId, 'might_rose');
    }
    if (!basis.reserved && isLimitReserved({ isOnline: true }, entry, nowMs)) {
      throw new RaiseBasisChanged(entry.stationDbId, 'reserved');
    }
  }
  return entries.map((entry) => {
    let next: AppliedAllocation = entry;
    if (next.evses != null && released.size > 0) {
      const key = (e: AppliedEvseLimit) => `${entry.stationDbId}:${e.transactionId}`;
      const kept = next.evses.filter((e) => !released.has(key(e)));
      // A released TxProfile stays counted as a retired EVSE record until its clear is answered.
      const retiring = next.evses.filter((e) => released.has(key(e)));
      const clears = new Map<string, string>();
      for (const e of retiring) {
        const clear = evseReleaseClears.get(key(e));
        if (clear != null) clears.set(e.transactionId, clear);
      }
      next = kept.length > 0 ? { ...next, evses: kept } : withoutEvses(next);
      next = withRetiredEvses(next, retiring, clears);
    }
    for (const d of [...(next.evseDefaults ?? []), ...(next.retiredDefaults ?? [])]) {
      const clear = defaultClears.get(defaultReleaseKey(entry.stationDbId, d.evseNumber));
      if (clear != null) next = retireDefault(next, d.evseNumber, clear);
    }
    if (next.evseDefaults != null && released.size > 0) {
      const kept = next.evseDefaults.filter(
        (d) => !released.has(defaultReleaseKey(entry.stationDbId, d.evseNumber)),
      );
      if (kept.length > 0) next = { ...next, evseDefaults: kept };
      else {
        next = { ...next };
        delete next.evseDefaults;
      }
    }
    for (const command of raises) {
      if (command.stationDbId === entry.stationDbId) {
        next = sendOne(next, command, { nowMs, checkCut: false });
      }
    }
    return next;
  });
}

/** The release key of an EVSE's default (`entriesForCuts`, `entriesForRaises`). */
export function defaultReleaseKey(stationDbId: string, evseNumber: number): string {
  return `${stationDbId}:default:${String(evseNumber)}`;
}

function withoutEvses(entry: AppliedAllocation): AppliedAllocation {
  const copy = { ...entry };
  delete copy.evses;
  return copy;
}

/** A command of a send the station never decided on: its reply wait ended, or it was not published. */
export interface LimitSendFailure {
  stationDbId: string;
  commandId: string;
  target: 'station' | 'credit' | 'evse' | 'evseDefault' | 'retiredDefault' | 'retiredEvse';
  transactionId?: string;
  evseNumber?: number;
  /** The exact profile id of a `retiredEvse` clear. */
  profileId?: number;
}
