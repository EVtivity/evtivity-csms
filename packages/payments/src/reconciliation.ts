// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { COLLECTED_PAYMENT_STATUSES } from '@evtivity/lib/record-status';
import { sql } from 'drizzle-orm';
import { db, paymentReconciliationRuns } from '@evtivity/database';
import type { PaymentContext } from './context.js';
import { errorMessage } from './context.js';
import { PaymentProviderNotConfiguredError } from './errors.js';
import {
  REBILL_RESUME_MAX_HOURS,
  recordsAwaitingConfirmation,
  recordsRefundedSince,
  recordsWithPayments,
  rebillRequestedAt,
  staleRebillCharges,
} from './payment-records.js';
import type { PaymentRecord } from './payment-records.js';
import { resumeStaleAdjustments } from './session-payments.js';
import { paymentCharges } from './top-ups.js';
import type { PaymentCharge } from './top-ups.js';
import { readRefunds } from './refunds.js';
import { findEndedSessions } from './session-settler.js';
import type { SessionSettler } from './session-settler.js';
import type {
  PaymentProvider,
  PaymentProviderId,
  PaymentStatus,
  ProviderPaymentState,
} from './types.js';

export interface ReconciliationDiscrepancy {
  paymentRecordId: number;
  /** The provider the record is pinned to. */
  provider: string;
  /** The provider payment that differs: the hold, or one of its top-ups. */
  providerPaymentId: string;
  field: string;
  localValue: string;
  providerValue: string;
  /**
   * Set only for `pending_confirmation`: an async operation or refund the
   * provider has not confirmed for 24 hours (its webhook may be lost or
   * misconfigured; check the provider's webhook log). `rebill_pending`: an
   * operator re-bill charge whose outcome is unknown for longer than
   * REBILL_RESUME_MAX_HOURS (the re-bill no longer retries it; check the
   * provider for a payment with the key `rebill_<sessionId>`).
   * `unsettled_session`: a session that ended more than a day ago with a cost
   * nobody collected and nobody was told about; `providerPaymentId` names its
   * hold, if any. Absent: the provider's state differs from the record.
   */
  kind?: 'pending_confirmation' | 'rebill_pending' | 'unsettled_session';
}

export interface ReconciliationResult {
  checked: number;
  matched: number;
  discrepancies: ReconciliationDiscrepancy[];
  errors: string[];
}

const BATCH_SIZE = 200;
/** Provider reads at the same time: a batch of 200 at once ran into the rate limit. */
const PARALLEL_LOOKUPS = 10;

/** Statuses of a record whose payments were captured. */
const CAPTURED_STATUSES: ReadonlySet<PaymentStatus> = new Set(COLLECTED_PAYMENT_STATUSES);

function discrepancy(
  record: PaymentRecord,
  provider: PaymentProviderId,
  paymentId: string,
  field: string,
  localValue: string,
  providerValue: string,
): ReconciliationDiscrepancy {
  return {
    paymentRecordId: record.id,
    provider,
    providerPaymentId: paymentId,
    field,
    localValue,
    providerValue,
  };
}

type RecordLookup =
  | { kind: 'skipped' }
  | { kind: 'error'; paymentId: string; error: string }
  | {
      kind: 'read';
      record: PaymentRecord;
      provider: PaymentProviderId;
      states: Array<{ charge: PaymentCharge; state: ProviderPaymentState }>;
    };

/**
 * Compares payment records of the last `lookbackHours` with the provider each
 * is pinned to (its `provider` column), per charge (F14): the hold and each
 * top-up of `metadata.topUps` is read from the provider. The record status is
 * checked against the hold; the captured amount of each charge against what
 * the provider captured for it. Providers without a status lookup (async
 * providers, the simulated one) are skipped; their operations and refunds
 * that no webhook confirmed for 24 hours are reported as
 * `pending_confirmation` discrepancies instead. A provider that is not
 * configured in this process adds one error and its records are skipped.
 * Records are read in batches of 200, ten provider lookups at a time; a failed
 * lookup is an error, not a discrepancy.
 */
export async function reconcilePayments(
  ctx: PaymentContext,
  lookbackHours = 48,
): Promise<ReconciliationResult> {
  const result: ReconciliationResult = { checked: 0, matched: 0, discrepancies: [], errors: [] };
  const since = new Date(Date.now() - lookbackHours * 3600_000);
  ctx.logger.info({ lookbackHours, since }, 'Payment reconciliation started');

  // One lookup per provider, shared by the parallel reads of a batch.
  const providers = new Map<PaymentProviderId, Promise<PaymentProvider | null>>();
  function providerFor(id: PaymentProviderId): Promise<PaymentProvider | null> {
    let pending = providers.get(id);
    if (pending == null) {
      pending = ctx.registry.getPaymentProvider(id).catch((err: unknown) => {
        if (!(err instanceof PaymentProviderNotConfiguredError)) throw err;
        result.errors.push(`Payment provider ${id} not configured`);
        ctx.logger.warn(
          { provider: id },
          'Payment reconciliation skipped: provider not configured',
        );
        return null;
      });
      providers.set(id, pending);
    }
    return pending;
  }

  async function lookup(record: PaymentRecord): Promise<RecordLookup> {
    const holdId = record.providerPaymentId as string;
    if (record.provider == null) {
      return { kind: 'error', paymentId: holdId, error: 'Payment record has no provider' };
    }
    const provider = await providerFor(record.provider);
    if (provider?.getPaymentState == null || !provider.capabilities.stateLookup) {
      return { kind: 'skipped' };
    }
    const getState = provider.getPaymentState.bind(provider);
    const states: Array<{ charge: PaymentCharge; state: ProviderPaymentState }> = [];
    for (const charge of paymentCharges(record)) {
      try {
        states.push({ charge, state: await getState(charge.paymentId) });
      } catch (err) {
        return {
          kind: 'error',
          paymentId: charge.paymentId,
          error: errorMessage(err, 'Unknown error', 2000),
        };
      }
    }
    return { kind: 'read', record, provider: record.provider, states };
  }

  let lastId = 0;
  for (;;) {
    const batch = await recordsWithPayments(since, lastId, BATCH_SIZE);
    const last = batch[batch.length - 1];
    if (last == null) break;
    lastId = last.id;

    const lookups: RecordLookup[] = [];
    for (let i = 0; i < batch.length; i += PARALLEL_LOOKUPS) {
      lookups.push(...(await Promise.all(batch.slice(i, i + PARALLEL_LOOKUPS).map(lookup))));
    }

    for (const read of lookups) {
      if (read.kind === 'skipped') continue;
      result.checked++;
      if (read.kind === 'error') {
        result.errors.push(`Failed to retrieve ${read.paymentId}: ${read.error}`);
        ctx.logger.warn(
          { paymentId: read.paymentId, error: read.error },
          'Failed to read the payment during reconciliation',
        );
        continue;
      }
      const { record, provider, states } = read;
      const hold = states.find((s) => s.charge.kind === 'hold');
      const acceptable = hold?.state.acceptableLocalStatuses;
      if (hold != null && acceptable != null && !acceptable.has(record.status)) {
        result.discrepancies.push(
          discrepancy(
            record,
            provider,
            hold.charge.paymentId,
            'status',
            record.status,
            `${hold.state.providerStatus} (acceptable local: ${[...acceptable].join('|')})`,
          ),
        );
        continue;
      }
      // The received amount does not drop on refunds, so it also compares
      // for partially refunded and refunded records.
      let differs = false;
      if (CAPTURED_STATUSES.has(record.status) && record.capturedAmountCents != null) {
        for (const { charge, state } of states) {
          if (state.capturedCents == null || state.capturedCents === charge.capturedCents) continue;
          differs = true;
          result.discrepancies.push(
            discrepancy(
              record,
              provider,
              charge.paymentId,
              'capturedAmountCents',
              String(charge.capturedCents),
              String(state.capturedCents),
            ),
          );
        }
      }
      if (!differs) result.matched++;
    }
    if (batch.length < BATCH_SIZE) break;
  }

  await readRecentRefunds(result, ctx, providerFor);
  await resumeAdjustments(result, ctx);
  await addPendingConfirmations(result, ctx);
  await addStaleRebillCharges(result, ctx);
  await addUnsettledSessions(result, ctx);

  ctx.logger.info(
    {
      checked: result.checked,
      matched: result.matched,
      discrepancies: result.discrepancies.length,
      errors: result.errors.length,
    },
    'Payment reconciliation completed',
  );
  return result;
}

/** An async operation or refund older than this without its webhook is reported. */
export const PENDING_CONFIRMATION_HOURS = 24;
/** Pending refunds are looked for in records of this many days. */
const PENDING_REFUND_LOOKBACK_DAYS = 90;
const PENDING_CONFIRMATION_LIMIT = 500;

/**
 * Async providers have no status lookup (`stateLookup: false`), so their
 * captures, cancels and refunds are confirmed only by webhook. One the
 * provider has not confirmed for PENDING_CONFIRMATION_HOURS is a
 * `pending_confirmation` discrepancy (warn): the webhook may be lost or
 * misconfigured, and the provider's webhook log tells what happened.
 */
async function addPendingConfirmations(
  result: ReconciliationResult,
  ctx: PaymentContext,
): Promise<void> {
  const olderThan = new Date(Date.now() - PENDING_CONFIRMATION_HOURS * 3600_000);
  const since = new Date(Date.now() - PENDING_REFUND_LOOKBACK_DAYS * 86_400_000);
  const records = await recordsAwaitingConfirmation(olderThan, since, PENDING_CONFIRMATION_LIMIT);
  for (const record of records) {
    const provider = record.provider ?? 'unknown';
    const paymentId = record.providerPaymentId ?? '';
    const found: ReconciliationDiscrepancy[] = [];
    if (
      record.pendingOperation != null &&
      record.pendingOperationAt != null &&
      record.pendingOperationAt < olderThan
    ) {
      found.push({
        ...discrepancy(
          record,
          provider,
          paymentId,
          'pendingOperation',
          `${record.pendingOperation} ${record.pendingOperationRef ?? ''} requested ${record.pendingOperationAt.toISOString()}`.trim(),
          'not confirmed by webhook',
        ),
        kind: 'pending_confirmation',
      });
    }
    for (const refund of record.providerRefunds) {
      if (refund.state !== 'pending' || new Date(refund.requestedAt) >= olderThan) continue;
      found.push({
        ...discrepancy(
          record,
          provider,
          refund.paymentId,
          'providerRefunds',
          `refund ${refund.refundId} of ${String(refund.amountCents)} requested ${refund.requestedAt}`,
          'not confirmed by webhook',
        ),
        kind: 'pending_confirmation',
      });
    }
    for (const d of found) {
      ctx.logger.warn(
        { paymentRecordId: record.id, provider, field: d.field, localValue: d.localValue },
        'Payment operation not confirmed by the provider for 24 hours; check its webhook log',
      );
    }
    result.discrepancies.push(...found);
  }
}

/** A bank can return a refund for 30 days after it was done. */
const REFUND_REREAD_DAYS = 35;

/**
 * Reads the refunds of the last weeks again at a provider that can be asked: a
 * refund that failed after it was done, or whose events were lost, corrects
 * the record. The settlement job tells operators about one that failed
 * (`claimReturnedRefunds`), so it is no difference here.
 */
async function readRecentRefunds(
  result: ReconciliationResult,
  ctx: PaymentContext,
  providerFor: (id: PaymentProviderId) => Promise<PaymentProvider | null>,
): Promise<void> {
  const since = new Date(Date.now() - REFUND_REREAD_DAYS * 86_400_000);
  for (const record of await recordsRefundedSince('stripe', since)) {
    const provider = await providerFor('stripe');
    if (provider == null) return;
    try {
      const charges = [...new Set(record.providerRefunds.map((r) => r.paymentId))];
      await readRefunds(record.id, charges, provider, ctx);
    } catch (err) {
      const error = errorMessage(err, 'Unknown error', 2000);
      result.errors.push(`Failed to read the refunds of payment ${String(record.id)}: ${error}`);
      ctx.logger.warn({ paymentRecordId: record.id, error }, 'Refunds not read again');
    }
  }
}

const STALE_REBILL_LIMIT = 500;

/**
 * An operator re-bill charge whose provider call never answered (`pending`,
 * no provider payment id) for REBILL_RESUME_MAX_HOURS is a `rebill_pending`
 * discrepancy (warn, per record): the re-bill refuses to retry it once the
 * provider may no longer replay its key, so an operator checks the provider
 * for a payment with the key `rebill_<sessionId>`.
 */
async function addStaleRebillCharges(
  result: ReconciliationResult,
  ctx: PaymentContext,
): Promise<void> {
  const records = await staleRebillCharges(STALE_REBILL_LIMIT);
  for (const record of records) {
    const provider = record.provider ?? 'unknown';
    const requestedAt = rebillRequestedAt(record)?.toISOString() ?? 'unknown';
    const d: ReconciliationDiscrepancy = {
      ...discrepancy(
        record,
        provider,
        '',
        'status',
        `pending re-bill of session ${record.sessionId ?? ''} requested ${requestedAt}`,
        `unknown: check the provider for a payment with the key rebill_${record.sessionId ?? ''}`,
      ),
      kind: 'rebill_pending',
    };
    ctx.logger.warn(
      { paymentRecordId: record.id, sessionId: record.sessionId, provider, requestedAt },
      `Session re-bill charge without an answer for ${String(REBILL_RESUME_MAX_HOURS)} hours; check the provider`,
    );
    result.discrepancies.push(d);
  }
}

const UNSETTLED_SESSION_LOOKBACK_DAYS = 30;
const UNSETTLED_SESSION_LIMIT = 1000;
const UNSETTLED_WHY: Record<SessionSettler | 'card_moved', string> = {
  nobody: 'not collected',
  open_call: 'not collected: the payment provider has not answered',
  provider: 'not collected',
  invoice: 'the session is on an invoice, and the hold is still open',
  operator: 'left to the operator: the hold is still open',
  waiting: 'not collected: no final cost',
  card_moved: 'not collected: the RFID card has another driver now',
};

/**
 * Sessions that ended more than a day ago whose hold is still open, and
 * prepaid sessions without their debit: the settlement job settles newer ones
 * within minutes, so these need an operator (they ended before the update that
 * brought the job, have no final cost, or cannot be settled).
 */
async function addUnsettledSessions(
  result: ReconciliationResult,
  ctx: PaymentContext,
): Promise<void> {
  const ended = await findEndedSessions({
    endedAfter: sql`now() - make_interval(days => ${UNSETTLED_SESSION_LOOKBACK_DAYS})`,
    endedBefore: sql`now() - interval '1 day'`,
    limit: UNSETTLED_SESSION_LIMIT,
  });
  // A pending operation is reported as such, and an invoice collects a prepaid session.
  const sessions = ended.filter(
    (s) => s.settler !== 'provider' && !(s.settler === 'invoice' && s.paymentRecordId == null),
  );
  for (const session of sessions) {
    const cost = session.finalCostCents;
    result.discrepancies.push({
      paymentRecordId: session.paymentRecordId ?? 0,
      provider: session.provider ?? 'prepaid',
      providerPaymentId: session.providerPaymentId ?? '',
      field: 'session',
      localValue: `session ${session.sessionId}, final cost ${cost == null ? 'not known' : String(cost)}`,
      providerValue: UNSETTLED_WHY[session.cardMoved ? 'card_moved' : session.settler],
      kind: 'unsettled_session',
    });
  }
  if (sessions.length > 0) {
    ctx.logger.warn({ count: sessions.length }, 'Ended sessions whose payment nobody collected');
  }
}

/**
 * Re-drives adjustment claims without a provider reference older than an hour
 * (`resumeStaleAdjustments`, same key). A claim that cannot be re-driven is
 * an error of the run; one still open after 24 hours is also reported as
 * `pending_confirmation` below. Fail-open: a failed lookup is one error.
 */
async function resumeAdjustments(result: ReconciliationResult, ctx: PaymentContext): Promise<void> {
  try {
    const resumed = await resumeStaleAdjustments(ctx);
    for (const skipped of resumed.skipped) {
      result.errors.push(
        `Stale adjustment of payment record ${String(skipped.paymentRecordId)} not resumed: ${skipped.reason}`,
      );
    }
  } catch (err) {
    ctx.logger.warn({ err }, 'Stale adjustment lookup failed');
    result.errors.push(`Stale adjustment lookup failed: ${errorMessage(err, 'Unknown error')}`);
  }
}

/** Runs reconciliation and stores the run (`payment_reconciliation_runs`). */
export async function runPaymentReconciliation(ctx: PaymentContext): Promise<ReconciliationResult> {
  const result = await reconcilePayments(ctx);
  await db.insert(paymentReconciliationRuns).values({
    checkedCount: result.checked,
    matchedCount: result.matched,
    discrepancyCount: result.discrepancies.length,
    errorCount: result.errors.length,
    discrepancies: result.discrepancies,
    errors: result.errors.length > 0 ? result.errors : null,
  });
  return result;
}
