// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type {
  OpenCancelCall,
  OpenCaptureCall,
  OpenPaymentCall,
  OpenTopUpCall,
} from '@evtivity/database';
import type { ChargeTax } from '@evtivity/lib';
import { errorMessage, pendingRef } from './context.js';
import type { PaymentContext } from './context.js';
import { PaymentProviderNotConfiguredError } from './errors.js';
import {
  cancelKey,
  captureKey,
  keyKeptHours,
  topUpKey,
  topUpRetryKey,
} from './idempotency-keys.js';
import {
  claimOpenCall,
  dropOpenCall,
  findRecord,
  leaveHoldToOperator,
  markCancelled,
  markCaptured,
  markHoldFailed,
  markTopUpCharged,
  markTopUpDeclined,
  recordLateTopUp,
  stopOpenCall,
  topUpTries,
} from './payment-records.js';
import type { PaymentRecord } from './payment-records.js';
import { pinnedProvider } from './pinning.js';
import { callErrorOutcome, isNoAnswer, isMissing } from './provider-failure.js';
import { topUpCharges } from './top-ups.js';
import type { PaymentProvider } from './types.js';

/**
 * The one place that sends the capture, the release and the top-up of a hold
 * and decides from the answer (features/payments.md, "Payment outcomes"). The
 * call is stored on the record first (`openPaymentCall`), then asked, and its
 * outcome is one of three:
 *
 * - done: written, the open call cleared in the same statement;
 * - declined: only when the provider refused it (`callErrorOutcome`);
 * - unknown: everything else. The record keeps its status and the open call,
 *   and the settlement job asks again with the same key and the same request.
 *
 * Refunds follow the same model in `refunds.ts` (they need the row lock).
 */

/** Longest time between two tries of one owner: past it the call may be taken over. */
export const OPEN_CALL_RETRY_AFTER_MS = 5 * 60_000;

/**
 * A lookup reads the provider's payments from this long before the first try.
 * The clock of a server can be hours ahead, and a charge that is not found is
 * made again.
 */
export const LOOKUP_MARGIN_MS = 24 * 3_600_000;

function stamps(): { requestedAt: string; triedAt: string } {
  const now = new Date().toISOString();
  return { requestedAt: now, triedAt: now };
}

/** The one description of a session's top-ups: Stripe refuses a key sent with another one. */
export function topUpDescription(sessionId: string | null): string {
  return `Top-up for session ${sessionId ?? ''}`;
}

/** The descriptions top-ups of earlier releases were made with. */
export function topUpDescriptions(sessionId: string | null): string[] {
  const id = sessionId ?? '';
  return [
    topUpDescription(sessionId),
    `Retry top-up for session ${id}`,
    `Capture retry for session ${id}`,
  ];
}

export interface ChargeSplit {
  feeTax: ChargeTax;
  platformFeePercent: number;
}

/** The top-up of a hold: the first one of a payment, or the next after refused ones. */
export function topUpCall(
  record: Pick<PaymentRecord, 'providerPaymentId' | 'sessionId' | 'metadata'>,
  input: ChargeSplit & {
    capturedCents: number;
    finalCostCents: number;
    askedBy: OpenTopUpCall['request']['askedBy'];
    actorUserId?: string | null;
  },
): OpenTopUpCall {
  const paymentId = record.providerPaymentId as string;
  return {
    operation: 'top_up',
    key:
      input.askedBy === 'settlement'
        ? topUpKey(paymentId)
        : topUpRetryKey(paymentId, input.capturedCents, topUpTries(record)),
    ...stamps(),
    request: {
      capturedCents: input.capturedCents,
      finalCostCents: input.finalCostCents,
      feeTax: input.feeTax,
      platformFeePercent: input.platformFeePercent,
      description: topUpDescription(record.sessionId),
      askedBy: input.askedBy,
      actorUserId: input.actorUserId ?? null,
    },
  };
}

export function captureCall(
  record: Pick<PaymentRecord, 'providerPaymentId'>,
  input: ChargeSplit &
    Pick<OpenCaptureCall, 'authorizedCents' | 'failureReason' | 'onRefusal' | 'next'> & {
      amountCents: number;
      merchantReference: string;
    },
): OpenCaptureCall {
  return {
    operation: 'capture',
    key: captureKey(record.providerPaymentId as string),
    ...stamps(),
    request: {
      amountCents: input.amountCents,
      merchantReference: input.merchantReference,
      feeTax: input.feeTax,
      platformFeePercent: input.platformFeePercent,
    },
    authorizedCents: input.authorizedCents,
    failureReason: input.failureReason,
    onRefusal: input.onRefusal,
    next: input.next,
  };
}

export function cancelCall(
  record: Pick<PaymentRecord, 'providerPaymentId'>,
  input: Pick<OpenCancelCall, 'failureReason' | 'onRefusal'> & { merchantReference: string },
): OpenCancelCall {
  return {
    operation: 'cancel',
    key: cancelKey(record.providerPaymentId as string),
    ...stamps(),
    request: { merchantReference: input.merchantReference },
    failureReason: input.failureReason,
    onRefusal: input.onRefusal,
  };
}

/** The calls this module drives; a refund and a check have their own drivers. */
type DrivenCall = OpenCaptureCall | OpenCancelCall | OpenTopUpCall;

function drivenCall(call: OpenPaymentCall | null): DrivenCall | null {
  return call?.operation === 'capture' ||
    call?.operation === 'cancel' ||
    call?.operation === 'top_up'
    ? call
    : null;
}

export type OpenCallOutcome =
  /** Nothing is open any more; the record says what happened. */
  | { state: 'done'; record: PaymentRecord }
  /** The provider refused the call; the record says why (`onRefusal: 'keep'`: it still holds). */
  | {
      state: 'declined';
      operation: DrivenCall['operation'];
      record: PaymentRecord;
      reason: string;
    }
  /** Not known yet: the call stays open. */
  | {
      state: 'unknown';
      operation: DrivenCall['operation'];
      record: PaymentRecord;
      reason: string;
      /** False when the provider answered something, so it is not down. */
      noAnswer: boolean;
    };

type Answer =
  | { kind: 'done'; ref: string | null; capturedCents?: number; paymentId?: string }
  | { kind: 'captured_elsewhere'; capturedCents: number }
  | { kind: 'hold_ended' }
  /** The top-up was not made and is not wanted any more: the payment was refunded meanwhile. */
  | { kind: 'dropped' }
  | { kind: 'declined'; reason: string }
  | { kind: 'unknown'; reason: string; stop?: boolean; missing?: boolean; noAnswer: boolean };

/** What the provider says about a hold, for a provider that can be asked. */
async function readHold(
  provider: PaymentProvider,
  paymentId: string,
): Promise<{ state: 'held' | 'ended' | 'other' } | { state: 'captured'; cents: number } | null> {
  if (!provider.capabilities.stateLookup || provider.getPaymentState == null) return null;
  const found = await provider.getPaymentState(paymentId);
  const statuses = found.acceptableLocalStatuses;
  if (statuses?.has('captured') === true && found.capturedCents != null) {
    return { state: 'captured', cents: found.capturedCents };
  }
  if (statuses?.has('cancelled') === true) return { state: 'ended' };
  return { state: statuses?.has('pre_authorized') === true ? 'held' : 'other' };
}

function unknown(err: unknown): Answer {
  return {
    kind: 'unknown',
    reason: errorMessage(err, 'The payment provider did not answer'),
    // Asked with the credentials of another account: a person has to look.
    ...(isMissing(err) ? { stop: true, missing: true } : {}),
    noAnswer: isNoAnswer(err),
  };
}

/** Asks for the capture or the release of a hold. A hold is captured or released once at the provider. */
async function askHold(
  provider: PaymentProvider,
  record: PaymentRecord,
  call: OpenCaptureCall | OpenCancelCall,
  again: { keyKept: boolean } | null,
): Promise<Answer> {
  const paymentId = record.providerPaymentId as string;
  const answerOf = (held: Awaited<ReturnType<typeof readHold>>): Answer | null => {
    if (held?.state === 'captured') {
      return call.operation === 'capture'
        ? { kind: 'done', ref: null, capturedCents: held.cents }
        : { kind: 'captured_elsewhere', capturedCents: held.cents };
    }
    if (held?.state === 'ended') {
      return call.operation === 'cancel' ? { kind: 'done', ref: null } : { kind: 'hold_ended' };
    }
    return null;
  };
  if (again != null) {
    // A stored 5xx is replayed for as long as the key lives, so look first.
    const held = await readHold(provider, paymentId);
    const answer = answerOf(held);
    if (answer != null) return answer;
    if (held == null && !again.keyKept) {
      return {
        kind: 'unknown',
        reason: 'The payment provider no longer keeps the request and cannot look it up',
        stop: true,
        noAnswer: false,
      };
    }
  }
  try {
    const result =
      call.operation === 'capture'
        ? await provider.capture({
            paymentId,
            amountCents: call.request.amountCents,
            currency: record.currency,
            merchantReference: call.request.merchantReference,
            payoutAccountId: null,
            feeTax: call.request.feeTax,
            platformFeePercent: call.request.platformFeePercent,
            idempotencyKey: call.key,
          })
        : await provider.cancelHold({
            paymentId,
            merchantReference: call.request.merchantReference,
            idempotencyKey: call.key,
          });
    return { kind: 'done', ref: pendingRef(result) };
  } catch (err) {
    if (callErrorOutcome(err) === 'unknown') return unknown(err);
    // A provider refuses to capture or release a hold twice: ask what it is.
    const answer = answerOf(await readHold(provider, paymentId));
    return answer ?? { kind: 'declined', reason: errorMessage(err, 'Unknown capture error') };
  }
}

async function askTopUp(
  provider: PaymentProvider,
  record: PaymentRecord,
  call: OpenTopUpCall,
  again: { keyKept: boolean } | null,
): Promise<Answer> {
  const { request } = call;
  const amountCents = request.finalCostCents - request.capturedCents;
  // As `askShortfall`: a refunded payment has no rest to collect.
  const wanted = record.status === 'captured';
  if (again == null && !wanted) return { kind: 'dropped' };
  if (again != null) {
    const found =
      provider.findCharge != null && record.providerCustomerId != null
        ? await provider.findCharge({
            customerId: record.providerCustomerId,
            amountCents,
            currency: record.currency,
            createdAfter: new Date(new Date(call.requestedAt).getTime() - LOOKUP_MARGIN_MS),
            descriptions: [request.description],
          })
        : null;
    if (found?.state === 'charged') return { kind: 'done', ref: null, paymentId: found.paymentId };
    if (found?.state === 'open') {
      return {
        kind: 'unknown',
        reason: 'The charge is still open at the provider',
        noAnswer: false,
      };
    }
    if (found != null && !wanted) return { kind: 'dropped' };
    if (!again.keyKept || !wanted) {
      // Surely not charged: the daily retry may ask again, under a new key. Not
      // for a call operators were told about: only they ask for a new charge.
      if (found != null && call.missing !== true) {
        return { kind: 'declined', reason: 'the payment provider has no such charge' };
      }
      return {
        kind: 'unknown',
        reason: wanted
          ? 'The payment provider no longer keeps the request and cannot look it up'
          : 'The payment was refunded, and the payment provider cannot say whether the top-up was made',
        stop: true,
        ...(call.missing === true ? { missing: true } : {}),
        noAnswer: false,
      };
    }
  }
  try {
    const charged = await provider.chargeShortfall({
      originalPaymentId: record.providerPaymentId as string,
      ...(record.providerCustomerId != null && record.providerPaymentMethodId != null
        ? {
            method: {
              customerId: record.providerCustomerId,
              methodId: record.providerPaymentMethodId,
            },
          }
        : {}),
      capturedCents: request.capturedCents,
      finalCostCents: request.finalCostCents,
      currency: record.currency,
      feeTax: request.feeTax,
      platformFeePercent: request.platformFeePercent,
      description: request.description,
      idempotencyKey: call.key,
    });
    return { kind: 'done', ref: null, paymentId: charged.paymentId };
  } catch (err) {
    if (callErrorOutcome(err) === 'unknown') return unknown(err);
    return { kind: 'declined', reason: errorMessage(err, 'Unknown top-up error', 350) };
  }
}

/** The reason a refused top-up leaves, which the daily retry reads; its own says when it was. */
export function topUpDeclinedReason(call: OpenTopUpCall, reason: string): string {
  const { finalCostCents, capturedCents, askedBy } = call.request;
  const shortfall = `Top-up declined: ${reason.slice(0, 350)}; shortfall ${String(finalCostCents - capturedCents)}c`;
  return askedBy === 'daily_retry'
    ? `${shortfall} (last retry ${new Date().toISOString()})`
    : shortfall;
}

function topUpNote(call: OpenTopUpCall, paymentId: string): string | null {
  const { askedBy, finalCostCents, capturedCents } = call.request;
  if (askedBy === 'settlement') return null;
  const who = askedBy === 'operator' ? 'Operator' : 'Cron';
  return `${who} retry top-up; recovered ${String(finalCostCents - capturedCents)}c via ${paymentId}`;
}

/** Records a charged top-up; also when its webhook was faster than this process. */
export async function recordTopUpCharged(
  record: PaymentRecord,
  call: OpenTopUpCall,
  paymentId: string,
  ctx: PaymentContext,
): Promise<PaymentRecord | null> {
  const { request } = call;
  const amountCents = request.finalCostCents - request.capturedCents;
  return markTopUpCharged(
    record.id,
    {
      key: call.key,
      capturedCents: request.finalCostCents,
      actorUserId: request.actorUserId,
      actionReason: topUpNote(call, paymentId),
      topUp: { paymentId, amountCents },
      previousCapturedCents: record.capturedAmountCents,
    },
    ctx,
  );
}

/** Writes an answer. Returns the refusal to report, or null. Every write names the state it leaves. */
async function write(
  record: PaymentRecord,
  call: DrivenCall,
  answer: Exclude<Answer, { kind: 'unknown' }>,
  ctx: PaymentContext,
): Promise<string | null> {
  if (answer.kind === 'captured_elsewhere') {
    await markCaptured(
      record.id,
      { capturedCents: answer.capturedCents, failureReason: null },
      ctx,
    );
    return null;
  }
  if (answer.kind === 'dropped') {
    await dropOpenCall(record.id, call.key);
    ctx.logger.info({ paymentRecordId: record.id }, 'Top-up of a refunded payment dropped');
    return null;
  }
  if (answer.kind === 'hold_ended') {
    const reason = 'The hold ended at the payment provider before it was captured';
    await markHoldFailed(record.id, reason, ctx);
    return reason;
  }
  if (answer.kind === 'declined') {
    if (call.operation === 'top_up') {
      await markTopUpDeclined(record.id, call.key, topUpDeclinedReason(call, answer.reason));
    } else if (call.onRefusal === 'keep') {
      await leaveHoldToOperator(record.id, call.key, answer.reason);
    } else {
      await markHoldFailed(record.id, answer.reason, ctx);
    }
    return answer.reason;
  }
  switch (call.operation) {
    case 'capture':
      await markCaptured(
        record.id,
        {
          capturedCents: answer.capturedCents ?? call.request.amountCents,
          failureReason: null,
          pendingRef: answer.ref,
        },
        ctx,
      );
      return null;
    case 'cancel':
      await markCancelled(
        record.id,
        { pendingRef: answer.ref, failureReason: call.failureReason },
        ctx,
      );
      return null;
    case 'top_up': {
      const paymentId = answer.paymentId as string;
      if ((await recordTopUpCharged(record, call, paymentId, ctx)) == null) {
        const { finalCostCents, capturedCents } = call.request;
        // An operator said "not taken" while the provider was asked.
        const late = await recordLateTopUp(
          record.id,
          call.key,
          { paymentId, amountCents: finalCostCents - capturedCents },
          ctx,
        );
        const now = late ?? (await findRecord(record.id));
        if (now == null || !topUpCharges(now).some((t) => t.paymentId === paymentId)) {
          ctx.logger.error(
            { paymentRecordId: record.id, paymentId },
            'Top-up charged but its record had moved on; manual reconciliation required',
          );
        }
      }
      return null;
    }
  }
}

/**
 * Asks the open call of a record and what follows it (a capture, then its
 * top-up) until nothing is open or an outcome is unknown. `again`: an earlier
 * try may have gone through, so a provider that can be looked up is looked up
 * first, and a key the provider no longer keeps is never sent as a new charge.
 * An error after the provider was asked (a lost database connection) is
 * thrown with the call still open: the next try records the replayed answer.
 */
export async function driveOpenCall(
  start: PaymentRecord,
  ctx: PaymentContext,
  options: { again: boolean; now?: Date } = { again: false },
): Promise<OpenCallOutcome> {
  let record = start;
  let again = options.again;
  // A capture and its top-up: two calls at most, then the round that finds nothing open.
  for (let step = 0; step < 3; step++) {
    const call = drivenCall(record.openCall);
    if (call == null) return { state: 'done', record };
    const answer = await ask(record, call, again, options.now ?? new Date(), ctx);
    if (answer.kind === 'unknown') {
      ctx.logger.warn(
        { paymentRecordId: record.id, operation: call.operation, reason: answer.reason },
        'Payment outcome not known; asked again with the same key',
      );
      if (answer.stop === true) {
        await stopOpenCall(record.id, call.key, { missing: answer.missing === true });
      }
      return {
        state: 'unknown',
        operation: call.operation,
        record,
        reason: answer.reason,
        noAnswer: answer.noAnswer,
      };
    }
    const refused = await write(record, call, answer, ctx);
    const now = await findRecord(record.id);
    if (now == null) return { state: 'done', record };
    record = now;
    if (refused != null) {
      return { state: 'declined', operation: call.operation, record, reason: refused };
    }
    if (record.openCall?.key === call.key) {
      // Answered, but the record did not take it: never ask it again right away.
      return {
        state: 'unknown',
        operation: call.operation,
        record,
        reason: 'The answer of the payment provider could not be recorded',
        noAnswer: false,
      };
    }
    again = false;
  }
  return { state: 'done', record };
}

async function ask(
  record: PaymentRecord,
  call: DrivenCall,
  again: boolean,
  now: Date,
  ctx: PaymentContext,
): Promise<Answer> {
  let provider: PaymentProvider;
  try {
    provider = await pinnedProvider(ctx.registry, record.provider);
  } catch (err) {
    if (!(err instanceof PaymentProviderNotConfiguredError)) throw err;
    return { kind: 'unknown', reason: err.message, noAnswer: false };
  }
  const ageHours = (now.getTime() - new Date(call.requestedAt).getTime()) / 3_600_000;
  const retry = again ? { keyKept: ageHours < keyKeptHours(record.provider) } : null;
  try {
    return call.operation === 'top_up'
      ? await askTopUp(provider, record, call, retry)
      : await askHold(provider, record, call, retry);
  } catch (err) {
    // A lookup without an answer.
    return unknown(err);
  }
}

/**
 * Takes an open call over from an owner that is gone and asks it again. Null
 * when it was answered meanwhile or its owner still works on it.
 */
export async function resumeOpenCall(
  record: PaymentRecord,
  ctx: PaymentContext,
  options: { triedBefore: Date; now?: Date },
): Promise<OpenCallOutcome | null> {
  const call = drivenCall(record.openCall);
  if (call == null) return null;
  const claimed = await claimOpenCall(record.id, call.key, options.triedBefore);
  if (claimed == null) return null;
  return driveOpenCall(claimed, ctx, {
    again: true,
    ...(options.now != null ? { now: options.now } : {}),
  });
}
