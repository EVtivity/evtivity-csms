// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, gte, inArray, isNull, sql as sqlText } from 'drizzle-orm';
import type postgres from 'postgres';
import { isLoadAllocationReason } from '@evtivity/load-rules/load-allocation-reasons';
import type {
  LoadAllocationNotSentCause,
  LoadAllocationReason,
} from '@evtivity/load-rules/load-allocation-reasons';
import { db } from '../config.js';
import { loadAllocationEntries, loadAllocationLog } from '../schema/load-management.js';
import { siteLoadManagement } from '../schema/load-management.js';
import { stationUnits } from '../schema/assets.js';
import { currentLoadManagementFence, type LoadManagementFence } from './load-management-fence.js';

export type LoadAllocationLogKind = 'change' | 'refresh' | 'credit';
export type LoadAllocationReply = 'accepted' | 'rejected' | 'not_sent';

export interface LoadAllocationHeader {
  kind: LoadAllocationLogKind;
  siteLimitKw: number;
  totalDrawKw: number;
  availableKw: number;
  supplyCreditKw: number;
  strategy: string;
}

/** One limit sent: a station limit (scope station) or one EVSE's TxProfile (scope evse). */
export interface LoadAllocationEntryInput {
  stationId: string;
  stationOcppId: string;
  unitId: string | null;
  evseNumber: number | null;
  scope: 'station' | 'evse';
  mode: 'station' | 'evse';
  limitKw: number;
  limitA: number | null;
  phases: number | null;
  rateUnit: 'A' | 'W';
  reason: LoadAllocationReason;
  sessionId: string | null;
  tariffId: string | null;
  tariffMaxCurrentA: number | null;
  profileId: number;
  stackLevel: number;
  purpose: string;
  commandId: string;
  refresh: boolean;
}

const INSERT_CHUNK = 1000;

function decimal(value: number | null, digits: number): string | null {
  return value == null || !Number.isFinite(value) ? null : value.toFixed(digits);
}

/** The history of a send waits at most this long for one lock. */
const LOG_LOCK_TIMEOUT_MS = 1_000;
/** One statement of the history takes at most this long. */
const LOG_STATEMENT_TIMEOUT_MS = 3_000;

/**
 * Logs every limit the cycle is about to send, then stores the allocations
 * (the claim). The claim locks the `site_load_management` row (load management
 * still on) and builds the stored allocations from it (`mergeLocked`), so a
 * station reply stored after the cycle read the row is kept.
 *
 * The log is a record, no decision. It comes first, in its own transaction:
 * the station replies of the site never wait for its rows, every reply finds
 * its entry, and nothing slow lies between the claim and the send (a limit
 * claimed and not sent counts as on its way). Its waits are bounded, so it
 * never holds up a limit. A failed write (or an entry with an unknown reason)
 * goes to `onLogFailure` and the limits still go out. A send without entries
 * writes no log row.
 *
 * Returns false when the site was turned off or the cycle no longer holds it.
 * Then, and when the claim throws, the entries are marked `not_sent`.
 * `appliedAt` left out keeps the stored time (a credit profile resend); null
 * clears it, so a send whose raises are still to go out is sent again by the
 * next cycle unless the raise claim completes it.
 */
export async function claimAndLogAllocations(input: {
  siteId: string;
  applied: unknown;
  mergeLocked?: (locked: unknown) => unknown;
  appliedAt?: Date | null;
  header: LoadAllocationHeader;
  entries: readonly LoadAllocationEntryInput[];
  onLogFailure?: (err: unknown) => void;
}): Promise<boolean> {
  // A cycle whose lock lease was lost, or that a newer lock holder replaced,
  // claims nothing, so its older allocation never goes out after the new one.
  const fence = currentLoadManagementFence(input.siteId);
  if (fence?.signal?.aborted === true) return false;
  const logged = await logAllocations(input);
  let claimed = false;
  try {
    claimed = await claimAllocations(input, fence);
    return claimed;
  } finally {
    if (logged && !claimed) {
      try {
        await markAllocationEntriesNotSent(input.entries.map((e) => e.commandId));
      } catch (err: unknown) {
        // The entries then show no reply.
        input.onLogFailure?.(err);
      }
    }
  }
}

type ClaimInput = Parameters<typeof claimAndLogAllocations>[0];

/** Writes the log of a send. False when nothing was logged. */
async function logAllocations(input: ClaimInput): Promise<boolean> {
  if (input.entries.length === 0) return false;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        sqlText`SELECT set_config('lock_timeout', ${String(LOG_LOCK_TIMEOUT_MS)}, true),
          set_config('statement_timeout', ${String(LOG_STATEMENT_TIMEOUT_MS)}, true)`,
      );
      await insertAllocationLog(tx, input.siteId, input.header, input.entries);
    });
    return true;
  } catch (err: unknown) {
    input.onLogFailure?.(err);
    return false;
  }
}

async function claimAllocations(
  input: ClaimInput,
  fence: LoadManagementFence | undefined,
): Promise<boolean> {
  // The lease may have ended while the log was written.
  if (fence?.signal?.aborted === true) return false;
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ appliedAllocations: siteLoadManagement.appliedAllocations })
      .from(siteLoadManagement)
      .where(
        and(
          eq(siteLoadManagement.siteId, input.siteId),
          eq(siteLoadManagement.isEnabled, true),
          ...(fence != null ? [eq(siteLoadManagement.cycleFence, fence.fence)] : []),
        ),
      )
      .for('update');
    if (locked == null) return false;
    const applied =
      input.mergeLocked != null ? input.mergeLocked(locked.appliedAllocations) : input.applied;
    await tx
      .update(siteLoadManagement)
      .set({
        appliedAllocations: applied,
        ...(input.appliedAt !== undefined ? { appliedAt: input.appliedAt } : {}),
      })
      .where(eq(siteLoadManagement.siteId, input.siteId));
    return true;
  });
}

/**
 * Marks the log entries of limits that did not go out (`not_sent`, no cause).
 * An entry that has a reply keeps it.
 */
export async function markAllocationEntriesNotSent(commandIds: readonly string[]): Promise<void> {
  if (commandIds.length === 0) return;
  await db
    .update(loadAllocationEntries)
    .set({ reply: 'not_sent', repliedAt: sqlText`now()` })
    .where(
      and(
        inArray(loadAllocationEntries.commandId, [...commandIds]),
        isNull(loadAllocationEntries.reply),
      ),
    );
}

type LogTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function insertAllocationLog(
  tx: LogTransaction,
  siteId: string,
  header: LoadAllocationHeader,
  entries: readonly LoadAllocationEntryInput[],
): Promise<void> {
  for (const entry of entries) {
    if (!isLoadAllocationReason(entry.reason)) {
      throw new Error(`Unknown load allocation reason: ${String(entry.reason)}`);
    }
  }
  const unitIds = [
    ...new Set(entries.map((e) => e.unitId).filter((id): id is string => id != null)),
  ];
  const unitNames = new Map<string, string>();
  if (unitIds.length > 0) {
    const rows = await tx
      .select({ id: stationUnits.id, name: stationUnits.name })
      .from(stationUnits)
      .where(inArray(stationUnits.id, unitIds));
    for (const row of rows) unitNames.set(row.id, row.name);
  }

  const [log] = await tx
    .insert(loadAllocationLog)
    .values({
      siteId,
      kind: header.kind,
      siteLimitKw: String(header.siteLimitKw),
      totalDrawKw: String(header.totalDrawKw),
      availableKw: String(header.availableKw),
      supplyCreditKw: String(header.supplyCreditKw),
      strategy: header.strategy,
    })
    .returning({ id: loadAllocationLog.id, createdAt: loadAllocationLog.createdAt });
  if (log == null) throw new Error('Load allocation log insert returned no row');
  for (let i = 0; i < entries.length; i += INSERT_CHUNK) {
    await tx.insert(loadAllocationEntries).values(
      entries.slice(i, i + INSERT_CHUNK).map((e) => ({
        logId: log.id,
        createdAt: log.createdAt,
        siteId,
        stationId: e.stationId,
        stationOcppId: e.stationOcppId,
        unitId: e.unitId,
        unitName: e.unitId != null ? (unitNames.get(e.unitId) ?? null) : null,
        evseNumber: e.evseNumber,
        scope: e.scope,
        mode: e.mode,
        limitKw: decimal(e.limitKw, 3) ?? '0',
        limitA: decimal(e.limitA, 1),
        phases: e.phases,
        rateUnit: e.rateUnit,
        reason: e.reason,
        sessionId: e.sessionId,
        tariffId: e.tariffId,
        tariffMaxCurrentA: decimal(e.tariffMaxCurrentA, 1),
        profileId: e.profileId,
        stackLevel: e.stackLevel,
        purpose: e.purpose,
        commandId: e.commandId,
        refresh: e.refresh,
      })),
    );
  }
}

/**
 * The distinct credit profile ids (station scope, stack level 2) the log recorded
 * for each of `stationDbIds` since `since`, at any site (a station that moved
 * may still hold a credit profile its former site sent): the ids a credit
 * profile the station may still hold can carry. Throws on a failed read (the
 * caller keeps the credit unknown).
 */
export async function recentCreditProfileIds(
  stationDbIds: readonly string[],
  since: Date,
): Promise<Map<string, number[]>> {
  const result = new Map<string, number[]>();
  if (stationDbIds.length === 0) return result;
  const rows = await db
    .selectDistinct({
      stationId: loadAllocationEntries.stationId,
      profileId: loadAllocationEntries.profileId,
    })
    .from(loadAllocationEntries)
    .where(
      and(
        inArray(loadAllocationEntries.stationId, [...stationDbIds]),
        eq(loadAllocationEntries.scope, 'station'),
        eq(loadAllocationEntries.stackLevel, 2),
        gte(loadAllocationEntries.createdAt, since),
      ),
    );
  for (const row of rows) {
    if (row.stationId == null) continue;
    result.set(row.stationId, [...(result.get(row.stationId) ?? []), row.profileId]);
  }
  return result;
}

/** Why a limit was not sent, stored with its `not_sent` reply. */
export interface LoadAllocationNotSent {
  /** A raise held beside a lowered limit no meter reading proves yet. */
  cause: LoadAllocationNotSentCause;
  /** The OCPP ids of the stations whose reading it waits for. */
  awaitingReadingFrom: readonly string[];
}

/**
 * Stores a station's reply on the entry of the command it answers. Only an
 * entry of that station without a reply changes, so a reply never moves an
 * entry back and another station's event cannot touch it. A `not_sent` reply
 * may carry its cause. Returns the rows changed.
 */
export async function recordAllocationEntryReply(
  sql: postgres.Sql,
  stationUuid: string,
  commandId: string,
  reply: LoadAllocationReply,
  notSent?: LoadAllocationNotSent,
): Promise<number> {
  const cause = reply === 'not_sent' ? (notSent ?? null) : null;
  const result = await sql`
    UPDATE load_allocation_entries
    SET reply = ${reply},
      replied_at = now(),
      not_sent_cause = ${cause?.cause ?? null},
      awaiting_reading_from = ${cause == null ? null : [...cause.awaitingReadingFrom]}::text[]
    WHERE command_id = ${commandId}
      AND station_id = ${stationUuid}
      AND reply IS NULL
  `;
  return result.count;
}
