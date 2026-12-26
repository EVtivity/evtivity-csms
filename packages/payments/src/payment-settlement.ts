// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';
import type { OpenPaymentCall } from '@evtivity/database';
import type { PaymentContext } from './context.js';
import { failGuestSessionOfFaultedSession } from './guest-payments.js';
import { OPEN_CALL_RETRY_AFTER_MS, resumeOpenCall } from './open-calls.js';
import type { OpenCallOutcome } from './open-calls.js';
import { Outages } from './outages.js';
import { lookUpRecord } from './payment-checks.js';
import {
  claimOpenCall,
  claimReturnedRefunds,
  claimTold,
  countOpenCalls,
  findRecord,
  findSessionRecord,
  isSessionOnInvoice,
  keepHoldForOperator,
  markCaptured,
  openCallsToAsk,
  touchRecord,
} from './payment-records.js';
import type { PaymentRecord, ReturnedRefund, ToldState } from './payment-records.js';
import {
  callState,
  claimUnansweredTerminals,
  endGuestSessions,
  overdueCalls,
  overdueHolds,
  claimPaidAndInvoiced,
  refusedPayments,
} from './payment-watch.js';
import type { UnansweredTerminal } from './payment-watch.js';
import { pinnedProvider } from './pinning.js';
import { isNoAnswer } from './provider-failure.js';
import { readRefunds, refundNotices, resumeOpenRefund } from './refunds.js';
import { resumeStaleReservationFees } from './reservation-fees.js';
import type { LateCancellationFee } from './reservation-fees.js';
import {
  cancelOpenSessionHold,
  settlementOutcome,
  settleSessionPayment,
} from './session-payments.js';
import type { SettlementOutcome } from './session-payments.js';
import { findEndedSessions } from './session-settler.js';
import type { EndedSession } from './session-settler.js';
import type { PaymentWebhookNotice } from './webhooks.js';

/**
 * The settlement job (`payment-settlement`, every 10 minutes): finishes what a
 * lost answer, a crash or an outage left open.
 * It asks open calls again with their own keys, asks fees again, settles ended
 * sessions whose settlement never ran, and looks up records of earlier
 * releases. It never makes a charge nobody asked for.
 */

/** The cron job; its `cronjobs` row was created by the update that brought it. */
export const PAYMENT_SETTLEMENT_JOB = 'payment-settlement';

/** Payments read at a time; a run goes on page after page. */
const PAGE = 100;
const REFUNDS_PER_RUN = 100;
/** How long a run asks providers, one call at a time (about 5 calls a second). */
const RUN_LIMIT_MS = 4 * 60_000;
/** The settlement at the end of a session and its reruns are over by then. */
const SETTLE_AFTER_MINUTES = 10;

/** What a run tells operators, each payment once. */
export interface PaymentAttention {
  /** Outcomes not known for a day, or that nobody can look up any more. */
  unknown: number[];
  /** Holds of ended sessions that nobody but an operator settles. */
  left: number[];
  /** Payments and refunds the provider refused for good. */
  failed: number[];
  /** Payments found at the provider that were not recorded; they are now. */
  found: number[];
  /** Payments that cover their session, which an open invoice bills too. */
  invoiced: number[];
  /** Refunds that failed after they were done, each once. */
  returned: ReturnedRefund[];
  /** Captures and releases at payment terminals without an answer for a day. */
  terminals: UnansweredTerminal[];
}

/** Attention with nothing in it. */
export const NOTHING_TO_TELL: PaymentAttention = {
  unknown: [],
  left: [],
  failed: [],
  found: [],
  invoiced: [],
  returned: [],
  terminals: [],
};

export interface PaymentSettlementResult {
  /** Payments whose outcome is known now. */
  settled: number;
  /** Payments still without an answer. */
  open: number;
  /** Sessions settled that no settlement had run for. */
  sessions: number;
  /** Prepaid debits made now, for the low credit notice. */
  prepaidDebits: Array<Extract<SettlementOutcome, { mode: 'prepaid' }>>;
  /** Guest sessions this run found to finish (`finishGuest`). */
  guestSessionIds: string[];
  /** Cancellation fees charged now, for their reservations. */
  cancellationFees: LateCancellationFee[];
  /** What the driver and the operator pages hear (`dispatchPaymentWebhookNotices`). */
  notices: PaymentWebhookNotice[];
  attention: PaymentAttention;
}

export function isAttentionEmpty(attention: PaymentAttention): boolean {
  const { unknown, left, failed, found, invoiced, returned, terminals } = attention;
  return [unknown, left, failed, found, invoiced, returned, terminals].every(
    (list) => list.length === 0,
  );
}

/** The notice of a settled session payment, as the webhook of an adjusted hold gives it. */
function noticeOf(
  outcome: Extract<SettlementOutcome, { mode: 'card' }>,
  record: PaymentRecord,
): PaymentWebhookNotice {
  if (outcome.status === 'captured') {
    return { kind: 'session_paid', record, amountCents: outcome.capturedCents };
  }
  if (outcome.status === 'failed') {
    return { kind: 'capture_failed', record, reason: outcome.reason };
  }
  return { kind: 'record_changed', record };
}

/** What the driver and the operators hear about a call that was answered. */
async function applyOutcome(
  asked: OpenPaymentCall,
  outcome: OpenCallOutcome,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  if (outcome.state === 'unknown') return;
  result.settled++;
  const { record } = outcome;
  if (record.status === 'captured' && (await isSessionOnInvoice(record.sessionId))) {
    // Asked before the session went on its invoice: operators look at both.
    run.found.push(record.id);
  }
  if (record.driverId == null) {
    // The guest finalization completes the guest session and sends the receipt.
    if (record.sessionId != null) result.guestSessionIds.push(record.sessionId);
    return;
  }
  // The driver heard about the payment when the hold was captured: a top-up that
  // was tried again changes the record only.
  const heardBefore = asked.operation === 'top_up' && asked.request.askedBy !== 'settlement';
  const paid = heardBefore ? null : settlementOutcome(outcome, record.capturedAmountCents ?? 0);
  // Refunded meanwhile: no payment to thank for.
  const refunded = paid?.status === 'captured' && record.status !== 'captured';
  result.notices.push(
    paid == null || refunded ? { kind: 'record_changed', record } : noticeOf(paid, record),
  );
}

async function askOpenCalls(
  ctx: PaymentContext,
  now: Date,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  const triedBefore = new Date(now.getTime() - OPEN_CALL_RETRY_AFTER_MS);
  for (;;) {
    const records = await openCallsToAsk({
      triedBefore,
      operations: 'money',
      without: run.outages.down(),
      limit: PAGE,
    });
    for (const record of records) {
      const call = record.openCall;
      if (run.isOver()) return;
      if (call == null || run.outages.isDown(record.provider)) continue;
      try {
        if (call.operation === 'refund') {
          await askOpenRefund(record, triedBefore, ctx, run, result);
          continue;
        }
        const outcome = await resumeOpenCall(record, ctx, { triedBefore, now });
        if (outcome == null) continue;
        run.outages.record(record.provider, !(outcome.state === 'unknown' && outcome.noAnswer));
        await applyOutcome(call, outcome, run, result);
      } catch (err) {
        ctx.logger.warn(
          { err, paymentRecordId: record.id },
          'Open payment not settled; tried again',
        );
      }
    }
    if (records.length < PAGE) return;
  }
}

async function askOpenRefund(
  record: PaymentRecord,
  triedBefore: Date,
  ctx: PaymentContext,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  const call = record.openCall;
  if (call == null || (await claimOpenCall(record.id, call.key, triedBefore)) == null) return;
  const { outcome, notices, noAnswer } = await resumeOpenRefund(record.id, ctx);
  run.outages.record(record.provider, !noAnswer);
  result.notices.push(...notices);
  const after = await findRecord(record.id);
  // The record says whether the refund is over, not the outcome of this try.
  if (after == null || after.openCall?.operation === 'refund') return;
  result.settled++;
  if (outcome.status === 'provider_refused') {
    run.refused.push({ paymentRecordId: record.id, state: `refused:${callState(call)}` });
  } else if (notices.length === 0) result.notices.push({ kind: 'record_changed', record: after });
}

/** Refunds a provider with a lookup accepted as pending: what became of them. */
async function askPendingRefunds(
  ctx: PaymentContext,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  const rows = await db.execute<{ id: number }>(sql`
    SELECT id FROM payment_records
    WHERE provider = 'stripe' AND provider_refunds @> '[{"state": "pending"}]'::jsonb
    ORDER BY updated_at, id LIMIT ${REFUNDS_PER_RUN}`);
  const { outages } = run;
  for (const row of rows) {
    if (run.isOver()) return;
    const record = await findRecord(row.id);
    if (record == null || outages.isDown(record.provider)) continue;
    try {
      const provider = await pinnedProvider(ctx.registry, record.provider);
      const waiting = record.providerRefunds.filter((r) => r.state === 'pending');
      const charges = [...new Set(waiting.map((r) => r.paymentId))];
      const read = await readRefunds(record.id, charges, provider, ctx);
      outages.record(record.provider, true);
      if (read?.changes.length === 0) await touchRecord(record.id);
      if (read != null) result.notices.push(...refundNotices(read, { unasked: false }));
    } catch (err) {
      if (isNoAnswer(err)) outages.record(record.provider, false);
      else await touchRecord(record.id);
      ctx.logger.warn({ err, paymentRecordId: record.id }, 'Pending refund not looked up');
    }
  }
}

/** How far back the job settles sessions; an older one is a difference of the reconciliation. */
const SETTLE_LOOKBACK_DAYS = 30;
const SESSIONS_PER_RUN = 5000;
const GUESTS_PER_RUN = 500;

/** Ended sessions with an open payment, only those that ended since the update that brought the job. */
function endedSessions(sessionId?: string): Promise<EndedSession[]> {
  return findEndedSessions({
    endedAfter: sql`(SELECT greatest(created_at, now() - make_interval(days => ${SETTLE_LOOKBACK_DAYS}))
      FROM cronjobs WHERE name = ${PAYMENT_SETTLEMENT_JOB} LIMIT 1)`,
    endedBefore: sql`now() - make_interval(mins => ${SETTLE_AFTER_MINUTES})`,
    limit: SESSIONS_PER_RUN,
    ...(sessionId != null ? { sessionId } : {}),
  });
}

/**
 * Settles the ended sessions nobody else settles (`sessionSettler`). An older
 * session than the update is reported by the reconciliation, not charged.
 */
async function settleSessions(
  ctx: PaymentContext,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  for (const session of await endedSessions()) {
    if (run.isOver()) return;
    if (run.outages.isDown(session.provider)) continue;
    try {
      if (session.settler === 'invoice' || session.settler === 'operator') {
        if (session.settler === 'invoice' && session.paymentRecordId != null) {
          await keepHoldForOperator(session.paymentRecordId);
        }
        if (!(await lookAtLeftHold(session, ctx, run))) continue;
        if (session.paymentRecordId != null) await touchRecord(session.paymentRecordId);
        continue;
      }
      if (session.settler !== 'nobody') continue;
      // Asked again right before it is settled: an invoice may have taken it.
      const [now] = await endedSessions(session.sessionId);
      if (now?.settler !== 'nobody') continue;
      await settleSession(session, ctx, run, result);
    } catch (err) {
      if (isNoAnswer(err)) run.outages.record(session.provider, false);
      ctx.logger.warn(
        { err, sessionId: session.sessionId },
        'Ended session not settled; tried again',
      );
    }
    if (session.paymentRecordId != null) await touchRecord(session.paymentRecordId);
  }
}

async function settleSession(
  { sessionId, completed, provider }: EndedSession,
  ctx: PaymentContext,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  if (!completed) {
    // Given up on (faulted, failed): its hold is released, never captured.
    await failGuestSessionOfFaultedSession(sessionId, ctx);
    await cancelOpenSessionHold(sessionId, 'Session not completed', ctx);
    result.sessions++;
    return;
  }
  const outcome = await settleSessionPayment(sessionId, ctx);
  switch (outcome.mode) {
    case 'guest':
      result.guestSessionIds.push(sessionId);
      break;
    case 'prepaid':
      result.sessions++;
      result.prepaidDebits.push(outcome);
      break;
    case 'card': {
      const unanswered = outcome.status === 'unconfirmed';
      run.outages.record(provider, !(unanswered && outcome.noAnswer === true));
      if (unanswered || outcome.status === 'adjusting') break;
      result.sessions++;
      const record = await findRecord(outcome.paymentRecordId);
      if (record != null) result.notices.push(noticeOf(outcome, record));
      break;
    }
    case 'account':
    case 'left':
    case 'none':
      break;
  }
}

/**
 * Finishes the guest sessions of this run, and those whose payment was recorded
 * by a process that died before it finished them. Within the limits of the run,
 * because the hold of a guest is settled here.
 */
async function finishGuests(
  finish: (sessionId: string) => Promise<void>,
  ctx: PaymentContext,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  const stopped = await db.execute<{ session_id: string }>(sql`
    SELECT cs.id AS session_id
    FROM guest_sessions gs
    JOIN charging_sessions cs ON cs.id = gs.charging_session_id
    JOIN payment_records pr ON pr.session_id = cs.id
    WHERE cs.status <> 'active' AND pr.open_call IS NULL
      AND cs.ended_at BETWEEN now() - make_interval(days => ${SETTLE_LOOKBACK_DAYS})
        AND now() - make_interval(mins => ${SETTLE_AFTER_MINUTES})
      AND ((gs.status = 'charging' AND pr.status IN ('captured', 'cancelled', 'failed'))
        OR (gs.status = 'failed' AND pr.status = 'captured'))
    ORDER BY cs.ended_at LIMIT ${GUESTS_PER_RUN}`);
  const ids = new Set([...result.guestSessionIds, ...stopped.map((row) => row.session_id)]);
  for (const sessionId of ids) {
    if (run.isOver()) return;
    const record = await findSessionRecord(sessionId);
    const provider = record?.provider ?? null;
    if (run.outages.isDown(provider)) continue;
    try {
      await finish(sessionId);
      run.outages.record(provider, true);
    } catch (err) {
      run.outages.record(provider, !isNoAnswer(err));
      if (record != null) await touchRecord(record.id);
      ctx.logger.warn({ err, sessionId }, 'Guest payment not finished; tried again');
    }
  }
}

/** Between two looks at the same hold. */
const LOOK_AGAIN_AFTER_MS = 3_600_000;

/**
 * A hold that is left to the operator: never captured or released here. When it
 * was captured in the dashboard of the provider, that is recorded, because the
 * money was taken. Looked up once an hour at most; false when it was not.
 */
async function lookAtLeftHold(
  session: EndedSession,
  ctx: PaymentContext,
  run: Run,
): Promise<boolean> {
  const record = session.paymentRecordId == null ? null : await findRecord(session.paymentRecordId);
  if (record?.providerPaymentId == null || record.status !== 'pre_authorized') return false;
  if (Date.now() - record.updatedAt.getTime() < LOOK_AGAIN_AFTER_MS) return false;
  const provider = await pinnedProvider(ctx.registry, record.provider);
  if (provider.getPaymentState == null || !provider.capabilities.stateLookup) return false;
  const state = await provider.getPaymentState(record.providerPaymentId);
  run.outages.record(record.provider, true);
  const { capturedCents } = state;
  if (state.acceptableLocalStatuses?.has('captured') !== true || capturedCents == null) return true;
  if (await markCaptured(record.id, { capturedCents, failureReason: null }, ctx)) {
    run.found.push(record.id);
  }
  return true;
}

/** Looks up the records of earlier releases, newest first, as long as the run may. */
async function checkRecords(ctx: PaymentContext, now: Date, run: Run): Promise<void> {
  const triedBefore = new Date(now.getTime() - OPEN_CALL_RETRY_AFTER_MS);
  for (;;) {
    const records = await openCallsToAsk({
      triedBefore,
      operations: 'check',
      without: run.outages.down(),
      limit: PAGE,
    });
    for (const record of records) {
      if (run.isOver()) return;
      if (run.outages.isDown(record.provider)) continue;
      const checked = await lookUpRecord(record, ctx, triedBefore, run.outages);
      if (checked === 'found') run.found.push(record.id);
      if (checked === 'unknown') {
        // The state of the call, as the list of overdue calls names it: told once.
        const state = record.openCall == null ? 'check' : callState(record.openCall);
        run.unknown.push({ paymentRecordId: record.id, state });
      }
    }
    if (records.length < PAGE) return;
  }
}

/** What operators hear from this run: each state of a payment once. */
async function collectAttention(
  ctx: PaymentContext,
  now: Date,
  run: Run,
  result: PaymentSettlementResult,
): Promise<void> {
  const [job] = await db.execute<{ created_at: Date | string }>(
    sql`SELECT created_at FROM cronjobs WHERE name = ${PAYMENT_SETTLEMENT_JOB} LIMIT 1`,
  );
  const updatedAt = job == null ? null : new Date(job.created_at);
  const holds = overdueHolds(await endedSessions(), now);
  const refused = updatedAt == null ? [] : await refusedPayments(updatedAt);
  const { attention } = result;
  attention.unknown = await claimTold([
    ...run.unknown,
    ...(await overdueCalls(now, updatedAt)),
    ...holds.overdue,
  ]);
  attention.left = await claimTold(holds.left);
  attention.failed = await claimTold([...run.refused, ...refused]);
  attention.found = run.found;
  const invoiced = updatedAt == null ? [] : await claimPaidAndInvoiced(updatedAt);
  // What this run found is told as that, with the hint at the invoice.
  attention.invoiced = invoiced.filter((id) => !run.found.includes(id));
  attention.returned = await claimReturnedRefunds(REFUNDS_PER_RUN, ctx);
  attention.terminals = await claimUnansweredTerminals(now);
  const guests = attention.terminals.map((t) => t.sessionId).filter((id) => id != null);
  for (const id of [...attention.unknown, ...attention.left]) {
    const record = await findRecord(id);
    if (record?.driverId == null && record?.sessionId != null) guests.push(record.sessionId);
  }
  await endGuestSessions(guests);
}

/** What one run of the job keeps in mind. */
class Run {
  readonly outages = new Outages();
  readonly unknown: ToldState[] = [];
  readonly refused: ToldState[] = [];
  readonly found: number[] = [];
  private readonly startedAt = Date.now();

  constructor(private readonly limitMs: number) {}

  /** The next run goes on: the cron worker has other jobs. */
  isOver(): boolean {
    return Date.now() - this.startedAt > this.limitMs;
  }
}

export interface PaymentSettlementOptions {
  /** Finishes a guest session (`handleGuestSessionEvent`); the caller has the templates of its receipt. */
  finishGuest?: (sessionId: string) => Promise<void>;
  /** How long the run asks providers. */
  limitMs?: number;
}

export async function runPaymentSettlement(
  ctx: PaymentContext,
  { finishGuest, limitMs = RUN_LIMIT_MS }: PaymentSettlementOptions = {},
): Promise<PaymentSettlementResult> {
  const now = new Date();
  const result: PaymentSettlementResult = {
    settled: 0,
    open: 0,
    sessions: 0,
    prepaidDebits: [],
    guestSessionIds: [],
    cancellationFees: [],
    notices: [],
    attention: { ...NOTHING_TO_TELL },
  };
  const run = new Run(limitMs);
  // One failed step does not keep the others from running (P9).
  const steps: Array<[name: string, step: () => Promise<void>]> = [
    ['open calls', () => askOpenCalls(ctx, now, run, result)],
    ['pending refunds', () => askPendingRefunds(ctx, run, result)],
    [
      'reservation fees',
      async () => {
        const fees = await resumeStaleReservationFees(ctx, now, run.outages, () => run.isOver());
        result.settled += fees.resumed;
        result.cancellationFees.push(...fees.cancellationFees);
      },
    ],
    ['ended sessions', () => settleSessions(ctx, run, result)],
    [
      'guest sessions',
      async () => {
        if (finishGuest != null) await finishGuests(finishGuest, ctx, run, result);
      },
    ],
    ['earlier releases', () => checkRecords(ctx, now, run)],
    ['operator notice', () => collectAttention(ctx, now, run, result)],
  ];
  for (const [name, step] of steps) {
    try {
      await step();
    } catch (err) {
      ctx.logger.error({ err, step: name }, 'Payment settlement step failed; the others go on');
    }
  }
  result.open = await countOpenCalls();
  return result;
}
