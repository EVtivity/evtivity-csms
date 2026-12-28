// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Which payment records need an operator now, why, and which of the existing payment routes
// can act on them. Read only: the state is computed from the record, so a payment leaves the
// list as soon as it is settled. The notice "Payments Need Attention" (`@evtivity/payments`)
// tells the same states once each; `sessionSettler` is the rule for open holds.

import { REFUNDABLE_PAYMENT_STATUSES, statusGroupSql } from '@evtivity/lib/record-status';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '@evtivity/database';
import type { OpenPaymentCall } from '@evtivity/database';
import { NOT_TAKEN, operatorQuestion } from '@evtivity/payments';
import { paymentOwedSql } from './payment-owed.js';

export const PAYMENT_ATTENTION_REASONS = [
  /** The provider was asked and did not say what happened, for a day or for good. */
  'no_answer',
  /** The provider accepted a request and has not confirmed it for a day. */
  'not_confirmed',
  /** The session is on an invoice, and its hold is still open. */
  'hold_on_invoice',
  /** The session was on an invoice that was voided or credited, and its hold is still open. */
  'hold_off_invoice',
  /** The provider refused what was asked for the hold. */
  'hold_refused',
  /** The hold was placed after the session had ended. */
  'hold_after_session',
  /** The session ended more than a day ago, and nobody settled its hold. */
  'hold_open',
  /** A refund failed after it was done: the driver does not have the money. */
  'refund_returned',
  /** The provider refused a refund after it had given no answer: the driver does not have the money. */
  'refund_refused',
  /** The provider refused the payment, and nobody collects the cost. */
  'refused',
  /** The provider refused a request an operator had recorded as taken. */
  'taken_refused',
  /** The hold was taken, and the provider refused the rest of the cost. */
  'rest_refused',
  /** The driver paid the session with the credit card and with its invoice. */
  'paid_twice',
  /** The payment covers the cost, and an open invoice bills the session too. */
  'paid_and_invoiced',
  /** The newest daily check found another amount or state at the provider. */
  'differs',
] as const;
export type PaymentAttentionReason = (typeof PAYMENT_ATTENTION_REASONS)[number];

/** The reasons for the API reference. */
export const PAYMENT_ATTENTION_DESCRIPTION =
  'no_answer: the payment provider has not said for a day what happened, or can no longer say; not_confirmed: it accepted a request and has not confirmed it for a day; hold_on_invoice, hold_off_invoice, hold_refused, hold_after_session, hold_open: the hold is still open after the session (the session is on an invoice, it was on one that was voided or credited, the provider refused the request, the hold was placed after the session, or nobody settled it for a day); refund_returned: a refund failed after it was done; refund_refused: the provider refused a refund it had not answered before; refused: the provider refused the payment; taken_refused: it refused a request after an operator said that it was taken, so the reference has to be checked; rest_refused: it refused the part of the cost above the hold; paid_twice: the session was paid by credit card and also with its invoice; paid_and_invoiced: an open invoice bills a paid session; differs: the newest daily check found another state at the provider. Null when nothing is to do';

/** An outcome unknown, or a hold open, for this long needs a person (`REPORT_UNKNOWN_AFTER_HOURS`). */
const AFTER = sql.raw(`interval '24 hours'`);

/** The newest reconciliation run's records whose state at the provider differs. */
const DIFFERENCES = sql`(SELECT (d ->> 'paymentRecordId')::int
  FROM (SELECT discrepancies FROM payment_reconciliation_runs ORDER BY id DESC LIMIT 1) newest
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(newest.discrepancies) = 'array' THEN newest.discrepancies
      ELSE '[]'::jsonb END) d
  WHERE d ->> 'kind' IS NULL)`;

/** What the provider said when it refused what an operator recorded as taken, until it is answered. */
export function takenRefusedSql(payment: string): SQL<string | null> {
  const pr = sql.raw(payment);
  return sql<
    string | null
  >`(CASE WHEN ${pr}.status IN (${sql.raw(statusGroupSql(REFUNDABLE_PAYMENT_STATUSES))})
    THEN jsonb_path_query_first(${pr}.metadata -> 'taken',
      '$[*] ? (!exists(@.closed)).refused.reason') #>> '{}' END)`;
}

/** Money arrived for the invoice of the session itself, not the credit card payment it recorded. */
const invoicePaidDirectlySql = (cs: SQL): SQL => sql`EXISTS (
  SELECT 1 FROM invoices i
  JOIN received_payment_allocations a ON a.invoice_id = i.id AND a.released_at IS NULL
  JOIN received_payments rp ON rp.id = a.payment_id
    AND rp.method <> 'provider' AND rp.reversed_at IS NULL
  WHERE i.id = ${cs}.invoice_id AND i.status = 'paid')`;

/**
 * Why a payment record needs an operator, or null. The aliases name the `payment_records` row
 * and its `charging_sessions` row (left-joined: a reservation fee has none).
 */
export function paymentAttentionSql(
  session: string,
  payment: string,
): SQL<PaymentAttentionReason | null> {
  const cs = sql.raw(session);
  const pr = sql.raw(payment);
  const owed = sql`${paymentOwedSql(session, payment)} > 0 AND ${cs}.invoice_id IS NULL
    AND ${cs}.status = 'completed' AND ${cs}.billing_mode IS DISTINCT FROM 'account'`;
  return sql<PaymentAttentionReason | null>`(CASE
    WHEN ${pr}.open_call IS NOT NULL THEN CASE
      WHEN ${pr}.open_call ->> 'stoppedAt' IS NOT NULL
        OR (${pr}.open_call ->> 'operation' <> 'check'
          AND (${pr}.open_call ->> 'requestedAt')::timestamptz < now() - ${AFTER})
        -- A record of an earlier release is looked up for a week before operators are told.
        OR (${pr}.open_call ->> 'operation' = 'check' AND ${pr}.operator_told LIKE 'call:%')
        THEN 'no_answer'
      WHEN ${takenRefusedSql(payment)} IS NOT NULL THEN 'taken_refused' END
    WHEN ${takenRefusedSql(payment)} IS NOT NULL THEN 'taken_refused'
    WHEN ${pr}.status = 'pending' AND ${pr}.provider_payment_id IS NULL THEN CASE
      WHEN (${pr}.reservation_id IS NOT NULL OR ${pr}.metadata -> 'rebill' IS NOT NULL)
        AND coalesce((${pr}.metadata -> 'rebill' ->> 'requestedAt')::timestamptz, ${pr}.created_at)
          < now() - ${AFTER}
        THEN 'no_answer' END
    WHEN ${pr}.pending_operation IS NOT NULL THEN CASE
      WHEN ${pr}.pending_operation_at < now() - ${AFTER} THEN 'not_confirmed' END
    WHEN ${pr}.status = 'pre_authorized' THEN CASE
      WHEN ${cs}.status = 'active' OR ${cs}.ended_at IS NULL
        OR ${cs}.ended_at > now() - interval '10 minutes' THEN NULL
      WHEN ${cs}.invoice_id IS NOT NULL THEN 'hold_on_invoice'
      -- The reason that keepHoldForOperator stores.
      WHEN ${pr}.metadata -> 'leftToOperator' ->> 'reason' = 'on an invoice'
        THEN 'hold_off_invoice'
      WHEN ${pr}.metadata -> 'leftToOperator' ->> 'reason' = ${NOT_TAKEN} THEN 'hold_open'
      WHEN ${pr}.metadata -> 'leftToOperator' IS NOT NULL THEN 'hold_refused'
      WHEN ${pr}.metadata -> 'placedAfterEnd' IS NOT NULL THEN 'hold_after_session'
      WHEN ${cs}.ended_at < now() - ${AFTER} THEN 'hold_open' END
    WHEN ${pr}.provider_refunds <> '[]'::jsonb AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(${pr}.provider_refunds) back
      WHERE back ->> 'cameBack' IS NOT NULL AND NOT EXISTS (
        -- Refunded again since: a later refund that was made or is on its way.
        SELECT 1 FROM jsonb_array_elements(${pr}.provider_refunds) later
        WHERE later ->> 'state' IN ('pending', 'succeeded')
          AND (later ->> 'requestedAt')::timestamptz
            > coalesce(back ->> 'settledAt', back ->> 'requestedAt')::timestamptz))
      THEN 'refund_returned'
    WHEN ${pr}.provider_refunds <> '[]'::jsonb AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(${pr}.provider_refunds) waiting
      WHERE waiting ->> 'state' = 'pending'
        AND (waiting ->> 'requestedAt')::timestamptz < now() - ${AFTER})
      THEN 'not_confirmed'
    -- The settlement job told operators; a later refund ends it. The state ends with the time
    -- the refund was asked (callState).
    WHEN ${pr}.operator_told LIKE 'refused:%' AND ${pr}.status IN (${sql.raw(statusGroupSql(REFUNDABLE_PAYMENT_STATUSES))})
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(${pr}.provider_refunds) later
        WHERE later ->> 'state' IN ('pending', 'succeeded')
          AND (later ->> 'requestedAt')::timestamptz
            > substring(${pr}.operator_told from '[0-9-]{10}T[0-9:.]+Z$')::timestamptz)
      THEN 'refund_refused'
    WHEN ${pr}.status = 'captured' AND ${pr}.captured_amount_cents > 0
      AND ((${pr}.captured_amount_cents > ${cs}.final_cost_cents AND ${pr}.metadata ? 'notTaken')
        OR ${invoicePaidDirectlySql(cs)})
      THEN 'paid_twice'
    -- Corrected to "not taken" after an invoice was made that says "paid": no invoice asks for it.
    WHEN ${pr}.metadata -> 'taken' IS NOT NULL AND (${pr}.status = 'failed'
        OR (${pr}.status = 'captured' AND ${pr}.captured_amount_cents < ${cs}.final_cost_cents))
      AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = ${cs}.invoice_id AND i.status = 'paid')
      AND NOT ${invoicePaidDirectlySql(cs)}
      THEN CASE WHEN ${pr}.status = 'failed' THEN 'refused' ELSE 'rest_refused' END
    WHEN ${pr}.status = 'failed' AND ${owed} THEN 'refused'
    WHEN ${pr}.status = 'captured' AND ${pr}.captured_amount_cents < ${cs}.final_cost_cents
      AND ${owed} THEN 'rest_refused'
    WHEN ${pr}.status = 'captured' AND ${cs}.final_cost_cents > 0
      AND ${pr}.captured_amount_cents >= ${cs}.final_cost_cents
      AND EXISTS (SELECT 1 FROM invoices i WHERE i.id = ${cs}.invoice_id AND i.status = 'issued')
      THEN 'paid_and_invoiced'
    WHEN ${pr}.id IN ${DIFFERENCES} THEN 'differs'
  END)`;
}

/** A capture or release at a payment terminal that has no answer for a day. */
export interface TerminalAttention {
  /** `authorized`: the session ended, and the terminal could not be asked. */
  state: 'capture_requested' | 'void_requested' | 'authorized';
  amountCents: number;
  currency: string;
}

/**
 * Why the payment terminal transaction of a session needs an operator, or null: the rule the
 * notice tells by (`claimUnansweredTerminals`). Such a payment has no payment record yet, so
 * its session is the place that shows it.
 */
export async function terminalAttention(sessionId: string): Promise<TerminalAttention | null> {
  const rows = await db.execute<{
    state: TerminalAttention['state'];
    amount_cents: number;
    currency: string;
  }>(sql`
    SELECT t.state, coalesce(t.authorized_cents, 0) AS amount_cents, upper(t.currency) AS currency
    FROM payment_terminal_transactions t
    JOIN charging_sessions cs ON cs.id = t.session_id
    WHERE t.session_id = ${sessionId}
      AND ((t.state IN ('capture_requested', 'void_requested')
          AND t.pending_operation_at < now() - ${AFTER})
        OR (t.state = 'authorized' AND cs.status <> 'active' AND cs.ended_at < now() - ${AFTER}))
    LIMIT 1`);
  const [row] = rows;
  return row == null
    ? null
    : { state: row.state, amountCents: row.amount_cents, currency: row.currency };
}

/** What an operator can do with a payment now, each amount in cents, null when it is not possible. */
export interface PaymentActions {
  /** `POST /v1/sessions/{id}/capture` with this amount: the cost, at most the hold. */
  captureCents: number | null;
  /** `POST /v1/sessions/{id}/capture` with 0: the hold that ends. */
  releaseCents: number | null;
  /** `POST /v1/payments/{id}/retry-capture`: the rest of the cost it asks for. */
  topUpCents: number | null;
  /**
   * `POST /v1/payments/{id}/settle-request`: the amount of a request nobody can answer any more.
   * Nothing else is possible until an operator says whether it was taken.
   */
  settleCents: number | null;
  /** The request `settleCents` is about. */
  settleRequestedAt: string | null;
}

export interface PaymentActionFacts {
  reason: PaymentAttentionReason | null;
  status: string;
  chargeType: string;
  /** Null for a prepaid balance or a payment terminal: none of the routes reaches those. */
  provider: string | null;
  providerPaymentId: string | null;
  openCall: OpenPaymentCall | null;
  metadata: unknown;
  failureReason: string | null;
  preAuthAmountCents: number | null;
  capturedAmountCents: number | null;
  finalCostCents: number | null;
  onInvoice: boolean;
  /** The session completed; one given up on is never captured, only released. */
  completed: boolean;
}

export const NO_PAYMENT_ACTIONS: PaymentActions = {
  captureCents: null,
  releaseCents: null,
  topUpCents: null,
  settleCents: null,
  settleRequestedAt: null,
};

/** The routes that can act on a payment that needs an operator; the routes check again. */
export function paymentActions(facts: PaymentActionFacts): PaymentActions {
  const { reason, openCall } = facts;
  const question = reason == null ? null : operatorQuestion(facts);
  if (question != null) {
    const { amountCents: settleCents, requestedAt: settleRequestedAt } = question;
    return { ...NO_PAYMENT_ACTIONS, settleCents, settleRequestedAt };
  }
  if (reason == null || facts.provider == null || facts.providerPaymentId == null) {
    return NO_PAYMENT_ACTIONS;
  }
  // Another request than the open one is refused until nobody can answer that one any more.
  const open = openCall?.stoppedAt == null ? openCall : null;
  const cost = facts.finalCostCents ?? 0;
  const hold = facts.preAuthAmountCents ?? 0;
  if (facts.status === 'pre_authorized' && reason !== 'not_confirmed') {
    if (open?.operation === 'capture') {
      // The settlement job asks it again too; beside an invoice only the job does.
      const captureCents = facts.onInvoice ? null : open.request.amountCents;
      return { ...NO_PAYMENT_ACTIONS, captureCents };
    }
    if (open != null && open.operation !== 'cancel') return NO_PAYMENT_ACTIONS;
    // The invoice bills the whole session: a capture beside it takes the money twice.
    const capturable = open == null && facts.completed && !facts.onInvoice && cost > 0;
    return {
      ...NO_PAYMENT_ACTIONS,
      releaseCents: hold,
      captureCents: capturable ? Math.min(cost, hold > 0 ? hold : cost) : null,
    };
  }
  const rest = cost - (facts.capturedAmountCents ?? 0);
  const asksForRest =
    reason === 'rest_refused' || (reason === 'no_answer' && openCall?.operation === 'top_up');
  const tooSmall = facts.failureReason?.startsWith('Top-up below the provider minimum') === true;
  // The invoice collects the rest.
  const chargeable = facts.status === 'captured' && !facts.onInvoice;
  if (chargeable && asksForRest && rest > 0 && !tooSmall) {
    return { ...NO_PAYMENT_ACTIONS, topUpCents: rest };
  }
  return NO_PAYMENT_ACTIONS;
}
