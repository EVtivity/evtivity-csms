// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq } from 'drizzle-orm';
import { client, db, webhookEvents } from '@evtivity/database';
import type { PaymentActor, PaymentContext } from './context.js';
import {
  PaymentProviderNotConfiguredError,
  PaymentProviderUnavailableError,
  WebhookNotConfiguredError,
} from './errors.js';
import { attachGuestAuthorisation, GUEST_REFERENCE_PREFIX } from './guest-payments.js';
import { cancelKey } from './idempotency-keys.js';
import { OPEN_CALL_RETRY_AFTER_MS, recordTopUpCharged, topUpDeclinedReason } from './open-calls.js';
import {
  confirmOperation,
  correctFailedPayment,
  failPendingCapture,
  findByChargePaymentId,
  findByOpenCallKey,
  findByTakenKey,
  findByTopUpKey,
  isSessionOnInvoice,
  findByPaymentId,
  findChargeByKey,
  findRecord,
  markAuthorisationEnded,
  markCaptured,
  markChargeCaptured,
  markChargeFailed,
  markHoldFailed,
  markOpenPaymentFailed,
  markTopUpDeclined,
  recordLateTopUp,
  matchPendingAdjustment,
  noteTakenConfirmed,
  noteTakenRefused,
  takenAnswers,
} from './payment-records.js';
import type { PaymentRecord, ProviderReport } from './payment-records.js';
import { succeededCents } from './refund-list.js';
import { refreshPayoutAccountById } from './payout-accounts.js';
import { readRefunds, recordReportedRefund, refundNotices } from './refunds.js';
import { settleAdjustedHold } from './session-payments.js';
import type { NormalizedPaymentEvent, PaymentProviderId, WebhookAck } from './types.js';

const PROVIDER_LABELS: Record<string, string> = {
  stripe: 'Stripe',
  adyen: 'Adyen',
  simulated: 'Simulated',
};

function label(providerId: PaymentProviderId): string {
  return PROVIDER_LABELS[providerId] ?? providerId;
}

export interface WebhookResult {
  ack: WebhookAck;
  /** Events applied (not duplicates). */
  applied: number;
  duplicates: number;
  /** What the caller tells the driver and the operator UI (`dispatchPaymentWebhookNotices`). */
  notices: PaymentWebhookNotice[];
}

/**
 * A change a webhook made that the driver or the operator UI hears about.
 * The services leave notifications and pub/sub to the calling process.
 */
export type PaymentWebhookNotice =
  /**
   * A session hold settled after its authorisation adjustment: the driver
   * hears about the payment (`session.PaymentReceived`), as on session end.
   */
  | { kind: 'session_paid'; record: PaymentRecord; amountCents: number }
  /**
   * The provider confirmed a capture (an async capture recorded at session
   * end, or one it reports before the capture was recorded): the session
   * receipt is due now (finding JB-3).
   */
  | { kind: 'capture_confirmed'; record: PaymentRecord }
  /** A capture the provider accepted failed: the record is `failed`. */
  | {
      kind: 'capture_failed';
      record: PaymentRecord;
      reason: string | null;
      /** What was not collected, when a top-up of the payment was. */
      amountCents?: number;
    }
  /** A pending refund the provider confirmed. */
  | { kind: 'refund_succeeded'; record: PaymentRecord; amountCents: number }
  /** A refund the provider could not carry out. */
  | { kind: 'refund_failed'; record: PaymentRecord; amountCents: number; reason: string | null }
  /** Any other change of the record's state (operator UI refresh only). */
  | { kind: 'record_changed'; record: PaymentRecord }
  /** A payment captured although its session is on an invoice: operators look at both. */
  | { kind: 'paid_twice'; record: PaymentRecord }
  /** The provider refused a request an operator had recorded as taken: the operator is asked again. */
  | { kind: 'taken_refused'; record: PaymentRecord }
  /** A refund of a payment nobody has an answer for: operators look at the provider. */
  | { kind: 'unknown_refund'; record: PaymentRecord }
  /** A dispute was opened on a payment of the record. */
  | { kind: 'disputed'; record: PaymentRecord; disputeId: string; reason: string | null };

/**
 * The inbound webhook pipeline: verify the provider's signature, deduplicate
 * each event on its provider and id (`webhook_events`, insert-or-skip, P7),
 * then apply it with status guards (P5); `(provider, event_id)` is the
 * primary key. Throws WebhookNotConfiguredError when the provider has no
 * signing secret or credentials in this process, and
 * WebhookSignatureError for a missing or wrong signature.
 */
export async function ingestPaymentWebhook(
  providerId: PaymentProviderId,
  rawBody: string,
  headers: Record<string, string | undefined>,
  callerCtx: PaymentContext,
): Promise<WebhookResult> {
  // The provider's event changes the records, whichever process delivers it.
  const ctx: PaymentContext = { ...callerCtx, actor: paymentWebhookActor(providerId) };
  let provider;
  try {
    provider = await ctx.registry.getPaymentProvider(providerId);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) {
      throw new WebhookNotConfiguredError(providerId);
    }
    throw err;
  }
  const events = provider.verifyWebhook(rawBody, headers);
  let applied = 0;
  let duplicates = 0;
  const notices: PaymentWebhookNotice[] = [];
  for (const event of events) {
    const eventType = event.providerType ?? event.type;
    ctx.logger.info(
      { provider: providerId, type: eventType, id: event.eventId },
      'Payment webhook received',
    );
    const thisEvent = and(
      eq(webhookEvents.provider, providerId),
      eq(webhookEvents.eventId, event.eventId),
    );
    // The whole claim and apply run under the event's lock, so a slow apply
    // that still runs is never applied twice, and a process that died
    // mid-apply (its lock gone with its connection) is applied again on the
    // provider's redelivery.
    const outcome = await withWebhookEventLock(providerId, event.eventId, async () => {
      const inserted = await db
        .insert(webhookEvents)
        .values({ provider: providerId, eventId: event.eventId, eventType, processedAt: null })
        .onConflictDoNothing()
        .returning({ eventId: webhookEvents.eventId });
      if (inserted.length === 0) {
        const [row] = await db
          .select({ processedAt: webhookEvents.processedAt })
          .from(webhookEvents)
          .where(thisEvent);
        if (row?.processedAt != null) return 'duplicate' as const;
        // Unprocessed while nobody holds its lock: the process that claimed
        // it died mid-apply. The P5 status guards make a second apply safe.
        ctx.logger.warn(
          { provider: providerId, eventId: event.eventId },
          'Webhook event whose earlier apply never finished, applying it again',
        );
      }
      try {
        const told = await applyPaymentEvent(providerId, event, ctx);
        if (told != null) notices.push(...[told].flat());
      } catch (err) {
        // Forget the event id so the provider's retry applies it (the event
        // must not be lost behind its own dedupe row).
        await db.delete(webhookEvents).where(thisEvent);
        throw err;
      }
      await db.update(webhookEvents).set({ processedAt: new Date() }).where(thisEvent);
      return 'applied' as const;
    });
    if (outcome === 'duplicate') {
      ctx.logger.info({ eventId: event.eventId }, 'Duplicate webhook event, skipping');
      duplicates++;
      continue;
    }
    applied++;
  }
  return { ack: provider.webhookAck(), applied, duplicates, notices };
}

/**
 * Another delivery of the same event is applying it right now. The webhook
 * answers 500, so the provider delivers it again later, when that apply has
 * finished (a duplicate) or failed (applied then).
 */
export class WebhookEventBusyError extends Error {
  constructor(
    readonly providerId: string,
    readonly eventId: string,
  ) {
    super('The webhook event is being applied by another delivery');
    this.name = 'WebhookEventBusyError';
  }
}

/**
 * The pool connections one apply can use at once besides its lock: a refund
 * of a record with top-ups holds a transaction and writes its audit row on
 * the pool (`recordRefunds`, `auditPayment`), and the platform fee read of
 * a hold settlement runs two queries in parallel (`getPlatformFeePercent`).
 */
export const WEBHOOK_APPLY_CONNECTIONS = 2;

/**
 * The webhook event locks one process holds at once, for a pool of `poolMax`
 * connections. Each held lock keeps one connection in its transaction while
 * the apply uses up to WEBHOOK_APPLY_CONNECTIONS others, so too many
 * concurrent deliveries would hold every connection and wait for more (a pool
 * self-deadlock). One connection stays free for the rest of the process. At
 * least one lock (PP2 Info 1: the earlier half-pool limit assumed one other
 * connection per apply).
 */
export function webhookLockSlotCount(poolMax: number): number {
  return Math.max(1, Math.floor((poolMax - 1) / (1 + WEBHOOK_APPLY_CONNECTIONS)));
}

/** The webhook event locks, see `webhookLockSlotCount`. A delivery over the limit waits in memory, holding no connection. */
const lockSlots = (() => {
  // Read on first use: the pool exists once the database client does.
  let free: number | null = null;
  const waiting: Array<() => void> = [];
  return {
    async acquire(): Promise<void> {
      if (free == null) {
        const poolMax = typeof client.options.max === 'number' ? client.options.max : 10;
        free = webhookLockSlotCount(poolMax);
      }
      if (free > 0) {
        free--;
        return;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    },
    release(): void {
      const next = waiting.shift();
      if (next != null) next();
      else if (free != null) free++;
    },
  };
})();

/**
 * Runs `fn` holding the transaction advisory lock of one webhook event
 * (provider and event id) on a connection of its own, for as long as `fn`
 * runs. Postgres releases it when the transaction ends: on return, on a
 * throw, and when the process dies (the connection closes), so a held lock
 * proves an apply is still running. Throws WebhookEventBusyError when another
 * apply holds it. At most `lockSlots` locks are held at once in a process.
 */
export async function withWebhookEventLock<T>(
  providerId: string,
  eventId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = `payment-webhook:${providerId}:${eventId}`;
  await lockSlots.acquire();
  try {
    return await client.begin(async (lockTx) => {
      const [row] = await lockTx<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS locked`;
      if (row?.locked !== true) throw new WebhookEventBusyError(providerId, eventId);
      return fn();
    });
  } finally {
    lockSlots.release();
  }
}

/** The audit actor of a provider's webhook event: `system`, label `payment-webhook:<provider>`. */
export function paymentWebhookActor(providerId: PaymentProviderId): PaymentActor {
  return { actor: 'system', actorLabel: `payment-webhook:${providerId}` };
}

/**
 * Applies one verified, first-seen event to the payment records (P5 guards
 * throughout). Returns what the caller notifies about, or null.
 *
 * Async providers confirm their own operations: a capture or cancel applies
 * only to the record operation with the same provider reference
 * (`pending_operation_ref`), so a foreign or out-of-order
 * event changes nothing. An event that arrives before the service recorded
 * its own request (a webhook faster than the database write) still moves an
 * open hold to the reported outcome; the service's later write then finds
 * the record moved on and leaves it.
 */
/**
 * True, logged at error, when an event's amount is in another currency than
 * its payment record. Only the provider can send one (Adyen's HMAC covers
 * the amount and currency), so it means a misconfigured merchant account or
 * a provider fault; the event changes nothing.
 */
function currencyMismatch(
  record: { id: number; currency: string },
  event: { eventId: string; currency?: string },
  ctx: PaymentContext,
): boolean {
  if (event.currency == null) return false;
  if (record.currency.toUpperCase() === event.currency.toUpperCase()) return false;
  ctx.logger.error(
    {
      paymentRecordId: record.id,
      eventId: event.eventId,
      recordCurrency: record.currency,
      eventCurrency: event.currency,
    },
    'Payment webhook amount is in another currency than the record; event not applied',
  );
  return true;
}

export async function applyPaymentEvent(
  providerId: PaymentProviderId,
  event: NormalizedPaymentEvent,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | PaymentWebhookNotice[] | null> {
  switch (event.type) {
    case 'payment.failed': {
      const record = await findByPaymentId(providerId, event.paymentId);
      if (record == null) {
        return (
          (await refusedByReference(providerId, event, ctx)) ??
          takenRefused(await findTaken(providerId, event), chargeReport(event), event.reason, ctx)
        );
      }
      const reason =
        event.reason != null
          ? `${label(providerId)} webhook: ${event.reason.slice(0, 480)}`
          : `${label(providerId)} webhook: ${event.providerType ?? event.type}`;
      // Terminal states are sticky (P5): a failure never overwrites a
      // captured, refunded, cancelled or failed record.
      if (await markOpenPaymentFailed(record.id, reason, record.status, ctx)) {
        ctx.logger.info(
          { paymentId: event.paymentId, reason: event.reason },
          'Payment marked as failed via webhook',
        );
        return changed(record.id);
      }
      const asked = await takenRefused(record, chargeReport(event), event.reason, ctx);
      if (asked != null) return asked;
      ctx.logger.info(
        { paymentId: event.paymentId, status: record.status },
        'Payment failure webhook ignored: record is in a terminal state',
      );
      return null;
    }
    case 'payment.refunds_changed': {
      const record = await findByChargePaymentId(providerId, event.paymentId);
      if (record == null) return null;
      // No answer throws: the event id is forgotten and the provider delivers it again.
      const provider = await ctx.registry.getPaymentProvider(providerId);
      const read = await readRefunds(record.id, [event.paymentId], provider, ctx);
      if (read == null) return null;
      ctx.logger.info(
        {
          paymentId: event.paymentId,
          status: read.record.status,
          refundedAmount: read.record.refundedAmountCents,
          changed: read.changes.length,
        },
        'Refunds read after a webhook',
      );
      return refundNotices(read, { unasked: false });
    }
    case 'payment.refunded':
    case 'payment.refund_failed': {
      let record = await findByChargePaymentId(providerId, event.paymentId);
      let charged: PaymentWebhookNotice[] | null = null;
      if (record == null) {
        const named = await refundedByReference(providerId, event, ctx);
        if (named == null || named.kind === 'unknown_refund') return named;
        record = named.record;
        charged = [named];
      }
      if (currencyMismatch(record, event, ctx)) return null;
      const failed = event.type === 'payment.refund_failed';
      const refund = {
        refundId: event.operationRef ?? event.refundId,
        paymentId: event.paymentId,
        amountCents: event.amountCents,
        state: failed ? ('failed' as const) : ('succeeded' as const),
      };
      const recorded = await recordReportedRefund(record.id, refund, ctx);
      if (recorded == null) return null;
      const log = {
        paymentRecordId: record.id,
        refundId: refund.refundId,
        status: recorded.record.status,
        refundedAmount: recorded.record.refundedAmountCents,
      };
      if (recorded.changes.length === 0) {
        ctx.logger.info(log, 'Refund webhook ignored: the refund is in this state or a later one');
        return charged;
      }
      if (failed) {
        ctx.logger.warn(
          { ...log, reason: event.reason },
          'Refund failed at the provider; the amount stays refundable',
        );
      } else if (recorded.record.refundedAmountCents < succeededCents(recorded.record)) {
        ctx.logger.error(
          log,
          'Refund confirmed by the provider for a record that cannot take it; check the payment',
        );
        return charged;
      } else {
        ctx.logger.info(log, 'Refund confirmed via webhook');
      }
      return [
        ...(charged ?? []),
        ...refundNotices(recorded, {
          unasked: true,
          reason: event.type === 'payment.refund_failed' ? event.reason : null,
        }),
      ];
    }
    case 'payment.captured': {
      const record = await findByChargePaymentId(providerId, event.paymentId);
      if (record == null || currencyMismatch(record, event, ctx)) return null;
      const ref = event.operationRef;
      await takenConfirmed(record, {
        of: 'capture',
        paymentId: event.paymentId,
        ref: ref ?? null,
      });
      if (ref != null && (await confirmOperation(record.id, 'capture', ref))) {
        ctx.logger.info(
          { paymentRecordId: record.id, operationRef: ref },
          'Capture confirmed via webhook',
        );
        return captureConfirmed(record.id);
      }
      if (record.status === 'pre_authorized' && record.providerPaymentId === event.paymentId) {
        // The confirmation came before the capture was recorded (or the
        // capture was made in the provider's dashboard): it is final.
        if (
          await markCaptured(
            record.id,
            {
              capturedCents: event.amountCents,
              failureReason: null,
              confirmedRef: ref ?? null,
            },
            ctx,
          )
        ) {
          ctx.logger.info(
            { paymentRecordId: record.id, amountCents: event.amountCents },
            'Hold captured via webhook',
          );
          return withInvoiceNotice(await captureConfirmed(record.id));
        }
      }
      const { status } = record;
      if (
        (status === 'failed' || status === 'cancelled') &&
        record.providerPaymentId === event.paymentId
      ) {
        // Recorded as failed without an answer of the provider, or released after an operator
        // said that it was not captured: the money was taken.
        const corrected = await correctFailedPayment(
          record.id,
          { capturedCents: event.amountCents, operationRef: ref ?? null, fromStatus: status },
          ctx,
        );
        if (corrected != null) {
          ctx.logger.warn(
            { paymentRecordId: record.id, amountCents: event.amountCents },
            'A payment recorded as failed was captured at the provider; record corrected',
          );
          return withInvoiceNotice({ kind: 'capture_confirmed', record: corrected });
        }
      }
      ctx.logger.info(
        { paymentRecordId: record.id, status: record.status, operationRef: ref },
        'Capture webhook ignored: no matching pending capture',
      );
      return null;
    }
    case 'payment.capture_failed': {
      const record = await findByChargePaymentId(providerId, event.paymentId);
      if (record == null) return null;
      const reason = `${label(providerId)} capture failed${event.reason != null ? `: ${event.reason.slice(0, 450)}` : ''}`;
      const ref = event.operationRef;
      if (ref != null) {
        const failed = await failPendingCapture(record.id, ref, reason, ctx);
        if (failed != null) {
          ctx.logger.warn(
            { paymentRecordId: record.id, operationRef: ref, reason: event.reason },
            'Capture failed via webhook; the payment is not collected',
          );
          const amountCents = (record.capturedAmountCents ?? 0) - (failed.capturedAmountCents ?? 0);
          return {
            kind: 'capture_failed',
            record: failed,
            reason: event.reason,
            ...(failed.status === 'failed' ? {} : { amountCents }),
          };
        }
      }
      if (record.status === 'pre_authorized' && record.providerPaymentId === event.paymentId) {
        // The failure came before the capture was recorded.
        if (await markHoldFailed(record.id, reason, ctx, ref ?? null)) {
          const failed = await findRecord(record.id);
          if (failed != null)
            return { kind: 'capture_failed', record: failed, reason: event.reason };
        } else {
          // The capture was recorded at this moment: it is not an open hold any more.
          return applyPaymentEvent(providerId, event, ctx);
        }
      }
      const report = { of: 'capture', paymentId: event.paymentId, ref: ref ?? null } as const;
      const asked = await takenRefused(record, report, event.reason, ctx);
      if (asked != null) return asked;
      // A failed capture of a refunded record, or of a top-up, needs a person.
      const level = record.status === 'failed' ? 'info' : 'error';
      ctx.logger[level](
        {
          paymentRecordId: record.id,
          paymentId: event.paymentId,
          status: record.status,
          operationRef: ref,
          pendingOperationRef: record.pendingOperationRef,
          refundedAmountCents: record.refundedAmountCents,
        },
        'Capture failure webhook not applied: no matching capture of an unrefunded record',
      );
      return null;
    }
    case 'payment.cancelled': {
      const record = await findByChargePaymentId(providerId, event.paymentId);
      if (record == null) return null;
      const ref = event.operationRef;
      if (event.expired !== true && ref != null) {
        if (await confirmOperation(record.id, 'cancel', ref)) {
          ctx.logger.info(
            { paymentRecordId: record.id, operationRef: ref },
            'Cancel confirmed via webhook',
          );
          return changed(record.id);
        }
      }
      // The provider ended the authorisation without a request of ours
      // (expiry, a technical cancel, a cancel in its dashboard). No driver
      // notification: the hold just lapsed.
      if (record.providerPaymentId === event.paymentId) {
        const reason =
          event.expired === true
            ? `${label(providerId)} authorisation expired`
            : `${label(providerId)} cancelled the authorisation`;
        if (await markAuthorisationEnded(record.id, reason, ctx)) {
          ctx.logger.info(
            { paymentRecordId: record.id, expired: event.expired === true },
            'Authorisation ended by the provider',
          );
          return changed(record.id);
        }
      }
      ctx.logger.info(
        { paymentRecordId: record.id, status: record.status, operationRef: ref },
        'Cancellation webhook ignored: no open hold or matching cancel',
      );
      return null;
    }
    case 'payment.cancel_failed': {
      const record = await findByChargePaymentId(providerId, event.paymentId);
      if (record == null) return null;
      const ref = event.operationRef;
      if (ref != null && (await confirmOperation(record.id, 'cancel', ref))) {
        // The record stays cancelled: nothing was captured and the
        // authorisation lapses by itself; until then the card stays held.
        ctx.logger.error(
          { paymentRecordId: record.id, operationRef: ref, reason: event.reason },
          'Cancel of the hold failed at the provider; the authorisation stays until it expires',
        );
        return changed(record.id);
      }
      ctx.logger.info(
        { paymentRecordId: record.id, operationRef: ref },
        'Cancel failure webhook ignored: no matching pending cancel',
      );
      return null;
    }
    case 'payment.authorized':
      return applyAuthorisation(providerId, event, ctx);
    case 'payment.disputed': {
      ctx.logger.warn(
        { paymentId: event.paymentId, disputeId: event.disputeId, reason: event.reason },
        'Payment dispute created',
      );
      const record = await findByChargePaymentId(providerId, event.paymentId);
      if (record == null) return null;
      return { kind: 'disputed', record, disputeId: event.disputeId, reason: event.reason };
    }
    case 'payout_account.updated': {
      // The payload is never trusted: the account is read back from the
      // provider. A read failure throws, so the provider retries the event.
      const updated = await refreshPayoutAccountById(event.accountId, ctx);
      if (updated === 0) {
        ctx.logger.info(
          { accountId: event.accountId },
          'Payout account event for an account no site uses',
        );
      } else {
        ctx.logger.info({ accountId: event.accountId, updated }, 'Payout account status refreshed');
      }
      return null;
    }
    case 'payment.adjusted':
      return applyAdjustment(providerId, event, ctx);
    case 'ignored':
      ctx.logger.debug({ type: event.providerType }, 'Unhandled webhook event type');
      return null;
  }
}

/** Adds that the session is on an invoice, so its payment is collected twice. */
async function withInvoiceNotice(
  notice: PaymentWebhookNotice | null,
): Promise<PaymentWebhookNotice | PaymentWebhookNotice[] | null> {
  if (notice == null || !(await isSessionOnInvoice(notice.record.sessionId))) return notice;
  return [notice, { kind: 'paid_twice', record: notice.record }];
}

/** An open top-up whose payment the provider names now, matched on its key. */
async function topUpByReference(
  providerId: PaymentProviderId,
  key: string,
  paymentId: string,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | 'none' | 'moved_on'> {
  const open = key === '' ? null : await findByOpenCallKey(providerId, key);
  if (open?.openCall?.operation !== 'top_up') return 'none';
  const row = await recordTopUpCharged(open, open.openCall, paymentId, ctx);
  if (row == null) return 'moved_on';
  ctx.logger.info({ paymentRecordId: open.id, paymentId }, 'Top-up confirmed via webhook');
  // The process that just asked tells the driver itself.
  const asking = Date.now() - new Date(open.openCall.triedAt).getTime() < OPEN_CALL_RETRY_AFTER_MS;
  // A retry changes the record only: the driver heard about the payment before.
  return asking || open.openCall.request.askedBy !== 'settlement'
    ? { kind: 'record_changed', record: row }
    : { kind: 'session_paid', record: row, amountCents: row.capturedAmountCents ?? 0 };
}

/** Whether a charge was asked in the last minutes, so its answer can still be on its way. */
function askedJustNow(at: Date | string | undefined): boolean {
  return at != null && Date.now() - new Date(at).getTime() < OPEN_CALL_RETRY_AFTER_MS;
}

/**
 * A refund of a payment the CSMS does not know, with the reference the payment
 * was asked with. It proves that the payment was made: an open top-up is
 * recorded with it. The amount of a fee or re-bill is not in the event. An
 * event is refused only while its charge was asked in the last minutes: the
 * provider holds back every other event of the endpoint until it is taken.
 * Else operators are told. Not ours: ignored (null).
 */
async function refundedByReference(
  providerId: PaymentProviderId,
  event: Extract<NormalizedPaymentEvent, { type: 'payment.refunded' | 'payment.refund_failed' }>,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | null> {
  const { merchantReference: key, paymentId } = event;
  if (key == null) return null;
  const topUp = await topUpByReference(providerId, key, paymentId, ctx);
  if (topUp === 'moved_on') {
    const open = await findByOpenCallKey(providerId, key);
    if (askedJustNow(open?.openCall?.triedAt)) {
      throw new PaymentProviderUnavailableError('The refunded top-up is being recorded');
    }
  } else if (topUp !== 'none') return topUp;
  const waiting = await findChargeByKey(providerId, key);
  if (waiting?.status === 'pending' && askedJustNow(waiting.updatedAt)) {
    throw new PaymentProviderUnavailableError('The refunded charge is not confirmed yet');
  }
  const record = waiting ?? (await findByTopUpKey(providerId, key));
  if (record == null) return null;
  ctx.logger.warn(
    { paymentRecordId: record.id, paymentId, refundId: event.refundId },
    'Refund of a payment without an answer; check it at the payment provider',
  );
  return { kind: 'unknown_refund', record };
}

/**
 * A charge the provider reports with the reference it was asked with: the key
 * of a top-up, a reservation fee or a session re-bill whose answer was lost.
 * The answer the CSMS never got (or took for a failure) is recorded now.
 */
async function chargedByReference(
  providerId: PaymentProviderId,
  event: Extract<NormalizedPaymentEvent, { type: 'payment.authorized' }>,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | null> {
  const { merchantReference: key, paymentId, amountCents } = event;
  const topUp = await topUpByReference(providerId, key, paymentId, ctx);
  if (topUp !== 'none') return topUp === 'moved_on' ? null : topUp;
  const waiting = await findChargeByKey(providerId, key);
  if (waiting == null) {
    // An operator said that this top-up was not taken; the provider says that it was.
    const known = await findByTopUpKey(providerId, key);
    const late =
      known == null ? null : await recordLateTopUp(known.id, key, { paymentId, amountCents }, ctx);
    if (late == null) return null;
    ctx.logger.warn(
      { paymentRecordId: late.id, paymentId, amountCents },
      'A top-up an operator closed as not taken was charged at the provider; recorded',
    );
    return { kind: 'paid_twice', record: late };
  }
  if (waiting.status === 'pending') {
    if (
      !(await markChargeCaptured(waiting.id, { provider: providerId, paymentId, amountCents }, ctx))
    )
      return null;
  } else if (
    (await correctFailedPayment(waiting.id, { capturedCents: amountCents, paymentId }, ctx)) == null
  ) {
    return null;
  }
  ctx.logger.info({ paymentRecordId: waiting.id, paymentId }, 'Charge confirmed via webhook');
  return changed(waiting.id);
}

/** A refusal of a fee or re-bill charge that had no result yet, matched on its key. */
async function refusedCharge(
  providerId: PaymentProviderId,
  key: string,
  event: Extract<NormalizedPaymentEvent, { type: 'payment.failed' }>,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | null> {
  const waiting = await findChargeByKey(providerId, key);
  if (waiting?.status !== 'pending') return null;
  const reason = event.reason ?? `${label(providerId)} refused it`;
  if (!(await markChargeFailed(waiting.id, reason, ctx))) return null;
  ctx.logger.info({ paymentRecordId: waiting.id }, 'Charge refused via webhook');
  return changed(waiting.id);
}

function chargeReport(
  event: Extract<NormalizedPaymentEvent, { type: 'payment.failed' | 'payment.authorized' }>,
): ProviderReport {
  return { of: 'charge', paymentId: event.paymentId, key: event.merchantReference ?? null };
}

/** The payment a refused charge may be the "taken" one of: by its payment, else by its key. */
async function findTaken(
  providerId: PaymentProviderId,
  event: Extract<NormalizedPaymentEvent, { type: 'payment.failed' }>,
): Promise<PaymentRecord | null> {
  const record = await findByChargePaymentId(providerId, event.paymentId);
  if (record != null || event.merchantReference == null) return record;
  return findByTakenKey(providerId, event.merchantReference);
}

/** A refusal of what an operator recorded as taken: the operator is asked again. Else null. */
async function takenRefused(
  record: PaymentRecord | null,
  report: ProviderReport,
  reason: string | null,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | null> {
  if (record == null || takenAnswers(record.metadata).length === 0) return null;
  const asked = await noteTakenRefused(record.id, report, reason ?? '');
  if (asked == null) return null;
  ctx.logger.warn(
    { paymentRecordId: record.id, paymentId: report.paymentId, reason },
    'The provider refused a request an operator had recorded as taken; an operator has to look at it',
  );
  return { kind: 'taken_refused', record: asked };
}

/** The success of what an operator recorded as taken: nothing is to ask any more. */
async function takenConfirmed(record: PaymentRecord, report: ProviderReport): Promise<boolean> {
  if (takenAnswers(record.metadata).length === 0) return false;
  return (await noteTakenConfirmed(record.id, report)) != null;
}

/** A refusal of an open top-up, matched on its key (`chargedByReference`). */
async function refusedByReference(
  providerId: PaymentProviderId,
  event: Extract<NormalizedPaymentEvent, { type: 'payment.failed' }>,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | null> {
  const key = event.merchantReference;
  if (key == null) return null;
  const open = await findByOpenCallKey(providerId, key);
  if (open?.openCall?.operation !== 'top_up') return refusedCharge(providerId, key, event, ctx);
  const row = await markTopUpDeclined(
    open.id,
    open.openCall.key,
    topUpDeclinedReason(open.openCall, event.reason ?? `${label(providerId)} refused it`),
  );
  if (row == null) return null;
  ctx.logger.info({ paymentRecordId: open.id }, 'Top-up refused via webhook');
  return { kind: 'record_changed', record: row };
}

/**
 * An authorisation the provider reports. A known payment is already
 * recorded (its own write came first). A guest checkout whose shopper
 * finished 3DS at the issuer but never returned is attached to its waiting
 * session, or cancelled when the session is gone (key `cancel_<paymentId>`). A top-up, fee or
 * re-bill charge whose answer was
 * lost is recorded by its key (`chargedByReference`). Other references
 * (session holds, card saves) are recorded by the request that made them.
 */
async function applyAuthorisation(
  providerId: PaymentProviderId,
  event: Extract<NormalizedPaymentEvent, { type: 'payment.authorized' }>,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | null> {
  const record = await findByChargePaymentId(providerId, event.paymentId);
  const answered = record ?? (await findByTakenKey(providerId, event.merchantReference));
  if (answered != null && (await takenConfirmed(answered, chargeReport(event)))) {
    return changed(answered.id);
  }
  if (record != null) return null;
  const reference = event.merchantReference;
  const charged = await chargedByReference(providerId, event, ctx);
  if (charged != null) return charged;
  if (!reference.startsWith(GUEST_REFERENCE_PREFIX)) return null;
  const sessionToken = reference.slice(GUEST_REFERENCE_PREFIX.length);
  const attached = await attachGuestAuthorisation({
    provider: providerId,
    sessionToken,
    paymentId: event.paymentId,
  });
  if (attached === 'attached') {
    ctx.logger.info(
      { sessionToken, paymentId: event.paymentId },
      'Guest authorisation attached via webhook',
    );
    return null;
  }
  if (attached === 'other_session') {
    ctx.logger.error(
      { sessionToken, paymentId: event.paymentId },
      'Guest authorisation is on another guest session; not attached, check the payment',
    );
    return null;
  }
  if (attached !== 'orphan') return null;
  try {
    const provider = await ctx.registry.getPaymentProvider(providerId);
    await provider.cancelHold({
      paymentId: event.paymentId,
      merchantReference: reference,
      idempotencyKey: cancelKey(event.paymentId),
    });
    ctx.logger.warn(
      { sessionToken, paymentId: event.paymentId },
      'Orphan guest authorisation cancelled',
    );
  } catch (err) {
    // The authorisation lapses by itself (P9 fail open).
    ctx.logger.warn(
      { err, sessionToken, paymentId: event.paymentId },
      'Failed to cancel an orphan guest authorisation; it expires by itself',
    );
  }
  return null;
}

/**
 * The result of an authorisation adjustment (P10 Part D). It settles the
 * session hold whose adjustment it answers (`matchPendingAdjustment`): a
 * raised hold captures the final cost, a refused one captures the hold and
 * charges the rest as a top-up. Any other adjustment event (a foreign
 * reference, a hold already settled) changes nothing.
 */
async function applyAdjustment(
  providerId: PaymentProviderId,
  event: Extract<NormalizedPaymentEvent, { type: 'payment.adjusted' }>,
  ctx: PaymentContext,
): Promise<PaymentWebhookNotice | null> {
  const record = await findByChargePaymentId(providerId, event.paymentId);
  if (record == null || currencyMismatch(record, event, ctx)) return null;
  const ref = event.operationRef;
  const matched =
    ref != null && record.providerPaymentId === event.paymentId
      ? await matchPendingAdjustment(record.id, ref)
      : null;
  if (matched == null) {
    ctx.logger.info(
      { paymentRecordId: record.id, status: record.status, operationRef: ref },
      'Adjustment webhook ignored: no matching pending adjustment',
    );
    return null;
  }
  if (event.success) {
    ctx.logger.info(
      { paymentRecordId: record.id, authorizedCents: event.authorizedCents, operationRef: ref },
      'Authorisation adjusted via webhook; capturing the final cost',
    );
  } else {
    ctx.logger.warn(
      { paymentRecordId: record.id, operationRef: ref },
      'Authorisation adjustment refused; capturing the hold and charging the rest as a top-up',
    );
  }
  const outcome = await settleAdjustedHold(
    matched,
    { success: event.success, authorizedCents: event.authorizedCents },
    ctx,
  );
  if (outcome.mode !== 'card') return null;
  const now = await findRecord(record.id);
  if (now == null) return null;
  switch (outcome.status) {
    case 'captured':
      return { kind: 'session_paid', record: now, amountCents: outcome.capturedCents };
    case 'failed':
      return { kind: 'capture_failed', record: now, reason: outcome.reason };
    case 'cancelled':
    case 'adjusting':
    case 'unconfirmed':
      return { kind: 'record_changed', record: now };
  }
}

/** The record as it is now, after the provider confirmed its capture. */
async function captureConfirmed(recordId: number): Promise<PaymentWebhookNotice | null> {
  const record = await findRecord(recordId);
  return record != null ? { kind: 'capture_confirmed', record } : null;
}

/** The record as it is now, for the operator UI refresh. */
async function changed(recordId: number): Promise<PaymentWebhookNotice | null> {
  const record = await findRecord(recordId);
  return record != null ? { kind: 'record_changed', record } : null;
}
