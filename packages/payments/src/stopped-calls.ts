// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isRefundablePayment } from '@evtivity/lib/record-status';
import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';
import type { OpenPaymentCall } from '@evtivity/database';
import type { PaymentContext } from './context.js';
import {
  correctFailedPayment,
  countRefunds,
  dropNextTopUp,
  dropOpenCall,
  findRecord,
  isReferenceTaken,
  leaveHoldToOperator,
  inPaymentTransaction,
  lockRecord,
  markCaptured,
  markTopUpCharged,
  markTopUpDeclined,
  noteNotTaken,
  NOT_TAKEN,
  NOT_TAKEN_REASON,
  closeTaken,
  noteTaken,
  providerReference,
  removeTaken,
  reservationFeeRequest,
  takenAnswers,
} from './payment-records.js';
import type { PaymentRecord, PaymentTxAudit, TakenAnswer } from './payment-records.js';
import { canBeLookedUp } from './provider-catalog.js';

export { NOT_TAKEN };

/**
 * A request nobody can answer any more, at a provider that cannot be looked up: an operator
 * looks there and says what happened. Nothing here asks a provider for anything.
 */

/**
 * Whether only an operator can say what became of a stopped request: at a provider that cannot be
 * looked up, or when the payment is not in the account whose key is saved now (`missing`).
 */
function nobodyCanAsk({
  provider,
  openCall,
}: Pick<PaymentRecord, 'provider' | 'openCall'>): boolean {
  return openCall?.missing === true || !canBeLookedUp(provider);
}

/** What tells which charge a stopped request was made for. */
export interface StoppedCallFacts {
  provider: string | null;
  status: string;
  chargeType: string;
  openCall: OpenPaymentCall | null;
  metadata: unknown;
  preAuthAmountCents: number | null;
  capturedAmountCents: number | null;
  finalCostCents: number | null;
}

/**
 * The amount an operator can be asked about: the charge of a stopped request nobody else can
 * answer (`nobodyCanAsk`). Null for anything else (a release and a refund take no money).
 */
function stoppedChargeCents(facts: StoppedCallFacts): number | null {
  const { status } = facts;
  const call = facts.openCall;
  if (call?.stoppedAt == null || !nobodyCanAsk(facts)) return null;
  const cost = facts.finalCostCents ?? 0;
  const cents = ((): number => {
    switch (call.operation) {
      case 'capture':
        return status === 'pre_authorized' ? call.request.amountCents : 0;
      case 'top_up':
        return call.request.finalCostCents - call.request.capturedCents;
      case 'check':
        if (facts.chargeType !== 'session') {
          return status === 'failed' ? (reservationFeeRequest(facts.metadata)?.grossCents ?? 0) : 0;
        }
        if (status === 'failed') return Math.min(cost, facts.preAuthAmountCents ?? cost);
        return status === 'captured' ? cost - (facts.capturedAmountCents ?? 0) : 0;
      case 'cancel':
      case 'refund':
        return 0;
    }
  })();
  return cents > 0 ? cents : null;
}

/** What only an operator can say about a payment now. */
export interface OperatorQuestion {
  amountCents: number;
  /** Names the request that is asked about. */
  requestedAt: string;
  /** Set when the operator said "taken" before, and the provider refused it afterwards. */
  answered: TakenAnswer | null;
}

/** Null while another request is open: that one ends first. */
export function operatorQuestion(facts: StoppedCallFacts): OperatorQuestion | null {
  const amountCents = stoppedChargeCents(facts);
  if (facts.openCall != null) {
    const { requestedAt } = facts.openCall;
    return amountCents == null ? null : { amountCents, requestedAt, answered: null };
  }
  const answered = takenAnswers(facts.metadata).find((a) => a.refused != null && a.closed !== true);
  if (answered == null || !isRefundablePayment(facts.status)) return null;
  return { amountCents: answered.amountCents, requestedAt: answered.requestedAt, answered };
}

/**
 * Whether another request would be sent beside one that may have gone through. Not for a payment
 * that is missing in the account of today: its retry looks it up first.
 */
export function needsOperatorAnswer(record: Pick<PaymentRecord, 'provider' | 'openCall'>): boolean {
  const call = record.openCall;
  return (
    call?.stoppedAt != null &&
    (call.operation === 'capture' || call.operation === 'top_up' || call.operation === 'check') &&
    !canBeLookedUp(record.provider)
  );
}

export interface SettleStoppedInput {
  recordId: number;
  /** The request the operator read about: an answer that arrived meanwhile refuses this one. */
  requestedAt: string;
  answer: /** Both are needed for a request without an answer, neither to leave a recorded one. */
    | { taken: true; amountCents?: number | undefined; reference?: string | undefined }
    /** The provider did not carry it out. */
    | { taken: false };
  actorUserId: string;
}

export type SettleStoppedOutcome =
  | { status: 'settled'; record: PaymentRecord; operation: OpenPaymentCall['operation'] }
  | { status: 'not_found' }
  /** Answered meanwhile, another request, or one the CSMS can still ask about. */
  | { status: 'not_open' }
  | { status: 'exceeds_request'; askedCents: number }
  | { status: 'reference_taken' }
  /** The amount or the reference is missing. */
  | { status: 'incomplete' }
  /** A refund of that part was made, or is on its way. */
  | { status: 'refunded' };

const OPERATION_OF = { hold: 'capture', charge: 'check', top_up: 'top_up' } as const;

/** The provider refused what an operator had recorded as taken: it is left so, or taken off. */
async function answerAgain(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  record: PaymentRecord,
  answered: TakenAnswer,
  { answer, actorUserId }: SettleStoppedInput,
  ctx: PaymentTxAudit<PaymentContext>,
): Promise<SettleStoppedOutcome> {
  const operation = OPERATION_OF[answered.kind];
  const facts = `${String(answered.amountCents)}c, reference ${answered.reference}; the payment provider had refused it: ${answered.refused?.reason ?? ''}`;
  if (answer.taken) {
    const notes = `Taken, an operator looked again: ${facts}`;
    await closeTaken(tx, record, answered, { notes, actorUserId }, ctx);
    return { status: 'settled', record, operation };
  }
  const notes = `Not taken, an operator looked again: ${facts}`;
  const removed = await removeTaken(tx, record, answered, { notes, actorUserId }, ctx);
  if (removed === 'refunded') return { status: 'refunded' };
  return removed == null ? { status: 'not_open' } : { status: 'settled', record, operation };
}

/** Records what an operator found at the provider, under the record lock. */
export async function settleStoppedCall(
  input: SettleStoppedInput,
  ctx: PaymentContext,
): Promise<SettleStoppedOutcome> {
  const { recordId, answer, actorUserId } = input;
  const settled = await inPaymentTransaction(
    ctx,
    async (tx, ctx): Promise<SettleStoppedOutcome> => {
      const record = await lockRecord(tx, recordId);
      if (record == null) return { status: 'not_found' };
      const [session] =
        record.sessionId == null
          ? []
          : await tx.execute<{ cost: number | null }>(
              sql`SELECT final_cost_cents AS cost FROM charging_sessions WHERE id = ${record.sessionId}`,
            );
      const call = record.openCall;
      const question = operatorQuestion({ ...record, finalCostCents: session?.cost ?? null });
      if (question?.requestedAt !== input.requestedAt) return { status: 'not_open' };
      if (question.answered != null) return answerAgain(tx, record, question.answered, input, ctx);
      if (call == null) return { status: 'not_open' };
      const askedCents = question.amountCents;
      const { operation, key } = call;
      if (!answer.taken) {
        const notes = `Not taken, an operator found at the payment provider (${operation} of ${String(askedCents)}c, key ${key})`;
        if (operation === 'capture') await leaveHoldToOperator(recordId, key, NOT_TAKEN, tx);
        else if (record.status === 'captured')
          await markTopUpDeclined(recordId, key, NOT_TAKEN_REASON, tx);
        else await dropOpenCall(recordId, key, tx);
        await noteNotTaken(record, { key, notes, actorUserId }, ctx, tx);
        return { status: 'settled', record, operation };
      }
      const { amountCents } = answer;
      if (amountCents == null || answer.reference == null) return { status: 'incomplete' };
      const reference = providerReference(record.provider, answer.reference);
      if (amountCents > askedCents) return { status: 'exceeds_request', askedCents };
      // A top-up is one also when the capture of its hold failed meanwhile.
      const kind =
        operation === 'capture'
          ? 'hold'
          : operation === 'check' && record.status === 'failed'
            ? record.providerPaymentId == null
              ? 'charge'
              : 'hold'
            : 'top_up';
      if (await isReferenceTaken(tx, record, reference, { ownHold: kind === 'hold' })) {
        return { status: 'reference_taken' };
      }
      const notes = `Taken, an operator found at the payment provider: ${String(amountCents)}c, reference ${reference}`;
      const { requestedAt } = call;
      await noteTaken(recordId, { kind, key, requestedAt, reference, amountCents }, tx);
      if (operation === 'capture') {
        await dropNextTopUp(tx, recordId);
        const capture = {
          capturedCents: amountCents,
          failureReason: null,
          confirmedRef: reference,
        };
        await markCaptured(recordId, { ...capture, notes, actorUserId }, ctx, tx);
      } else if (kind !== 'top_up') {
        const by =
          record.providerPaymentId == null ? { paymentId: reference } : { operationRef: reference };
        await correctFailedPayment(
          recordId,
          { capturedCents: amountCents, ...by, notes, actorUserId },
          ctx,
          tx,
        );
      } else {
        await markTopUpCharged(
          recordId,
          {
            key,
            capturedCents: (record.capturedAmountCents ?? 0) + amountCents,
            actorUserId,
            actionReason: notes,
            topUp: { paymentId: reference, amountCents },
            previousCapturedCents: record.capturedAmountCents,
          },
          ctx,
          tx,
        );
      }
      return { status: 'settled', record, operation };
    },
  );
  if (settled.status !== 'settled') return settled;
  // Refunds that were reported before the payment they refund was recorded.
  if (answer.taken && settled.record.providerRefunds.length > 0) await countRefunds(recordId, ctx);
  const now = await findRecord(recordId);
  ctx.logger.info(
    { paymentRecordId: recordId, operation: settled.operation, taken: answer.taken, actorUserId },
    'Stopped payment request answered by an operator',
  );
  return now == null ? { status: 'not_found' } : { ...settled, record: now };
}
