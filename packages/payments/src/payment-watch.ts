// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import {
  chargingSessions,
  db,
  guestSessions,
  paymentRecords,
  paymentTerminalTransactions,
} from '@evtivity/database';
import { claimTold, ONLY_TOP_UP_REASON } from './payment-records.js';
import type { ToldState } from './payment-records.js';
import type { EndedSession } from './session-settler.js';

/**
 * What waits for an answer longer than it may.
 * Every state
 * a payment can stay in is listed here, or in the daily reconciliation
 * (`pending_confirmation`, `rebill_pending`); the test `274-payment-watch` goes
 * through all of them.
 */

/** An outcome unknown for this long is told to operators. */
export const REPORT_UNKNOWN_AFTER_HOURS = 24;
/** Records of an earlier release not looked up this long after the update. */
export const REPORT_CHECK_AFTER_DAYS = 7;

const HOUR_MS = 3_600_000;

/** The told state of an open call: a new call is another one. */
export function callState(call: { key: string; requestedAt: string }): string {
  return `call:${call.key}:${call.requestedAt}`;
}

/**
 * Open calls and fees without an answer for a day, those nobody can answer any
 * more, and records of an earlier release still not looked up.
 */
export async function overdueCalls(now: Date, updatedAt: Date | null): Promise<ToldState[]> {
  const since = new Date(now.getTime() - REPORT_UNKNOWN_AFTER_HOURS * HOUR_MS).toISOString();
  const checksDue =
    updatedAt != null &&
    now.getTime() - updatedAt.getTime() > REPORT_CHECK_AFTER_DAYS * 24 * HOUR_MS;
  const call = paymentRecords.openCall;
  const told = paymentRecords.operatorTold;
  const rows = await db
    .select({ id: paymentRecords.id, call })
    .from(paymentRecords)
    .where(
      sql`(${call} IS NOT NULL AND (
          ${call} ->> 'stoppedAt' IS NOT NULL
          OR (${call} ->> 'operation' <> 'check' AND (${call} ->> 'requestedAt')::timestamptz < ${since}::timestamptz)
          OR (${call} ->> 'operation' = 'check' AND ${checksDue}))
          AND ${told} IS DISTINCT FROM concat('call:', ${call} ->> 'key', ':', ${call} ->> 'requestedAt'))
        OR (${paymentRecords.status} = 'pending' AND ${paymentRecords.reservationId} IS NOT NULL
          AND ${paymentRecords.providerPaymentId} IS NULL
          AND ${paymentRecords.createdAt} < ${since}::timestamptz AND ${told} IS DISTINCT FROM 'fee')`,
    )
    .orderBy(paymentRecords.id)
    .limit(WATCH_LIMIT);
  return rows.map(({ id, call: open }) => ({
    paymentRecordId: id,
    state: open == null ? 'fee' : callState(open),
  }));
}

/** Holds of ended sessions: left to the operator, or not settled by whoever settles them in a day. */
export function overdueHolds(
  sessions: readonly EndedSession[],
  now: Date,
): { left: ToldState[]; overdue: ToldState[] } {
  const left: ToldState[] = [];
  const overdue: ToldState[] = [];
  for (const { paymentRecordId, settler, endedAt } of sessions) {
    if (paymentRecordId == null || settler === 'open_call') continue;
    const item = { paymentRecordId, state: `hold:${settler}` };
    if (settler === 'invoice' || settler === 'operator') left.push(item);
    else if (now.getTime() - endedAt.getTime() > REPORT_UNKNOWN_AFTER_HOURS * HOUR_MS) {
      overdue.push(item);
    }
  }
  return { left, overdue };
}

/** Session payments the provider refused since `since`, with a cost nobody collected. */
export async function refusedPayments(since: Date): Promise<ToldState[]> {
  const rows = await db.execute<{ id: number; state: string }>(sql`
    SELECT pr.id, 'failed:' || coalesce(left(pr.failure_reason, 200), '') AS state
    FROM payment_records pr
    JOIN charging_sessions cs ON cs.id = pr.session_id
    WHERE (pr.status = 'failed' OR pr.failure_reason LIKE ${`${ONLY_TOP_UP_REASON}%`})
      AND pr.open_call IS NULL
      AND pr.operator_told IS DISTINCT FROM 'failed:' || coalesce(left(pr.failure_reason, 200), '')
      AND pr.charge_type = 'session' AND pr.provider_payment_id IS NOT NULL
      AND cs.final_cost_cents > 0 AND pr.updated_at > ${since.toISOString()}::timestamptz
    ORDER BY pr.id LIMIT ${WATCH_LIMIT}`);
  return rows.map((row) => ({ paymentRecordId: row.id, state: row.state }));
}

/**
 * Payments that cover the cost of their session while an open invoice bills it too
 * (`paid_and_invoiced` in `paymentAttentionSql`), each once for one invoice. Only what happened
 * since `since`. A refused refund that waits for an operator keeps its own told state.
 */
export async function claimPaidAndInvoiced(since: Date, only?: number): Promise<number[]> {
  const rows = await db.execute<{ id: number; state: string }>(sql`
    SELECT pr.id, 'invoiced:' || i.id AS state
    FROM invoices i
    JOIN charging_sessions cs ON cs.invoice_id = i.id
    JOIN payment_records pr ON pr.session_id = cs.id
    WHERE i.status = 'issued' AND pr.status = 'captured' AND pr.open_call IS NULL
      AND (${only ?? null}::int IS NULL OR pr.id = ${only ?? null}::int)
      AND cs.final_cost_cents > 0 AND pr.captured_amount_cents >= cs.final_cost_cents
      AND greatest(i.created_at, pr.updated_at) > ${since.toISOString()}::timestamptz
      AND pr.operator_told IS DISTINCT FROM 'invoiced:' || i.id
      AND coalesce(pr.operator_told, '') NOT LIKE 'refused:%'
    ORDER BY pr.id LIMIT ${WATCH_LIMIT}`);
  return claimTold(rows.map((row) => ({ paymentRecordId: row.id, state: row.state })));
}

/** A capture or release at a payment terminal without an answer. */
export interface UnansweredTerminal {
  transactionId: string;
  sessionId: string | null;
  amountCents: number;
  currency: string;
}

/**
 * Captures and releases at payment terminals without an answer for a day, and
 * holds whose session ended that long ago, each returned once.
 */
export async function claimUnansweredTerminals(now: Date): Promise<UnansweredTerminal[]> {
  const since = new Date(now.getTime() - REPORT_UNKNOWN_AFTER_HOURS * HOUR_MS);
  const t = paymentTerminalTransactions;
  const rows = await db
    .update(t)
    .set({ operatorToldAt: now })
    .where(
      and(
        isNull(t.operatorToldAt),
        or(
          and(
            inArray(t.state, ['capture_requested', 'void_requested']),
            lt(t.pendingOperationAt, since),
          ),
          // Still authorized: the session ended, and nobody could be asked to capture it.
          and(
            eq(t.state, 'authorized'),
            sql`EXISTS (SELECT 1 FROM charging_sessions cs WHERE cs.id = ${t.sessionId}
              AND cs.status <> 'active' AND cs.ended_at < ${since.toISOString()}::timestamptz)`,
          ),
        ),
      ),
    )
    .returning({
      transactionId: t.id,
      sessionId: t.sessionId,
      amountCents: t.authorizedCents,
      currency: t.currency,
    });
  return rows.map((row) => ({ ...row, amountCents: row.amountCents ?? 0 }));
}

/**
 * Guests do not see a session that charges for days because a payment has no
 * answer: their session ends as failed. It completes when the capture is
 * confirmed later (`finalizeGuestPayment`).
 */
export async function endGuestSessions(sessionIds: readonly string[]): Promise<void> {
  if (sessionIds.length === 0) return;
  const ended = db
    .select({ id: chargingSessions.id })
    .from(chargingSessions)
    .where(
      and(
        inArray(chargingSessions.id, [...sessionIds]),
        sql`${chargingSessions.status} <> 'active'`,
      ),
    );
  await db
    .update(guestSessions)
    .set({ status: 'failed', updatedAt: new Date() })
    .where(
      and(inArray(guestSessions.chargingSessionId, ended), eq(guestSessions.status, 'charging')),
    );
}

const WATCH_LIMIT = 500;
