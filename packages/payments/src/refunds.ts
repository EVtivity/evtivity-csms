// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isRefundablePayment } from '@evtivity/lib/record-status';
import { db } from '@evtivity/database';
import type { OpenRefundCall, RefundPart } from '@evtivity/database';
import type { PaymentContext } from './context.js';
import {
  PaymentDeclinedError,
  PaymentProviderNotConfiguredError,
  PaymentProviderUnavailableError,
} from './errors.js';
import {
  keyKeptHours,
  refundKey,
  reservationFeeKey,
  terminalRefundKey,
} from './idempotency-keys.js';
import { lookUpNow } from './payment-checks.js';
import { pinnedProvider } from './pinning.js';
import {
  callErrorOutcome,
  callFailure,
  isNoAnswer,
  isProviderRefusal,
  isMissing,
} from './provider-failure.js';
import type { ProviderFailure } from './provider-failure.js';
import {
  creditPrepaidRefund,
  findRecord,
  findSessionRecord,
  inPaymentTransaction,
  lockRecord,
  lockSessionRecord,
  recordRefunds,
} from './payment-records.js';
import type { PaymentRecord, PaymentTxAudit, RecordedRefunds } from './payment-records.js';
import { refundableCents } from '@evtivity/lib/payment-refundable';
import { answered, withEarlierParts } from './refund-answers.js';
import type { RefundResult } from './refund-answers.js';
import { refundRefusals } from './refund-list.js';
import type { ReportedRefund } from './refund-list.js';
import { claimRefundRequest, refundOfRequest, RefundRequestIdReused } from './refund-requests.js';
import { showTerminalRefunds, terminalRefundSource } from './terminal-payments.js';
import { allocateRefund, paymentCharges, unlistedTopUpCents } from './top-ups.js';
import type { PaymentCharge } from './top-ups.js';
import type { PaymentWebhookNotice } from './webhooks.js';
import type { PaymentProvider, RefundAnswer, RefundInput } from './types.js';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * What is refunded: a session's payment record, or a reservation
 * cancellation or no-show fee record by its id.
 */
export type RefundTarget = { sessionId: string } | { feeRecordId: number };

export type RefundRequest = RefundTarget & {
  /** The operator confirmed that a prepaid refund goes to an inactive or expired RFID card. */
  acceptUnusableCard?: boolean;
  /** Default: everything still refundable. */
  amountCents?: number;
  /** Stored as `last_actor_user_id` when given. */
  actorUserId?: string | null;
  /** Stored as `last_action_reason` when given. */
  actionReason?: (full: boolean) => string | null;
  /**
   * The caller's id of this request. Sent again with the same amount and `reason` it answers with
   * the refund it made; without one, a repeat of a recorded refund is a new refund.
   */
  requestId?: string;
  /** The reason as the caller sent it, bound to `requestId`. */
  reason?: string | null;
};

/** One provider refund of a refund request. */
export interface ChargeRefund {
  paymentId: string;
  kind: 'hold' | 'top_up';
  amountCents: number;
  /** The provider's refund id (async providers: the reference its webhook confirms). */
  refundId: string;
  /** `pending` until an async provider confirms it by webhook. */
  state: 'succeeded' | 'pending';
}

export type RefundOutcome =
  | {
      status: 'refunded';
      record: PaymentRecord;
      /** Refunded and confirmed by the provider now. */
      refundedNowCents: number;
      /** Accepted by an async provider, confirmed later by webhook. */
      pendingCents: number;
      /** `pending` when the provider confirms the refund later (the total is not raised yet). */
      refundStatus: 'succeeded' | 'pending';
      full: boolean;
      /** Set when an earlier request made this refund: whoever that told is not told again. */
      repeated?: true;
      /** The provider refunds made, the hold charge first, then each top-up. */
      refunds: ChargeRefund[];
    }
  /**
   * An async capture is not confirmed yet (refuse until it
   * is), or an earlier call of this payment has no known outcome yet.
   */
  | {
      status: 'operation_pending';
      operation: 'capture' | 'cancel' | 'adjust' | 'top_up' | 'refund' | 'check';
    }
  /** The request id made a refund of another payment, amount or reason. Nothing changed. */
  | { status: 'request_id_reused' }
  /** A fee target that does not exist or is not a reservation fee record. */
  | { status: 'not_found' }
  | { status: 'no_captured_payment' }
  | { status: 'missing_payment_id' }
  /** The RFID card a prepaid session was debited from holds no prepaid balance any more. */
  | { status: 'prepaid_balance_gone' }
  /** That RFID card belongs to another driver now: the money is not theirs. */
  | { status: 'prepaid_card_moved' }
  /** That RFID card cannot be used now; `acceptUnusableCard` refunds to it anyway. */
  | {
      status: 'prepaid_card_unusable';
      card: { idToken: string; state: 'inactive' | 'revoked' | 'expired' };
    }
  | { status: 'nothing_refundable'; remainingCents: number }
  | {
      status: 'exceeds_remaining';
      remainingCents: number;
      requestedCents: number;
      /** The record's currency, for the message. */
      currency: string;
    }
  | {
      /**
       * The refund reaches a top-up whose payment id was never stored (a
       * retry top-up before v0.1.37). Up to `refundableCents` can be refunded
       * here; the operator refunds the rest in the provider's dashboard.
       */
      status: 'top_up_unknown';
      refundableCents: number;
      unlistedCents: number;
      currency: string;
    }
  | { status: 'not_configured'; providerId: string }
  /**
   * The provider refused the refund or did not answer. `refundedCents` is what
   * earlier charges of the payment were refunded in this request (0: nothing).
   */
  | (ProviderFailure & { refundedCents: number; currency: string });

/** A refund that is on the record as its open call, not asked yet (or again). */
interface StoredRefund {
  status: 'stored';
  recordId: number;
  plan: RefundPlan;
  again: boolean;
  /** Parts an earlier try of the same request made. */
  earlier?: RefundPart[];
}

/**
 * Refunds a captured payment through the provider it is pinned to: a
 * session's record (operator route and support cases) or a reservation
 * cancellation or no-show fee record (operator fee refund route), with the
 * same rules and keys. The record is locked for the refund so a concurrent
 * refund cannot read a stale refunded total.
 *
 * A session paid as hold capture plus top-ups (`top-ups.ts`) is refunded per
 * charge: the hold charge first, then each top-up in order, each up to what
 * it has not refunded yet, one provider refund per charge. The request key
 * `refund_<paymentId>_<refundedSoFar>_<amount>_<ledgerEntries>` (P7,
 * `refundKey`; the hold's payment id) is the hold charge's idempotency key
 * and `<key>_topup_<n>` that of top-up n, so a retried request reuses the
 * provider refunds while a later partial refund, or a request after a failed
 * refund, gets new keys because the refunded total or the ledger changed. A
 * payment without top-ups makes the single hold refund it always did.
 *
 * A prepaid session is refunded to the balance of its RFID card, in the same
 * transaction as the record, without a provider.
 *
 * Every refund goes into the `provider_refunds` list, from which the refunded
 * amounts and the status follow (`recordRefunds`). An async provider (Adyen)
 * accepts a refund and confirms it by webhook: it is listed as `pending`
 * (`refundStatus: 'pending'`), counts as refunded for the next request, and
 * raises the refunded amount only once it is confirmed. A record with an unconfirmed capture is refused
 * (`operation_pending`).
 *
 * A provider that refuses or does not answer gives `provider_refused` or
 * `provider_unavailable`; any other error throws. When it fails on a later
 * charge after earlier charges were refunded, the refunds made are recorded
 * first (P4: the record matches the provider) and `refundedCents` names them.
 */
export async function refundPaymentRecord(
  request: RefundRequest,
  ctx: PaymentContext,
): Promise<RefundOutcome> {
  try {
    return await refundOnce(request, ctx);
  } catch (err) {
    if (err instanceof RefundRequestIdReused) return { status: 'request_id_reused' };
    if (err instanceof PaymentProviderNotConfiguredError) {
      return { status: 'not_configured', providerId: err.providerId };
    }
    throw err;
  }
}

async function refundOnce(request: RefundRequest, ctx: PaymentContext): Promise<RefundOutcome> {
  await lookUpTarget(request, ctx);
  // The refund is stored and committed before the provider is asked (P4): a
  // process that dies after the answer leaves it for the settlement job.
  const planned = await inPaymentTransaction(
    ctx,
    async (tx, ctx): Promise<RefundResult | StoredRefund> => {
      let locked: PaymentRecord | null;
      if ('feeRecordId' in request) {
        locked = await lockRecord(tx, request.feeRecordId);
        if (locked == null || locked.chargeType === 'session') return { status: 'not_found' };
      } else {
        locked = await lockSessionRecord(tx, request.sessionId);
      }
      if (locked == null) return { status: 'no_captured_payment' };
      // Before every other check: the refund it made may be why one of them fails now.
      const made = await refundOfRequest(tx, locked.id, request);
      if (made != null) return repeatedRefund(tx, locked, made, ctx);
      if (!isRefundablePayment(locked.status)) return { status: 'no_captured_payment' };
      const paymentId = locked.providerPaymentId;
      // A prepaid session has no payment at a provider: it goes back to the balance.
      const prepaid = locked.paymentSource === 'prepaid';
      if (paymentId == null && !prepaid) return { status: 'missing_payment_id' };
      // A refund of a capture the provider may still fail would refund money
      // never taken (O3).
      if (locked.pendingOperation != null) {
        return { status: 'operation_pending', operation: locked.pendingOperation };
      }
      // A stopped refund may have been made. A provider that lists its refunds says
      // so: what was made is recorded, and the rest is closed. Then the request
      // counts as if nothing was open. The same amount again is the same refund.
      let stopped = false;
      if (locked.openCall?.operation === 'refund' && locked.openCall.stoppedAt != null) {
        const { request: plan } = locked.openCall;
        const source = await refundSource(tx, locked, ctx);
        const same = (request.amountCents ?? refundableCents(locked)) === plan.amountCents;
        stopped = source.listRefunds != null && same;
        if (source.listRefunds != null && !same) {
          const refunds: ReportedRefund[] = [];
          const allOf = [...new Set(plan.pieces.map((p) => p.paymentId))];
          try {
            for (const id of allOf) refunds.push(...((await readCharge(source, id)) ?? []));
          } catch (err) {
            return { ...callFailure(err), refundedCents: 0, currency: locked.currency };
          }
          const read = await recordRefunds(tx, locked, { refunds, allOf, openCall: null }, ctx);
          locked = read.record;
        }
      }
      const open = locked.openCall;
      const captured = locked.capturedAmountCents ?? 0;
      const remaining = refundableCents(locked);
      if (open != null && (open.stoppedAt == null || stopped)) {
        if (open.operation !== 'refund') {
          return { status: 'operation_pending', operation: open.operation };
        }
        const asked = open.request.amountCents;
        if (!stopped && (request.amountCents ?? remaining + asked) !== asked) {
          return { status: 'operation_pending', operation: open.operation };
        }
        // The same refund again: its first answer was lost, so the same keys.
        if (stopped) await reopenRefund(tx, locked, open, ctx);
        await claimRefundRequest(tx, locked.id, request, open.request.pieces);
        return { status: 'stored', recordId: locked.id, plan: open.request, again: true };
      }
      const requested = request.amountCents ?? remaining;
      if (remaining <= 0) return { status: 'nothing_refundable', remainingCents: remaining };
      if (requested <= 0 || requested > remaining) {
        return {
          status: 'exceeds_remaining',
          remainingCents: remaining,
          requestedCents: requested,
          currency: locked.currency,
        };
      }

      if (paymentId == null) {
        const refundId = `prepaid_${String(locked.id)}_${String(locked.providerRefunds.length + 1)}`;
        const credited = await creditPrepaidRefund(
          tx,
          locked,
          { amountCents: requested, acceptUnusableCard: request.acceptUnusableCard === true },
          ctx,
        );
        if (credited.status !== 'credited') return credited;
        await claimRefundRequest(tx, locked.id, request, [
          { paymentId: 'prepaid', kind: 'hold', amountCents: requested, key: refundId },
        ]);
        const { record } = await recordRefunds(
          tx,
          locked,
          {
            refunds: [
              { refundId, paymentId: 'prepaid', amountCents: requested, state: 'succeeded' },
            ],
            actorUserId: request.actorUserId ?? null,
            actionReason: request.actionReason?.(requested === remaining) ?? null,
          },
          ctx,
        );
        return {
          status: 'refunded',
          record,
          refundedNowCents: requested,
          pendingCents: 0,
          refundStatus: 'succeeded',
          full: record.status === 'refunded',
          refunds: [
            {
              paymentId: 'prepaid',
              kind: 'hold',
              amountCents: requested,
              refundId,
              state: 'succeeded',
            },
          ],
        };
      }

      const unlistedCents = unlistedTopUpCents(locked);
      if (unlistedCents > 0 && requested > remaining - unlistedCents) {
        return {
          status: 'top_up_unknown',
          refundableCents: Math.max(0, remaining - unlistedCents),
          unlistedCents,
          currency: locked.currency,
        };
      }

      // Refunds a provider accepted but has not finished count as refunded here.
      const pendingOn = (id: string) =>
        locked.providerRefunds
          .filter((r) => r.state === 'pending' && r.paymentId === id)
          .reduce((sum, r) => sum + r.amountCents, 0);
      const keyParts = {
        refundedSoFarCents: captured - remaining,
        amountCents: requested,
        ledgerEntries: locked.providerRefunds.length,
        refusals: refundRefusals(locked),
      };
      const keyOf = (charge: PaymentCharge): string => {
        if (locked.paymentSource === 'terminal') return terminalRefundKey(paymentId, keyParts);
        return charge.kind === 'hold'
          ? refundKey(paymentId, keyParts)
          : refundKey(paymentId, keyParts, charge.number);
      };
      const charges = paymentCharges(locked).map((c) => ({
        ...c,
        refundedCents: c.refundedCents + pendingOn(c.paymentId),
      }));
      const plan: RefundPlan = {
        amountCents: requested,
        merchantReference: refundMerchantReference(request, locked),
        pieces: allocateRefund(charges, requested).map(({ charge, amountCents }) => ({
          paymentId: charge.paymentId,
          kind: charge.kind,
          amountCents,
          key: keyOf(charge),
        })),
        actorUserId: request.actorUserId ?? null,
        actionReason: request.actionReason?.(requested === remaining) ?? null,
      };
      // Nothing is stored for a provider that cannot be used now.
      await refundSource(tx, locked, ctx);
      const now = new Date().toISOString();
      const openCall: OpenRefundCall = {
        operation: 'refund',
        key: plan.pieces[0]?.key ?? '',
        requestedAt: now,
        triedAt: now,
        request: plan,
      };
      await recordRefunds(tx, locked, { refunds: [], openCall }, ctx);
      await claimRefundRequest(tx, locked.id, request, plan.pieces);
      return { status: 'stored', recordId: locked.id, plan, again: false };
    },
  );
  if (planned.status !== 'stored') return refundOutcome(planned, ctx);
  const asked = await askStoredRefund(planned.recordId, planned, ctx);
  return refundOutcome(asked.result, ctx);
}

/** Takes a stopped refund up again: it is asked with the same keys. */
async function reopenRefund(
  tx: Tx,
  locked: PaymentRecord,
  open: OpenRefundCall,
  ctx: PaymentTxAudit<PaymentContext>,
): Promise<void> {
  const openCall = { ...open };
  delete openCall.stoppedAt;
  delete openCall.missing;
  await recordRefunds(tx, locked, { refunds: [], openCall }, ctx);
}

/**
 * A request that was sent again. It never begins a refund: while its refund is open the same parts
 * are asked with their keys, afterwards the list says what became of them. A stopped one is asked
 * only at a provider that can say whether it was made.
 */
async function repeatedRefund(
  tx: Tx,
  locked: PaymentRecord,
  parts: RefundPart[],
  ctx: PaymentTxAudit<PaymentContext>,
): Promise<RefundResult | StoredRefund> {
  const open = locked.openCall;
  const keys = new Set(parts.map((p) => p.key));
  if (open?.operation !== 'refund' || !open.request.pieces.some((p) => keys.has(p.key))) {
    return answered(locked, parts);
  }
  const openKeys = new Set(open.request.pieces.map((p) => p.key));
  const earlier = parts.filter((p) => !openKeys.has(p.key));
  if (open.stoppedAt != null) {
    const source = await refundSource(tx, locked, ctx);
    if (source.listRefunds == null) {
      const lost = callFailure(new RefundLostError());
      const { currency } = locked;
      return withEarlierParts({ ...lost, refundedCents: 0, currency }, locked, earlier);
    }
    await reopenRefund(tx, locked, open, ctx);
  }
  return { status: 'stored', recordId: locked.id, plan: open.request, again: true, earlier };
}

/** Looks a payment of an earlier release up before it is refunded, instead of waiting for the job. */
async function lookUpTarget(target: RefundTarget, ctx: PaymentContext): Promise<void> {
  const record =
    'feeRecordId' in target
      ? await findRecord(target.feeRecordId)
      : await findSessionRecord(target.sessionId);
  if (record != null) await lookUpNow(record, ctx);
}

/**
 * Asks the refund stored on a record, under the record lock. `plan` is what the
 * caller asked for: when the open refund is gone meanwhile (a webhook brought
 * its result), the list says what became of it.
 */
async function askStoredRefund(
  recordId: number,
  asked: Pick<StoredRefund, 'plan' | 'again' | 'earlier'> | null,
  ctx: PaymentContext,
): Promise<PiecesResult> {
  return inPaymentTransaction(ctx, async (tx, ctx) => {
    const locked = await lockRecord(tx, recordId);
    const open = locked?.openCall;
    const asks = open?.stoppedAt == null || open.missing === true;
    if (locked != null && open?.operation === 'refund' && asks) {
      const pieces = await refundPieces(tx, locked, open, asked?.again ?? true, ctx);
      const record = pieces.recorded?.record ?? locked;
      return { ...pieces, result: withEarlierParts(pieces.result, record, asked?.earlier ?? []) };
    }
    return {
      result:
        locked == null || asked == null
          ? { status: 'no_captured_payment' }
          : answered(locked, [...(asked.earlier ?? []), ...asked.plan.pieces]),
      recorded: null,
      noAnswer: false,
    };
  });
}

/** The caller's outcome of a refund that failed after some of its charges were refunded. */
function refundOutcome(result: RefundResult, ctx: PaymentContext): RefundOutcome {
  if (result.status !== 'partially_failed') return result;
  ctx.logger.error(
    { err: result.failure, paymentRecordId: result.recordId, refunds: result.refunds },
    'Refund failed after earlier charges of the payment were refunded; those are recorded',
  );
  return {
    ...callFailure(result.failure),
    refundedCents: result.refunds.reduce((sum, r) => sum + r.amountCents, 0),
    currency: result.currency,
  };
}

type RefundPlan = OpenRefundCall['request'];

/** The outcome of a refund, and what it changed on the record. */
interface PiecesResult {
  result: RefundResult;
  recorded: RecordedRefunds | null;
  /** The provider did not answer at all (`isNoAnswer`). */
  noAnswer: boolean;
}

/** The provider a payment is refunded through: of card payments or of payment terminals. */
export interface RefundSource {
  refund(input: RefundInput): Promise<RefundAnswer>;
  /** Every refund of a charge, for a provider that can be asked. */
  listRefunds?: PaymentProvider['listRefunds'];
  /** Runs in the transaction that recorded refunds. */
  recorded?: (record: PaymentRecord) => Promise<void>;
}

async function refundSource(
  tx: Tx,
  locked: PaymentRecord,
  ctx: PaymentContext,
): Promise<RefundSource> {
  return locked.paymentSource === 'terminal'
    ? terminalRefundSource(tx, locked, ctx)
    : pinnedProvider(ctx.registry, locked.provider);
}

/** The refunds of one charge as the provider lists them, for `recordRefunds`. */
async function readCharge(
  source: Pick<RefundSource, 'listRefunds'>,
  paymentId: string,
): Promise<ReportedRefund[] | null> {
  const refunds = await source.listRefunds?.(paymentId);
  return refunds?.map((r) => ({ ...r, paymentId })) ?? null;
}

/**
 * Sends the pieces of a refund, each with its own key, and records what the
 * provider did, inside the caller's transaction with the record locked. A
 * piece without an answer leaves the refund as the record's open call with the
 * pieces not done yet, so a repeat (the operator's, or the settlement job's)
 * sends exactly those with the same keys. `open` is that call on a repeat: the
 * refunds of the charge are read first when the provider can be asked, and a
 * key it no longer keeps is never sent as a new refund.
 */
async function refundPieces(
  tx: Tx,
  locked: PaymentRecord,
  open: OpenRefundCall,
  again: boolean,
  ctx: PaymentTxAudit<PaymentContext>,
): Promise<PiecesResult> {
  const plan = open.request;
  let source: RefundSource;
  try {
    source = await refundSource(tx, locked, ctx);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) {
      const result: RefundResult = { status: 'not_configured', providerId: err.providerId };
      return { result, recorded: null, noAnswer: false };
    }
    throw err;
  }
  const reported: ReportedRefund[] = [];
  const allOf: string[] = [];
  // This key is over: a provider repeats a refusal for it, so the next refund needs a new one.
  let refused = false;

  async function ask(piece: RefundPlan['pieces'][number]): Promise<ReportedRefund> {
    const { paymentId, amountCents, key } = piece;
    if (again) {
      const read = await readCharge(source, paymentId);
      if (read != null) {
        reported.push(...read);
        allOf.push(paymentId);
        const found = read.find((r) => r.key === key);
        if (found != null) return found;
      }
      const askedAt = new Date(open.requestedAt).getTime();
      if (Date.now() - askedAt >= keyKeptHours(locked.provider) * 3_600_000) {
        if (read == null) throw new RefundLostError();
        // The key was never used at the provider: the next refund must not get it again.
        refused = true;
        throw new PaymentDeclinedError('The payment provider did not make the refund');
      }
    }
    const request = {
      paymentId,
      amountCents,
      currency: locked.currency,
      merchantReference: plan.merchantReference,
      idempotencyKey: key,
    };
    let answer: RefundAnswer;
    try {
      answer = await source.refund(request);
    } catch (err) {
      refused = isProviderRefusal(err);
      throw err;
    }
    const refundId = answer.state === 'pending' ? answer.operationRef : answer.refundId;
    if (answer.state === 'failed') {
      ctx.logger.warn(
        { paymentRecordId: locked.id, refundId, reason: answer.reason },
        'The payment provider could not carry out the refund',
      );
    }
    const refund = { refundId, paymentId, amountCents, state: answer.state, key };
    reported.push(refund);
    return refund;
  }

  const asked: Array<{ piece: RefundPlan['pieces'][number]; refundId: string }> = [];
  let failure: { error: unknown } | null = null;
  for (const piece of plan.pieces) {
    try {
      const { refundId, state } = await ask(piece);
      asked.push({ piece, refundId });
      if (state === 'failed') {
        throw new PaymentDeclinedError('The provider could not carry out the refund');
      }
    } catch (err) {
      failure = { error: err };
      break;
    }
  }

  const took = asked.length > 0;
  const recorded = await recordRefunds(
    tx,
    locked,
    {
      refunds: reported,
      allOf,
      openCall: failure == null ? null : openAfter(failure.error, open),
      refused,
      actorUserId: took ? plan.actorUserId : null,
      actionReason: took ? plan.actionReason : null,
    },
    ctx,
  );
  const { record, changes } = recorded;
  await source.recorded?.(record);

  // The list says what became of each refund: a webhook can know more than the
  // answer, which a provider repeats for the key.
  const isNew = new Set(changes.map((c) => c.entry.refundId));
  const refunds: ChargeRefund[] = [];
  let newCents = 0;
  for (const { piece, refundId } of asked) {
    const state = record.providerRefunds.find((r) => r.refundId === refundId)?.state;
    if (state == null || state === 'failed') {
      failure ??= {
        error: new PaymentDeclinedError('The provider could not carry out the refund'),
      };
      continue;
    }
    const { paymentId, kind, amountCents } = piece;
    refunds.push({ paymentId, kind, amountCents, refundId, state });
    if (state === 'succeeded' && isNew.has(refundId)) newCents += amountCents;
  }
  const noAnswer = failure != null && isNoAnswer(failure.error);
  const of = (result: RefundResult): PiecesResult => ({ result, recorded, noAnswer });
  const { currency } = locked;
  if (failure != null) {
    const { error } = failure;
    if (refunds.length > 0) {
      return of({
        status: 'partially_failed',
        failure: error,
        refunds,
        recordId: locked.id,
        currency,
      });
    }
    ctx.logger.warn(
      { err: error, paymentRecordId: locked.id },
      'The payment provider did not refund',
    );
    return of({ ...callFailure(error), refundedCents: 0, currency });
  }
  const pendingCents = refunds
    .filter((r) => r.state === 'pending')
    .reduce((sum, r) => sum + r.amountCents, 0);
  return of({
    status: 'refunded',
    record,
    refundedNowCents: newCents,
    pendingCents,
    refundStatus: pendingCents > 0 ? 'pending' : 'succeeded',
    // A webhook recorded the refund before this answer, and told of it.
    ...(newCents === 0 && pendingCents === 0 ? { repeated: true as const } : {}),
    full: record.status === 'refunded',
    refunds,
  });
}

/**
 * What stays open after a refund got no answer: nothing when the provider
 * refused it (`callErrorOutcome`, the one place that says so), else the whole
 * plan, of which `recordRefunds` takes the pieces the list holds. A request
 * the provider no longer answers at all is stopped.
 */
function openAfter(error: unknown, open: OpenRefundCall): OpenRefundCall | null {
  if (callErrorOutcome(error) === 'declined') return null;
  const now = new Date().toISOString();
  return {
    ...open,
    triedAt: now,
    ...(error instanceof RefundLostError ? { stoppedAt: now } : {}),
    // Looked up once a day from here, in case the key is right again.
    ...(isMissing(error) ? { stoppedAt: now, missing: true as const } : {}),
  };
}

/** A refund whose key the provider no longer keeps and that it cannot look up. */
class RefundLostError extends PaymentProviderUnavailableError {
  constructor() {
    super('The payment provider no longer keeps the refund request and cannot look it up');
    this.name = 'RefundLostError';
  }
}

/**
 * Asks an open refund again for the settlement job: the same pieces with the
 * same keys. The caller took the call over (`claimOpenCall`).
 */
export async function resumeOpenRefund(
  recordId: number,
  ctx: PaymentContext,
): Promise<{ outcome: RefundOutcome; notices: PaymentWebhookNotice[]; noAnswer: boolean }> {
  const { result, recorded, noAnswer } = await askStoredRefund(recordId, null, ctx);
  return {
    outcome: refundOutcome(result, ctx),
    notices: recorded == null ? [] : refundNotices(recorded, { unasked: false }),
    noAnswer,
  };
}

/**
 * What the caller tells about changed refunds: one that is ours or was
 * waiting, and with `unasked` also a new one made elsewhere (the event names
 * it, so it is not an old one that was only read now).
 */
export function refundNotices(
  { record, changes }: RecordedRefunds,
  options: { unasked: boolean; reason?: string | null },
): PaymentWebhookNotice[] {
  return changes.flatMap(({ entry, from }): PaymentWebhookNotice[] => {
    if (from == null && entry.key == null && !options.unasked) return [];
    const { amountCents } = entry;
    if (entry.state === 'succeeded') return [{ kind: 'refund_succeeded', record, amountCents }];
    if (entry.state === 'pending') return [];
    return [{ kind: 'refund_failed', record, amountCents, reason: options.reason ?? null }];
  });
}

/** Merges one refund the provider names into the record's list (an event of Adyen or a terminal). */
export async function recordReportedRefund(
  recordId: number,
  refund: ReportedRefund,
  ctx: PaymentContext,
): Promise<RecordedRefunds | null> {
  return inPaymentTransaction(ctx, async (tx, ctx) => {
    const locked = await lockRecord(tx, recordId);
    if (locked == null) return null;
    const recorded = await recordRefunds(tx, locked, { refunds: [refund] }, ctx);
    if (locked.paymentSource === 'terminal') await showTerminalRefunds(tx, recorded.record);
    return recorded;
  });
}

/**
 * Reads the refunds of charges at the provider and merges them. Read under the
 * record lock, so a slow reader never writes over a newer read. Null when the
 * provider cannot be asked; throws when it does not answer (nothing changed).
 */
export async function readRefunds(
  recordId: number,
  paymentIds: readonly string[],
  provider: PaymentProvider,
  ctx: PaymentContext,
): Promise<RecordedRefunds | null> {
  return inPaymentTransaction(ctx, async (tx, ctx) => {
    const locked = await lockRecord(tx, recordId);
    if (locked == null) return null;
    const refunds: ReportedRefund[] = [];
    for (const paymentId of paymentIds) {
      const read = await readCharge(provider, paymentId);
      if (read == null) return null;
      refunds.push(...read);
    }
    return recordRefunds(tx, locked, { refunds, allOf: paymentIds }, ctx);
  });
}

/**
 * The provider reference of a refund: the session's (`sess_<id>`), or the
 * reference the fee was charged with (`cancellation-fee-<reservationId>`,
 * `no-show-fee-<reservationId>`). A fee whose reservation was deleted uses
 * `fee_<paymentId>`.
 */
function refundMerchantReference(target: RefundTarget, record: PaymentRecord): string {
  if ('sessionId' in target) return `sess_${target.sessionId}`;
  if (record.chargeType !== 'session' && record.reservationId != null) {
    return reservationFeeKey(record.chargeType, record.reservationId);
  }
  return `fee_${record.providerPaymentId ?? String(record.id)}`;
}
