// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { COLLECTED_PAYMENT_STATUSES, statusGroupSql } from '@evtivity/lib/record-status';
import { sql, type SQL } from 'drizzle-orm';
import { BELOW_MINIMUM_CAPTURE_PREFIX, NOT_TAKEN } from '@evtivity/payments';

/**
 * What the invoice of a session leaves open of the session's cost, in cents: its outstanding
 * amount, on an invoice over several sessions the part of this one. The whole cost while no
 * issued or paid invoice holds the session.
 */
export function invoiceLeavesOpenSql(session: string): SQL<number> {
  const cs = sql.raw(session);
  return sql<number>`coalesce((
    SELECT CASE WHEN owi.status = 'paid' THEN 0
      ELSE round(greatest(owi.total_cents - owi.amount_paid_cents, 0)
        * least(1, ${cs}.final_cost_cents::numeric / nullif(owi.total_cents, 0))) END
    FROM invoices owi WHERE owi.id = ${cs}.invoice_id AND owi.status IN ('issued', 'paid')
  ), ${cs}.final_cost_cents)::int`;
}

/**
 * The provider was asked to take money and has not said whether it did (a capture or a
 * top-up, `payment_records.open_call`), or a payment of an earlier release was looked up and
 * nobody could say (a stopped `check`): that part is neither paid nor owed.
 */
export function paymentUnansweredSql(payment: string): string {
  return `coalesce(${payment}.open_call ->> 'operation' IN ('capture', 'top_up')
    OR (${payment}.open_call ->> 'operation' = 'check' AND ${payment}.open_call ? 'stoppedAt'), false)`;
}

/** The part of the final cost the payment did not collect, whether or not it is known yet. */
function uncollectedSql(session: string, payment: string): SQL<number> {
  const cs = sql.raw(session);
  const pr = sql.raw(payment);
  return sql<number>`(CASE
    WHEN ${cs}.driver_id IS NULL OR ${cs}.final_cost_cents IS NULL THEN 0
    -- The fleet's invoice collects a session billed on account.
    WHEN ${pr}.status IN ('failed', 'cancelled') AND ${cs}.billing_mode = 'account' THEN 0
    -- Released, not taken: a cost too small to charge is not collected at all.
    WHEN ${pr}.status = 'cancelled' AND (${cs}.status <> 'completed'
      OR ${pr}.failure_reason LIKE ${`${BELOW_MINIMUM_CAPTURE_PREFIX}%`}) THEN 0
    WHEN ${pr}.status IN ('failed', 'cancelled', 'pre_authorized')
      THEN least(${cs}.final_cost_cents, ${invoiceLeavesOpenSql(session)})
    WHEN ${pr}.status IN (${sql.raw(statusGroupSql(COLLECTED_PAYMENT_STATUSES))})
      THEN greatest(least(${cs}.final_cost_cents - coalesce(${pr}.captured_amount_cents, 0),
                          ${invoiceLeavesOpenSql(session)}), 0)
    ELSE 0 END)::int`;
}

/**
 * What the driver of a session still owes after its payment, in cents: the
 * whole final cost of a failed payment or of a hold an operator released, and the rest of a
 * payment captured below the cost (the hold was captured, the remainder declined). At most what
 * the session's invoice leaves open (`invoiceLeavesOpenSql`), so 0 once it is
 * paid, and 0 without a driver to bill. A refund gives
 * money back and leaves nothing owed. A part the payment provider has not
 * answered for is not owed: `paymentWaitingSql`. The aliases name
 * `charging_sessions` and its `payment_records` row.
 */
export function paymentOwedSql(session: string, payment: string): SQL<number> {
  const pr = sql.raw(payment);
  return sql<number>`(CASE
    WHEN ${sql.raw(paymentUnansweredSql(payment))} THEN 0
    -- An open hold can still pay it, unless an operator found that it was not taken.
    WHEN ${pr}.status = 'pre_authorized'
      AND ${pr}.metadata -> 'leftToOperator' ->> 'reason' IS DISTINCT FROM ${NOT_TAKEN} THEN 0
    ELSE ${uncollectedSql(session, payment)} END)::int`;
}

/**
 * The part of the session's cost that waits for the payment provider, in cents: it may be
 * paid already, so nobody bills it until the answer is known. The same limits as
 * `paymentOwedSql`; a session has one or the other, never both.
 */
export function paymentWaitingSql(session: string, payment: string): SQL<number> {
  return sql<number>`(CASE
    WHEN ${sql.raw(paymentUnansweredSql(payment))} THEN ${uncollectedSql(session, payment)}
    ELSE 0 END)::int`;
}
