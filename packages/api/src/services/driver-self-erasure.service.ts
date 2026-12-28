// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { COLLECTED_PAYMENT_STATUSES, statusGroupSql } from '@evtivity/lib/record-status';
import { and, eq, gt, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import {
  chargingSessions,
  db,
  driverTokens,
  getCompanyCurrency,
  invoices,
  paymentRecords,
  standingPaymentSql,
} from '@evtivity/database';
import { AppError } from '@evtivity/lib';

/** Reads the blockers on the shared pool or in the erasure's transaction. */
type BlockerReader = Pick<typeof db, 'select'>;

/**
 * Why a driver may not delete their own account yet, in the order the portal
 * lists them. Each is a 409 code of POST /v1/portal/driver/account/delete.
 */
export const SELF_ERASURE_BLOCKERS = [
  'DRIVER_HAS_ACTIVE_SESSION',
  'DRIVER_HAS_OPEN_PAYMENT_HOLD',
  'DRIVER_HAS_UNPAID_BALANCE',
  'DRIVER_HAS_UNSETTLED_CHARGES',
] as const;
export type SelfErasureBlocker = (typeof SELF_ERASURE_BLOCKERS)[number];

/** The 409 reply of each refusal. */
export const SELF_ERASURE_REFUSALS: Record<
  SelfErasureBlocker,
  { error: string; code: SelfErasureBlocker }
> = {
  DRIVER_HAS_ACTIVE_SESSION: {
    error: 'The driver has an active charging session',
    code: 'DRIVER_HAS_ACTIVE_SESSION',
  },
  DRIVER_HAS_OPEN_PAYMENT_HOLD: {
    error: 'A payment of the driver is still open. Try again once it is settled.',
    code: 'DRIVER_HAS_OPEN_PAYMENT_HOLD',
  },
  DRIVER_HAS_UNPAID_BALANCE: {
    error: 'The driver has an unpaid invoice',
    code: 'DRIVER_HAS_UNPAID_BALANCE',
  },
  DRIVER_HAS_UNSETTLED_CHARGES: {
    error: 'The driver has charges that are not settled yet',
    code: 'DRIVER_HAS_UNSETTLED_CHARGES',
  },
};

// Captured money settles a record; anything else of a session or a reservation fee is still owed.
const SETTLED_PAYMENT = sql.raw(`(${statusGroupSql(COLLECTED_PAYMENT_STATUSES)})`);

/**
 * Money the driver owes that no issued invoice or open hold covers yet:
 * - a completed member-billed session with a cost, paid by no card and on no
 *   invoice but a draft (the monthly member invoice bills it later);
 * - a payment record whose capture or fee charge failed, for a session with a
 *   cost or a reservation fee (one record per session and per fee: a retry or
 *   re-bill moves that record on, so a failed one is still owed);
 * - a payment captured below the cost whose rest was refused or is not known
 *   yet (a rest too small to charge is never owed);
 * - a session the CSMS gave up ending (faulted, EndRequestFailed) that no
 *   settled record re-billed yet.
 */
export function unsettledChargesCondition(driverId: string): SQL {
  return sql`(
    EXISTS (
      SELECT 1 FROM charging_sessions cs
      LEFT JOIN invoices i ON i.id = cs.invoice_id
      WHERE cs.driver_id = ${driverId}
        AND cs.billing_mode = 'account'
        AND cs.member_billed
        AND cs.status = 'completed'
        AND coalesce(cs.final_cost_cents, 0) > 0
        AND (cs.invoice_id IS NULL OR i.status = 'draft')
        AND NOT EXISTS (SELECT 1 FROM payment_records pr WHERE pr.session_id = cs.id AND ${sql.raw(standingPaymentSql('pr'))})
    )
    OR EXISTS (
      SELECT 1 FROM payment_records pr
      LEFT JOIN charging_sessions cs ON cs.id = pr.session_id
      WHERE pr.driver_id = ${driverId}
        AND pr.status = 'failed'
        AND (
          -- The fleet or its invoice collects an account session whose own payment was refused.
          (pr.session_id IS NOT NULL AND coalesce(cs.final_cost_cents, 0) > 0
            AND cs.billing_mode IS DISTINCT FROM 'account')
          OR (pr.session_id IS NULL AND pr.reservation_id IS NOT NULL)
        )
    )
    OR EXISTS (
      SELECT 1 FROM payment_records pr
      JOIN charging_sessions cs ON cs.id = pr.session_id
      LEFT JOIN invoices i ON i.id = cs.invoice_id
      WHERE pr.driver_id = ${driverId}
        AND pr.status = 'captured'
        AND (pr.open_call IS NOT NULL OR pr.failure_reason LIKE 'Top-up declined:%')
        AND cs.final_cost_cents > coalesce(pr.captured_amount_cents, 0)
        AND i.status IS DISTINCT FROM 'paid'
    )
    OR EXISTS (
      SELECT 1 FROM charging_sessions cs
      WHERE cs.driver_id = ${driverId}
        AND cs.status = 'faulted'
        AND cs.stopped_reason = 'EndRequestFailed'
        AND NOT EXISTS (
          SELECT 1 FROM payment_records settled
          WHERE settled.session_id = cs.id AND settled.status IN ${SETTLED_PAYMENT})
    )
  )`;
}

/**
 * What stops a driver from erasing their own account: a charging session in
 * progress (its hold needs the saved payment method), a payment hold or a
 * provider operation still open (the erasure detaches the methods it settles
 * with), an issued invoice not yet paid (the money owed stays with the
 * operator to collect), or charges not settled yet (`unsettledChargesCondition`:
 * blocked until settled). An operator can still erase the driver
 * (POST /v1/drivers/:id/erase). A read error is thrown: the route fails closed.
 */
export async function selfErasureBlockers(
  driverId: string,
  reader: BlockerReader = db,
): Promise<SelfErasureBlocker[]> {
  // One after the other: a transaction runs its queries on one connection.
  const active = await reader
    .select({ id: chargingSessions.id })
    .from(chargingSessions)
    .where(and(eq(chargingSessions.driverId, driverId), eq(chargingSessions.status, 'active')))
    .limit(1);
  const hold = await reader
    .select({ id: paymentRecords.id })
    .from(paymentRecords)
    .where(
      and(
        eq(paymentRecords.driverId, driverId),
        or(
          inArray(paymentRecords.status, ['pending', 'pre_authorized']),
          isNotNull(paymentRecords.pendingOperation),
        ),
      ),
    )
    .limit(1);
  const unpaid = await reader
    .select({ id: invoices.id })
    .from(invoices)
    .where(
      and(
        eq(invoices.driverId, driverId),
        eq(invoices.kind, 'invoice'),
        eq(invoices.status, 'issued'),
      ),
    )
    .limit(1);
  const unsettled = await reader
    .select({ one: sql<number>`1` })
    .from(sql`(SELECT 1) AS probe`)
    .where(unsettledChargesCondition(driverId))
    .limit(1);
  const blockers: SelfErasureBlocker[] = [];
  if (active.length > 0) blockers.push('DRIVER_HAS_ACTIVE_SESSION');
  if (hold.length > 0) blockers.push('DRIVER_HAS_OPEN_PAYMENT_HOLD');
  if (unpaid.length > 0) blockers.push('DRIVER_HAS_UNPAID_BALANCE');
  if (unsettled.length > 0) blockers.push('DRIVER_HAS_UNSETTLED_CHARGES');
  return blockers;
}

/**
 * The erasure's own check of the blockers, run in its transaction under the
 * driver row lock (review LA-L5): a hold or an invoice created after the
 * route's early check still refuses the deletion with its 409.
 */
export async function selfErasureRefusal(
  driverId: string,
  reader: BlockerReader,
): Promise<AppError | null> {
  const [blocker] = await selfErasureBlockers(driverId, reader);
  if (blocker == null) return null;
  return new AppError(SELF_ERASURE_REFUSALS[blocker].error, 409, blocker);
}

/**
 * The prepaid credit left on the driver's own RFID cards (fleet cards excluded:
 * their credit stays with the fleet), in the company currency; null when none.
 * It does not block a self-service deletion, the
 * portal and the app warn that it is lost.
 */
export async function driverPrepaidCredit(
  driverId: string,
): Promise<{ cents: number; currency: string } | null> {
  const [row] = await db
    .select({ cents: sql<number>`coalesce(sum(${driverTokens.prepaidBalanceCents}), 0)::int` })
    .from(driverTokens)
    .where(
      and(
        eq(driverTokens.driverId, driverId),
        isNull(driverTokens.fleetId),
        gt(driverTokens.prepaidBalanceCents, 0),
      ),
    );
  const cents = row?.cents ?? 0;
  if (cents <= 0) return null;
  return { cents, currency: await getCompanyCurrency() };
}
