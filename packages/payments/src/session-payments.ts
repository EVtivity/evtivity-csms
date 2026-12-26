// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, sql } from 'drizzle-orm';
import {
  chargingSessions,
  chargingStations,
  db,
  driverPaymentMethods,
  driverTokens,
  getPlatformFeePercent,
  pgConnectionErrorKind,
} from '@evtivity/database';
import { sessionChargeTax } from '@evtivity/lib';
import { errorMessage } from './context.js';
import type { PaymentContext } from './context.js';
import {
  PaymentDeclinedError,
  PaymentOutcomePendingError,
  PaymentProviderNotConfiguredError,
  PaymentProviderUnavailableError,
} from './errors.js';
import type { ProviderFailure } from './provider-failure.js';
import { adjustKey, cancelKey } from './idempotency-keys.js';
import { cancelCall, captureCall, driveOpenCall, topUpCall } from './open-calls.js';
import { Outages } from './outages.js';
import { lookUpNow } from './payment-checks.js';
import { isNoAnswer } from './provider-failure.js';
import type { ChargeSplit, OpenCallOutcome } from './open-calls.js';
import type { OpenPaymentCall } from '@evtivity/database';
import { classifySessionPayment } from './payment-mode.js';
import { pinnedProvider } from './pinning.js';
import {
  clearPendingAdjustment,
  dropOpenCall,
  findRecord,
  isSessionOnInvoice,
  findSessionHold,
  findSessionRecord,
  keepHoldForOperator,
  markAdjustmentPending,
  markShortfallReason,
  openPaymentCall,
  recordFailedHold,
  recordHold,
  restartOpenCall,
  setAdjustmentRef,
  reclaimStaleAdjustment,
  settlePrepaidSession,
  staleAdjustmentClaims,
  touchRecord,
} from './payment-records.js';
import { holdLeftTo, unpricedSql } from './session-settler.js';
import type { PaymentRecord } from './payment-records.js';
import {
  PAYOUT_NOT_READY_FAILURE,
  PAYOUT_NOT_READY_REASON,
  sitePayoutReadiness,
} from './payout-accounts.js';
import { getSitePaymentConfig } from './settings.js';
import { needsOperatorAnswer } from './stopped-calls.js';
import { topUpCharges } from './top-ups.js';
import type { PaymentProvider, PaymentStatus, ProviderState } from './types.js';

/** Hold amount, site config and payout account of new holds at a site. */
export interface HoldTerms {
  preAuthAmountCents: number;
  sitePaymentConfigId: number | null;
  /** The payout account of a destination charge; set only when the account is ready. */
  payoutAccountId: string | null;
  /**
   * The site's payout account cannot receive payments yet (not `active`, or
   * its status could not be read): new holds and charges are refused (O5,
   * fail closed), never moved to the platform.
   */
  payoutBlocked: boolean;
}

/**
 * The enabled site config wins over the global `payments.preAuthAmountCents`.
 * Its payout account is used only when it is ready (`sitePayoutReadiness`).
 */
export async function holdTerms(ctx: PaymentContext, siteId: string | null): Promise<HoldTerms> {
  const site = siteId != null ? await getSitePaymentConfig(siteId) : null;
  if (siteId != null && site != null) {
    const readiness =
      site.payoutAccountId == null ? 'none' : await sitePayoutReadiness(siteId, ctx);
    return {
      preAuthAmountCents: site.preAuthAmountCents,
      sitePaymentConfigId: site.configId,
      payoutAccountId: readiness === 'ready' ? site.payoutAccountId : null,
      payoutBlocked: readiness === 'not_ready',
    };
  }
  const settings = await ctx.registry.settings();
  return {
    preAuthAmountCents: settings.preAuthAmountCents,
    sitePaymentConfigId: null,
    payoutAccountId: null,
    payoutBlocked: false,
  };
}

export interface SessionHoldInput {
  sessionId: string;
  /** The session's driver (null on an operator pre-auth of a session without one). */
  driverId: string | null;
  /**
   * A `driver_payment_methods` row of `driverId`; null takes the driver's
   * default method. Another driver's row, or any row on a session without a
   * driver, answers `no_method`.
   */
  methodRowId: number | null;
  siteId: string | null;
  /** Operator override; default the site or global hold amount. */
  amountCents?: number;
  trigger: 'portal_start' | 'projection_gate' | 'operator';
}

export type HoldOutcome =
  | { outcome: 'authorized'; paymentRecordId: number; paymentId: string }
  /** The session already has a payment record (a replay, or the other trigger placed it). */
  | { outcome: 'exists'; paymentRecordId: number; status: PaymentStatus }
  /**
   * Declined or not authorizable off session; a `failed` record was written
   * when none existed. `failure` is `declined` when the provider refused the
   * payment (card declined, authentication required) or the site's payout
   * account is not ready (`code` set, no provider call was made), and
   * `provider_error` when the provider call failed (unreachable, rejected
   * credentials or configuration).
   */
  | {
      outcome: 'declined';
      reason: string;
      paymentRecordId: number | null;
      failure: 'declined' | 'provider_error';
      code?: 'payout_account_not_ready';
    }
  /** The provider the method is pinned to is not available in this process. */
  | { outcome: 'not_configured'; providerId: string }
  | { outcome: 'no_method' }
  /** The hold was placed but its record could not be written; the hold was cancelled. */
  | { outcome: 'record_failed'; reason: string };

export interface MethodRow {
  id: number;
  provider: string;
  customerId: string;
  methodId: string;
}

export async function sessionMethod(
  input: Pick<SessionHoldInput, 'driverId' | 'methodRowId'>,
): Promise<MethodRow | null> {
  // The given row of the session's driver, else that driver's default method.
  // A session without a driver has no method: a row id alone could name
  // another driver's card (P11, the operator pre-authorize route).
  if (input.driverId == null) return null;
  const condition =
    input.methodRowId != null
      ? and(
          eq(driverPaymentMethods.id, input.methodRowId),
          eq(driverPaymentMethods.driverId, input.driverId),
        )
      : and(
          eq(driverPaymentMethods.driverId, input.driverId),
          eq(driverPaymentMethods.isDefault, true),
        );
  const [row] = await db
    .select({
      id: driverPaymentMethods.id,
      provider: driverPaymentMethods.provider,
      customerId: driverPaymentMethods.providerCustomerId,
      methodId: driverPaymentMethods.providerPaymentMethodId,
    })
    .from(driverPaymentMethods)
    .where(condition)
    .limit(1);
  return row ?? null;
}

async function sessionCurrency(sessionId: string): Promise<string | null> {
  const [row] = await db
    .select({ currency: sql<string>`upper(${chargingSessions.currency})` })
    .from(chargingSessions)
    .where(eq(chargingSessions.id, sessionId));
  return row?.currency ?? null;
}

/**
 * Places the manual-capture hold of a driver session and records it. The
 * three triggers (portal fail-fast start, OCPP projection gate, operator)
 * share the idempotency key `preauth_<sessionId>` (P7), so a retry or the
 * second trigger never places a second hold; an existing record is returned
 * as `exists` without calling the provider. The hold is off session
 * (merchant initiated), in the session's currency, on the site's payout
 * account. When the record cannot be written after the provider placed the
 * hold, the hold is cancelled (P4 compensation) and logged at error.
 */
export async function authorizeSessionHold(
  input: SessionHoldInput,
  ctx: PaymentContext,
): Promise<HoldOutcome> {
  const existing = await findSessionRecord(input.sessionId);
  if (existing != null) {
    return { outcome: 'exists', paymentRecordId: existing.id, status: existing.status };
  }
  const method = await sessionMethod(input);
  if (method == null) return { outcome: 'no_method' };

  let provider: PaymentProvider;
  try {
    provider = await pinnedProvider(ctx.registry, method.provider);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) {
      return { outcome: 'not_configured', providerId: err.providerId };
    }
    throw err;
  }

  const [terms, currency] = await Promise.all([
    holdTerms(ctx, input.siteId),
    sessionCurrency(input.sessionId),
  ]);
  if (currency == null) throw new Error(`Session ${input.sessionId} not found`);
  const amountCents = input.amountCents ?? terms.preAuthAmountCents;
  const failed = (reason: string): Promise<number | null> =>
    recordFailedHold(
      {
        sessionId: input.sessionId,
        driverId: input.driverId,
        sitePaymentConfigId: terms.sitePaymentConfigId,
        provider: provider.id,
        customerId: method.customerId,
        methodId: method.methodId,
        source: 'web_portal',
        currency,
        preAuthAmountCents: input.trigger === 'operator' ? amountCents : null,
        reason,
      },
      ctx,
    );

  if (terms.payoutBlocked) {
    ctx.logger.warn(
      { sessionId: input.sessionId, siteId: input.siteId, trigger: input.trigger },
      'Session pre-authorization refused: the payout account of the site is not ready',
    );
    let recordId: number | null = null;
    try {
      recordId = await failed(PAYOUT_NOT_READY_FAILURE);
    } catch (dbErr) {
      ctx.logger.error(
        { err: dbErr, sessionId: input.sessionId },
        'Failed to record the refused pre-authorization',
      );
    }
    return {
      outcome: 'declined',
      reason: PAYOUT_NOT_READY_REASON,
      paymentRecordId: recordId,
      failure: 'declined',
      code: 'payout_account_not_ready',
    };
  }

  let paymentId: string;
  let providerState: ProviderState | null = null;
  try {
    const hold = await provider.authorizeHold({
      method: { kind: 'saved', customerId: method.customerId, methodId: method.methodId },
      initiator: 'merchant',
      merchantReference: `sess_${input.sessionId}`,
      amountCents,
      currency,
      payoutAccountId: terms.payoutAccountId,
      idempotencyKey: `preauth_${input.sessionId}`,
    });
    if (hold.status !== 'authorized') {
      // Off session there is nobody to complete a 3DS step.
      throw new PaymentDeclinedError('Payment requires authentication', {
        code: 'authentication_required',
      });
    }
    paymentId = hold.paymentId;
    providerState = hold.providerState ?? null;
  } catch (err) {
    const reason = errorMessage(err, 'Unknown pre-auth error');
    ctx.logger.warn(
      { err, sessionId: input.sessionId, trigger: input.trigger },
      'Session pre-authorization declined',
    );
    let recordId: number | null = null;
    try {
      recordId = await failed(reason);
    } catch (dbErr) {
      ctx.logger.error(
        { err: dbErr, sessionId: input.sessionId },
        'Failed to record the declined pre-authorization',
      );
    }
    return {
      outcome: 'declined',
      reason,
      paymentRecordId: recordId,
      failure: err instanceof PaymentDeclinedError ? 'declined' : 'provider_error',
    };
  }

  try {
    const recordId = await recordHold(
      {
        sessionId: input.sessionId,
        driverId: input.driverId,
        sitePaymentConfigId: terms.sitePaymentConfigId,
        provider: provider.id,
        paymentId,
        customerId: method.customerId,
        methodId: method.methodId,
        source: 'web_portal',
        currency,
        preAuthAmountCents: amountCents,
        providerState,
      },
      ctx,
    );
    if (recordId != null) return { outcome: 'authorized', paymentRecordId: recordId, paymentId };
    // A concurrent trigger recorded first. With the shared key it is this hold.
    const winner = await findSessionRecord(input.sessionId);
    if (winner == null) throw new Error('Payment record vanished after a conflict');
    return { outcome: 'exists', paymentRecordId: winner.id, status: winner.status };
  } catch (err) {
    ctx.logger.error(
      { err, sessionId: input.sessionId, paymentId },
      'Failed to record successful pre-auth; reversing the hold',
    );
    try {
      await provider.cancelHold({
        paymentId,
        merchantReference: `sess_${input.sessionId}`,
        idempotencyKey: cancelKey(paymentId),
      });
    } catch (cancelErr) {
      ctx.logger.error(
        { err: cancelErr, sessionId: input.sessionId, paymentId },
        'Failed to cancel the hold after the record write failed; manual reconciliation required',
      );
    }
    return { outcome: 'record_failed', reason: errorMessage(err, 'Unknown database error') };
  }
}

interface SessionCharge {
  finalCostCents: number | null;
  tariffTaxRate: string | null;
  costBreakdown: unknown;
  siteId: string | null;
  onInvoice: boolean;
}

async function sessionCharge(sessionId: string): Promise<SessionCharge | null> {
  const [row] = await db
    .select({
      finalCostCents: chargingSessions.finalCostCents,
      tariffTaxRate: chargingSessions.tariffTaxRate,
      costBreakdown: chargingSessions.costBreakdown,
      // The session's own site, as the re-bill and the site access checks;
      // the station's current site only for a session stored without one
      // (a moved station billed the old site's sessions with the new site's
      // platform fee).
      siteId: sql<string | null>`coalesce(${chargingSessions.siteId}, ${chargingStations.siteId})`,
      onInvoice: sql<boolean>`${chargingSessions.invoiceId} IS NOT NULL`,
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
    .where(eq(chargingSessions.id, sessionId));
  return row ?? null;
}

export type ManualCaptureOutcome =
  | { status: 'captured' | 'cancelled'; record: PaymentRecord }
  | { status: 'no_hold' }
  | { status: 'missing_payment_id' }
  | { status: 'not_configured'; providerId: string }
  | { status: 'exceeds_hold'; holdCents: number }
  /** The session is on an invoice, which collects the cost: nothing is charged beside it. */
  | { status: 'on_invoice' }
  /** An earlier request may have gone through, and only an operator can say (`settleStoppedCall`). */
  | { status: 'not_settled' }
  | ProviderFailure;

/** How a charge of the session splits into net, tax and platform fee. */
async function chargeSplit(charge: SessionCharge | null): Promise<ChargeSplit> {
  return {
    feeTax: sessionChargeTax({
      finalCostCents: charge?.finalCostCents ?? null,
      tariffTaxRate: charge?.tariffTaxRate ?? null,
      costBreakdown: charge?.costBreakdown ?? null,
    }),
    platformFeePercent: await getPlatformFeePercent(charge?.siteId ?? null),
  };
}

/** Whether two calls ask the provider for the same thing. */
function sameRequest(open: OpenPaymentCall, call: OpenPaymentCall): boolean {
  if (open.operation === 'capture' && call.operation === 'capture') {
    return open.request.amountCents === call.request.amountCents;
  }
  return open.operation === call.operation;
}

/**
 * Stores a call and asks it. A call that is open already is asked again when
 * it asks for the same thing (its first answer was lost), and refused when it
 * asks for another: what it did is not known yet. A call nobody can answer any
 * more (`stoppedAt`) ends only with an operator who asks again: they were told
 * to check the payment at the provider first.
 */
async function askCall(
  record: PaymentRecord,
  call: OpenPaymentCall,
  ctx: PaymentContext,
  byOperator = false,
): Promise<OpenCallOutcome> {
  let open = record.openCall ?? null;
  if (byOperator && open?.operation === 'top_up' && open.stoppedAt != null) {
    // Asked before, so it may have gone through: looked up and asked again with
    // its own key when the provider can be asked, never sent as a new charge.
    const provider = await pinnedProvider(ctx.registry, record.provider);
    const again = provider.findCharge == null ? null : await restartOpenCall(record.id, open.key);
    if (again != null) return driveOpenCall(again, ctx, { again: true });
  }
  // A lookup of an earlier release that found no answer: the charge may have been made.
  const undecided = open?.operation === 'check';
  if (byOperator && open?.stoppedAt != null && !undecided) {
    record = (await dropOpenCall(record.id, open.key)) ?? record;
    open = record.openCall ?? null;
  }
  if (open == null) {
    const opened = await openPaymentCall(record, call);
    if (opened != null) return driveOpenCall(opened, ctx);
  } else if (sameRequest(open, call) && open.stoppedAt == null) {
    return driveOpenCall(record, ctx, { again: true });
  }
  return {
    state: 'unknown',
    operation: call.operation === 'top_up' ? 'top_up' : 'capture',
    record: (await findRecord(record.id)) ?? record,
    reason: 'An earlier request for this payment is not confirmed yet',
    noAnswer: false,
  };
}

/**
 * Operator capture of a session hold: `amountCents` (default the session's
 * final cost), or a cancel at 0. Same idempotency keys as the capture on
 * session end (`capture_<paymentId>`, `cancel_<paymentId>`). A provider that
 * refuses gives its refusal and the hold stays open. A provider that does not
 * answer leaves the call open: the settlement job asks again.
 */
export async function captureSessionHold(
  input: { sessionId: string; amountCents?: number },
  ctx: PaymentContext,
): Promise<ManualCaptureOutcome> {
  const record = await findSessionHold(input.sessionId);
  if (record == null) return { status: 'no_hold' };
  if (record.providerPaymentId == null) return { status: 'missing_payment_id' };
  const session = await sessionCharge(input.sessionId);
  const amountCents = input.amountCents ?? session?.finalCostCents ?? 0;
  // A capture never takes more than the driver authorized.
  const holdCents = record.preAuthAmountCents;
  if (holdCents != null && amountCents > holdCents) {
    return { status: 'exceeds_hold', holdCents };
  }
  if (amountCents > 0 && session?.onInvoice === true) return { status: 'on_invoice' };
  if (needsOperatorAnswer(record)) return { status: 'not_settled' };
  try {
    await pinnedProvider(ctx.registry, record.provider);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) {
      return { status: 'not_configured', providerId: err.providerId };
    }
    throw err;
  }
  const merchantReference = `sess_${input.sessionId}`;
  const call =
    amountCents === 0
      ? cancelCall(record, { merchantReference, failureReason: null, onRefusal: 'keep' })
      : captureCall(record, {
          ...(await chargeSplit(session)),
          amountCents,
          merchantReference,
          authorizedCents: null,
          failureReason: null,
          onRefusal: 'keep',
          next: null,
        });
  const outcome = await askCall(record, call, ctx, true);
  switch (outcome.state) {
    case 'declined':
      return { status: 'provider_refused', reason: outcome.reason };
    case 'unknown':
      // An invoice took the session right before the request was stored.
      if (
        amountCents > 0 &&
        outcome.record.openCall == null &&
        (await isSessionOnInvoice(input.sessionId))
      ) {
        return { status: 'on_invoice' };
      }
      return { status: 'provider_unavailable', reason: outcome.reason };
    case 'done':
      return {
        status: outcome.record.status === 'cancelled' ? 'cancelled' : 'captured',
        record: outcome.record,
      };
  }
}

/**
 * Cancels an open hold (cost 0, or a session given up on) and records it. A
 * provider that refuses or does not answer is thrown to the caller; without an
 * answer the call stays open and the settlement job asks again.
 */
export async function cancelSessionHold(
  record: PaymentRecord,
  reason: string,
  ctx: PaymentContext,
): Promise<void> {
  if (record.providerPaymentId == null) return;
  const outcome = await askCall(
    record,
    cancelCall(record, {
      merchantReference:
        record.sessionId != null ? `sess_${record.sessionId}` : `rec_${String(record.id)}`,
      failureReason: null,
      onRefusal: 'keep',
    }),
    ctx,
  );
  if (outcome.state === 'done') {
    if (outcome.record.status !== 'cancelled') {
      ctx.logger.warn(
        { paymentRecordId: record.id, reason },
        'Hold cancelled but the record had moved on',
      );
    }
    return;
  }
  if (outcome.state === 'declined') throw new PaymentDeclinedError(outcome.reason);
  throw outcome.noAnswer
    ? new PaymentProviderUnavailableError(outcome.reason)
    : new PaymentOutcomePendingError(outcome.reason);
}

export type OpenHoldCancelOutcome =
  | { status: 'cancelled'; paymentRecordId: number }
  /** No open hold on the session (none placed, or already settled). */
  | { status: 'none' };

/**
 * Cancels the open hold of a session that ended without being billed (a
 * remote start the driver never plugged in for, a stale session the cleanup
 * faulted), through the provider it is pinned to (`cancel_<paymentId>`). No
 * capture, whatever the session's cost. A provider error is thrown to the
 * caller.
 */
export async function cancelOpenSessionHold(
  sessionId: string,
  reason: string,
  ctx: PaymentContext,
): Promise<OpenHoldCancelOutcome> {
  const record = await findSessionHold(sessionId);
  if (record?.providerPaymentId == null) return { status: 'none' };
  if (record.openCall?.operation === 'capture') {
    // The hold is being captured and the answer is not known: the settlement job finishes it.
    ctx.logger.warn(
      { sessionId, paymentRecordId: record.id, reason },
      'Hold not cancelled: its capture is not confirmed yet',
    );
    return { status: 'none' };
  }
  await cancelSessionHold(record, reason, ctx);
  ctx.logger.info({ sessionId, paymentRecordId: record.id, reason }, 'Open session hold cancelled');
  return { status: 'cancelled', paymentRecordId: record.id };
}

export type ShortfallRetryOutcome =
  | { status: 'recovered'; record: PaymentRecord; shortfallCents: number; topUpId: string }
  | { status: 'failed'; reason: string }
  /** The provider did not answer; the settlement job asks again with the same key. */
  | { status: 'unconfirmed'; reason: string }
  | { status: 'not_found' }
  | { status: 'not_recoverable'; reason: string }
  /** The session is on an invoice, which collects the rest. */
  | { status: 'on_invoice' }
  /** An earlier charge may have gone through, and only an operator can say (`settleStoppedCall`). */
  | { status: 'not_settled' }
  | { status: 'not_configured'; providerId: string };

/**
 * The provider's minimum charge when `amountCents` is below it (the provider
 * would refuse that charge), else null. Providers without a known minimum
 * never block.
 */
export function belowMinimumCharge(
  provider: PaymentProvider,
  currency: string,
  amountCents: number,
): number | null {
  const minimum = provider.minimumChargeCents?.(currency) ?? null;
  return minimum != null && amountCents > 0 && amountCents < minimum ? minimum : null;
}

/** Failure reason of a shortfall too small to charge. Not `Top-up declined:`, so never retried. */
function belowMinimumReason(
  shortfallCents: number,
  minimumCents: number,
  currency: string,
): string {
  return `Top-up below the provider minimum charge (${String(minimumCents)}c ${currency.toUpperCase()}); shortfall ${String(shortfallCents)}c not collectable`;
}

/** Start of the failure reason of a hold released because the cost is below the provider minimum. */
export const BELOW_MINIMUM_CAPTURE_PREFIX = 'Capture below the provider minimum charge';

/**
 * True when a payment record is a hold released, not captured, because the
 * session cost was below the provider minimum charge: nothing was charged.
 */
export function isReleasedBelowMinimum(record: {
  status: string;
  failureReason: string | null;
}): boolean {
  return (
    record.status === 'cancelled' &&
    record.failureReason != null &&
    record.failureReason.startsWith(BELOW_MINIMUM_CAPTURE_PREFIX)
  );
}

/**
 * Failure reason of a cost too small to capture: the hold is released and the
 * cost stays unpaid. A capture the provider refuses would leave the hold open.
 */
export function belowMinimumCaptureReason(
  costCents: number,
  minimumCents: number,
  currency: string,
): string {
  return `${BELOW_MINIMUM_CAPTURE_PREFIX} (${String(minimumCents)}c ${currency.toUpperCase()}); ${String(costCents)}c not collectable, hold released`;
}

type ShortfallTry =
  | { state: 'none'; reason: string }
  | { state: 'on_invoice' }
  | { state: 'not_settled' }
  | { state: 'not_configured'; providerId: string }
  | { state: 'below_minimum'; reason: string; minimumCents: number }
  | { state: 'asked'; outcome: OpenCallOutcome; shortfallCents: number };

/**
 * Asks for the shortfall of a captured record: the open top-up when there is
 * one, else a new one with the next key. Only a `captured` record: a refunded,
 * failed or released payment has no shortfall to collect.
 */
async function askShortfall(
  record: PaymentRecord,
  by: { askedBy: 'operator' | 'daily_retry'; actorUserId: string | null },
  ctx: PaymentContext,
): Promise<ShortfallTry> {
  if (record.providerPaymentId == null) {
    return { state: 'none', reason: 'Payment has no provider payment' };
  }
  if (record.sessionId == null) {
    return { state: 'none', reason: 'Payment is not linked to a session' };
  }
  if (record.status !== 'captured') return { state: 'none', reason: 'Payment is not captured' };
  const charge = await sessionCharge(record.sessionId);
  const finalCostCents = charge?.finalCostCents ?? 0;
  const capturedCents = record.capturedAmountCents ?? 0;
  const shortfallCents = finalCostCents - capturedCents;
  if (charge == null || shortfallCents <= 0) {
    return { state: 'none', reason: 'No shortfall to recover' };
  }
  // The invoice says what is still owed: nobody charges beside it.
  if (charge.onInvoice) return { state: 'on_invoice' };
  if (needsOperatorAnswer(record)) return { state: 'not_settled' };
  let provider: PaymentProvider;
  try {
    provider = await pinnedProvider(ctx.registry, record.provider);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) {
      return { state: 'not_configured', providerId: err.providerId };
    }
    throw err;
  }
  const minimumCents = belowMinimumCharge(provider, record.currency, shortfallCents);
  if (minimumCents != null) {
    return {
      state: 'below_minimum',
      reason: belowMinimumReason(shortfallCents, minimumCents, record.currency),
      minimumCents,
    };
  }
  // Same payment method and payout account, with the platform fee of the
  // increment on its net amount, so capture and top-ups add up to the fee of
  // the final cost.
  const call = topUpCall(record, {
    ...(await chargeSplit(charge)),
    capturedCents,
    finalCostCents,
    ...by,
  });
  const outcome = await askCall(record, call, ctx, by.askedBy === 'operator');
  if (
    outcome.state === 'unknown' &&
    outcome.record.openCall == null &&
    (await isSessionOnInvoice(record.sessionId))
  ) {
    return { state: 'on_invoice' };
  }
  return { state: 'asked', outcome, shortfallCents };
}

/**
 * Operator retry of a recorded shortfall (`captured` below the final cost).
 * A refusal returns `failed` and leaves the record for the next try, which
 * gets a new key. Without an answer the top-up stays open (`unconfirmed`), so
 * a second click asks the same request again.
 */
export async function retryShortfallForRecord(
  input: { recordId: number; actorUserId: string },
  ctx: PaymentContext,
): Promise<ShortfallRetryOutcome> {
  const found = await findRecord(input.recordId);
  if (found == null) return { status: 'not_found' };
  const record = await lookUpNow(found, ctx);
  const tried = await askShortfall(
    record,
    { askedBy: 'operator', actorUserId: input.actorUserId },
    ctx,
  );
  switch (tried.state) {
    case 'none':
    case 'below_minimum':
      return { status: 'not_recoverable', reason: tried.reason };
    case 'on_invoice':
    case 'not_settled':
      return { status: tried.state };
    case 'not_configured':
      return { status: 'not_configured', providerId: tried.providerId };
    case 'asked':
      break;
  }
  const { outcome, shortfallCents } = tried;
  if (outcome.state === 'declined') return { status: 'failed', reason: outcome.reason };
  if (outcome.state === 'unknown') return { status: 'unconfirmed', reason: outcome.reason };
  const topUps = topUpCharges(outcome.record);
  return {
    status: 'recovered',
    record: outcome.record,
    shortfallCents,
    topUpId: topUps[topUps.length - 1]?.paymentId ?? '',
  };
}

/** Shortfalls one daily run tries. */
const SHORTFALL_RETRY_LIMIT = 500;
export interface ShortfallRetryResult {
  total: number;
  recovered: number;
  stillFailed: number;
  notCollectable: number;
  /** No answer: the settlement job asks again. */
  notConfirmed: number;
}

/**
 * Daily retry of refused top-ups (records `captured` below the final cost
 * with a `Top-up declined:` reason, last 30 days), the least recently tried
 * first, so a long list never keeps the newer ones out. A record still
 * refused gets the new reason and is tried again next run with a new key.
 */
export async function retryShortfalls(ctx: PaymentContext): Promise<ShortfallRetryResult> {
  const rows = await db.execute<{ pr_id: number }>(sql`
    SELECT pr.id AS pr_id
    FROM payment_records pr
    JOIN charging_sessions cs ON cs.id = pr.session_id
    WHERE pr.status = 'captured'
      AND pr.open_call IS NULL
      AND pr.failure_reason LIKE 'Top-up declined:%'
      AND pr.captured_amount_cents IS NOT NULL
      AND cs.final_cost_cents > pr.captured_amount_cents
      AND pr.created_at > now() - interval '30 days'
    ORDER BY pr.updated_at ASC, pr.id ASC
    LIMIT ${SHORTFALL_RETRY_LIMIT}
  `);
  const result: ShortfallRetryResult = {
    total: rows.length,
    recovered: 0,
    stillFailed: 0,
    notCollectable: 0,
    notConfirmed: 0,
  };
  const outages = new Outages();
  for (const row of rows) {
    const record = await findRecord(row.pr_id);
    if (record == null || outages.isDown(record.provider)) continue;
    try {
      const tried = await askShortfall(record, { askedBy: 'daily_retry', actorUserId: null }, ctx);
      switch (tried.state) {
        case 'none':
        case 'on_invoice':
        case 'not_settled':
          await touchRecord(record.id);
          break;
        case 'not_configured':
          await touchRecord(record.id);
          ctx.logger.warn(
            { paymentRecordId: record.id, providerId: tried.providerId },
            'Payment provider not configured; cannot retry the shortfall',
          );
          break;
        case 'below_minimum':
          // Refused before the minimum check (or under a lower minimum): the
          // reason later runs skip.
          result.notCollectable++;
          ctx.logger.warn(
            { paymentRecordId: record.id, minimumCents: tried.minimumCents },
            'Shortfall below the provider minimum charge; no further retries',
          );
          await markShortfallReason(record.id, tried.reason);
          break;
        case 'asked':
          outages.record(
            record.provider,
            !(tried.outcome.state === 'unknown' && tried.outcome.noAnswer),
          );
          if (tried.outcome.state === 'done') result.recovered++;
          else if (tried.outcome.state === 'declined') result.stillFailed++;
          else result.notConfirmed++;
          break;
      }
    } catch (err) {
      // The record keeps its reason or its open call and is tried again (P9).
      result.notConfirmed++;
      ctx.logger.warn(
        { err, paymentRecordId: record.id },
        'Capture retry stopped; it is tried again',
      );
    }
  }
  if (outages.down().length > 0) {
    ctx.logger.warn(
      { total: rows.length, providers: outages.down() },
      'A payment provider does not answer; its remaining shortfalls wait for the next run',
    );
  }
  return result;
}

export type SettlementOutcome =
  /** The prepaid balance of the session's token was debited. */
  | {
      mode: 'prepaid';
      tokenId: string;
      debitedCents: number;
      balanceCents: number;
      /** The debit was already recorded (a repeated settlement); nothing was debited now. */
      repeated?: true;
    }
  | {
      mode: 'card';
      status: 'captured';
      paymentRecordId: number;
      driverId: string;
      /** The hold capture plus a successful top-up. */
      capturedCents: number;
      /** Final cost above what was collected (a declined top-up); 0 otherwise. */
      shortfallCents: number;
    }
  | { mode: 'card'; status: 'cancelled'; paymentRecordId: number }
  | { mode: 'card'; status: 'failed'; paymentRecordId: number; driverId: string; reason: string }
  /**
   * Not known yet: the provider did not answer, or another process settles it
   * now. The settlement job asks again and tells the driver then. Nothing is
   * said to the driver before.
   */
  | {
      mode: 'card';
      status: 'unconfirmed';
      paymentRecordId: number;
      driverId: string;
      /** The provider did not answer at all (`isNoAnswer`). */
      noAnswer?: true;
    }
  /**
   * The hold is being raised to the final cost (an async authorisation
   * adjustment). The record stays `pre_authorized` with `pending_operation =
   * 'adjust'`; the adjustment webhook captures (`settleAdjustedHold`) and the
   * driver hears about the payment then.
   */
  | { mode: 'card'; status: 'adjusting'; paymentRecordId: number; driverId: string }
  /**
   * Charge on account (`billing_mode = 'account'`): billed to the fleet on its
   * invoice. No provider call and no payment record; the billing state is the
   * session's invoice (`invoice_id`).
   */
  | { mode: 'account'; billingFleetId: string }
  /**
   * The open hold is not for a settlement (`holdLeftTo`): the session is on an
   * invoice, the hold is an operator's, or the final cost is missing.
   */
  | { mode: 'left'; to: 'invoice' | 'operator' | 'waiting'; paymentRecordId: number }
  /** A guest hold (no driver): the worker finalizes it. */
  | { mode: 'guest' }
  /** Nothing to settle (no open hold, a free or roaming session). */
  | { mode: 'none' };

interface SettlementSession extends SessionCharge {
  id: string;
  driverId: string | null;
  isRoaming: boolean;
  freeVend: boolean;
  prepaid: boolean;
  account: boolean;
  fleetCard: boolean;
  billingFleetId: string | null;
  unpriced: boolean;
}

async function settlementSession(sessionId: string): Promise<SettlementSession | null> {
  const [row] = await db
    .select({
      id: chargingSessions.id,
      driverId: chargingSessions.driverId,
      isRoaming: chargingSessions.isRoaming,
      freeVend: chargingSessions.freeVend,
      prepaid: sql<boolean>`${driverTokens.prepaidBalanceCents} IS NOT NULL`,
      account: sql<boolean>`${chargingSessions.billingMode} IS NOT DISTINCT FROM 'account'`,
      // A fleet card no member held: linked to a token, no driver.
      fleetCard: sql<boolean>`${chargingSessions.tokenId} IS NOT NULL AND ${chargingSessions.driverId} IS NULL`,
      billingFleetId: chargingSessions.billingFleetId,
      onInvoice: sql<boolean>`${chargingSessions.invoiceId} IS NOT NULL`,
      unpriced: unpricedSql(),
      finalCostCents: chargingSessions.finalCostCents,
      tariffTaxRate: chargingSessions.tariffTaxRate,
      costBreakdown: chargingSessions.costBreakdown,
      // The session's own site, as sessionCharge.
      siteId: sql<string | null>`coalesce(${chargingSessions.siteId}, ${chargingStations.siteId})`,
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
    .leftJoin(driverTokens, eq(driverTokens.id, chargingSessions.tokenId))
    .where(eq(chargingSessions.id, sessionId));
  return row ?? null;
}

/**
 * Settles an ended session (TransactionEvent Ended, 1.6 StopTransaction). A
 * prepaid token's balance is debited (once: its record is the idempotency
 * marker). An account session (stamped `billing_mode = 'account'`) returns
 * `account` with no provider call and no payment record. A driver's open hold
 * is captured by the provider it is pinned to, at most the hold
 * (`capture_<paymentId>`); a final cost above the hold is charged as a top-up
 * on the same payment method and payout account (`topup_<paymentId>`), and a
 * refused top-up leaves the record `captured` with a `Top-up declined:` reason
 * for the daily retry. A provider whose shortfall is `adjust_hold` (Adyen with
 * `adyen.authorisationAdjustment`) first raises the hold to the final cost
 * (`adjust_<paymentId>_<finalCost>`): a synchronous success captures the final
 * cost, an async answer returns `adjusting` and the adjustment webhook settles
 * (`settleAdjustedHold`), a refusal or an error falls back to the top-up. A
 * cost of 0 cancels the hold (`cancel_<paymentId>`). An async provider's
 * capture or cancel is recorded optimistically with its pending operation,
 * which the webhook confirms or fails (`webhooks.ts`). A refused capture or
 * cancel marks the record `failed` (only from `pre_authorized`, P5). A call
 * without an answer is `unconfirmed`: it stays open and the settlement job
 * asks again (`open-calls.ts`). A guest hold is left to the worker.
 * Notifications stay with the caller. See `SettlementOptions` for a caller
 * that retries the settlement after a lost database connection.
 */
export async function settleSessionPayment(
  sessionId: string,
  ctx: PaymentContext,
  options: SettlementOptions = SETTLEMENT_DEFAULTS,
): Promise<SettlementOutcome> {
  const session = await settlementSession(sessionId);
  if (session == null) return { mode: 'none' };
  const mode = classifySessionPayment({ ...session, guestSession: false });

  // On an invoice, the invoice collects it: a resent end never debits the balance.
  if (mode === 'prepaid' && !session.onInvoice) {
    try {
      const settled = await settlePrepaidSession(sessionId, ctx);
      if (settled != null) return { mode: 'prepaid', ...settled };
    } catch (err) {
      // A lost connection is the caller's to retry: reporting no debit here
      // would leave the balance undebited for good.
      if (options.rethrowConnectionErrors && pgConnectionErrorKind(err) != null) throw err;
      ctx.logger.error({ err, sessionId }, 'Prepaid balance debit failed');
    }
  }

  // An open hold is settled whatever the mode: an operator can place one on
  // any session, and it must not stay held. An account session collected by
  // a card this way has a payment record, so the fleet invoice leaves it out.
  const record = await findSessionHold(sessionId);
  if (record == null) {
    // Account: the stamp (read, not the current fleet state) says the fleet
    // bills it; nothing to charge here.
    if (mode === 'account' && session.billingFleetId != null) {
      return { mode: 'account', billingFleetId: session.billingFleetId };
    }
    return { mode: 'none' };
  }
  if (record.driverId == null) return { mode: 'guest' };
  if (record.providerPaymentId == null) return { mode: 'none' };
  if (record.openCall != null) {
    // Asked already and not answered yet: the settlement job goes on.
    return {
      mode: 'card',
      status: 'unconfirmed',
      paymentRecordId: record.id,
      driverId: record.driverId,
    };
  }
  if (record.pendingOperation === 'adjust') {
    // A rerun finds a claim without a provider reference that no settlement
    // in flight can still own (older than RESUME_ADJUSTMENT_MIN_AGE_MS): it
    // takes the claim over atomically and asks the provider again with the
    // same key. A fresher claim, its own first run's included, stays with its
    // owner, its webhook, or the reconciliation re-drive.
    if (options.resumeAdjustment && record.pendingOperationRef == null) {
      const claimed = await reclaimStaleAdjustment(
        record.id,
        new Date(Date.now() - RESUME_ADJUSTMENT_MIN_AGE_MS),
      );
      if (claimed != null) {
        return settleHold(claimed, session, { adjust: true, resume: true }, ctx, options);
      }
    }
    // An earlier settlement is raising the hold; its webhook settles.
    return {
      mode: 'card',
      status: 'adjusting',
      paymentRecordId: record.id,
      driverId: record.driverId,
    };
  }
  return settleHold(record, session, { adjust: true, resume: false }, ctx, options);
}

/**
 * How a caller that retries the settlement wants it run. The defaults keep
 * the behavior of a caller that does not retry.
 */
export interface SettlementOptions {
  /**
   * Throw a lost database connection (`pgConnectionErrorKind`) raised before
   * any provider call, and in the prepaid debit, for the caller to retry.
   * False (the default, and a retrying caller's last run): the failure is
   * logged and the settlement job settles the session.
   */
  rethrowConnectionErrors: boolean;
  /**
   * A rerun: a hold whose adjustment is claimed without a provider reference
   * (`pending_operation = 'adjust'`, no `pending_operation_ref`) is adjusted
   * again with the same key (`adjust_<paymentId>_<finalCost>`) instead of
   * being left to a webhook that may never come.
   */
  resumeAdjustment: boolean;
}

export const SETTLEMENT_DEFAULTS: SettlementOptions = {
  rethrowConnectionErrors: false,
  resumeAdjustment: false,
};

/** Adjustment claims without a provider reference older than this are re-driven. */
export const STALE_ADJUSTMENT_HOURS = 1;

/**
 * How old a claim without a reference must be before a settlement rerun takes
 * it over. A settlement in flight holds its claim without a reference for at
 * most its provider call: the Adyen client allows 3 attempts of 30 s with 0.5
 * and 1 s backoff (about 92 s), then stores the reference. Two minutes is past
 * that. A projection rerun (they go on for about 90 s) checks the age, so it
 * only takes over a claim whose owner is gone, never one a delivery in flight
 * or its webhook may still settle.
 */
export const RESUME_ADJUSTMENT_MIN_AGE_MS = 120_000;

export interface StaleAdjustmentResult {
  resumed: number;
  /** Claims that could not be re-driven, with why (reported by the caller). */
  skipped: Array<{ paymentRecordId: number; reason: string }>;
}

/**
 * Re-drives adjustment claims the provider never answered or whose reference
 * was never stored (a settlement that lost its connection, P11 second layer
 * behind the settlement's own rerun). Each claim older than
 * STALE_ADJUSTMENT_HOURS is adjusted again with the same key, so the provider
 * replays its first answer, and the settlement continues as on session end.
 * Fail-open per record (warn): one record does not stop the rest.
 */
export async function resumeStaleAdjustments(
  ctx: PaymentContext,
  now: Date = new Date(),
): Promise<StaleAdjustmentResult> {
  const olderThan = new Date(now.getTime() - STALE_ADJUSTMENT_HOURS * 3600_000);
  const records = await staleAdjustmentClaims(olderThan);
  const result: StaleAdjustmentResult = { resumed: 0, skipped: [] };
  for (const stale of records) {
    try {
      // Taken over atomically: a concurrent re-drive, or a webhook that stored
      // the reference since the read, leaves nothing to take.
      const record = await reclaimStaleAdjustment(stale.id, olderThan);
      if (record == null) {
        ctx.logger.info(
          { paymentRecordId: stale.id },
          'Stale adjustment already taken over or settled; skipped',
        );
        continue;
      }
      const session = record.sessionId != null ? await settlementSession(record.sessionId) : null;
      if (
        session == null ||
        session.finalCostCents == null ||
        record.driverId == null ||
        record.providerPaymentId == null
      ) {
        const reason = 'no session final cost to adjust the hold to';
        ctx.logger.warn({ paymentRecordId: record.id }, `Stale adjustment not resumed: ${reason}`);
        result.skipped.push({ paymentRecordId: record.id, reason });
        continue;
      }
      await settleHold(record, session, { adjust: true, resume: true }, ctx, SETTLEMENT_DEFAULTS);
      result.resumed++;
    } catch (err) {
      const reason = errorMessage(err, 'Unknown error');
      ctx.logger.warn({ err, paymentRecordId: stale.id }, 'Stale adjustment resume failed');
      result.skipped.push({ paymentRecordId: stale.id, reason });
    }
  }
  return result;
}

/**
 * Settles a session hold after its authorisation adjustment webhook (P10
 * Part D). The caller matched the pending adjustment
 * (`matchPendingAdjustment`). A raised hold captures the final cost up to
 * the authorised amount; a refused adjustment captures the original hold and
 * charges the rest as a top-up, as without adjustment. Same idempotency keys
 * as the settlement on session end.
 */
export async function settleAdjustedHold(
  record: PaymentRecord,
  adjustment: { success: boolean; authorizedCents: number },
  ctx: PaymentContext,
): Promise<SettlementOutcome> {
  if (record.sessionId == null || record.driverId == null) return { mode: 'none' };
  if (record.providerPaymentId == null) return { mode: 'none' };
  const session = await settlementSession(record.sessionId);
  if (session == null) return { mode: 'none' };
  const holdCents = record.preAuthAmountCents ?? session.finalCostCents ?? 0;
  const heldCents = adjustment.success
    ? Math.max(holdCents, adjustment.authorizedCents)
    : holdCents;
  return settleHold(record, session, { adjust: false, heldCents }, ctx, SETTLEMENT_DEFAULTS);
}

type HoldAdjustment = { kind: 'held'; heldCents: number } | { kind: 'pending' };

/** Set once the settlement asked the provider anything. */
interface ProviderCalls {
  provider: boolean;
}

/**
 * Raises the hold to the final cost when the provider adjusts holds. The
 * record is claimed (`pending_operation = 'adjust'`) before the provider is
 * asked (P4), so the webhook matches even when it is faster than this
 * process. A refusal or an error ends the claim and keeps the original hold.
 */
async function adjustHoldToFinalCost(
  provider: PaymentProvider,
  record: PaymentRecord,
  paymentId: string,
  finalCostCents: number,
  holdCents: number,
  ctx: PaymentContext,
  calls: ProviderCalls,
  resume: boolean,
): Promise<HoldAdjustment> {
  if (provider.capabilities.shortfall !== 'adjust_hold' || provider.adjustHold == null) {
    return { kind: 'held', heldCents: holdCents };
  }
  // A resume finds the claim already made (by the run it continues).
  if (!resume && !(await markAdjustmentPending(record.id))) {
    ctx.logger.info(
      { paymentRecordId: record.id },
      'Hold already being adjusted by another settlement; its webhook settles',
    );
    return { kind: 'pending' };
  }
  try {
    calls.provider = true;
    const result = await provider.adjustHold({
      paymentId,
      newTotalCents: finalCostCents,
      currency: record.currency,
      ...(record.providerState != null ? { providerState: record.providerState } : {}),
      idempotencyKey: adjustKey(paymentId, finalCostCents),
    });
    if (result.state === 'pending') {
      // The provider accepted the adjustment: from here the claim must stay,
      // or the hold would be captured while the provider raises it. A failed
      // reference write keeps the claim; the webhook matches a claim without
      // a reference, and resumeStaleAdjustments asks again with the same key
      // (the provider replays the same reference).
      try {
        if (!(await setAdjustmentRef(record.id, result.operationRef))) {
          ctx.logger.info(
            { paymentRecordId: record.id, operationRef: result.operationRef },
            'Adjustment settled by its webhook before its reference was stored',
          );
        }
      } catch (refErr) {
        ctx.logger.warn(
          { err: refErr, paymentRecordId: record.id, operationRef: result.operationRef },
          'Adjustment reference not stored; the claim stays for its webhook or the reconciliation',
        );
      }
      return { kind: 'pending' };
    }
    return { kind: 'held', heldCents: Math.max(holdCents, result.authorizedCents) };
  } catch (err) {
    ctx.logger.warn(
      { err, paymentRecordId: record.id, finalCostCents, holdCents },
      'Authorisation adjustment failed; capturing the hold and charging the rest as a top-up',
    );
    try {
      await clearPendingAdjustment(record.id);
    } catch (dbErr) {
      // The capture below clears it as well.
      ctx.logger.warn(
        { err: dbErr, paymentRecordId: record.id },
        'Failed to clear the pending adjustment',
      );
    }
    return { kind: 'held', heldCents: holdCents };
  }
}

/**
 * What settles the hold at the session's final cost: the capture up to the
 * held amount with its top-up for the rest, or a release (no cost, or a cost
 * below what the provider can charge). Null while the hold is being raised.
 */
async function settlementCall(
  record: PaymentRecord,
  session: SettlementSession,
  hold: { adjust: true; resume: boolean } | { adjust: false; heldCents: number },
  ctx: PaymentContext,
  calls: ProviderCalls,
): Promise<OpenPaymentCall | null> {
  const paymentId = record.providerPaymentId as string;
  const merchantReference = `sess_${session.id}`;
  const finalCostCents = session.finalCostCents;
  const provider = await pinnedProvider(ctx.registry, record.provider);
  if (finalCostCents == null || finalCostCents <= 0) {
    return cancelCall(record, { merchantReference, failureReason: null, onRefusal: 'fail' });
  }
  const captureMinimumCents = belowMinimumCharge(provider, record.currency, finalCostCents);
  if (captureMinimumCents != null) {
    // The provider refuses a charge this small, and a refused capture left the
    // hold open until it expired (P4): release it now; the cost is not collectable.
    ctx.logger.warn(
      { paymentRecordId: record.id, finalCostCents, minimumCents: captureMinimumCents },
      'Cost below the provider minimum charge; the hold is released, cost uncollected',
    );
    return cancelCall(record, {
      merchantReference,
      failureReason: belowMinimumCaptureReason(
        finalCostCents,
        captureMinimumCents,
        record.currency,
      ),
      onRefusal: 'fail',
    });
  }
  const holdCents = record.preAuthAmountCents ?? finalCostCents;
  let heldCents = hold.adjust ? holdCents : hold.heldCents;
  if (hold.adjust && finalCostCents > holdCents) {
    const adjusted = await adjustHoldToFinalCost(
      provider,
      record,
      paymentId,
      finalCostCents,
      holdCents,
      ctx,
      calls,
      hold.resume,
    );
    if (adjusted.kind === 'pending') return null;
    heldCents = adjusted.heldCents;
  }
  const captureCents = Math.min(finalCostCents, heldCents);
  // The platform fee is a percent of the net amount charged, set on the
  // capture and on the top-up so the two add up to the fee of the final cost.
  const split = await chargeSplit(session);
  const deltaCents = finalCostCents - captureCents;
  const minimumCents = belowMinimumCharge(provider, record.currency, deltaCents);
  if (minimumCents != null) {
    // The provider refuses a charge this small: the shortfall can never be
    // collected, so no top-up is tried and the daily retry skips it.
    ctx.logger.warn(
      { paymentRecordId: record.id, deltaCents, minimumCents },
      'Top-up below the provider minimum charge; the rest is uncollected',
    );
  }
  return captureCall(record, {
    ...split,
    amountCents: captureCents,
    merchantReference,
    authorizedCents: heldCents > holdCents ? heldCents : null,
    failureReason:
      minimumCents != null ? belowMinimumReason(deltaCents, minimumCents, record.currency) : null,
    onRefusal: 'fail',
    next:
      deltaCents > 0 && minimumCents == null
        ? topUpCall(record, {
            ...split,
            capturedCents: captureCents,
            finalCostCents,
            askedBy: 'settlement',
          })
        : null,
  });
}

/**
 * Captures or releases a driver's open hold for the session's final cost: a
 * capture up to the held amount, a top-up for the rest, or a release at 0.
 * With `adjust: true` the hold is first raised to the final cost
 * (`adjustHoldToFinalCost`); otherwise `heldCents` is what the hold covers.
 * The call is stored before it is asked (`open-calls.ts`). `failed` only when
 * the provider refused it; without an answer the outcome is `unconfirmed` and
 * the settlement job goes on.
 */
async function settleHold(
  record: PaymentRecord,
  session: SettlementSession,
  hold: { adjust: true; resume: boolean } | { adjust: false; heldCents: number },
  ctx: PaymentContext,
  options: SettlementOptions,
): Promise<SettlementOutcome> {
  const driverId = record.driverId as string;
  const paymentRecordId = record.id;
  const left = holdLeftTo(record, {
    onInvoice: session.onInvoice,
    costKnown: !session.unpriced,
  });
  if (left != null) {
    // An adjustment nobody waits for any more would keep the operator out.
    if (record.pendingOperation === 'adjust') await clearPendingAdjustment(paymentRecordId);
    if (left === 'invoice') await keepHoldForOperator(paymentRecordId);
    ctx.logger.info(
      { sessionId: session.id, paymentRecordId, left },
      'Open hold not settled: somebody else decides about it',
    );
    return { mode: 'left', to: left, paymentRecordId };
  }
  const notKnown: SettlementOutcome = {
    mode: 'card',
    status: 'unconfirmed',
    paymentRecordId,
    driverId,
  };
  const calls: ProviderCalls = { provider: false };
  let opened: PaymentRecord | null;
  try {
    const call = await settlementCall(record, session, hold, ctx, calls);
    if (call == null) return { mode: 'card', status: 'adjusting', paymentRecordId, driverId };
    opened = await openPaymentCall(record, call);
  } catch (err) {
    // A lost database connection before the provider was asked anything is
    // the caller's to retry at once.
    if (options.rethrowConnectionErrors && !calls.provider && pgConnectionErrorKind(err) != null) {
      throw err;
    }
    ctx.logger.error(
      { err, sessionId: session.id, paymentRecordId },
      'Session payment not settled; the settlement job tries again',
    );
    return isNoAnswer(err) ? { ...notKnown, noAnswer: true } : notKnown;
  }
  if (opened == null) {
    ctx.logger.warn(
      { sessionId: session.id, paymentRecordId },
      'Session payment is settled by another process',
    );
    return notKnown;
  }
  let outcome: OpenCallOutcome;
  try {
    outcome = await driveOpenCall(opened, ctx);
  } catch (err) {
    ctx.logger.error(
      { err, sessionId: session.id, paymentRecordId },
      'Session payment asked but its outcome could not be recorded; the settlement job asks again',
    );
    return notKnown;
  }
  if (outcome.state === 'unknown' && outcome.noAnswer) return { ...notKnown, noAnswer: true };
  return settlementOutcome(outcome, session.finalCostCents ?? 0) ?? notKnown;
}

/** What a driven call means for the session, or null while it is not known. */
export function settlementOutcome(
  outcome: OpenCallOutcome,
  finalCostCents: number,
): Extract<SettlementOutcome, { mode: 'card' }> | null {
  const { record } = outcome;
  const paymentRecordId = record.id;
  const driverId = record.driverId ?? '';
  if (outcome.state === 'unknown') return null;
  // Refused, and the hold is still open: nothing about the payment is decided.
  if ((record.metadata as { leftToOperator?: unknown } | null)?.leftToOperator != null) return null;
  if (outcome.state === 'declined' && outcome.operation !== 'top_up') {
    return { mode: 'card', status: 'failed', paymentRecordId, driverId, reason: outcome.reason };
  }
  if (record.status === 'cancelled') return { mode: 'card', status: 'cancelled', paymentRecordId };
  if (record.status === 'failed') {
    const reason = record.failureReason ?? 'The payment failed';
    return { mode: 'card', status: 'failed', paymentRecordId, driverId, reason };
  }
  const capturedCents = record.capturedAmountCents ?? 0;
  return {
    mode: 'card',
    status: 'captured',
    paymentRecordId,
    driverId,
    capturedCents,
    shortfallCents: Math.max(0, finalCostCents - capturedCents),
  };
}
