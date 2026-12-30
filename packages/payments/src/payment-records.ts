// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { COLLECTED_PAYMENT_STATUSES, isRefundablePayment } from '@evtivity/lib/record-status';
import { driverTokenStatus, type DriverTokenStatus } from '@evtivity/lib/id-token-types';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import {
  chargingSessions,
  db,
  drivers,
  driverTokens,
  getCompanyCurrency,
  paymentAuditLog,
  paymentRecords,
  SESSION_END_FAILED_REASON,
  tokenAuditLog,
  insertAudits,
  writeAudit,
} from '@evtivity/database';
import type {
  OpenPaymentCall,
  paymentAuditActionEnum,
  PaymentChargeType,
  PendingPaymentOperation,
} from '@evtivity/database';
import { centsToMajorInput } from '@evtivity/lib/currency';
import { auditActorOf } from './context.js';
import type { PaymentAuditContext } from './context.js';
import {
  mergeRefunds,
  openAfterRefunds,
  refundMetadata,
  refundTotals,
  toldRefunds,
} from './refund-list.js';
import type { RefundChange, RefundReport } from './refund-list.js';
import { chargesWithout } from './top-ups.js';
import type { PaymentProviderId, PaymentStatus, ProviderState } from './types.js';

/**
 * The only writer of `payment_records` (design principle P3). Every status
 * change names the statuses it may leave (P5), so a later, weaker event never
 * overwrites a stronger one:
 *
 * - `pending` -> `pre_authorized` | `captured` | `failed`
 * - `pre_authorized` -> `captured` | `cancelled` | `failed`
 * - `captured`, `partially_refunded` and `refunded` follow from the refunds, in
 *   both directions (`recordRefunds`)
 * - `captured` -> `failed` only by a capture failure webhook of the pending
 *   (or last confirmed) capture, before anything was refunded
 * - `failed` -> `captured` | `pre_authorized` only when the provider says that
 *   the payment recorded as failed was captured, or is still held
 *   (`correctFailedPayment`, `reopenFailedHold`)
 * - `cancelled` | `failed` -> `pending` only by the operator re-bill of a
 *   session the CSMS gave up ending (`claimRebillRecord`), for a hold that
 *   took no money, marked `metadata.rebill`
 *
 * Async providers (Adyen, the simulated provider in async mode) confirm
 * captures, cancels and refunds by webhook. A capture or cancel is written
 * optimistically (`captured`/`cancelled`) with `pending_operation` and the
 * provider's reference of the operation; the webhook clears it. Refunds go
 * into the `provider_refunds` list, from which the refunded amounts and the
 * status follow (`recordRefunds`). An authorisation adjustment
 * (P10 Part D) keeps the record `pre_authorized` with `pending_operation =
 * 'adjust'` until its webhook settles the session; every move out of the
 * hold clears it.
 *
 * `open_call` holds the money call whose outcome is not known yet
 * (`open-calls.ts`). The write of an outcome clears it in the same statement;
 * a recorded capture leaves its top-up (`next`) as the open call.
 *
 * Each update returns whether it applied; a false means the record had
 * already moved on (or does not exist), and the caller logs it.
 *
 * Every status change (and every insert) writes one `payment_audit_log` row
 * with the caller's actor (`auditPayment`), only when the write changed a row.
 */

export type PaymentRecord = typeof paymentRecords.$inferSelect;
type PaymentAuditAction = (typeof paymentAuditActionEnum.enumValues)[number];
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Executor = typeof db | Tx;

const FROM_PENDING: PaymentStatus[] = ['pending'];
const FROM_HOLD: PaymentStatus[] = ['pre_authorized'];
/** A webhook failure moves only an open payment (F8). */
const FAILABLE: PaymentStatus[] = ['pending', 'pre_authorized'];
/** A hold given up on that the session re-bill may take over (`claimRebillRecord`). */
const FROM_GIVEN_UP: PaymentStatus[] = ['cancelled', 'failed'];

/**
 * Who started the payment. `operator`: an off-session charge the CSMS starts
 * for an operator, not the driver (the session re-bill and the reservation
 * cancellation and no-show fees).
 */
export type PaymentSource = 'web_portal' | 'guest' | 'prepaid' | 'ocpp_terminal' | 'operator';

/** The provider columns of a record. */
function providerIds(
  provider: PaymentProviderId,
  ids: { paymentId?: string | null; customerId?: string | null; methodId?: string | null },
): Partial<typeof paymentRecords.$inferInsert> {
  return {
    provider,
    ...(ids.paymentId !== undefined ? { providerPaymentId: ids.paymentId } : {}),
    ...(ids.customerId !== undefined ? { providerCustomerId: ids.customerId } : {}),
    ...(ids.methodId !== undefined ? { providerPaymentMethodId: ids.methodId } : {}),
  };
}

export interface HoldRecordInput {
  sessionId: string;
  driverId: string | null;
  sitePaymentConfigId: number | null;
  provider: PaymentProviderId;
  paymentId: string;
  customerId: string | null;
  methodId: string | null;
  source: PaymentSource;
  currency: string;
  preAuthAmountCents: number;
  /** Opaque provider state of the hold (Adyen `adjustAuthorisationData`). */
  providerState?: ProviderState | null;
}

/** A driver hold refused because the driver was deactivated or erased meanwhile. */
export class HoldDriverInactiveError extends Error {
  constructor(driverId: string) {
    super(`Driver ${driverId} is no longer active; the hold is not recorded`);
    this.name = 'HoldDriverInactiveError';
  }
}

/**
 * A placed hold. Null when the session already has a record (unique per
 * session). A driver hold takes the driver row FOR KEY SHARE and is refused
 * for a driver no longer active or erased: the erasure locks the row FOR
 * UPDATE first, so either the erasure waits and then sees this hold as a
 * blocker, or this insert waits and then finds the erased stub (the caller
 * cancels the hold at the provider). KEY SHARE does not wait for other
 * driver updates.
 */
export async function recordHold(
  input: HoldRecordInput,
  audit: PaymentAuditContext,
): Promise<number | null> {
  const row = await db.transaction(async (tx) => {
    if (input.driverId != null) {
      const [driver] = await tx
        .select({ id: drivers.id })
        .from(drivers)
        .where(
          and(eq(drivers.id, input.driverId), eq(drivers.isActive, true), isNull(drivers.erasedAt)),
        )
        .for('key share');
      if (driver == null) throw new HoldDriverInactiveError(input.driverId);
    }
    const [inserted] = await tx
      .insert(paymentRecords)
      .values({
        sessionId: input.sessionId,
        driverId: input.driverId,
        sitePaymentConfigId: input.sitePaymentConfigId,
        ...providerIds(input.provider, {
          paymentId: input.paymentId,
          customerId: input.customerId,
          methodId: input.methodId,
        }),
        paymentSource: input.source,
        currency: input.currency,
        preAuthAmountCents: input.preAuthAmountCents,
        ...(input.providerState != null ? { providerState: input.providerState } : {}),
        status: 'pre_authorized',
        // Known here and nowhere later: the CSMS had the end of the session already. The
        // times do not tell it, because a station's clock may be minutes behind.
        metadata: sql`CASE WHEN EXISTS (
          SELECT 1 FROM charging_sessions cs WHERE cs.id = ${input.sessionId} AND cs.status <> 'active')
          THEN '{"placedAfterEnd": true}'::jsonb END`,
      })
      .onConflictDoNothing({ target: paymentRecords.sessionId })
      .returning({ id: paymentRecords.id });
    return inserted;
  });
  if (row == null) return null;
  await auditPayment(audit, row.id, 'pre_authorized', {
    before: null,
    after: {
      status: 'pre_authorized',
      sessionId: input.sessionId,
      provider: input.provider,
      paymentSource: input.source,
      preAuthAmountCents: input.preAuthAmountCents,
      currency: input.currency,
    },
  });
  return row.id;
}

export interface FailedHoldInput {
  sessionId: string;
  driverId: string | null;
  sitePaymentConfigId: number | null;
  provider: PaymentProviderId;
  customerId: string | null;
  methodId: string | null;
  source: PaymentSource;
  currency: string;
  preAuthAmountCents: number | null;
  reason: string;
}

/** A declined hold. Null when the session already has a record. */
export async function recordFailedHold(
  input: FailedHoldInput,
  audit: PaymentAuditContext,
): Promise<number | null> {
  const [row] = await db
    .insert(paymentRecords)
    .values({
      sessionId: input.sessionId,
      driverId: input.driverId,
      sitePaymentConfigId: input.sitePaymentConfigId,
      ...providerIds(input.provider, { customerId: input.customerId, methodId: input.methodId }),
      paymentSource: input.source,
      currency: input.currency,
      preAuthAmountCents: input.preAuthAmountCents,
      status: 'failed',
      failureReason: input.reason.slice(0, 500),
    })
    .onConflictDoNothing({ target: paymentRecords.sessionId })
    .returning({ id: paymentRecords.id });
  if (row == null) return null;
  await auditPayment(audit, row.id, 'failed', {
    before: null,
    after: {
      status: 'failed',
      sessionId: input.sessionId,
      provider: input.provider,
      paymentSource: input.source,
      preAuthAmountCents: input.preAuthAmountCents,
      currency: input.currency,
      failureReason: input.reason.slice(0, 500),
    },
  });
  return row.id;
}

export async function findSessionRecord(sessionId: string): Promise<PaymentRecord | null> {
  const [row] = await db
    .select()
    .from(paymentRecords)
    .where(eq(paymentRecords.sessionId, sessionId))
    .limit(1);
  return row ?? null;
}

export async function findRecord(id: number): Promise<PaymentRecord | null> {
  const [row] = await db.select().from(paymentRecords).where(eq(paymentRecords.id, id));
  return row ?? null;
}

/** The session's open hold, if any. */
export async function findSessionHold(sessionId: string): Promise<PaymentRecord | null> {
  const [row] = await db
    .select()
    .from(paymentRecords)
    .where(
      and(eq(paymentRecords.sessionId, sessionId), eq(paymentRecords.status, 'pre_authorized')),
    )
    .limit(1);
  return row ?? null;
}

function updated(rows: Array<{ id: number }>): boolean {
  return rows.length > 0;
}

interface PaymentChange {
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  notes?: string | null;
}

/** One audit row of a payment that waits for the commit of its change. */
interface PaymentNote {
  recordId: number;
  action: PaymentAuditAction;
  change: PaymentChange;
  /** When the change was made: the lock is free before the note is stored. */
  at: Date;
}

/**
 * What a payment write inside an open transaction needs from its caller. Only
 * `inPaymentTransaction` makes one, so no such write is audited before its commit.
 */
export type PaymentTxAudit<C extends PaymentAuditContext = PaymentAuditContext> = C & {
  readonly notes: PaymentNote[];
};

/** Where a payment write runs: on its own, or in a transaction of `inPaymentTransaction`. */
type PaymentWriteScope = [audit: PaymentAuditContext] | [audit: PaymentTxAudit, tx: Tx];

/**
 * Runs payment writes in one transaction and writes their audit rows after the
 * commit, in the order of the changes. A rollback drops them, so the history
 * never names a capture or refund that did not happen; an audit row that
 * cannot be stored never undoes a payment. An error is logged with the dropped
 * rows: when the connection is lost while the commit is answered, the changes
 * may be stored all the same. A process that stops between the commit and the
 * rows leaves no trace of them.
 */
export async function inPaymentTransaction<T, C extends PaymentAuditContext>(
  ctx: C,
  run: (tx: Tx, ctx: PaymentTxAudit<C>) => Promise<T>,
): Promise<T> {
  const notes: PaymentNote[] = [];
  let result: T;
  try {
    result = await db.transaction((tx) => run(tx, { ...ctx, notes }));
  } catch (err) {
    if (notes.length > 0) {
      ctx.logger.warn(
        { err, notes: notes.map(({ recordId, action, at }) => ({ recordId, action, at })) },
        'Payment transaction failed, its audit notes are dropped',
      );
    }
    throw err;
  }
  for (const { recordId, action, change, at } of notes) {
    await storePaymentAudit(ctx, recordId, action, change, at);
  }
  return result;
}

/**
 * The audit row of one record transition (`payment_audit_log`, entity id the
 * record id), with the actor of the calling context (`system` `payments`
 * without one). Inside `inPaymentTransaction` it waits for the commit. Written
 * on its own connection, never a caller's transaction, so a failed audit
 * insert cannot abort the payment write; writeAudit is fail-open (P9) and logs
 * the failure.
 */
async function auditPayment(
  audit: PaymentAuditContext | PaymentTxAudit,
  recordId: number,
  action: PaymentAuditAction,
  change: PaymentChange,
): Promise<void> {
  if ('notes' in audit) audit.notes.push({ recordId, action, change, at: new Date() });
  else await storePaymentAudit(audit, recordId, action, change);
}

async function storePaymentAudit(
  audit: PaymentAuditContext,
  recordId: number,
  action: PaymentAuditAction,
  change: PaymentChange,
  at?: Date,
): Promise<void> {
  const { actor, logger } = auditActorOf(audit);
  await writeAudit(
    { table: paymentAuditLog, idColumn: 'payment_id' },
    {
      entityId: String(recordId),
      entityIdSnapshot: String(recordId),
      action,
      ...actor,
      before: change.before,
      after: change.after,
      notes: change.notes ?? null,
      ...(at != null && { at }),
    },
    db,
    logger,
  );
}

/** The audit action of a refunded record's status. */
function refundAction(status: PaymentStatus): PaymentAuditAction {
  return status === 'refunded' || status === 'captured' ? status : 'partially_refunded';
}

/**
 * Appends a top-up payment to `metadata.topUps` (see `top-ups.ts`), unless
 * the record already lists it (a replayed or concurrent retry charged the
 * same top-up under the same idempotency key).
 */
function appendTopUp(topUp: { paymentId: string; amountCents: number }): SQL {
  const list = sql`COALESCE(${paymentRecords.metadata} -> 'topUps', '[]'::jsonb)`;
  const entry = JSON.stringify({
    paymentId: topUp.paymentId,
    amountCents: topUp.amountCents,
    refundedCents: 0,
  });
  return sql`CASE WHEN ${list} @> jsonb_build_array(jsonb_build_object('paymentId', ${topUp.paymentId}::text)) THEN ${paymentRecords.metadata} ELSE jsonb_set(COALESCE(${paymentRecords.metadata}, '{}'::jsonb), '{topUps}', ${list} || jsonb_build_array(${entry}::jsonb)) END`;
}

/**
 * What a recorded capture leaves of the open call: its top-up, when the
 * provider captured the amount that was asked, else nothing. The top-up is
 * first asked from now on, so its key counts from now.
 */
function openCallAfterCapture(capturedCents: number): SQL {
  const now = new Date().toISOString();
  return sql`CASE WHEN ${paymentRecords.openCall} -> 'next' <> 'null'::jsonb
      AND (${paymentRecords.openCall} -> 'request' ->> 'amountCents')::int = ${capturedCents}
    THEN (${paymentRecords.openCall} -> 'next') || ${JSON.stringify({ requestedAt: now, triedAt: now })}::jsonb END`;
}

/**
 * The reason of a recorded capture: the caller's, else the one the open
 * capture was asked with. A capture of another amount than asked (made in the
 * provider's dashboard) leaves the rest to the daily retry.
 */
function reasonAfterCapture(capturedCents: number, reason: string | null): SQL | string {
  if (reason != null) return reason;
  const other = `Top-up declined: the provider captured ${String(capturedCents)}c, not the amount asked`;
  return sql`CASE WHEN ${paymentRecords.openCall} ->> 'operation' = 'capture' THEN
      CASE WHEN ${paymentRecords.openCall} -> 'next' <> 'null'::jsonb
        AND (${paymentRecords.openCall} -> 'request' ->> 'amountCents')::int <> ${capturedCents}
      THEN ${other} ELSE ${paymentRecords.openCall} ->> 'failureReason' END
    END`;
}

/**
 * pre_authorized -> captured, whoever learns it first: the call that asked,
 * the settlement job or the provider's webhook. The open capture decides what
 * follows: its `failureReason` (a cost no top-up can collect), its
 * `authorizedCents` (the hold an authorisation adjustment raised: it becomes
 * `pre_auth_amount_cents`, so the capture above the original hold is not
 * taken for an unlisted top-up, `unlistedTopUpCents`) and its top-up, which
 * becomes the open call in this statement. So a capture is always recorded
 * before its top-up is asked.
 */
export async function markCaptured(
  id: number,
  input: {
    capturedCents: number;
    failureReason: string | null;
    /** The provider's reference of a capture it confirms later by webhook. */
    pendingRef?: string | null;
    /** The reference of a capture the webhook already confirmed. */
    confirmedRef?: string | null;
    /** What the history says about it (an operator's answer). */
    notes?: string;
    actorUserId?: string | null;
  },
  /** The transaction that holds the record lock; it counts earlier refunds after its commit (`countRefunds`). */
  ...[audit, tx]: PaymentWriteScope
): Promise<boolean> {
  const executor: Executor = tx ?? db;
  const { capturedCents } = input;
  const confirmedRef = input.confirmedRef ?? null;
  const [row] = await executor
    .update(paymentRecords)
    .set({
      status: 'captured',
      capturedAmountCents: capturedCents,
      failureReason: reasonAfterCapture(capturedCents, input.failureReason),
      preAuthAmountCents: sql`COALESCE((${paymentRecords.openCall} ->> 'authorizedCents')::int, ${paymentRecords.preAuthAmountCents})`,
      ...pendingFields('capture', input.pendingRef ?? null),
      // Kept, so a capture failure reported after this success still matches.
      ...(confirmedRef != null ? { pendingOperationRef: confirmedRef } : {}),
      openCall: openCallAfterCapture(capturedCents),
      ...actionOf(input),
      updatedAt: new Date(),
    })
    .where(and(eq(paymentRecords.id, id), inArray(paymentRecords.status, FROM_HOLD)))
    .returning({
      failureReason: paymentRecords.failureReason,
      openCall: paymentRecords.openCall,
      refunds: paymentRecords.providerRefunds,
    });
  if (row == null) return false;
  await auditPayment(audit, id, 'captured', {
    before: { status: 'pre_authorized' },
    after: {
      status: 'captured',
      capturedAmountCents: capturedCents,
      ...(row.failureReason != null ? { failureReason: row.failureReason } : {}),
      ...(input.pendingRef != null ? { pendingOperation: 'capture' } : {}),
    },
    notes: input.notes ?? null,
  });
  if (row.refunds.length > 0 && tx == null) await countRefunds(id, audit);
  return true;
}

/** The last action of an operator's answer. */
function actionOf(input: {
  notes?: string;
  actorUserId?: string | null;
}): Partial<typeof paymentRecords.$inferInsert> {
  return {
    ...(input.actorUserId != null ? { lastActorUserId: input.actorUserId } : {}),
    ...(input.notes != null ? { lastActionReason: input.notes.slice(0, 500) } : {}),
  };
}

/** No pending operation and no open call: a record leaving the hold ends both. */
const NO_PENDING_OPERATION = {
  pendingOperation: null,
  pendingOperationRef: null,
  pendingOperationAt: null,
  openCall: null,
} as const;

/**
 * The pending operation columns of an async result. A confirmed (synchronous)
 * result clears them: the only operation a hold can wait for is an
 * adjustment, which the capture or cancel ends.
 */
function pendingFields(
  operation: PendingPaymentOperation,
  ref: string | null,
): Partial<typeof paymentRecords.$inferInsert> {
  if (ref == null) return NO_PENDING_OPERATION;
  return {
    pendingOperation: operation,
    pendingOperationRef: ref,
    pendingOperationAt: new Date(),
    openCall: null,
  };
}

/**
 * pre_authorized -> cancelled (nothing captured). `pendingRef` is the
 * provider's reference of a cancel it confirms later by webhook.
 */
export async function markCancelled(
  id: number,
  input: { pendingRef?: string | null; failureReason?: string | null },
  audit: PaymentAuditContext,
): Promise<boolean> {
  const pendingRef = input.pendingRef ?? null;
  const failureReason = input.failureReason ?? null;
  const moved = updated(
    await db
      .update(paymentRecords)
      .set({
        status: 'cancelled',
        capturedAmountCents: 0,
        ...(failureReason != null ? { failureReason: failureReason.slice(0, 500) } : {}),
        ...pendingFields('cancel', pendingRef),
        updatedAt: new Date(),
      })
      .where(and(eq(paymentRecords.id, id), inArray(paymentRecords.status, FROM_HOLD)))
      .returning({ id: paymentRecords.id }),
  );
  if (moved) {
    await auditPayment(audit, id, 'cancelled', {
      before: { status: 'pre_authorized' },
      after: {
        status: 'cancelled',
        capturedAmountCents: 0,
        ...(failureReason != null ? { failureReason: failureReason.slice(0, 500) } : {}),
        ...(pendingRef != null ? { pendingOperation: 'cancel' } : {}),
      },
    });
  }
  return moved;
}

/** pre_authorized -> failed (a capture that failed, or a hold given up on). */
export async function markHoldFailed(
  id: number,
  reason: string,
  audit: PaymentAuditContext,
  /** The reference of a capture the provider reported failed, so its late success is not taken for another capture. */
  failedRef: string | null = null,
): Promise<boolean> {
  const moved = updated(
    await db
      .update(paymentRecords)
      .set({
        status: 'failed',
        failureReason: reason.slice(0, 500),
        ...NO_PENDING_OPERATION,
        ...(failedRef != null ? { pendingOperationRef: failedRef } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(paymentRecords.id, id), inArray(paymentRecords.status, FROM_HOLD)))
      .returning({ id: paymentRecords.id }),
  );
  if (moved) {
    await auditPayment(audit, id, 'failed', {
      before: { status: 'pre_authorized' },
      after: { status: 'failed', failureReason: reason.slice(0, 500) },
    });
  }
  return moved;
}

/**
 * Claims an open hold for an authorisation adjustment before the provider is
 * asked (P4): `pending_operation = 'adjust'` with no reference yet, so an
 * adjustment webhook that arrives before `setAdjustmentRef` still matches.
 * False when the hold is gone or another settlement already claimed it.
 */
export async function markAdjustmentPending(id: number): Promise<boolean> {
  return updated(
    await db
      .update(paymentRecords)
      .set({
        pendingOperation: 'adjust',
        pendingOperationRef: null,
        pendingOperationAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(paymentRecords.id, id),
          inArray(paymentRecords.status, FROM_HOLD),
          sql`${paymentRecords.pendingOperation} IS NULL`,
        ),
      )
      .returning({ id: paymentRecords.id }),
  );
}

/** Stores the provider's reference of the pending adjustment (async answer). */
export async function setAdjustmentRef(id: number, ref: string): Promise<boolean> {
  return updated(
    await db
      .update(paymentRecords)
      .set({ pendingOperationRef: ref, updatedAt: new Date() })
      .where(
        and(
          eq(paymentRecords.id, id),
          inArray(paymentRecords.status, FROM_HOLD),
          eq(paymentRecords.pendingOperation, 'adjust'),
          sql`${paymentRecords.pendingOperationRef} IS NULL`,
        ),
      )
      .returning({ id: paymentRecords.id }),
  );
}

/**
 * The adjustment webhook of an open hold: matches the pending adjustment with
 * this reference (or one whose reference is not stored yet) and stores the
 * reference. Null when no adjustment of this hold is pending (a foreign,
 * late or replayed event).
 */
export async function matchPendingAdjustment(
  id: number,
  ref: string,
): Promise<PaymentRecord | null> {
  const [row] = await db
    .update(paymentRecords)
    .set({ pendingOperationRef: ref, updatedAt: new Date() })
    .where(
      and(
        eq(paymentRecords.id, id),
        inArray(paymentRecords.status, FROM_HOLD),
        eq(paymentRecords.pendingOperation, 'adjust'),
        sql`(${paymentRecords.pendingOperationRef} IS NULL OR ${paymentRecords.pendingOperationRef} = ${ref})`,
      ),
    )
    .returning();
  return row ?? null;
}

/** Ends the pending adjustment of an open hold (the request failed; the caller settles without it). */
export async function clearPendingAdjustment(id: number): Promise<boolean> {
  return updated(
    await db
      .update(paymentRecords)
      .set({ ...NO_PENDING_OPERATION, updatedAt: new Date() })
      .where(
        and(
          eq(paymentRecords.id, id),
          inArray(paymentRecords.status, FROM_HOLD),
          eq(paymentRecords.pendingOperation, 'adjust'),
        ),
      )
      .returning({ id: paymentRecords.id }),
  );
}

/** Locks a record by id for a refund webhook (inside the caller's transaction). */
export async function lockRecord(tx: Tx, id: number): Promise<PaymentRecord | null> {
  const [row] = await tx
    .select()
    .from(paymentRecords)
    .where(eq(paymentRecords.id, id))
    .for('update');
  return row ?? null;
}

/** Locks the session's record for a refund (inside the caller's transaction). */
export async function lockSessionRecord(tx: Tx, sessionId: string): Promise<PaymentRecord | null> {
  const [row] = await tx
    .select()
    .from(paymentRecords)
    .where(eq(paymentRecords.sessionId, sessionId))
    .for('update');
  return row ?? null;
}

/** What a report about a payment's refunds changed. */
export interface RecordedRefunds {
  record: PaymentRecord;
  changes: RefundChange[];
}

/**
 * The only writer of a payment's refunds: merges a report of the provider into
 * the list and writes, in one statement, the list and everything that follows
 * from it (`refund-list.ts`): the refunded amount of the record and of each
 * top-up, the status, and what stays of an open refund. The caller holds the
 * record lock. `openCall` is the refund that was just asked.
 */
export async function recordRefunds(
  tx: Tx,
  locked: PaymentRecord,
  report: RefundReport & {
    openCall?: OpenPaymentCall | null;
    /** The provider refused the refund that was just asked, without making one. */
    refused?: boolean;
    /** Operators are told now about the refunds marked for them. */
    told?: boolean;
    actorUserId?: string | null;
    actionReason?: string | null;
  },
  audit: PaymentTxAudit,
): Promise<RecordedRefunds> {
  const merged = mergeRefunds(locked, report);
  const { changes } = merged;
  const list = report.told === true ? toldRefunds(merged.list) : merged.list;
  const { topUps, ...totals } = refundTotals(locked, list);
  const metadata = refundMetadata(locked, topUps, report.refused === true);
  const openCall = openAfterRefunds(
    report.openCall !== undefined ? report.openCall : locked.openCall,
    list,
    totals.status,
  );
  if (
    changes.length === 0 &&
    report.refused !== true &&
    openCall === locked.openCall &&
    totals.status === locked.status &&
    totals.refundedAmountCents === locked.refundedAmountCents &&
    JSON.stringify(list) === JSON.stringify(locked.providerRefunds)
  ) {
    return { record: locked, changes };
  }
  const [row] = await tx
    .update(paymentRecords)
    .set({
      ...totals,
      providerRefunds: list,
      openCall,
      ...(Object.keys(metadata).length > 0
        ? {
            metadata: sql`COALESCE(${paymentRecords.metadata}, '{}'::jsonb) || ${JSON.stringify(metadata)}::jsonb`,
          }
        : {}),
      ...(report.actorUserId != null ? { lastActorUserId: report.actorUserId } : {}),
      ...(report.actionReason != null ? { lastActionReason: report.actionReason } : {}),
      updatedAt: new Date(),
    })
    .where(eq(paymentRecords.id, locked.id))
    .returning();
  if (row == null) throw new Error(`Payment record ${String(locked.id)} is gone`);
  const raisedCents = row.refundedAmountCents - locked.refundedAmountCents;
  if (raisedCents !== 0 || row.status !== locked.status) {
    await auditPayment(audit, locked.id, refundAction(row.status), {
      before: { status: locked.status, refundedAmountCents: locked.refundedAmountCents },
      after: {
        status: row.status,
        refundedAmountCents: row.refundedAmountCents,
        // The operator who asked for the refund the provider confirms now.
        ...(report.actorUserId === undefined && row.lastActorUserId != null
          ? { lastActorUserId: row.lastActorUserId }
          : {}),
      },
      notes: refundNote(raisedCents, row.currency, report.actionReason, changes),
    });
  }
  return { record: row, changes };
}

export type PrepaidRefundResult =
  | { status: 'credited'; tokenId: string; balanceCents: number }
  | { status: 'prepaid_balance_gone' | 'prepaid_card_moved' }
  | {
      status: 'prepaid_card_unusable';
      card: { idToken: string; state: Exclude<DriverTokenStatus, 'active'> };
    };

/**
 * Pays a refund of a prepaid session back to the RFID card it was debited
 * from, inside the refund's transaction (the payment record is locked, so a
 * repeated refund sees the first). Only to the driver who paid: an RFID card
 * that moved to somebody else gets nothing. An RFID card that cannot be used
 * now gets it only when the operator confirmed that.
 */
export async function creditPrepaidRefund(
  tx: Tx,
  record: PaymentRecord,
  refund: { amountCents: number; acceptUnusableCard: boolean },
  audit: PaymentAuditContext,
): Promise<PrepaidRefundResult> {
  const { amountCents } = refund;
  const tokenId = (record.metadata as { tokenId?: unknown } | null)?.tokenId;
  // A balance is held in the company currency, as the debit checked.
  if (typeof tokenId !== 'string' || record.currency !== (await getCompanyCurrency())) {
    return { status: 'prepaid_balance_gone' };
  }
  const [card] = await tx
    .select({
      idToken: driverTokens.idToken,
      driverId: driverTokens.driverId,
      balanceCents: driverTokens.prepaidBalanceCents,
      isActive: driverTokens.isActive,
      revokedAt: driverTokens.revokedAt,
      expiresAt: driverTokens.expiresAt,
    })
    .from(driverTokens)
    .where(eq(driverTokens.id, tokenId))
    .for('update');
  if (card?.balanceCents == null) return { status: 'prepaid_balance_gone' };
  if (card.driverId !== record.driverId) return { status: 'prepaid_card_moved' };
  const state = driverTokenStatus(card);
  if (state !== 'active' && !refund.acceptUnusableCard) {
    return { status: 'prepaid_card_unusable', card: { idToken: card.idToken, state } };
  }
  const [token] = await tx
    .update(driverTokens)
    .set({
      prepaidBalanceCents: sql`${driverTokens.prepaidBalanceCents} + ${amountCents}`,
      updatedAt: new Date(),
    })
    .where(eq(driverTokens.id, tokenId))
    .returning({ balanceCents: driverTokens.prepaidBalanceCents });
  if (token?.balanceCents == null) return { status: 'prepaid_balance_gone' };
  const { actor } = auditActorOf(audit);
  await insertAudits(tx, { table: tokenAuditLog, idColumn: 'token_id' }, [
    {
      entityId: tokenId,
      entityIdSnapshot: tokenId,
      action: 'updated',
      ...actor,
      before: { prepaidBalanceCents: token.balanceCents - amountCents },
      after: { prepaidBalanceCents: token.balanceCents },
      notes: `Prepaid refund of ${centsToMajorInput(amountCents)} ${record.currency} for session ${record.sessionId ?? ''}`,
    },
  ]);
  return { status: 'credited', tokenId, balanceCents: token.balanceCents };
}

/** The history note of a change of the refunded amount: what happened, and why. */
function refundNote(
  raisedCents: number,
  currency: string,
  reason: string | null | undefined,
  changes: readonly RefundChange[],
): string {
  const { entry, from } = changes[0] ?? {};
  if (changes.length === 1 && entry != null && from != null) {
    return entry.state === 'failed'
      ? `Refund ${entry.refundId} failed at the provider after it was done`
      : `Refund ${entry.refundId} confirmed by the provider`;
  }
  const amount =
    raisedCents < 0
      ? `Refunded amount lowered by ${centsToMajorInput(-raisedCents)} ${currency}`
      : `${centsToMajorInput(raisedCents)} ${currency} refunded`;
  return reason == null || reason === '' ? amount : `${amount}, reason: ${reason}`;
}

/**
 * Webhook confirmation of the pending operation: clears it when the
 * provider's reference matches (B6.5: a foreign or out-of-order event changes
 * nothing). The reference stays, so a capture failure reported after the
 * capture's success still matches.
 */
export async function confirmOperation(
  id: number,
  operation: PendingPaymentOperation,
  ref: string,
): Promise<boolean> {
  return updated(
    await db
      .update(paymentRecords)
      .set({ pendingOperation: null, pendingOperationAt: null, updatedAt: new Date() })
      .where(
        and(
          eq(paymentRecords.id, id),
          eq(paymentRecords.pendingOperation, operation),
          eq(paymentRecords.pendingOperationRef, ref),
        ),
      )
      .returning({ id: paymentRecords.id }),
  );
}

/** `metadata.leftToOperator.reason` of a hold whose capture was not carried out, says an operator. */
export const NOT_TAKEN = 'not taken';
/** The failure reason of a payment an operator found not taken; the daily retry does not read it. */
export const NOT_TAKEN_REASON = 'Not taken at the payment provider, as an operator found there';
/** The reason of a record whose hold was not collected, but its top-up was. */
export const ONLY_TOP_UP_REASON = 'Only the top-up was collected.';

/**
 * captured -> failed: the provider reports that a capture it accepted failed.
 * Applies only to the capture with this reference (pending, or confirmed and
 * then reported failed), and only before anything was refunded. Returns the
 * row for the driver notification, null when the guard did not match.
 */
export async function failPendingCapture(
  id: number,
  ref: string,
  reason: string,
  audit: PaymentAuditContext,
): Promise<PaymentRecord | null> {
  return inPaymentTransaction(audit, async (tx, audit) => {
    const record = await lockRecord(tx, id);
    const { pendingOperation: pending } = record ?? {};
    if (
      record?.pendingOperationRef !== ref ||
      (pending != null && pending !== 'capture') ||
      // A refund of the hold itself says that it was captured.
      (record.refundedAmountCents > 0 && isRefunded(record, record.providerPaymentId))
    ) {
      return null;
    }
    // Adyen can report one failure twice (CAPTURE and CAPTURE_FAILED): the second finds no part.
    return removeCharge(tx, record, { paymentId: record.providerPaymentId, reason, ref }, audit);
  });
}

/** Whether a refund of this charge was made or is on its way. */
function isRefunded(record: PaymentRecord, paymentId: string | null): boolean {
  const refunds = record.providerRefunds;
  return refunds.length === 0
    ? record.refundedAmountCents > 0
    : refunds.some((r) => r.state !== 'failed' && r.paymentId === paymentId);
}

/**
 * Takes one charge off a captured payment (the hold, or a top-up): it was not collected. The
 * captured amount is the sum of the charges that remain, `failed` when none does. The only place
 * that lowers a captured amount; the caller holds the record lock. Null when the charge took
 * nothing or is off already. Nothing charges the amount by itself.
 */
async function removeCharge(
  tx: Tx,
  record: PaymentRecord,
  input: {
    paymentId: string | null;
    reason: string;
    /** The capture that failed, so its late success is not taken for another one. */
    ref: string | null;
    /** An operator says so: the key of the request, for a charge the provider reports later. */
    by?: Pick<TakenAnswer, 'key' | 'kind'> & { notes: string; actorUserId: string };
  },
  audit: PaymentTxAudit,
): Promise<PaymentRecord | null> {
  if (!isRefundablePayment(record.status)) return null;
  const { paymentId, by } = input;
  const left = chargesWithout(record, paymentId);
  if (left == null) return null;
  const isHold = paymentId === record.providerPaymentId;
  const { capturedCents, topUps } = left;
  const status: PaymentStatus =
    capturedCents === 0
      ? 'failed'
      : record.refundedAmountCents >= capturedCents
        ? 'refunded'
        : record.status;
  const failureReason = (
    isHold && capturedCents > 0 ? `${ONLY_TOP_UP_REASON} ${input.reason}` : input.reason
  ).slice(0, 500);
  const metadata: Record<string, unknown> = {
    ...(record.metadata as Record<string, unknown> | null),
    ...(topUps.length > 0 || !isHold ? { topUps } : {}),
  };
  const taken = takenAnswers(record.metadata);
  if (taken.length > 0) {
    metadata['taken'] = taken.map((a) =>
      chargeOf(a, record) === paymentId ? { ...a, closed: true } : a,
    );
  }
  if (by != null) {
    metadata['notTaken'] = [...((metadata['notTaken'] as string[] | undefined) ?? []), by.key];
    // The next try gets a new key.
    metadata['topUpTries'] = topUpTries(record) + 1;
  }
  const [row] = await tx
    .update(paymentRecords)
    .set({
      status,
      // A failed payment keeps the amount that failed.
      ...(capturedCents > 0 ? { capturedAmountCents: capturedCents } : {}),
      failureReason,
      ...(isHold
        ? { pendingOperation: null, pendingOperationAt: null, pendingOperationRef: input.ref }
        : {}),
      // A late success names a charge by its key while no payment is recorded for it.
      ...(by?.kind === 'charge' ? { providerPaymentId: null } : {}),
      metadata,
      // The operator who says so is not told about it.
      ...(by == null
        ? {}
        : { ...actionOf(by), operatorTold: `failed:${failureReason.slice(0, 200)}` }),
      updatedAt: new Date(),
    })
    .where(eq(paymentRecords.id, record.id))
    .returning();
  if (row == null) return null;
  await auditPayment(audit, record.id, 'failed', {
    before: { status: record.status, capturedAmountCents: record.capturedAmountCents },
    after: { status, capturedAmountCents: capturedCents, failureReason },
    ...(by == null ? {} : { notes: by.notes }),
  });
  return row;
}

/**
 * pre_authorized -> cancelled without a request of ours: the provider expired
 * or cancelled the authorisation (Adyen EXPIRE, TECHNICAL_CANCEL, a cancel in
 * its dashboard). A pending cancel of ours is cleared instead when the record
 * is already cancelled, because the authorisation is gone either way.
 */
export async function markAuthorisationEnded(
  id: number,
  reason: string,
  audit: PaymentAuditContext,
): Promise<boolean> {
  const moved = await db
    .update(paymentRecords)
    .set({
      status: 'cancelled',
      capturedAmountCents: 0,
      lastActionReason: reason.slice(0, 500),
      ...NO_PENDING_OPERATION,
      updatedAt: new Date(),
    })
    .where(and(eq(paymentRecords.id, id), inArray(paymentRecords.status, FROM_HOLD)))
    .returning({ id: paymentRecords.id });
  if (moved.length > 0) {
    await auditPayment(audit, id, 'cancelled', {
      before: { status: 'pre_authorized' },
      after: { status: 'cancelled', capturedAmountCents: 0 },
      notes: reason.slice(0, 500),
    });
    return true;
  }
  return updated(
    await db
      .update(paymentRecords)
      .set({ pendingOperation: null, pendingOperationAt: null, updatedAt: new Date() })
      .where(and(eq(paymentRecords.id, id), eq(paymentRecords.pendingOperation, 'cancel')))
      .returning({ id: paymentRecords.id }),
  );
}

/**
 * Records whose async operation or refund the provider has not confirmed
 * since `olderThan`, for reconciliation of providers without a status lookup.
 * Pending operations use the partial index `idx_payment_records_pending_operation`;
 * pending refunds are looked for in records created since `since`.
 */
export async function recordsAwaitingConfirmation(
  olderThan: Date,
  since: Date,
  limit: number,
): Promise<PaymentRecord[]> {
  return db
    .select()
    .from(paymentRecords)
    .where(
      sql`(${paymentRecords.pendingOperation} IS NOT NULL AND ${paymentRecords.pendingOperationAt} < ${olderThan})
        OR (${paymentRecords.createdAt} >= ${since} AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(${paymentRecords.providerRefunds}) AS r
          WHERE r ->> 'state' = 'pending' AND (r ->> 'requestedAt')::timestamptz < ${olderThan}
        ))`,
    )
    .orderBy(paymentRecords.id)
    .limit(limit);
}

/** Payments of a provider with a refund done since `since`. */
export async function recordsRefundedSince(
  provider: PaymentProviderId,
  since: Date,
): Promise<PaymentRecord[]> {
  return db
    .select()
    .from(paymentRecords)
    .where(
      sql`${paymentRecords.provider} = ${provider} AND ${paymentRecords.refundedAmountCents} > 0
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(${paymentRecords.providerRefunds}) AS r
          WHERE r ->> 'state' = 'succeeded' AND (r ->> 'settledAt')::timestamptz >= ${since}
        )`,
    )
    .orderBy(paymentRecords.id);
}

/**
 * Open holds whose authorisation adjustment was claimed before `olderThan`
 * and never got a provider reference: the settlement that claimed it lost
 * its connection before the provider answered or before the reference was
 * stored. `resumeStaleAdjustments` asks the provider again with the same key.
 */
export async function staleAdjustmentClaims(
  olderThan: Date,
  limit = 200,
): Promise<PaymentRecord[]> {
  return db
    .select()
    .from(paymentRecords)
    .where(
      and(
        eq(paymentRecords.status, 'pre_authorized'),
        eq(paymentRecords.pendingOperation, 'adjust'),
        sql`${paymentRecords.pendingOperationRef} IS NULL`,
        sql`${paymentRecords.pendingOperationAt} < ${olderThan}`,
      ),
    )
    .orderBy(paymentRecords.id)
    .limit(limit);
}

/**
 * Takes over an adjustment claim without a provider reference, atomically:
 * only when the hold is still open, the claim still has no reference (a
 * webhook or another settlement did not store one meanwhile) and it was made
 * before `olderThan`. Moves `pending_operation_at` to now, so a concurrent
 * re-drive of the same claim finds it fresh and skips it. Returns the record,
 * or null when the claim is not there to take.
 */
export async function reclaimStaleAdjustment(
  id: number,
  olderThan: Date,
): Promise<PaymentRecord | null> {
  const [row] = await db
    .update(paymentRecords)
    .set({ pendingOperationAt: new Date(), updatedAt: new Date() })
    .where(
      and(
        eq(paymentRecords.id, id),
        inArray(paymentRecords.status, FROM_HOLD),
        eq(paymentRecords.pendingOperation, 'adjust'),
        sql`${paymentRecords.pendingOperationRef} IS NULL`,
        sql`${paymentRecords.pendingOperationAt} < ${olderThan}`,
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * A top-up the provider charged: the captured total reaches what the top-up
 * was asked for, and the payment goes into `metadata.topUps`. Applies only to
 * the open top-up with this key, and clears it. The money is recorded whatever
 * happened to the record meanwhile: a refund of the hold (made in the
 * provider's dashboard) leaves it `partially_refunded`, never lost.
 */
export async function markTopUpCharged(
  id: number,
  input: {
    key: string;
    capturedCents: number;
    actorUserId: string | null;
    actionReason: string | null;
    topUp: { paymentId: string; amountCents: number };
    /** The captured total before the top-up: the audit row's `before`. */
    previousCapturedCents: number | null;
  },
  ...[audit, tx]: PaymentWriteScope
): Promise<PaymentRecord | null> {
  const executor: Executor = tx ?? db;
  const [row] = await executor
    .update(paymentRecords)
    .set({
      // A hold whose capture failed later took nothing: the top-up is all there is.
      status: sql`CASE ${paymentRecords.status} WHEN 'refunded' THEN 'partially_refunded'
        WHEN 'failed' THEN 'captured' ELSE ${paymentRecords.status} END`,
      capturedAmountCents: sql`CASE WHEN ${paymentRecords.status} = 'failed'
        THEN ${input.topUp.amountCents}::int ELSE ${input.capturedCents}::int END`,
      metadata: appendTopUp(input.topUp),
      failureReason: sql`CASE WHEN ${paymentRecords.status} = 'failed'
        THEN left(${`${ONLY_TOP_UP_REASON} `}::text || coalesce(${paymentRecords.failureReason}, ''), 500) END`,
      openCall: null,
      ...(input.actorUserId != null ? { lastActorUserId: input.actorUserId } : {}),
      ...(input.actionReason != null ? { lastActionReason: input.actionReason } : {}),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentRecords.id, id),
        inArray(paymentRecords.status, [...COLLECTED_PAYMENT_STATUSES, 'failed']),
        openCallKeyIs(input.key),
      ),
    )
    .returning();
  if (row == null) return null;
  await auditPayment(audit, id, 'captured', {
    before: { status: 'captured', capturedAmountCents: input.previousCapturedCents },
    after: {
      status: row.status,
      capturedAmountCents: row.capturedAmountCents,
      topUpCents: input.topUp.amountCents,
    },
    notes: input.actionReason,
  });
  return row;
}

/**
 * A top-up the provider reports after nothing waited for it any more: an operator had said that
 * it was not taken. The money was taken, so it counts, also above the cost of the session.
 */
export async function recordLateTopUp(
  id: number,
  key: string,
  topUp: { paymentId: string; amountCents: number },
  audit: PaymentAuditContext,
): Promise<PaymentRecord | null> {
  const listed = JSON.stringify([{ paymentId: topUp.paymentId }]);
  const notes = 'The payment provider reported this charge after an operator said it was not made';
  const [row] = await db
    .update(paymentRecords)
    .set({
      status: sql`CASE ${paymentRecords.status} WHEN 'refunded' THEN 'partially_refunded' WHEN 'failed' THEN 'captured' ELSE ${paymentRecords.status} END`,
      // A hold whose capture failed took nothing: the top-up is all there is.
      capturedAmountCents: sql`CASE WHEN ${paymentRecords.status} = 'failed' THEN 0
        ELSE coalesce(${paymentRecords.capturedAmountCents}, 0) END + ${topUp.amountCents}::int`,
      metadata: appendTopUp(topUp),
      failureReason: sql`CASE WHEN ${paymentRecords.status} = 'failed'
        THEN left(${`${ONLY_TOP_UP_REASON} `}::text || coalesce(${paymentRecords.failureReason}, ''), 500) END`,
      lastActionReason: notes,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentRecords.id, id),
        inArray(paymentRecords.status, [...COLLECTED_PAYMENT_STATUSES, 'failed']),
        sql`${paymentRecords.metadata} -> 'notTaken' ? ${key}`,
        sql`NOT coalesce(${paymentRecords.metadata} -> 'topUps', '[]'::jsonb) @> ${listed}::jsonb`,
      ),
    )
    .returning();
  if (row == null) return null;
  await auditPayment(audit, id, 'captured', {
    before: {
      status: 'captured',
      capturedAmountCents: (row.capturedAmountCents ?? 0) - topUp.amountCents,
    },
    after: {
      status: row.status,
      capturedAmountCents: row.capturedAmountCents,
      topUpCents: topUp.amountCents,
    },
    notes,
  });
  return row;
}

/**
 * An operator found at the provider that a request was not carried out. Marks the record, so a
 * charge the provider reports later is recorded, and writes the audit row.
 */
export async function noteNotTaken(
  record: PaymentRecord,
  input: { key: string; notes: string; actorUserId: string | null },
  audit: PaymentTxAudit,
  executor: Executor,
): Promise<void> {
  await executor
    .update(paymentRecords)
    .set({
      metadata: sql`jsonb_set(COALESCE(${paymentRecords.metadata}, '{}'::jsonb), '{notTaken}',
        COALESCE(${paymentRecords.metadata} -> 'notTaken', '[]'::jsonb) || jsonb_build_array(${input.key}::text))`,
      ...actionOf(input),
    })
    .where(eq(paymentRecords.id, record.id));
  // The amounts stay: the row says who closed the request, and why.
  const action = record.status === 'pending' ? 'created' : record.status;
  await auditPayment(audit, record.id, action, {
    before: { status: record.status, openRequest: record.openCall?.operation ?? null },
    after: { status: record.status, openRequest: null },
    notes: input.notes,
  });
}

/**
 * A top-up the provider refused: the reason the daily retry reads, and one
 * more try counted, so the next one gets a new key (`topUpRetryKey`). Applies
 * only to the open top-up with this key, and clears it.
 */
export async function markTopUpDeclined(
  id: number,
  key: string,
  reason: string,
  executor: Executor = db,
): Promise<PaymentRecord | null> {
  const [row] = await executor
    .update(paymentRecords)
    .set({
      failureReason: reason.slice(0, 500),
      metadata: sql`jsonb_set(COALESCE(${paymentRecords.metadata}, '{}'::jsonb), '{topUpTries}', to_jsonb(COALESCE((${paymentRecords.metadata} ->> 'topUpTries')::int, 0) + 1))`,
      openCall: null,
      updatedAt: new Date(),
    })
    .where(and(eq(paymentRecords.id, id), openCallKeyIs(key)))
    .returning();
  return row ?? null;
}

/** How many top-ups of this record the provider refused (`metadata.topUpTries`). */
export function topUpTries(record: { metadata: unknown }): number {
  const tries = (record.metadata as { topUpTries?: unknown } | null)?.topUpTries;
  return typeof tries === 'number' ? tries : 0;
}

/** Why the rest of a captured payment is not collected (a shortfall too small to charge). */
export async function markShortfallReason(id: number, reason: string): Promise<boolean> {
  return updated(
    await db
      .update(paymentRecords)
      .set({ failureReason: reason.slice(0, 500), updatedAt: new Date() })
      .where(
        and(
          eq(paymentRecords.id, id),
          eq(paymentRecords.status, 'captured'),
          isNull(paymentRecords.openCall),
        ),
      )
      .returning({ id: paymentRecords.id }),
  );
}

// ---------------------------------------------------------------------------
// Open calls (`open-calls.ts` decides, this file writes)
// ---------------------------------------------------------------------------

function openCallKeyIs(key: string): SQL {
  return sql`${paymentRecords.openCall} ->> 'key' = ${key}`;
}

/**
 * Stores a money call before the provider is asked (P4), only while none is
 * open and the record still is what the call was built from: a hold for a
 * capture or a cancel, a captured amount for a top-up, a refunded total for a
 * refund. A charge is stored only while its session is on no invoice. Null when
 * somebody else was first (P11), the invoice included.
 */
export async function openPaymentCall(
  record: Pick<
    PaymentRecord,
    'id' | 'sessionId' | 'status' | 'capturedAmountCents' | 'refundedAmountCents'
  >,
  call: OpenPaymentCall,
): Promise<PaymentRecord | null> {
  const { sessionId } = record;
  if (sessionId == null || (call.operation !== 'capture' && call.operation !== 'top_up')) {
    return storeOpenCall(record, call, db);
  }
  return db.transaction(async (tx) => {
    // The invoice locks the session too before it looks for an open charge, so one of the
    // two always sees the other (I10).
    const [session] = await tx
      .select({ invoiceId: chargingSessions.invoiceId })
      .from(chargingSessions)
      .where(eq(chargingSessions.id, sessionId))
      .for('share');
    return session?.invoiceId != null ? null : storeOpenCall(record, call, tx);
  });
}

async function storeOpenCall(
  record: Pick<PaymentRecord, 'id' | 'status' | 'capturedAmountCents' | 'refundedAmountCents'>,
  call: OpenPaymentCall,
  executor: Executor,
): Promise<PaymentRecord | null> {
  const [row] = await executor
    .update(paymentRecords)
    .set({
      openCall: call,
      metadata: sql`${paymentRecords.metadata} - 'leftToOperator'`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentRecords.id, record.id),
        eq(paymentRecords.status, record.status),
        isNull(paymentRecords.openCall),
        sql`${paymentRecords.capturedAmountCents} IS NOT DISTINCT FROM ${record.capturedAmountCents}`,
        eq(paymentRecords.refundedAmountCents, record.refundedAmountCents),
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * Takes an open call over for another try, only when nobody tried it since
 * `triedBefore`. Null when it was answered or somebody tries it now.
 */
export async function claimOpenCall(
  id: number,
  key: string,
  triedBefore: Date,
): Promise<PaymentRecord | null> {
  const [row] = await db
    .update(paymentRecords)
    .set({
      openCall: sql`jsonb_set(${paymentRecords.openCall}, '{triedAt}', to_jsonb(${new Date().toISOString()}::text))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentRecords.id, id),
        openCallKeyIs(key),
        sql`(${paymentRecords.openCall} ->> 'triedAt')::timestamptz < ${triedBefore.toISOString()}::timestamptz`,
      ),
    )
    .returning();
  return row ?? null;
}

/** Drops an open call the provider refused or never made; the record stays as it is. */
export async function dropOpenCall(
  id: number,
  key: string,
  executor: Executor = db,
): Promise<PaymentRecord | null> {
  const [row] = await executor
    .update(paymentRecords)
    .set({ openCall: null, updatedAt: new Date() })
    .where(and(eq(paymentRecords.id, id), openCallKeyIs(key)))
    .returning();
  return row ?? null;
}

/**
 * Leaves a hold on an invoice to the operator for good: a voided invoice or a
 * credit note takes the session off it, and nothing charges the hold then.
 * Does not count as a change of the payment.
 */
export async function keepHoldForOperator(id: number): Promise<void> {
  const left = { leftToOperator: { reason: 'on an invoice', at: new Date().toISOString() } };
  await db
    .update(paymentRecords)
    .set({
      metadata: sql`COALESCE(${paymentRecords.metadata}, '{}'::jsonb) || ${JSON.stringify(left)}::jsonb`,
    })
    .where(
      and(
        eq(paymentRecords.id, id),
        eq(paymentRecords.status, 'pre_authorized'),
        sql`NOT COALESCE(${paymentRecords.metadata}, '{}'::jsonb) ? 'leftToOperator'`,
      ),
    );
}

/** A reference as the provider writes it: Adyen's PSP references are 16 capital letters and digits. */
export function providerReference(provider: string | null, typed: string): string {
  const reference = typed.trim();
  return provider === 'adyen' && /^[A-Za-z0-9]{16}$/.test(reference)
    ? reference.toUpperCase()
    : reference;
}

/**
 * Whether a payment already has this reference of the provider: as a hold or a charge, a
 * capture, a top-up or a refund. For the capture of its own hold (`ownHold`) the record's own
 * payment and capture reference do not count; a top-up is a charge of its own, so there they do.
 * Holds a lock on the reference until the transaction ends, so two operators never record the
 * same one on two payments at once.
 */
export async function isReferenceTaken(
  tx: Tx,
  record: Pick<PaymentRecord, 'id' | 'provider'>,
  reference: string,
  { ownHold }: { ownHold: boolean },
): Promise<boolean> {
  const lock = `payment-reference:${record.provider ?? ''}:${reference}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
  const topUp = JSON.stringify([{ paymentId: reference }]);
  const refund = JSON.stringify([{ refundId: reference }]);
  const [row] = await tx
    .select({ id: paymentRecords.id })
    .from(paymentRecords)
    .where(
      sql`${paymentRecords.provider} = ${record.provider} AND (
        ((${paymentRecords.providerPaymentId} = ${reference}
            OR ${paymentRecords.pendingOperationRef} = ${reference})
          AND (${paymentRecords.id} <> ${record.id} OR NOT ${ownHold}::boolean))
        OR ${paymentRecords.metadata} -> 'topUps' @> ${topUp}::jsonb
        OR ${paymentRecords.providerRefunds} @> ${refund}::jsonb)`,
    )
    .limit(1);
  return row != null;
}

/** Leaves the top-up out that a stored capture would ask for next: a person decides about the rest. */
export async function dropNextTopUp(executor: Executor, id: number): Promise<void> {
  await executor
    .update(paymentRecords)
    .set({ openCall: sql`jsonb_set(${paymentRecords.openCall}, '{next}', 'null'::jsonb)` })
    .where(
      and(eq(paymentRecords.id, id), sql`${paymentRecords.openCall} ->> 'operation' = 'capture'`),
    );
}

/** Asks a stopped call again: only for an operator, at a provider that can be looked up. */
export async function restartOpenCall(id: number, key: string): Promise<PaymentRecord | null> {
  const [row] = await db
    .update(paymentRecords)
    .set({
      openCall: sql`(${paymentRecords.openCall} - 'stoppedAt' - 'missing') || jsonb_build_object('triedAt', ${new Date().toISOString()}::text)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentRecords.id, id),
        openCallKeyIs(key),
        sql`${paymentRecords.openCall} ? 'stoppedAt'`,
      ),
    )
    .returning();
  return row ?? null;
}

/**
 * The provider refused what was asked for a hold that stays open. From here the
 * hold is the operator's (`sessionSettler`): nothing else is asked for it until
 * somebody asks again.
 */
export async function leaveHoldToOperator(
  id: number,
  key: string,
  reason: string,
  executor: Executor = db,
): Promise<PaymentRecord | null> {
  const left = { leftToOperator: { reason: reason.slice(0, 500), at: new Date().toISOString() } };
  const [row] = await executor
    .update(paymentRecords)
    .set({
      openCall: null,
      metadata: sql`COALESCE(${paymentRecords.metadata}, '{}'::jsonb) || ${JSON.stringify(left)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(eq(paymentRecords.id, id), openCallKeyIs(key)))
    .returning();
  return row ?? null;
}

/** Puts a payment behind the others that wait: it could not be finished now. */
export async function touchRecord(id: number): Promise<void> {
  await db.update(paymentRecords).set({ updatedAt: new Date() }).where(eq(paymentRecords.id, id));
}

/** Nobody can answer the call any more: it stays open and is not asked again. */
export async function stopOpenCall(
  id: number,
  key: string,
  { missing = false }: { missing?: boolean } = {},
): Promise<PaymentRecord | null> {
  const stopped = { stoppedAt: new Date().toISOString(), ...(missing ? { missing } : {}) };
  const [row] = await db
    .update(paymentRecords)
    .set({
      openCall: sql`${paymentRecords.openCall} || ${JSON.stringify(stopped)}::jsonb`,
      updatedAt: new Date(),
    })
    .where(and(eq(paymentRecords.id, id), openCallKeyIs(key)))
    .returning();
  return row ?? null;
}

/** The open calls a run asks again: those of money, or the lookups of earlier releases. */
/** How often a call the provider did not know is asked again, and for how long. */
const MISSING_EVERY = '24 hours';
const MISSING_FOR = '30 days';

function openCallsOf(operations: 'money' | 'check', { missing }: { missing: boolean }): SQL {
  const call = paymentRecords.openCall;
  const again = sql`(${call} ? 'missing'
    AND (${call} ->> 'triedAt')::timestamptz < now() - ${MISSING_EVERY}::interval
    AND (${call} ->> 'requestedAt')::timestamptz > now() - ${MISSING_FOR}::interval)`;
  return sql`${paymentRecords.openCall} IS NOT NULL
    AND (${call} ->> 'stoppedAt' IS NULL ${missing ? sql`OR ${again}` : sql``})
    AND (${paymentRecords.openCall} ->> 'operation' = 'check') = ${operations === 'check'}`;
}

/**
 * Open calls nobody tried since `triedBefore`, without those of the providers
 * that do not answer now. The least recently tried first; a `check` (tried
 * since it was made only once it was looked up) newest first.
 */
export async function openCallsToAsk(input: {
  triedBefore: Date;
  operations: 'money' | 'check';
  without: readonly string[];
  limit: number;
}): Promise<PaymentRecord[]> {
  const triedAt = sql`(${paymentRecords.openCall} ->> 'triedAt')::timestamptz`;
  const down = input.without.map((provider) => sql`${provider}`);
  const without =
    down.length === 0
      ? sql``
      : sql`AND coalesce(${paymentRecords.provider}, '') NOT IN (${sql.join(down, sql`, `)})`;
  const order =
    input.operations === 'check'
      ? [
          sql`${paymentRecords.openCall} ->> 'triedAt' <> ${paymentRecords.openCall} ->> 'requestedAt'`,
          sql`CASE WHEN ${paymentRecords.openCall} ->> 'triedAt' = ${paymentRecords.openCall} ->> 'requestedAt' THEN ${paymentRecords.id} END DESC`,
          triedAt,
        ]
      : [triedAt, paymentRecords.id];
  return db
    .select()
    .from(paymentRecords)
    .where(
      sql`${openCallsOf(input.operations, { missing: true })}
        AND ${triedAt} < ${input.triedBefore.toISOString()}::timestamptz ${without}`,
    )
    .orderBy(...order)
    .limit(input.limit);
}

/** How many money calls have no answer yet. */
export async function countOpenCalls(): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(paymentRecords)
    .where(openCallsOf('money', { missing: false }));
  return row?.n ?? 0;
}

/** The record whose open call was sent with this key (a webhook that names the key). */
export async function findByOpenCallKey(
  provider: PaymentProviderId,
  key: string,
): Promise<PaymentRecord | null> {
  const [row] = await db
    .select()
    .from(paymentRecords)
    .where(
      and(
        sql`${paymentRecords.openCall} IS NOT NULL`,
        openCallKeyIs(key),
        eq(paymentRecords.provider, provider),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Whether the session of a payment is on an invoice, which collects it too. */
export async function isSessionOnInvoice(sessionId: string | null): Promise<boolean> {
  if (sessionId == null) return false;
  const [row] = await db
    .select({ onInvoice: sql<boolean>`${chargingSessions.invoiceId} IS NOT NULL` })
    .from(chargingSessions)
    .where(eq(chargingSessions.id, sessionId));
  return row?.onInvoice === true;
}

/** The record a top-up key was made for (`topUpKey`, `topUpRetryKey`), whatever became of the call. */
export async function findByTopUpKey(
  provider: PaymentProviderId,
  key: string,
): Promise<PaymentRecord | null> {
  const paymentId = /^topup_(?:retry_(.+)_\d+_\d+|(.+))$/.exec(key)?.slice(1).find(Boolean);
  return paymentId == null ? null : findByPaymentId(provider, paymentId);
}

const CHARGE_KEYS: ReadonlyArray<readonly [prefix: string, chargeType: PaymentChargeType]> = [
  ['cancellation-fee-', 'reservation_cancellation'],
  ['no-show-fee-', 'reservation_no_show'],
  ['rebill_', 'session'],
];

/**
 * The reservation fee or session re-bill charge that was asked with this key
 * (`reservationFeeKey`, `rebillKey`) and has no payment yet: `pending`, or a
 * fee an unanswered call left `failed`.
 */
export async function findChargeByKey(
  provider: PaymentProviderId,
  key: string,
): Promise<PaymentRecord | null> {
  const known = CHARGE_KEYS.find(([prefix]) => key.startsWith(prefix));
  if (known == null) return null;
  const [prefix, chargeType] = known;
  const id = key.slice(prefix.length);
  const [row] = await db
    .select()
    .from(paymentRecords)
    .where(
      and(
        eq(paymentRecords.provider, provider),
        eq(paymentRecords.chargeType, chargeType),
        isNull(paymentRecords.providerPaymentId),
        chargeType === 'session'
          ? and(
              eq(paymentRecords.sessionId, id),
              eq(paymentRecords.status, 'pending'),
              sql`${paymentRecords.metadata} ? 'rebill'`,
            )
          : and(
              eq(paymentRecords.reservationId, id),
              inArray(paymentRecords.status, ['pending', 'failed']),
            ),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** What an operator said about a stopped request that was taken (`metadata.taken`). */
export interface TakenAnswer {
  /** `charge`: a payment without a hold (a reservation fee, a re-billed session). */
  kind: 'hold' | 'charge' | 'top_up';
  /** The request, and when it was made. */
  key: string;
  requestedAt: string;
  reference: string;
  amountCents: number;
  /** The provider refused it afterwards, stored once. */
  refused?: { at: string; reason: string };
  /** Nothing is to ask: the provider confirmed it, or an operator answered again. */
  closed?: true;
}

export function takenAnswers(metadata: unknown): TakenAnswer[] {
  const taken = (metadata as { taken?: unknown } | null)?.taken;
  return Array.isArray(taken) ? [...(taken as TakenAnswer[])] : [];
}

/** The charge of the payment that an answer recorded. */
function chargeOf(answer: TakenAnswer, record: PaymentRecord): string | null {
  return answer.kind === 'top_up' ? answer.reference : record.providerPaymentId;
}

/** Remembers that an operator said "taken", so a later refusal of the provider is recognized. */
export async function noteTaken(
  id: number,
  answer: TakenAnswer,
  executor: Executor,
): Promise<void> {
  await executor
    .update(paymentRecords)
    .set({
      metadata: sql`jsonb_set(COALESCE(${paymentRecords.metadata}, '{}'::jsonb), '{taken}',
        COALESCE(${paymentRecords.metadata} -> 'taken', '[]'::jsonb) || ${JSON.stringify([answer])}::jsonb)`,
    })
    .where(eq(paymentRecords.id, id));
}

/** The payment an operator answered for whose request had this key. */
export async function findByTakenKey(
  provider: PaymentProviderId,
  key: string,
): Promise<PaymentRecord | null> {
  const topUp = await findByTopUpKey(provider, key);
  if (topUp != null) return topUp;
  const known = CHARGE_KEYS.find(([prefix]) => key.startsWith(prefix));
  if (known == null) return null;
  const [prefix, chargeType] = known;
  const id = key.slice(prefix.length);
  const column = chargeType === 'session' ? paymentRecords.sessionId : paymentRecords.reservationId;
  const [row] = await db
    .select()
    .from(paymentRecords)
    .where(
      and(
        eq(column, id),
        eq(paymentRecords.provider, provider),
        eq(paymentRecords.chargeType, chargeType),
        sql`${paymentRecords.metadata} -> 'taken' IS NOT NULL`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/** What the provider says about a charge (by its payment or key) or about a capture. */
export type ProviderReport =
  | { of: 'charge'; paymentId: string; key: string | null }
  | { of: 'capture'; paymentId: string; ref: string | null };

/** The open answer a report is about, the newest first. */
function openAnswerAbout(record: PaymentRecord, report: ProviderReport): TakenAnswer | undefined {
  return takenAnswers(record.metadata)
    .reverse()
    .find((answer) => answer.closed !== true && isAbout(answer, record, report));
}

function isAbout(answer: TakenAnswer, record: PaymentRecord, report: ProviderReport): boolean {
  // An authorization is never about the capture of a hold.
  if (answer.kind === 'hold') {
    return report.of === 'capture' && report.paymentId === record.providerPaymentId;
  }
  return (
    answer.reference === report.paymentId ||
    (report.of === 'charge' && report.key != null && answer.key === report.key)
  );
}

/** Changes one answer; the caller holds the record lock. */
async function changeTaken(
  tx: Tx,
  record: PaymentRecord,
  answer: TakenAnswer,
  change: Partial<TakenAnswer>,
  by?: { notes: string; actorUserId: string },
): Promise<PaymentRecord | null> {
  const taken = takenAnswers(record.metadata).map((a) =>
    a.key === answer.key && a.requestedAt === answer.requestedAt ? { ...a, ...change } : a,
  );
  const [row] = await tx
    .update(paymentRecords)
    .set({
      metadata: { ...(record.metadata as Record<string, unknown>), taken },
      ...(by == null ? {} : actionOf(by)),
      updatedAt: new Date(),
    })
    .where(eq(paymentRecords.id, record.id))
    .returning();
  return row ?? null;
}

/**
 * The provider refused what an operator recorded as taken: stored once, for the operator to look
 * at. No amount changes, whatever other request is open. Null when it is about nothing recorded.
 */
export function noteTakenRefused(
  id: number,
  report: ProviderReport,
  reason: string,
): Promise<PaymentRecord | null> {
  return db.transaction(async (tx) => {
    const record = await lockRecord(tx, id);
    if (record == null || !isRefundablePayment(record.status)) return null;
    const answer = openAnswerAbout(record, report);
    if (answer == null || answer.refused != null) return null;
    const refused = { at: new Date().toISOString(), reason: reason.slice(0, 300) };
    return changeTaken(tx, record, answer, { refused });
  });
}

/** The provider confirms what an operator recorded as taken: it was right, nothing is to ask. */
export function noteTakenConfirmed(
  id: number,
  report: ProviderReport,
): Promise<PaymentRecord | null> {
  return db.transaction(async (tx) => {
    const record = await lockRecord(tx, id);
    const answer = record == null ? undefined : openAnswerAbout(record, report);
    if (record == null || answer == null) return null;
    // Of the captures of a hold only the recorded one: another one can still fail.
    if (report.of === 'capture' && report.ref !== answer.reference) return null;
    return changeTaken(tx, record, answer, { closed: true });
  });
}

/** An operator looked again and leaves it as it is recorded. */
export async function closeTaken(
  tx: Tx,
  record: PaymentRecord,
  answer: TakenAnswer,
  by: { notes: string; actorUserId: string },
  audit: PaymentTxAudit,
): Promise<void> {
  await changeTaken(tx, record, answer, { closed: true }, by);
  const { status } = record;
  await auditPayment(audit, record.id, status === 'pending' ? 'created' : status, {
    before: { status },
    after: { status },
    notes: by.notes,
  });
}

/**
 * An operator says that what was recorded as taken was not: exactly that charge comes off.
 * `refunded` when a refund of it was made or is on its way; null when it is off already.
 */
export async function removeTaken(
  tx: Tx,
  record: PaymentRecord,
  answer: TakenAnswer,
  by: { notes: string; actorUserId: string },
  audit: PaymentTxAudit,
): Promise<PaymentRecord | 'refunded' | null> {
  const paymentId = chargeOf(answer, record);
  if (isRefunded(record, paymentId)) return 'refunded';
  const { key, kind } = answer;
  const input = { paymentId, reason: NOT_TAKEN_REASON, ref: null, by: { ...by, key, kind } };
  return removeCharge(tx, record, input, audit);
}

/**
 * failed -> captured: the provider captured (or charged) a payment that is
 * recorded as failed. Never for the capture the provider itself reported
 * failed (`operationRef`), and never after a refund or a re-bill took the
 * record over.
 */
export async function correctFailedPayment(
  id: number,
  input: {
    capturedCents: number;
    /** `cancelled`: a hold released after an operator said that it was not captured. */
    fromStatus?: 'failed' | 'cancelled';
    /** The payment, for a charge that was recorded without one. */
    paymentId?: string;
    operationRef?: string | null;
    /** What the history says; default that the provider confirmed it. */
    notes?: string;
    actorUserId?: string | null;
  },
  /** The transaction that holds the record lock; it counts earlier refunds after its commit (`countRefunds`). */
  ...[audit, tx]: PaymentWriteScope
): Promise<PaymentRecord | null> {
  const executor: Executor = tx ?? db;
  const ref = input.operationRef ?? null;
  const notes =
    input.notes ?? 'The payment provider confirmed the payment after it was recorded as failed';
  const [row] = await executor
    .update(paymentRecords)
    .set({
      status: 'captured',
      capturedAmountCents: input.capturedCents,
      failureReason: null,
      ...NO_PENDING_OPERATION,
      ...(input.paymentId != null ? { providerPaymentId: input.paymentId } : {}),
      ...(ref != null ? { pendingOperationRef: ref } : {}),
      ...actionOf({ notes, actorUserId: input.actorUserId ?? null }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(paymentRecords.id, id),
        eq(paymentRecords.status, input.fromStatus ?? 'failed'),
        eq(paymentRecords.refundedAmountCents, 0),
        ref != null
          ? sql`${paymentRecords.pendingOperationRef} IS DISTINCT FROM ${ref}`
          : undefined,
        input.paymentId != null ? isNull(paymentRecords.providerPaymentId) : undefined,
      ),
    )
    .returning();
  if (row == null) return null;
  await auditPayment(audit, id, 'captured', {
    before: { status: input.fromStatus ?? 'failed' },
    after: { status: 'captured', capturedAmountCents: input.capturedCents },
    notes,
  });
  return row.providerRefunds.length > 0 && tx == null ? countRefunds(id, audit) : row;
}

/** Counts refunds that were reported before the capture they refund was recorded. */
export async function countRefunds(
  id: number,
  audit: PaymentAuditContext,
): Promise<PaymentRecord | null> {
  return inPaymentTransaction(audit, async (tx, audit) => {
    const locked = await lockRecord(tx, id);
    if (locked == null) return null;
    return (await recordRefunds(tx, locked, { refunds: [] }, audit)).record;
  });
}

/**
 * failed -> pre_authorized: the provider still holds the money of a payment
 * recorded as failed, so an operator can capture or release it.
 */
export async function reopenFailedHold(
  id: number,
  audit: PaymentAuditContext,
): Promise<PaymentRecord | null> {
  const [row] = await db
    .update(paymentRecords)
    .set({ status: 'pre_authorized', ...NO_PENDING_OPERATION, updatedAt: new Date() })
    .where(and(eq(paymentRecords.id, id), eq(paymentRecords.status, 'failed')))
    .returning();
  if (row == null) return null;
  await auditPayment(audit, id, 'pre_authorized', {
    before: { status: 'failed' },
    after: { status: 'pre_authorized', failureReason: row.failureReason },
    notes: 'The payment provider still holds the amount',
  });
  return row;
}

/** A refund that failed after it was done. */
export interface ReturnedRefund {
  paymentRecordId: number;
  amountCents: number;
}

/**
 * Refunds that failed after they were done, whoever saw it (a webhook, a read
 * at the provider). Each is returned once: its mark is taken under the record
 * lock.
 */
export async function claimReturnedRefunds(
  limit: number,
  audit: PaymentAuditContext,
): Promise<ReturnedRefund[]> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT id FROM payment_records
    WHERE provider_refunds @> '[{"cameBack": "to_tell"}]'::jsonb ORDER BY id LIMIT ${limit}`);
  const returned: ReturnedRefund[] = [];
  for (const { id } of rows) {
    const marked = await inPaymentTransaction(audit, async (tx, audit) => {
      const locked = await lockRecord(tx, id);
      if (locked == null) return [];
      await recordRefunds(tx, locked, { refunds: [], told: true }, audit);
      return locked.providerRefunds.filter((r) => r.cameBack === 'to_tell');
    });
    returned.push(...marked.map(({ amountCents }) => ({ paymentRecordId: id, amountCents })));
  }
  return returned;
}

/** A payment operators are told about, and the state it is in: each state is told once. */
export interface ToldState {
  paymentRecordId: number;
  state: string;
}

/** Marks what operators are told about now; returns the payments no earlier call told in that state. */
export async function claimTold(items: readonly ToldState[]): Promise<number[]> {
  const told: number[] = [];
  for (const { paymentRecordId, state } of items) {
    const rows = await db
      .update(paymentRecords)
      .set({ operatorTold: state })
      .where(
        and(
          eq(paymentRecords.id, paymentRecordId),
          sql`${paymentRecords.operatorTold} IS DISTINCT FROM ${state}`,
        ),
      )
      .returning({ id: paymentRecords.id });
    if (rows.length > 0) told.push(paymentRecordId);
  }
  return told;
}

export interface PendingChargeInput {
  chargeType: Exclude<PaymentChargeType, 'session'>;
  reservationId: string;
  driverId: string;
  sitePaymentConfigId: number | null;
  provider: PaymentProviderId;
  customerId: string;
  methodId: string;
  currency: string;
  taxRate: number;
  /**
   * The provider request of the charge (`metadata.feeRequest`), so a resume
   * sends the same parameters with the same key.
   */
  feeRequest: ReservationFeeRequest;
}

export interface ReservationFeeRequest {
  grossCents: number;
  platformFeePercent: number;
  payoutAccountId: string | null;
}

/** The stored provider request of a reservation fee record, or null for an older record. */
export function reservationFeeRequest(metadata: unknown): ReservationFeeRequest | null {
  if (metadata == null || typeof metadata !== 'object') return null;
  const req = (metadata as Record<string, unknown>)['feeRequest'];
  if (req == null || typeof req !== 'object') return null;
  const r = req as Record<string, unknown>;
  if (typeof r['grossCents'] !== 'number' || typeof r['platformFeePercent'] !== 'number') {
    return null;
  }
  return {
    grossCents: r['grossCents'],
    platformFeePercent: r['platformFeePercent'],
    payoutAccountId: typeof r['payoutAccountId'] === 'string' ? r['payoutAccountId'] : null,
  };
}

/**
 * A reservation fee before it is charged. Unique per reservation and fee
 * type, so a retry or a concurrent call gets null and charges nothing (P7).
 */
export async function recordPendingCharge(
  input: PendingChargeInput,
  audit: PaymentAuditContext,
): Promise<number | null> {
  const [row] = await db
    .insert(paymentRecords)
    .values({
      chargeType: input.chargeType,
      reservationId: input.reservationId,
      driverId: input.driverId,
      sitePaymentConfigId: input.sitePaymentConfigId,
      ...providerIds(input.provider, { customerId: input.customerId, methodId: input.methodId }),
      paymentSource: 'operator',
      currency: input.currency,
      taxRate: String(input.taxRate),
      status: 'pending',
      metadata: { feeRequest: input.feeRequest },
    })
    .onConflictDoNothing({
      target: [paymentRecords.reservationId, paymentRecords.chargeType],
      where: sql`${paymentRecords.reservationId} IS NOT NULL`,
    })
    .returning({ id: paymentRecords.id });
  if (row == null) return null;
  await auditPayment(audit, row.id, 'created', {
    before: null,
    after: {
      status: 'pending',
      chargeType: input.chargeType,
      reservationId: input.reservationId,
      provider: input.provider,
      amountCents: input.feeRequest.grossCents,
      currency: input.currency,
    },
  });
  return row.id;
}

export async function findReservationCharge(
  reservationId: string,
  chargeType: PaymentChargeType,
): Promise<number | null> {
  const [row] = await db
    .select({ id: paymentRecords.id })
    .from(paymentRecords)
    .where(
      and(
        eq(paymentRecords.reservationId, reservationId),
        eq(paymentRecords.chargeType, chargeType),
      ),
    );
  return row?.id ?? null;
}

/** pending -> captured (an immediate charge succeeded). */
export async function markChargeCaptured(
  id: number,
  input: { provider: PaymentProviderId; paymentId: string; amountCents: number },
  audit: PaymentAuditContext,
): Promise<boolean> {
  const moved = updated(
    await db
      .update(paymentRecords)
      .set({
        status: 'captured',
        ...providerIds(input.provider, { paymentId: input.paymentId }),
        capturedAmountCents: input.amountCents,
        updatedAt: new Date(),
      })
      .where(and(eq(paymentRecords.id, id), inArray(paymentRecords.status, FROM_PENDING)))
      .returning({ id: paymentRecords.id }),
  );
  if (moved) {
    await auditPayment(audit, id, 'captured', {
      before: { status: 'pending' },
      after: { status: 'captured', capturedAmountCents: input.amountCents },
    });
  }
  return moved;
}

/** pending -> failed (an immediate charge was declined). */
export async function markChargeFailed(
  id: number,
  reason: string,
  audit: PaymentAuditContext,
  /** The key of a charge nobody can answer for: it stays open, stopped, until somebody does. */
  unansweredKey: string | null = null,
): Promise<boolean> {
  const now = new Date().toISOString();
  const openCall: OpenPaymentCall | null =
    unansweredKey == null
      ? null
      : {
          operation: 'check',
          key: unansweredKey,
          requestedAt: now,
          triedAt: now,
          stoppedAt: now,
        };
  const moved = updated(
    await db
      .update(paymentRecords)
      .set({
        status: 'failed',
        failureReason: reason.slice(0, 500),
        openCall,
        updatedAt: new Date(),
      })
      .where(and(eq(paymentRecords.id, id), inArray(paymentRecords.status, FROM_PENDING)))
      .returning({ id: paymentRecords.id }),
  );
  if (moved) {
    await auditPayment(audit, id, 'failed', {
      before: { status: 'pending' },
      after: { status: 'failed', failureReason: reason.slice(0, 500) },
    });
  }
  return moved;
}

/**
 * Claims reservation fee charges for an invoice, inside the invoice
 * transaction: invoice_id is set only while it is null, so a fee is never on
 * two invoices. Returns the ids it claimed; fewer than asked means another
 * invoice claimed one first and the caller rolls back.
 */
export async function claimFeeRecordsForInvoice(
  tx: Tx,
  ids: number[],
  invoiceId: string,
): Promise<number[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .update(paymentRecords)
    .set({ invoiceId, updatedAt: new Date() })
    .where(and(inArray(paymentRecords.id, ids), isNull(paymentRecords.invoiceId)))
    .returning({ id: paymentRecords.id });
  return rows.map((row) => row.id);
}

/**
 * Releases the reservation fee charges a voided invoice claimed, inside the
 * void transaction, so they can be invoiced again. Returns their ids.
 */
export async function releaseInvoiceFeeRecords(tx: Tx, invoiceId: string): Promise<number[]> {
  const rows = await tx
    .update(paymentRecords)
    .set({ invoiceId: null, updatedAt: new Date() })
    .where(eq(paymentRecords.invoiceId, invoiceId))
    .returning({ id: paymentRecords.id });
  return rows.map((row) => row.id);
}

/**
 * How long after its first claim a re-bill charge whose outcome is unknown
 * (`pending`, no provider payment id) may be resumed with the same
 * `rebill_<sessionId>` key. Providers replay the first answer of a key only
 * while they keep it: Stripe 24 hours, Adyen at least 7 days. After 23 hours
 * (inside the shorter, Stripe's) a retry could be a new charge, so the claim
 * refuses it and reconciliation reports the record for an operator to check
 * at the provider.
 */
export const REBILL_RESUME_MAX_HOURS = 23;

/**
 * The provider request of a re-bill charge, stored in `metadata.rebill.request`
 * on the first claim. A resume sends exactly this request again (same key,
 * same parameters), never a recomputed one.
 */
export interface RebillChargeRequest {
  provider: PaymentProviderId;
  customerId: string;
  methodId: string;
  /** The amount charged, tax included, in cents of `currency`. */
  grossCents: number;
  currency: string;
  /** The tax rate (fraction) the platform fee is taken on the net amount with. */
  feeTaxRate: number;
  platformFeePercent: number;
  payoutAccountId: string | null;
}

/**
 * The re-bill of a session the CSMS gave up ending (`session-rebill.ts`):
 * `metadata.rebill` marks a record the re-bill wrote or took over.
 */
export interface RebillRecordInput {
  sessionId: string;
  driverId: string;
  sitePaymentConfigId: number | null;
  /** The charge to send when the record has none stored yet. */
  request: RebillChargeRequest;
}

export type RebillRecordClaim =
  /**
   * The record is `pending` for the re-bill charge (new, taken over, or a
   * retry of it), with the request to send: the stored one when `resumed`.
   */
  | { state: 'claimed'; id: number; request: RebillChargeRequest; resumed: boolean }
  /** An earlier attempt of this re-bill charged (a retry after the charge). */
  | { state: 'charged'; id: number; amountCents: number }
  /** An earlier attempt of this re-bill was declined: manual billing, no second charge. */
  | { state: 'failed'; id: number; reason: string; amountCents: number | null }
  /**
   * The record holds another payment (open, paid, or with a pending
   * operation), or a re-bill charge with an unknown outcome older than
   * REBILL_RESUME_MAX_HOURS.
   */
  | { state: 'refused'; status: PaymentStatus }
  /** The session is no longer faulted with its re-bill claim held: nothing written. */
  | { state: 'session_not_claimed' };

/** Whether the re-bill wrote or took over this record (`metadata.rebill`). */
export function isRebillRecord(record: { metadata: unknown }): boolean {
  const metadata = record.metadata;
  return typeof metadata === 'object' && metadata != null && 'rebill' in metadata;
}

function rebillMetadata(record: { metadata: unknown }): Record<string, unknown> | null {
  if (!isRebillRecord(record)) return null;
  const rebill = (record.metadata as { rebill: unknown }).rebill;
  return typeof rebill === 'object' && rebill != null ? (rebill as Record<string, unknown>) : null;
}

/** The stored request of a re-bill record (`metadata.rebill.request`), null when it has none. */
export function rebillChargeRequest(record: { metadata: unknown }): RebillChargeRequest | null {
  const request = rebillMetadata(record)?.['request'];
  if (typeof request !== 'object' || request == null) return null;
  const r = request as Record<string, unknown>;
  if (
    typeof r['provider'] !== 'string' ||
    typeof r['customerId'] !== 'string' ||
    typeof r['methodId'] !== 'string' ||
    typeof r['grossCents'] !== 'number' ||
    typeof r['currency'] !== 'string' ||
    typeof r['feeTaxRate'] !== 'number' ||
    typeof r['platformFeePercent'] !== 'number'
  ) {
    return null;
  }
  return {
    provider: r['provider'],
    customerId: r['customerId'],
    methodId: r['methodId'],
    grossCents: r['grossCents'],
    currency: r['currency'],
    feeTaxRate: r['feeTaxRate'],
    platformFeePercent: r['platformFeePercent'],
    payoutAccountId: typeof r['payoutAccountId'] === 'string' ? r['payoutAccountId'] : null,
  };
}

/** When the re-bill first claimed the record (`metadata.rebill.requestedAt`). */
export function rebillRequestedAt(record: { metadata: unknown }): Date | null {
  const requestedAt = rebillMetadata(record)?.['requestedAt'];
  if (typeof requestedAt !== 'string') return null;
  const date = new Date(requestedAt);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Whether a re-bill charge has an unknown outcome (`pending`, no provider
 * payment id) for longer than REBILL_RESUME_MAX_HOURS: a retry is refused
 * (the provider may no longer replay the key) and reconciliation reports it.
 */
export function isStaleRebillCharge(
  record: { status: string; providerPaymentId: string | null; metadata: unknown },
  now: number = Date.now(),
): boolean {
  if (!isRebillRecord(record) || record.status !== 'pending' || record.providerPaymentId != null) {
    return false;
  }
  const requestedAt = rebillRequestedAt(record);
  return requestedAt != null && now - requestedAt.getTime() >= REBILL_RESUME_MAX_HOURS * 3_600_000;
}

/**
 * Re-bill charges with an unknown outcome older than REBILL_RESUME_MAX_HOURS
 * (`isStaleRebillCharge`), for reconciliation.
 */
export async function staleRebillCharges(limit: number): Promise<PaymentRecord[]> {
  const olderThan = new Date(Date.now() - REBILL_RESUME_MAX_HOURS * 3_600_000);
  return db
    .select()
    .from(paymentRecords)
    .where(
      sql`${paymentRecords.status} = 'pending'
        AND ${paymentRecords.providerPaymentId} IS NULL
        AND ${paymentRecords.metadata} ? 'rebill'
        AND (${paymentRecords.metadata} -> 'rebill' ->> 'requestedAt')::timestamptz < ${olderThan}`,
    )
    .orderBy(paymentRecords.id)
    .limit(limit);
}

/**
 * Claims the session's record for its re-bill charge, under a row lock, only
 * while the session is faulted with stopped reason EndRequestFailed and its
 * re-bill claim is held (`session_not_claimed` otherwise, P11). No record: a
 * new `pending` one. A `cancelled` or `failed` record (the hold the CSMS
 * cancelled when it gave up ending the session) with nothing captured,
 * refunded or pending goes back to `pending` with the re-bill's provider ids,
 * keeping the hold's ids in `metadata.rebill` (the one exception to sticky
 * terminal records, matched by that marker: the hold took no money). Both
 * store the request and `requestedAt` in `metadata.rebill`. A record the
 * re-bill already wrote reports its state, so a retry charges once: a
 * `pending` one is resumed with its stored request (the same
 * `rebill_<sessionId>` key and parameters), unless it is older than
 * REBILL_RESUME_MAX_HOURS (refused). Any other record is refused.
 */
export async function claimRebillRecord(
  input: RebillRecordInput,
  audit: PaymentAuditContext,
): Promise<RebillRecordClaim> {
  // The record the claim wrote or took over, audited after the commit.
  const written: { change: PaymentChange | null } = { change: null };
  const claim = await db.transaction(async (tx): Promise<RebillRecordClaim> => {
    const held = await tx
      .select({ id: chargingSessions.id })
      .from(chargingSessions)
      .where(
        and(
          eq(chargingSessions.id, input.sessionId),
          eq(chargingSessions.status, 'faulted'),
          eq(chargingSessions.stoppedReason, SESSION_END_FAILED_REASON),
          eq(chargingSessions.rebillStatus, 'in_progress'),
        ),
      )
      .for('share');
    if (held.length === 0) return { state: 'session_not_claimed' };
    const record = await lockSessionRecord(tx, input.sessionId);
    const { request } = input;
    const ids = providerIds(request.provider, {
      paymentId: null,
      customerId: request.customerId,
      methodId: request.methodId,
    });
    const requestedAt = new Date().toISOString();
    if (record == null) {
      const [row] = await tx
        .insert(paymentRecords)
        .values({
          sessionId: input.sessionId,
          driverId: input.driverId,
          sitePaymentConfigId: input.sitePaymentConfigId,
          ...ids,
          paymentSource: 'operator',
          currency: request.currency,
          status: 'pending',
          metadata: { rebill: { requestedAt, request } },
        })
        .onConflictDoNothing({ target: paymentRecords.sessionId })
        .returning({ id: paymentRecords.id });
      if (row == null) return { state: 'refused', status: 'pending' };
      written.change = {
        before: null,
        after: rebillAuditAfter(input.sessionId, request),
        notes: 'Session re-bill charge',
      };
      return { state: 'claimed', id: row.id, request, resumed: false };
    }
    if (isRebillRecord(record)) {
      const stored = rebillChargeRequest(record);
      if (record.status === 'pending') {
        if (isStaleRebillCharge(record)) return { state: 'refused', status: record.status };
        if (stored != null)
          return { state: 'claimed', id: record.id, request: stored, resumed: true };
        // A pending record without a stored request: store this one, as the first claim does.
        await tx
          .update(paymentRecords)
          .set({
            metadata: sql`jsonb_set(${paymentRecords.metadata}, '{rebill,request}', ${JSON.stringify(request)}::jsonb)`,
            updatedAt: new Date(),
          })
          .where(eq(paymentRecords.id, record.id));
        return { state: 'claimed', id: record.id, request, resumed: false };
      }
      if (record.status === 'captured') {
        return { state: 'charged', id: record.id, amountCents: record.capturedAmountCents ?? 0 };
      }
      if (record.status === 'failed') {
        return {
          state: 'failed',
          id: record.id,
          reason: record.failureReason ?? '',
          amountCents: stored?.grossCents ?? null,
        };
      }
      return { state: 'refused', status: record.status };
    }
    const untouched =
      (record.status === 'cancelled' || record.status === 'failed') &&
      (record.capturedAmountCents ?? 0) === 0 &&
      record.refundedAmountCents === 0 &&
      record.pendingOperation == null &&
      // The hold may have been captured after all: not known yet.
      record.openCall == null &&
      record.providerRefunds.length === 0;
    if (!untouched) return { state: 'refused', status: record.status };
    const rebill = {
      requestedAt,
      request,
      previousStatus: record.status,
      previousProvider: record.provider,
      previousPaymentId: record.providerPaymentId,
      previousFailureReason: record.failureReason,
    };
    const [row] = await tx
      .update(paymentRecords)
      .set({
        status: 'pending',
        driverId: input.driverId,
        sitePaymentConfigId: input.sitePaymentConfigId,
        ...ids,
        paymentSource: 'operator',
        currency: request.currency,
        preAuthAmountCents: null,
        capturedAmountCents: null,
        failureReason: null,
        providerState: null,
        ...NO_PENDING_OPERATION,
        metadata: sql`COALESCE(${paymentRecords.metadata}, '{}'::jsonb) || ${JSON.stringify({ rebill })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(and(eq(paymentRecords.id, record.id), inArray(paymentRecords.status, FROM_GIVEN_UP)))
      .returning({ id: paymentRecords.id });
    if (row == null) return { state: 'refused', status: record.status };
    written.change = {
      before: { status: record.status, provider: record.provider },
      after: rebillAuditAfter(input.sessionId, request),
      notes: 'Session re-bill took over the given-up hold',
    };
    return { state: 'claimed', id: row.id, request, resumed: false };
  });
  if (written.change != null && claim.state === 'claimed') {
    await auditPayment(audit, claim.id, 'created', written.change);
  }
  return claim;
}

/** The `after` of a re-bill claim's audit row. */
function rebillAuditAfter(
  sessionId: string,
  request: RebillChargeRequest,
): Record<string, unknown> {
  return {
    status: 'pending',
    sessionId,
    provider: request.provider,
    amountCents: request.grossCents,
    currency: request.currency,
  };
}

/** The record of a provider's payment (`payment_records_provider_payment_id_key`). */
export async function findByPaymentId(
  provider: PaymentProviderId,
  paymentId: string,
): Promise<PaymentRecord | null> {
  const [row] = await db
    .select()
    .from(paymentRecords)
    .where(
      and(eq(paymentRecords.provider, provider), eq(paymentRecords.providerPaymentId, paymentId)),
    );
  return row ?? null;
}

/**
 * The record a provider payment belongs to: its own payment, else the record
 * of that provider that lists it as a top-up (`metadata.topUps`, GIN index
 * `idx_payment_records_top_ups`).
 */
export async function findByChargePaymentId(
  provider: PaymentProviderId,
  paymentId: string,
): Promise<PaymentRecord | null> {
  const own = await findByPaymentId(provider, paymentId);
  if (own != null) return own;
  const [row] = await db
    .select()
    .from(paymentRecords)
    .where(
      and(
        eq(paymentRecords.provider, provider),
        sql`${paymentRecords.metadata} -> 'topUps' @> ${JSON.stringify([{ paymentId }])}::jsonb`,
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Webhook: an open payment failed. Terminal records are left as they are (F8). */
export async function markOpenPaymentFailed(
  id: number,
  reason: string,
  /** The status the caller read: the audit row's `before`. */
  previousStatus: PaymentStatus,
  audit: PaymentAuditContext,
): Promise<boolean> {
  const moved = updated(
    await db
      .update(paymentRecords)
      .set({
        status: 'failed',
        failureReason: reason.slice(0, 500),
        ...NO_PENDING_OPERATION,
        updatedAt: new Date(),
      })
      .where(and(eq(paymentRecords.id, id), inArray(paymentRecords.status, FAILABLE)))
      .returning({ id: paymentRecords.id }),
  );
  if (moved) {
    await auditPayment(audit, id, 'failed', {
      before: { status: previousStatus },
      after: { status: 'failed', failureReason: reason.slice(0, 500) },
    });
  }
  return moved;
}

/** Records of the last `lookbackHours` with a provider payment, after `afterId`, for reconciliation. */
export async function recordsWithPayments(
  since: Date,
  afterId: number,
  limit: number,
): Promise<PaymentRecord[]> {
  return db
    .select()
    .from(paymentRecords)
    .where(
      and(
        sql`${paymentRecords.createdAt} >= ${since}`,
        sql`${paymentRecords.providerPaymentId} IS NOT NULL`,
        sql`${paymentRecords.id} > ${afterId}`,
      ),
    )
    .orderBy(paymentRecords.id)
    .limit(limit);
}

export interface GuestHoldRecordInput {
  sessionId: string;
  sitePaymentConfigId: number | null;
  provider: PaymentProviderId;
  paymentId: string;
  currency: string;
  preAuthAmountCents: number | null;
}

/** A guest checkout hold, linked to its charging session. Null when the session already has a record. */
export async function recordGuestHold(
  input: GuestHoldRecordInput,
  audit: PaymentAuditContext,
): Promise<number | null> {
  const [row] = await db
    .insert(paymentRecords)
    .values({
      sessionId: input.sessionId,
      driverId: null,
      sitePaymentConfigId: input.sitePaymentConfigId,
      ...providerIds(input.provider, { paymentId: input.paymentId }),
      paymentSource: 'guest',
      currency: input.currency,
      preAuthAmountCents: input.preAuthAmountCents,
      status: 'pre_authorized',
    })
    .onConflictDoNothing({ target: paymentRecords.sessionId })
    .returning({ id: paymentRecords.id });
  if (row == null) return null;
  await auditPayment(audit, row.id, 'pre_authorized', {
    before: null,
    after: {
      status: 'pre_authorized',
      sessionId: input.sessionId,
      provider: input.provider,
      paymentSource: 'guest',
      preAuthAmountCents: input.preAuthAmountCents,
      currency: input.currency,
    },
  });
  return row.id;
}

/** The OCPP 2.1 PaymentStatusEnumType of a NotifySettlement. */
export type OcppSettlementStatus = 'Settled' | 'Canceled' | 'Rejected' | 'Failed';

/**
 * The payment record status of a NotifySettlement status (P5): only `Settled`
 * is captured. `Rejected` and `Failed` (C22) are failed, `Canceled` (C19, C20)
 * is cancelled. A missing status reads as `Settled`: the schema requires it.
 */
export function terminalSettlementOutcome(
  status: OcppSettlementStatus | undefined,
): 'captured' | 'failed' | 'cancelled' {
  if (status === 'Rejected' || status === 'Failed') return 'failed';
  if (status === 'Canceled') return 'cancelled';
  return 'captured';
}

export type TerminalSettlementRecord = 'recorded' | 'repeated' | 'duplicate';

/**
 * A payment the station's terminal or the payment provider of an ad hoc
 * payment settled (OCPP 2.1 NotifySettlement): `ocpp_terminal`, no provider
 * call. `Settled` is captured at the settled amount; `Rejected` and `Failed`
 * are failed with nothing captured, the attempted amount in the audit row and
 * the statusInfo as the reason (C22); `Canceled` is cancelled with nothing
 * captured. The session holds one record: `repeated` when it is this very
 * settlement (same reference, outcome and amount), `duplicate` when it is any
 * other payment, such as an online card hold.
 */
export async function recordTerminalSettlement(
  input: {
    sessionId: string;
    driverId: string | null;
    currency: string;
    capturedCents: number;
    status?: OcppSettlementStatus | undefined;
    statusInfo?: string | null | undefined;
    /** The payment provider's reference the station sent. */
    pspRef?: string | null | undefined;
  },
  audit: PaymentAuditContext,
): Promise<TerminalSettlementRecord> {
  const outcome = terminalSettlementOutcome(input.status);
  const capturedAmountCents = outcome === 'captured' ? input.capturedCents : 0;
  const failureReason =
    outcome === 'captured'
      ? null
      : (input.statusInfo ?? `NotifySettlement ${input.status ?? 'Settled'}`).slice(0, 500);
  const rows = await db
    .insert(paymentRecords)
    .values({
      sessionId: input.sessionId,
      driverId: input.driverId,
      paymentSource: 'ocpp_terminal',
      currency: input.currency,
      capturedAmountCents,
      status: outcome,
      ...(failureReason != null ? { failureReason } : {}),
      ...(input.pspRef != null ? { metadata: { pspRef: input.pspRef } } : {}),
    })
    .onConflictDoNothing({ target: paymentRecords.sessionId })
    .returning({ id: paymentRecords.id });
  const [row] = rows;
  if (row == null) {
    const [stored] = await db
      .select({
        paymentSource: paymentRecords.paymentSource,
        status: paymentRecords.status,
        capturedAmountCents: paymentRecords.capturedAmountCents,
        metadata: paymentRecords.metadata,
      })
      .from(paymentRecords)
      .where(eq(paymentRecords.sessionId, input.sessionId))
      .limit(1);
    const storedRef = (stored?.metadata as { pspRef?: string } | null | undefined)?.pspRef;
    return stored?.paymentSource === 'ocpp_terminal' &&
      stored.status === outcome &&
      stored.capturedAmountCents === capturedAmountCents &&
      (storedRef ?? null) === (input.pspRef ?? null)
      ? 'repeated'
      : 'duplicate';
  }
  await auditPayment(audit, row.id, outcome, {
    before: null,
    after: {
      status: outcome,
      sessionId: input.sessionId,
      paymentSource: 'ocpp_terminal',
      capturedAmountCents,
      ...(outcome === 'captured' ? {} : { attemptedAmountCents: input.capturedCents }),
      currency: input.currency,
      ...(failureReason != null ? { failureReason } : {}),
    },
  });
  return 'recorded';
}

/**
 * The record of a cloud terminal payment (`payment_source = 'terminal'`,
 * features/payment-terminals.md): the capture of the terminal hold, or its
 * refused capture (`failed`). The provider is the terminal provider and the
 * payment id its transaction reference. Unique per session and per
 * (provider, reference), so a replay writes nothing and returns the existing
 * record's id. Written inside the caller's transaction (terminal-payments.ts
 * marks the transaction captured in the same one).
 */
export async function recordTerminalCapture(
  input: {
    sessionId: string | null;
    driverId: string | null;
    provider: string;
    /** Null: the hold ended before the terminal provider gave its reference. */
    providerTxnRef: string | null;
    currency: string;
    authorizedCents: number;
    capturedCents: number;
    status: 'captured' | 'failed';
    failureReason?: string | null;
  },
  ...[audit, tx]: PaymentWriteScope
): Promise<{ id: number; created: boolean }> {
  const executor: Executor = tx ?? db;
  const failureReason = input.failureReason?.slice(0, 500) ?? null;
  const [row] = await executor
    .insert(paymentRecords)
    .values({
      sessionId: input.sessionId,
      driverId: input.driverId,
      provider: input.provider,
      providerPaymentId: input.providerTxnRef,
      paymentSource: 'terminal',
      currency: input.currency,
      preAuthAmountCents: input.authorizedCents,
      capturedAmountCents: input.status === 'captured' ? input.capturedCents : 0,
      status: input.status,
      ...(failureReason != null ? { failureReason } : {}),
    })
    .onConflictDoNothing()
    .returning({ id: paymentRecords.id });
  if (row == null) {
    const [existing] = await executor
      .select({ id: paymentRecords.id })
      .from(paymentRecords)
      .where(
        input.providerTxnRef == null
          ? eq(paymentRecords.sessionId, input.sessionId ?? '')
          : and(
              eq(paymentRecords.provider, input.provider),
              eq(paymentRecords.providerPaymentId, input.providerTxnRef),
            ),
      );
    if (existing == null) {
      throw new Error('Terminal capture record conflicts with another record of the session');
    }
    return { id: existing.id, created: false };
  }
  await auditPayment(audit, row.id, input.status, {
    before: null,
    after: {
      status: input.status,
      sessionId: input.sessionId,
      paymentSource: 'terminal',
      provider: input.provider,
      preAuthAmountCents: input.authorizedCents,
      capturedAmountCents: input.status === 'captured' ? input.capturedCents : 0,
      currency: input.currency,
      ...(failureReason != null ? { failureReason } : {}),
    },
  });
  return { id: row.id, created: true };
}

export interface PrepaidSettlementOptions {
  /**
   * The cost to debit instead of the session's stored final cost: the re-bill
   * of a session the CSMS gave up ending debits the recomputed cost before it
   * stores it on the session.
   */
  costCents?: number;
  /** Marks the record as the re-bill's (`metadata.rebill`). */
  rebill?: boolean;
}

export interface PrepaidSettlement {
  tokenId: string;
  debitedCents: number;
  balanceCents: number;
  /** Set when the debit was already recorded (a repeated settlement). */
  repeated?: true;
}

/** The RFID card a session was charged with belongs to another driver, or holds no balance any more. */
class PrepaidCardMovedError extends Error {
  constructor(sessionId: string) {
    super(`The RFID card of session ${sessionId} has another driver or no balance now`);
    this.name = 'PrepaidCardMovedError';
  }
}

/**
 * Debits the final cost of an ended session from the prepaid balance of the
 * token that started it (OCPP 2.1 C17). The `payment_records` row (unique per
 * session, `payment_source = 'prepaid'`) is the idempotency marker, so a
 * replayed Ended event never debits twice. The balance may go below zero when
 * the final cost exceeds the remaining credit; the next Authorize then answers
 * NoCredit.
 *
 * When the session was already debited (a rerun after a lost connection, or a
 * replayed Ended), returns that debit from its record and the token's current
 * balance without debiting again, so the caller still reports it.
 *
 * Returns null when the session has no prepaid token, no cost, a currency other
 * than the company currency (the balance is held in the company currency), an
 * RFID card that moved to another driver since (never debited; the daily
 * reconciliation reports it), is on an invoice, or was already settled another way.
 */
export async function settlePrepaidSession(
  sessionId: string,
  audit: PaymentAuditContext,
  options: PrepaidSettlementOptions = {},
): Promise<PrepaidSettlement | null> {
  const logger = audit.logger;
  const [row] = await db
    .select({
      tokenId: driverTokens.id,
      balanceCents: driverTokens.prepaidBalanceCents,
      driverId: chargingSessions.driverId,
      finalCostCents: chargingSessions.finalCostCents,
      currency: sql<string>`upper(${chargingSessions.currency})`,
    })
    .from(chargingSessions)
    .innerJoin(driverTokens, eq(driverTokens.id, chargingSessions.tokenId))
    .where(eq(chargingSessions.id, sessionId));

  if (row?.balanceCents == null) return null;
  const costCents = options.costCents ?? row.finalCostCents ?? 0;
  if (costCents <= 0) return null;

  const companyCurrency = await getCompanyCurrency();
  if (row.currency !== companyCurrency) {
    logger.warn(
      { sessionId, sessionCurrency: row.currency, companyCurrency },
      'Prepaid session billed in another currency than the company currency; balance not debited',
    );
    return null;
  }

  const debit = db.transaction(async (tx) => {
    // As `openPaymentCall`: the invoice locks the session too, so one of the two sees the other (I10).
    const [session] = await tx
      .select({ invoiceId: chargingSessions.invoiceId })
      .from(chargingSessions)
      .where(eq(chargingSessions.id, sessionId))
      .for('share');
    const inserted =
      session?.invoiceId != null
        ? []
        : await tx
            .insert(paymentRecords)
            .values({
              sessionId,
              driverId: row.driverId,
              paymentSource: 'prepaid',
              currency: row.currency,
              capturedAmountCents: costCents,
              status: 'captured',
              metadata: {
                tokenId: row.tokenId,
                ...(options.rebill === true
                  ? { rebill: { requestedAt: new Date().toISOString() } }
                  : {}),
              },
            })
            .onConflictDoNothing({ target: paymentRecords.sessionId })
            .returning({ id: paymentRecords.id });
    if (inserted.length === 0) {
      // Settled before, or on an invoice: only a prepaid debit already recorded is reported.
      const [existing] = await tx
        .select({
          capturedCents: paymentRecords.capturedAmountCents,
          source: paymentRecords.paymentSource,
          status: paymentRecords.status,
        })
        .from(paymentRecords)
        .where(eq(paymentRecords.sessionId, sessionId));
      // Only a debit still standing is reported; a refunded or partially
      // refunded one is not.
      if (
        existing?.source !== 'prepaid' ||
        existing.status !== 'captured' ||
        existing.capturedCents == null
      ) {
        return null;
      }
      const [token] = await tx
        .select({ balanceCents: driverTokens.prepaidBalanceCents })
        .from(driverTokens)
        .where(eq(driverTokens.id, row.tokenId));
      if (token?.balanceCents == null) return null;
      return {
        kind: 'existing' as const,
        debitedCents: existing.capturedCents,
        after: token.balanceCents,
      };
    }

    const [updated] = await tx
      .update(driverTokens)
      .set({
        prepaidBalanceCents: sql`${driverTokens.prepaidBalanceCents} - ${costCents}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(driverTokens.id, row.tokenId),
          isNotNull(driverTokens.prepaidBalanceCents),
          // The balance is the money of the driver who holds the RFID card now:
          // it pays a session only while that is still the session's driver.
          sql`${driverTokens.driverId} IS NOT DISTINCT FROM ${row.driverId}::text`,
        ),
      )
      .returning({ balanceCents: driverTokens.prepaidBalanceCents });
    // Rolls the record back: nothing was debited.
    if (updated?.balanceCents == null) throw new PrepaidCardMovedError(sessionId);
    return {
      kind: 'debited' as const,
      recordId: inserted[0]?.id ?? null,
      before: updated.balanceCents + costCents,
      after: updated.balanceCents,
    };
  });
  const result = await debit.catch((err: unknown) => {
    if (!(err instanceof PrepaidCardMovedError)) throw err;
    logger.error(
      { sessionId, tokenId: row.tokenId },
      'Prepaid session not debited: the RFID card has another driver now; the reconciliation reports it',
    );
    return null;
  });
  if (result == null) return null;
  if (result.kind === 'existing') {
    return {
      tokenId: row.tokenId,
      debitedCents: result.debitedCents,
      balanceCents: result.after,
      repeated: true,
    };
  }

  if (result.recordId != null) {
    await auditPayment(audit, result.recordId, 'captured', {
      before: null,
      after: {
        status: 'captured',
        sessionId,
        paymentSource: 'prepaid',
        capturedAmountCents: costCents,
        currency: row.currency,
        tokenId: row.tokenId,
      },
      notes: options.rebill === true ? 'Session re-bill prepaid debit' : null,
    });
  }
  await writeAudit(
    { table: tokenAuditLog, idColumn: 'token_id' },
    {
      entityId: row.tokenId,
      entityIdSnapshot: row.tokenId,
      action: 'updated',
      actor: 'system',
      actorLabel: 'prepaid_debit',
      before: { prepaidBalanceCents: result.before },
      after: { prepaidBalanceCents: result.after },
      notes: `Prepaid debit of ${String(costCents)} for session ${sessionId}`,
    },
    db,
    auditActorOf(audit).logger,
  );

  return { tokenId: row.tokenId, debitedCents: costCents, balanceCents: result.after };
}
