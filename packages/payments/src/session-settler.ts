// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { chargingSessions, db } from '@evtivity/database';

/** Who settles an ended session. */
export type SessionSettler =
  /** The settlement job. */
  | 'nobody'
  /** A capture or release was asked and is asked again until it is answered. */
  | 'open_call'
  /** An operation waits for its webhook. */
  | 'provider'
  /** The session is on an invoice. */
  | 'invoice'
  /** A person: a hold placed after the session, a refused request, an RFID card of somebody else. */
  | 'operator'
  /** The final cost is not known yet. */
  | 'waiting';

export interface SettlerFacts {
  onInvoice: boolean;
  costKnown: boolean;
  /** The open hold; null for a prepaid session without its debit. */
  hold: {
    paymentId: string | null;
    openCall: boolean;
    pendingOperation: boolean;
    /** The provider refused what was asked for the hold (`metadata.leftToOperator`). */
    refused: boolean;
    /** The session had ended for the CSMS when the hold was stored (`recordHold`). */
    placedAfterEnd: boolean;
  } | null;
  /** The RFID card has another driver than the session: its balance never pays it. */
  cardMoved: boolean;
}

/** The one place that says who settles an ended session with an open hold or a prepaid balance. */
export function sessionSettler(facts: SettlerFacts): SessionSettler {
  const { hold } = facts;
  if (hold?.openCall === true) return 'open_call';
  if (facts.onInvoice) return 'invoice';
  if (hold?.pendingOperation === true) return 'provider';
  if (facts.cardMoved) return 'operator';
  if (hold != null && (hold.refused || hold.placedAfterEnd || hold.paymentId == null)) {
    return 'operator';
  }
  return facts.costKnown ? 'nobody' : 'waiting';
}

/** Completed on a tariff, and its final cost is missing. */
export function unpricedSql(): SQL<boolean> {
  return sql<boolean>`(${chargingSessions.status} = 'completed'
    AND ${chargingSessions.tariffId} IS NOT NULL AND ${chargingSessions.finalCostCents} IS NULL)`;
}

/**
 * Who has to decide about an open hold instead of the caller, or null when the
 * caller settles it: asked by every place that settles a session, whatever
 * brought it there (the end, a resent end, a webhook, the job).
 */
export function holdLeftTo(
  record: { providerPaymentId: string | null; metadata: unknown },
  session: { onInvoice: boolean; costKnown: boolean },
): 'invoice' | 'operator' | 'waiting' | null {
  const metadata = (record.metadata ?? {}) as Record<string, unknown>;
  const settler = sessionSettler({
    ...session,
    cardMoved: false,
    hold: {
      paymentId: record.providerPaymentId,
      // The caller holds the call or the adjustment.
      openCall: false,
      pendingOperation: false,
      refused: 'leftToOperator' in metadata,
      placedAfterEnd: 'placedAfterEnd' in metadata,
    },
  });
  return settler === 'invoice' || settler === 'operator' || settler === 'waiting' ? settler : null;
}

export interface EndedSession {
  sessionId: string;
  settler: SessionSettler;
  completed: boolean;
  endedAt: Date;
  /** The record of the open hold; null for a prepaid session without its debit. */
  paymentRecordId: number | null;
  provider: string | null;
  providerPaymentId: string | null;
  finalCostCents: number | null;
  cardMoved: boolean;
}

/**
 * Ended sessions whose payment is not finished: a hold that is still open, or a
 * prepaid session without its debit, each with who settles it. The longest
 * untouched first. A balance added to the RFID card after the session ended
 * does not make the session prepaid (token audit log). The two halves start
 * from the few open holds and the few RFID cards with a balance, never from all
 * sessions.
 */
export async function findEndedSessions(input: {
  /** Ended after this (a condition value). */
  endedAfter: SQL;
  endedBefore: SQL;
  limit: number;
  sessionId?: string;
}): Promise<EndedSession[]> {
  const ended = sql`cs.status <> 'active'
    AND cs.ended_at > ${input.endedAfter} AND cs.ended_at < ${input.endedBefore}
    ${input.sessionId != null ? sql`AND cs.id = ${input.sessionId}` : sql``}`;
  const facts = sql`cs.id AS session_id, cs.status = 'completed' AS completed, cs.ended_at,
    cs.final_cost_cents AS cost_cents, cs.invoice_id IS NOT NULL AS on_invoice,
    NOT (cs.status = 'completed' AND cs.tariff_id IS NOT NULL AND cs.final_cost_cents IS NULL)
      AS cost_known`;
  const rows = await db.execute<{
    session_id: string;
    completed: boolean;
    ended_at: Date | string;
    cost_cents: number | null;
    on_invoice: boolean;
    cost_known: boolean;
    record_id: number | null;
    provider: string | null;
    payment_id: string | null;
    open_call: boolean;
    pending_operation: boolean;
    refused: boolean;
    placed_after_end: boolean;
    card_moved: boolean;
  }>(sql`
    SELECT ${facts}, pr.id AS record_id, pr.provider, pr.provider_payment_id AS payment_id,
           pr.open_call IS NOT NULL AS open_call,
           pr.pending_operation IS NOT NULL AS pending_operation,
           coalesce(pr.metadata, '{}'::jsonb) ? 'leftToOperator' AS refused,
           coalesce(pr.metadata, '{}'::jsonb) ? 'placedAfterEnd' AS placed_after_end,
           false AS card_moved, pr.updated_at AS touched_at
    FROM payment_records pr
    JOIN charging_sessions cs ON cs.id = pr.session_id
    WHERE pr.status = 'pre_authorized' AND ${ended}
    UNION ALL
    SELECT ${facts}, NULL, NULL, NULL, false, false, false, false,
           dt.driver_id IS DISTINCT FROM cs.driver_id, cs.ended_at
    FROM driver_tokens dt
    JOIN charging_sessions cs ON cs.token_id = dt.id
    WHERE dt.prepaid_balance_cents IS NOT NULL
      AND cs.status = 'completed' AND cs.final_cost_cents > 0
      AND NOT cs.is_roaming AND NOT cs.free_vend
      AND ${ended}
      AND NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id)
      AND NOT EXISTS (
        SELECT 1 FROM token_audit_log ta
        WHERE ta.token_id = dt.id AND ta.created_at > cs.ended_at
          AND ta.before -> 'prepaidBalanceCents' = 'null'::jsonb
          AND ta.after ->> 'prepaidBalanceCents' IS NOT NULL)
    ORDER BY touched_at, session_id
    LIMIT ${input.limit}`);
  return rows.map((row) => ({
    sessionId: row.session_id,
    settler: sessionSettler({
      onInvoice: row.on_invoice,
      costKnown: row.cost_known,
      hold:
        row.record_id == null
          ? null
          : {
              paymentId: row.payment_id,
              openCall: row.open_call,
              pendingOperation: row.pending_operation,
              refused: row.refused,
              placedAfterEnd: row.placed_after_end,
            },
      cardMoved: row.card_moved,
    }),
    completed: row.completed,
    endedAt: new Date(row.ended_at),
    paymentRecordId: row.record_id,
    provider: row.provider,
    providerPaymentId: row.payment_id,
    finalCostCents: row.cost_cents,
    cardMoved: row.card_moved,
  }));
}
