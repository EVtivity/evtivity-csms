// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { and, eq, lte, ne, sql, type SQL } from 'drizzle-orm';
import {
  chargingSessions,
  chargingStations,
  client,
  db,
  getCompanyCurrency,
  getPlatformFeePercent,
  guestLegalAcceptanceRecord,
  guestSessions,
  LegalAcceptanceRequiredError,
  sessionFeeGrossCents,
  sites,
  pgConstraintName,
} from '@evtivity/database';
import {
  dispatchSystemNotification,
  parseSessionCostBreakdown,
  receiptCapturedCents,
  sessionChargeTax,
  sessionReceiptVariables,
} from '@evtivity/lib';
import type { LegalAcceptanceInput, OwedLegalDocument } from '@evtivity/lib/legal-acceptance';
import type { OpenPaymentCall } from '@evtivity/database';
import type { PaymentContext } from './context.js';
import { errorMessage } from './context.js';
import {
  PaymentDeclinedError,
  PaymentMethodOwnershipError,
  PaymentProviderNotConfiguredError,
  PaymentProviderPermissionError,
  PaymentOutcomePendingError,
  PaymentProviderUnavailableError,
  PaymentResultMismatchError,
  PaymentValidationError,
} from './errors.js';
import { EvseTakenError, evseTaken, lockEvseStarts, takeEvse } from './evse-start-claim.js';
import { reservationAccess, type ReservationRefusal } from './reservation-access.js';
import { cancelKey } from './idempotency-keys.js';
import { cancelCall, captureCall, driveOpenCall } from './open-calls.js';
import type { OpenCallOutcome } from './open-calls.js';
import { activeProvider, pinnedProvider } from './pinning.js';
import {
  keepHoldForOperator,
  findSessionRecord,
  openPaymentCall,
  recordGuestHold,
} from './payment-records.js';
import { holdLeftTo, unpricedSql } from './session-settler.js';
import type { PaymentRecord } from './payment-records.js';
import { PAYOUT_NOT_READY_REASON } from './payout-accounts.js';
import { belowMinimumCaptureReason, belowMinimumCharge, holdTerms } from './session-payments.js';
import type { HoldTerms } from './session-payments.js';
import { settleTerminalSession, terminalTransactionOfSession } from './terminal-payments.js';
import type {
  BrowserContext,
  ClientAction,
  HoldResult,
  PaymentProvider,
  PaymentProviderId,
} from './types.js';

/**
 * Guest checkout (no account, one-time card): the hold at the start, its link
 * to the charging session, capture or cancel at the end, and the cleanup of
 * holds that never started or whose finalization gave up. Guest holds are
 * placed with the active provider and finished with the provider they are
 * pinned to. Idempotency keys: `guest_preauth_<token>` (hold), and
 * `capture_<paymentId>`, `cancel_<paymentId>` (`idempotency-keys.ts`).
 */

/** The merchant reference of a guest hold is `guest_<sessionToken>`. */
export const GUEST_REFERENCE_PREFIX = 'guest_';

export interface GuestHoldInput {
  sessionToken: string;
  stationOcppId: string;
  evseId: number;
  siteId: string | null;
  /** The provider's one-time method (Stripe: a PaymentMethod id from Stripe.js). */
  methodPayload: unknown;
  /**
   * The guest's browser, for a 3DS round trip. Without it a card that needs
   * authentication is declined (the client cannot run a client action).
   */
  browser?: BrowserContext;
  guestEmail: string;
  /** UI language of the guest for its notices; null for the company language. */
  language?: string | null;
  maxCostCents: number | null;
  maxEnergyWh: number | null;
  maxTimeSeconds: number | null;
  expiresAt: Date;
  /**
   * The legal document versions the guest accepted at checkout. Checked again
   * under the documents' locks in the insert's transaction and stored with the
   * row (review LA-L3); undefined stores no record.
   */
  legalAnswers?: readonly LegalAcceptanceInput[];
  /**
   * The payout account (Stripe on_behalf_of) the guest's card form was built
   * for, from charger-config. Undefined when the client did not send one. A
   * value other than the site's payout account now (it became ready, or was
   * removed, after the page loaded) places no hold: `setup_changed`.
   */
  expectedPayoutAccountId?: string | null;
}

export type GuestHoldOutcome =
  | { outcome: 'authorized'; paymentId: string; preAuthAmountCents: number }
  /**
   * The card needs a 3DS step: the guest session is stored as
   * `pending_payment`; the client runs the action and sends its details to
   * `continueGuestHold`.
   */
  | { outcome: 'action_required'; action: ClientAction }
  /**
   * No start. `holdReleased` false: the provider did not answer or did not
   * confirm the release, so a hold may still show on the card.
   */
  | { outcome: 'declined'; reason: string; code: string | null; holdReleased: boolean }
  | { outcome: 'not_configured' }
  /**
   * The site's payout account is not the one the card form was built for, so
   * the provider would refuse the method: no hold, the client reloads its
   * payment form.
   */
  | { outcome: 'setup_changed' }
  /**
   * A legal document was published after the early check: the hold is
   * cancelled and the guest answers the current versions again.
   */
  | { outcome: 'legal_required'; owed: OwedLegalDocument[]; holdReleased: boolean }
  /**
   * Another guest's start, a session or a reservation (`reservation`) took the
   * EVSE while this card was being held: the hold is cancelled and nothing is
   * sent to the station.
   */
  | {
      outcome: 'evse_in_use';
      holdReleased: boolean;
      reservation: ReservationRefusal | null;
    };

/**
 * The guest's hold terms: the site (or global) hold, or, when that hold is
 * below the session fee with tax of the tariff a guest pays at the station,
 * the session fee plus the configured hold.
 * The guest hold is the station's maxCost (no saved card for a top-up): a hold
 * below the fee, or equal to it, stops the session at the first reading with
 * CostLimitReached, so the configured amount stays available for energy on
 * top of the fee. A hold at or above the fee is used as configured. The site
 * config save warns about such a hold; this is the layer that holds at every
 * start (P11), also for a tariff changed after the config was saved.
 */
export async function guestHoldTerms(
  ctx: PaymentContext,
  siteId: string | null,
  stationOcppId: string,
): Promise<HoldTerms & { sessionFeeCents: number }> {
  const [terms, [station]] = await Promise.all([
    holdTerms(ctx, siteId),
    db
      .select({ id: chargingStations.id })
      .from(chargingStations)
      .where(eq(chargingStations.stationId, stationOcppId)),
  ]);
  const sessionFeeCents =
    station == null
      ? 0
      : await sessionFeeGrossCents({ stationUuid: station.id, driverUuid: null }, client);
  if (sessionFeeCents > terms.preAuthAmountCents) {
    const raisedCents = sessionFeeCents + terms.preAuthAmountCents;
    ctx.logger.warn(
      {
        siteId,
        stationOcppId,
        preAuthAmountCents: terms.preAuthAmountCents,
        sessionFeeCents,
        holdCents: raisedCents,
      },
      'Guest hold below the session fee: holding the session fee plus the configured hold',
    );
    return { ...terms, preAuthAmountCents: raisedCents, sessionFeeCents };
  }
  return { ...terms, sessionFeeCents };
}

/**
 * Places the guest's hold (the shopper is present) and stores the guest
 * session with it. The authorized amount is the cost ceiling (OCPP 2.1 C25
 * step 9): a capture cannot exceed it. A card that needs a 3DS step returns
 * the client action when the guest's browser context came with the request
 * (the session waits in `pending_payment`); without one it is declined and
 * its pending payment cancelled. When the guest session cannot be stored,
 * the hold is cancelled so the card is not held for a session that does not
 * exist (P4), and the error is rethrown.
 */
export async function authorizeGuestHold(
  input: GuestHoldInput,
  ctx: PaymentContext,
): Promise<GuestHoldOutcome> {
  let provider: PaymentProvider | null;
  try {
    provider = await activeProvider(ctx.registry);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) return { outcome: 'not_configured' };
    throw err;
  }
  if (provider == null) return { outcome: 'not_configured' };
  const [terms, currency] = await Promise.all([
    guestHoldTerms(ctx, input.siteId, input.stationOcppId),
    getCompanyCurrency(),
  ]);
  if (terms.payoutBlocked) {
    // O5, fail closed: no hold on the platform instead of the site host.
    ctx.logger.warn(
      { siteId: input.siteId, sessionToken: input.sessionToken },
      'Guest hold refused: the payout account of the site is not ready',
    );
    return { outcome: 'declined', reason: PAYOUT_NOT_READY_REASON, code: null, holdReleased: true };
  }
  if (
    input.expectedPayoutAccountId !== undefined &&
    input.expectedPayoutAccountId !== terms.payoutAccountId
  ) {
    ctx.logger.warn(
      { siteId: input.siteId, sessionToken: input.sessionToken },
      'Guest hold refused: the payout account of the site changed after the payment form loaded',
    );
    return { outcome: 'setup_changed' };
  }
  const merchantReference = `${GUEST_REFERENCE_PREFIX}${input.sessionToken}`;

  let hold: HoldResult;
  try {
    hold = await provider.authorizeHold({
      method: {
        kind: 'one_time',
        payload: input.methodPayload,
        ...(input.browser != null ? { browser: input.browser } : {}),
      },
      initiator: 'shopper',
      merchantReference,
      amountCents: terms.preAuthAmountCents,
      currency,
      payoutAccountId: terms.payoutAccountId,
      receiptEmail: input.guestEmail,
      idempotencyKey: `guest_preauth_${input.sessionToken}`,
    });
    if (hold.status !== 'authorized' && input.browser == null) {
      if (hold.paymentId != null) {
        await cancelQuietly(provider, hold.paymentId, merchantReference, ctx);
      }
      throw new PaymentDeclinedError('Your card requires authentication.', {
        code: 'authentication_required',
      });
    }
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) return { outcome: 'not_configured' };
    return {
      outcome: 'declined',
      reason: errorMessage(err, 'Payment failed'),
      code: declineCode(err),
      holdReleased: noHoldPlaced(err),
    };
  }

  const paymentId = hold.paymentId;
  try {
    await db.transaction(async (tx) => {
      const legalAcceptances =
        input.legalAnswers == null
          ? null
          : await guestLegalAcceptanceRecord(input.legalAnswers, tx);
      // An authorized hold is a start: the first one recorded has the EVSE. A
      // 3D Secure hold takes it only when its start is claimed.
      if (hold.status === 'authorized') await takeEvse(tx, input);
      await tx.insert(guestSessions).values({
        stationOcppId: input.stationOcppId,
        evseId: input.evseId,
        provider: provider.id,
        providerPaymentId: paymentId,
        guestEmail: input.guestEmail,
        language: input.language ?? null,
        preAuthAmountCents: terms.preAuthAmountCents,
        status: hold.status === 'authorized' ? 'payment_authorized' : 'pending_payment',
        // An authorized hold is started by the calling route right away; a
        // 3DS hold is started later by the one request that claims it.
        startRequestedAt: hold.status === 'authorized' ? new Date() : null,
        sessionToken: input.sessionToken,
        expiresAt: input.expiresAt,
        maxCostCents: Math.min(
          input.maxCostCents ?? terms.preAuthAmountCents,
          terms.preAuthAmountCents,
        ),
        maxEnergyWh: input.maxEnergyWh,
        maxTimeSeconds: input.maxTimeSeconds,
        legalAcceptances,
      });
    });
  } catch (err) {
    if (err instanceof LegalAcceptanceRequiredError) {
      ctx.logger.warn(
        { paymentId, sessionToken: input.sessionToken },
        'A legal document was published during the guest checkout; cancelling the hold',
      );
      const holdReleased =
        paymentId == null || (await cancelQuietly(provider, paymentId, merchantReference, ctx));
      return { outcome: 'legal_required', owed: err.owed, holdReleased };
    }
    if (err instanceof EvseTakenError) {
      ctx.logger.info(
        { paymentId, sessionToken: input.sessionToken },
        'Another start took the EVSE during the guest checkout; cancelling the hold',
      );
      const holdReleased =
        paymentId == null || (await cancelQuietly(provider, paymentId, merchantReference, ctx));
      return { outcome: 'evse_in_use', holdReleased, reservation: err.reservation };
    }
    ctx.logger.error(
      { err, paymentId, sessionToken: input.sessionToken },
      'guest_sessions insert failed after the hold; cancelling it',
    );
    // On another guest session, it is not this one's to cancel.
    const others = pgConstraintName(err) === 'uq_guest_sessions_provider_payment';
    if (paymentId != null && !others) {
      await cancelQuietly(provider, paymentId, merchantReference, ctx);
    }
    throw err;
  }
  if (hold.status !== 'authorized') return { outcome: 'action_required', action: hold.action };
  return {
    outcome: 'authorized',
    paymentId: hold.paymentId,
    preAuthAmountCents: terms.preAuthAmountCents,
  };
}

export type GuestContinueOutcome =
  | { outcome: 'authorized'; paymentId: string; preAuthAmountCents: number }
  | { outcome: 'action_required'; action: ClientAction }
  | { outcome: 'declined'; reason: string; code: string | null; holdReleased: boolean }
  /** No guest session waiting for its payment under this token (unknown, expired or finished). */
  | { outcome: 'not_pending' }
  /** The session ended while the bank checked; its hold is cancelled when `holdReleased`. */
  | { outcome: 'closed'; holdReleased: boolean }
  /**
   * The result is of another payment: nothing changed, neither the start, which still waits for
   * its own result, nor the other payment.
   */
  | { outcome: 'other_payment' }
  | { outcome: 'not_configured' };

/**
 * The second step of a guest hold that needed a 3DS round trip: the details
 * the client collected (`onAdditionalDetails`, or the `redirectResult` of the
 * return page) go to the provider the guest session is pinned to. An
 * authorized hold moves the session to `payment_authorized` (also when the
 * provider's webhook attached it first, `attachGuestAuthorisation`); a
 * refusal fails it. Key `guest_details_<token>_<sha256(details)>` (P7): a
 * replay of the same details reaches the same provider answer. A hold
 * authorized for a session that expired meanwhile is cancelled.
 *
 * Every write asks for the state it was decided from. When none changed, somebody else (the
 * webhook, a second request, the expiry) was first: the session is read again and answered
 * as it is, so a hold a running session uses is never cancelled and never called refused.
 */
export async function continueGuestHold(
  input: { sessionToken: string; details: unknown },
  ctx: PaymentContext,
): Promise<GuestContinueOutcome> {
  const [guest] = await db
    .select()
    .from(guestSessions)
    .where(eq(guestSessions.sessionToken, input.sessionToken));
  if (guest == null) return { outcome: 'not_pending' };
  if (guest.status === 'payment_authorized' && guest.providerPaymentId != null) {
    return {
      outcome: 'authorized',
      paymentId: guest.providerPaymentId,
      preAuthAmountCents: guest.preAuthAmountCents ?? 0,
    };
  }
  if (guest.status !== 'pending_payment' || guest.expiresAt.getTime() <= Date.now()) {
    return { outcome: 'not_pending' };
  }

  let provider: PaymentProvider;
  try {
    provider = await pinnedProvider(ctx.registry, guest.provider);
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) return { outcome: 'not_configured' };
    throw err;
  }
  const digest = createHash('sha256')
    .update(JSON.stringify(input.details ?? null))
    .digest('hex')
    .slice(0, 24);
  let hold: HoldResult;
  try {
    hold = await provider.continueHold({
      paymentId: guest.providerPaymentId,
      merchantReference: `${GUEST_REFERENCE_PREFIX}${input.sessionToken}`,
      currency: await getCompanyCurrency(),
      details: input.details,
      idempotencyKey: `guest_details_${input.sessionToken}_${digest}`,
    });
  } catch (err) {
    if (err instanceof PaymentProviderNotConfiguredError) return { outcome: 'not_configured' };
    if (err instanceof PaymentResultMismatchError) return otherPayment(guest.id, err, ctx);
    const reason = errorMessage(err, 'Payment failed');
    ctx.logger.warn({ err, guestSessionId: guest.id }, 'Guest 3DS authorisation declined');
    const failed = await db
      .update(guestSessions)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(and(eq(guestSessions.id, guest.id), eq(guestSessions.status, 'pending_payment')))
      .returning({ id: guestSessions.id });
    if (failed.length === 0) {
      const authorized = await authorizedElsewhere(guest.id);
      if (authorized != null) return authorized;
    }
    return {
      outcome: 'declined',
      reason,
      code: declineCode(err),
      holdReleased: noHoldPlaced(err),
    };
  }

  // The second layer: whatever the provider said, one payment is on one guest session.
  if (hold.paymentId != null && (await hasPayment(guest, hold.paymentId))) {
    return otherPayment(guest.id, new Error('The payment is on another guest session'), ctx);
  }
  if (hold.status !== 'authorized') {
    if (hold.paymentId != null && hold.paymentId !== guest.providerPaymentId) {
      const kept = await db
        .update(guestSessions)
        .set({
          providerPaymentId: hold.paymentId,
          updatedAt: new Date(),
        })
        .where(and(eq(guestSessions.id, guest.id), eq(guestSessions.status, 'pending_payment')))
        .returning({ id: guestSessions.id });
      if (kept.length === 0) {
        // Nothing is held while the bank still asks for a step.
        return (await authorizedElsewhere(guest.id)) ?? { outcome: 'closed', holdReleased: true };
      }
    }
    return { outcome: 'action_required', action: hold.action };
  }

  const paymentId = hold.paymentId;
  const moved = await db
    .update(guestSessions)
    .set({
      providerPaymentId: paymentId,
      status: 'payment_authorized',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(guestSessions.id, guest.id),
        sql`${guestSessions.expiresAt} > now()`,
        sql`(${guestSessions.status} = 'pending_payment' OR (${guestSessions.status} = 'payment_authorized' AND ${guestSessions.providerPaymentId} = ${paymentId}))`,
      ),
    )
    .returning({ id: guestSessions.id });
  if (moved.length === 0) {
    const authorized = await authorizedElsewhere(guest.id);
    if (authorized?.outcome === 'authorized' && authorized.paymentId === paymentId) {
      return authorized;
    }
    ctx.logger.warn(
      { guestSessionId: guest.id, paymentId },
      'Guest hold authorized for a session that is no longer waiting; cancelling it',
    );
    const holdReleased = await cancelQuietly(
      provider,
      paymentId,
      `${GUEST_REFERENCE_PREFIX}${input.sessionToken}`,
      ctx,
    );
    // The session runs on another hold: this one is gone, the session stays.
    return authorized ?? { outcome: 'closed', holdReleased };
  }
  return {
    outcome: 'authorized',
    paymentId,
    preAuthAmountCents: guest.preAuthAmountCents ?? 0,
  };
}

function otherPayment(
  guestSessionId: number,
  err: Error,
  ctx: PaymentContext,
): GuestContinueOutcome {
  ctx.logger.warn({ err, guestSessionId }, 'Guest 3DS result of another payment refused');
  return { outcome: 'other_payment' };
}

/** Whether another guest session holds this payment. */
async function hasPayment(
  guest: { id: number; provider: string | null },
  paymentId: string,
): Promise<boolean> {
  const [other] = await db
    .select({ id: guestSessions.id })
    .from(guestSessions)
    .where(
      and(
        eq(guestSessions.providerPaymentId, paymentId),
        sql`${guestSessions.provider} IS NOT DISTINCT FROM ${guest.provider}`,
        ne(guestSessions.id, guest.id),
      ),
    )
    .limit(1);
  return other != null;
}

/** The hold another request or the webhook gave the session meanwhile, null without one. */
async function authorizedElsewhere(
  guestSessionId: number,
): Promise<Extract<GuestContinueOutcome, { outcome: 'authorized' }> | null> {
  const [now] = await db
    .select({
      status: guestSessions.status,
      paymentId: guestSessions.providerPaymentId,
      preAuthAmountCents: guestSessions.preAuthAmountCents,
    })
    .from(guestSessions)
    .where(eq(guestSessions.id, guestSessionId));
  if (now?.paymentId == null) return null;
  return now.status === 'payment_authorized' ||
    now.status === 'charging' ||
    now.status === 'completed'
    ? {
        outcome: 'authorized',
        paymentId: now.paymentId,
        preAuthAmountCents: now.preAuthAmountCents ?? 0,
      }
    : null;
}

export type GuestAttachOutcome =
  /** The waiting guest session now holds the authorisation. */
  | 'attached'
  /** The session already holds this payment (the client's details step came first). */
  | 'already_attached'
  /** No guest session with this token: it was never stored (its start rolled back). */
  | 'missing'
  /** Another guest session holds this payment: it is not touched. */
  | 'other_session'
  /** The session expired, failed or holds another payment: the authorisation is an orphan. */
  | 'orphan';

/**
 * An authorisation the provider reports for a guest checkout (Adyen
 * `AUTHORISATION`, merchant reference `guest_<token>`), for a guest who
 * finished 3DS at the issuer but whose browser never sent the details.
 * A session still waiting for its payment, not expired and
 * pinned to the same provider, takes the hold (`payment_authorized`). The
 * caller cancels an orphan.
 */
export async function attachGuestAuthorisation(input: {
  provider: PaymentProviderId;
  sessionToken: string;
  paymentId: string;
}): Promise<GuestAttachOutcome> {
  const [guest] = await db
    .select({
      id: guestSessions.id,
      provider: guestSessions.provider,
      providerPaymentId: guestSessions.providerPaymentId,
    })
    .from(guestSessions)
    .where(eq(guestSessions.sessionToken, input.sessionToken));
  if (guest == null) return 'missing';
  if (await hasPayment({ id: guest.id, provider: input.provider }, input.paymentId)) {
    return 'other_session';
  }
  const moved = await db
    .update(guestSessions)
    .set({
      providerPaymentId: input.paymentId,
      status: 'payment_authorized',
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(guestSessions.id, guest.id),
        eq(guestSessions.status, 'pending_payment'),
        eq(guestSessions.provider, input.provider),
        sql`${guestSessions.expiresAt} > now()`,
        sql`(${guestSessions.providerPaymentId} IS NULL OR ${guestSessions.providerPaymentId} = ${input.paymentId})`,
      ),
    )
    .returning({ id: guestSessions.id });
  if (moved.length > 0) return 'attached';
  return guest.provider === input.provider && guest.providerPaymentId === input.paymentId
    ? 'already_attached'
    : 'orphan';
}

export type GuestStartClaim =
  /** This caller sends RequestStartTransaction. */
  | { claim: 'claimed'; stationOcppId: string; evseId: number; paymentId: string | null }
  /** Another request already sent it (a replayed details step); the session runs or failed. */
  | { claim: 'already_requested' }
  /**
   * Another start, a session or a reservation (`reservation`) has the EVSE: this
   * guest session is failed and the caller cancels its hold (`rollbackGuestStart`).
   */
  | {
      claim: 'evse_in_use';
      paymentId: string | null;
      reservation: ReservationRefusal | null;
    }
  /** No authorized, unexpired guest session under this token. */
  | { claim: 'not_startable' };

/**
 * Claims the station start of a guest session whose hold is authorized: the
 * first caller sets `start_requested_at` and sends RequestStartTransaction;
 * every later caller (a reloaded return page, a second details post after the
 * webhook attached the hold) gets `already_requested`, so the station never
 * receives two starts for one guest (P7). Decided under the EVSE's lock, so of
 * two starts at the same moment only one is sent.
 */
export async function claimGuestStart(sessionToken: string): Promise<GuestStartClaim> {
  const own = eq(guestSessions.sessionToken, sessionToken);
  const [place] = await db
    .select({ stationOcppId: guestSessions.stationOcppId, evseId: guestSessions.evseId })
    .from(guestSessions)
    .where(own);
  if (place == null) return { claim: 'not_startable' };
  return db.transaction(async (tx): Promise<GuestStartClaim> => {
    await lockEvseStarts(tx, place);
    // Its own earlier request first: a start already sent is never undone here.
    const startable = and(
      own,
      eq(guestSessions.status, 'payment_authorized'),
      sql`${guestSessions.startRequestedAt} IS NULL`,
      sql`${guestSessions.expiresAt} > now()`,
    );
    // Locked: the expiry job cannot fail this row between the check and the claim.
    const [waiting] = await tx
      .select({ paymentId: guestSessions.providerPaymentId })
      .from(guestSessions)
      .where(startable)
      .for('update');
    if (waiting == null) {
      const [guest] = await tx
        .select({ startRequestedAt: guestSessions.startRequestedAt })
        .from(guestSessions)
        .where(own);
      return guest?.startRequestedAt != null
        ? { claim: 'already_requested' }
        : { claim: 'not_startable' };
    }
    const taken = await evseTaken(tx, { ...place, sessionToken });
    // The bank may have taken minutes: a reservation can keep the EVSE by now.
    const reservation = taken ? null : (await reservationAccess(place, null, tx)).refusal;
    if (taken || reservation != null) {
      await tx
        .update(guestSessions)
        .set({ status: 'failed', updatedAt: new Date() })
        .where(startable);
      return { claim: 'evse_in_use', paymentId: waiting.paymentId, reservation };
    }
    await tx
      .update(guestSessions)
      .set({ startRequestedAt: new Date(), updatedAt: new Date() })
      .where(startable);
    return { claim: 'claimed', ...place, paymentId: waiting.paymentId };
  });
}

async function cancelQuietly(
  provider: PaymentProvider,
  paymentId: string,
  merchantReference: string,
  ctx: PaymentContext,
): Promise<boolean> {
  try {
    await provider.cancelHold({
      paymentId,
      merchantReference,
      idempotencyKey: cancelKey(paymentId),
    });
    return true;
  } catch (err) {
    // The hold expires by itself (Stripe: 7 days); P9 fail open.
    ctx.logger.warn({ err, paymentId }, 'Failed to cancel the guest hold');
    return false;
  }
}

/** The provider's code of a declined card (`insufficient_funds`), null for any other error. */
function declineCode(err: unknown): string | null {
  return err instanceof PaymentDeclinedError ? err.code : null;
}

/** Whether the provider's refusal says that it placed no hold (an answer, not a lost one). */
function noHoldPlaced(err: unknown): boolean {
  return (
    err instanceof PaymentDeclinedError ||
    err instanceof PaymentValidationError ||
    err instanceof PaymentMethodOwnershipError ||
    err instanceof PaymentProviderPermissionError
  );
}

/**
 * Undoes a guest start the station did not accept: the guest session is
 * deleted and its hold, if any, cancelled (best effort). Returns whether no
 * hold is left on the card.
 */
export async function rollbackGuestStart(
  input: { sessionToken: string; paymentId: string | null },
  ctx: PaymentContext,
): Promise<boolean> {
  const [deleted] = await db
    .delete(guestSessions)
    .where(eq(guestSessions.sessionToken, input.sessionToken))
    .returning({ provider: guestSessions.provider });
  if (input.paymentId == null) return true;
  try {
    const provider = await pinnedProvider(ctx.registry, deleted?.provider ?? null);
    return await cancelQuietly(
      provider,
      input.paymentId,
      `${GUEST_REFERENCE_PREFIX}${input.sessionToken}`,
      ctx,
    );
  } catch (err) {
    ctx.logger.warn(
      { err, paymentId: input.paymentId },
      'Failed to cancel guest PaymentIntent after start failure',
    );
    return false;
  }
}

export interface GuestSessionEvent {
  type: string;
  sessionId?: string;
  idToken?: { idToken: string; type?: string };
}

export interface GuestEventDeps extends PaymentContext {
  /** Notification template directories of the calling process (guest receipt). */
  templatesDirs: string[];
}

/**
 * The guest session events the worker receives from `csms_events`
 * (guest-session-events queue): TransactionStarted links the guest session
 * to its charging session (matched by the token and the station: OCPP 1.6
 * sends no token type) and records its hold; TransactionEnded captures or
 * cancels it. The OCPP Started projection already links eagerly
 * (`linkGuestSessionToCharging`), so the worker link is the backstop and
 * repeats safely.
 */
export async function handleGuestSessionEvent(
  event: GuestSessionEvent,
  deps: GuestEventDeps,
): Promise<void> {
  if (
    event.type === 'TransactionStarted' &&
    event.idToken?.idToken != null &&
    event.sessionId != null
  ) {
    const [station] = await db
      .select({ stationOcppId: chargingStations.stationId })
      .from(chargingSessions)
      .innerJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
      .where(eq(chargingSessions.id, event.sessionId));
    if (station != null) {
      await linkGuestSessionToCharging(
        {
          token: event.idToken.idToken,
          stationOcppId: station.stationOcppId,
          sessionId: event.sessionId,
        },
        deps,
      );
    }
  }
  if (event.type === 'TransactionEnded' && event.sessionId != null) {
    await finalizeGuestPayment(event.sessionId, deps);
  }
}

export interface GuestLinkInput {
  /** The idToken the transaction carries: the guest session token. */
  token: string;
  /** The station's OCPP id: a token only matches the guest checkout of its own station. */
  stationOcppId: string;
  sessionId: string;
}

export interface GuestLinkResult {
  guestSessionId: number;
  /** The session's payment record, or null (free guest, terminal payment, hold without a provider). */
  paymentRecordId: number | null;
}

/**
 * Links the guest checkout of a started transaction to its charging session
 * and records its hold as the session's `pre_authorized` payment record, so
 * the end always finds a hold to capture or cancel (finding G1). The guarded
 * UPDATE moves only a `payment_authorized` row without a charging session,
 * or repeats on the row already linked to this session, so the OCPP Started
 * projection (eager, P4) and the worker (backstop) can both run it, in any
 * order and more than once (P7): the record insert is `ON CONFLICT DO
 * NOTHING`. Null when no guest checkout of this station carries the token.
 */
export async function linkGuestSessionToCharging(
  input: GuestLinkInput,
  ctx: PaymentContext,
): Promise<GuestLinkResult | null> {
  const [guest] = await db
    .update(guestSessions)
    .set({ chargingSessionId: input.sessionId, status: 'charging', updatedAt: new Date() })
    .where(
      and(
        eq(guestSessions.sessionToken, input.token),
        eq(guestSessions.stationOcppId, input.stationOcppId),
        sql`${guestSessions.status} IN ('payment_authorized', 'charging')`,
        sql`(${guestSessions.chargingSessionId} IS NULL OR ${guestSessions.chargingSessionId} = ${input.sessionId})`,
      ),
    )
    .returning({
      id: guestSessions.id,
      stationOcppId: guestSessions.stationOcppId,
      provider: guestSessions.provider,
      providerPaymentId: guestSessions.providerPaymentId,
      preAuthAmountCents: guestSessions.preAuthAmountCents,
    });
  if (guest == null) return null;
  const paymentRecordId = await recordHoldOfGuest(guest, input.sessionId, ctx);
  ctx.logger.info(
    { guestSessionId: guest.id, chargingSessionId: input.sessionId },
    'Linked guest session to charging session',
  );
  return { guestSessionId: guest.id, paymentRecordId };
}

interface GuestHoldRow {
  id: number;
  stationOcppId: string;
  provider: string | null;
  providerPaymentId: string | null;
  preAuthAmountCents: number | null;
}

/**
 * Writes the guest hold's `pre_authorized` payment record for the session
 * (`ON CONFLICT DO NOTHING`, so a repeat is a no-op). Returns the session's
 * record id, or null for a guest without a hold or with a hold of no known
 * provider (logged at error).
 */
async function recordHoldOfGuest(
  guest: GuestHoldRow,
  sessionId: string,
  ctx: PaymentContext,
): Promise<number | null> {
  if (guest.providerPaymentId == null) return null;
  if (guest.provider == null) {
    ctx.logger.error(
      { guestSessionId: guest.id, paymentId: guest.providerPaymentId },
      'Guest hold has no provider; its payment record was not written',
    );
    return null;
  }
  const [station] = await db
    .select({ siteId: chargingStations.siteId })
    .from(chargingStations)
    .where(eq(chargingStations.stationId, guest.stationOcppId));
  const [terms, [session]] = await Promise.all([
    holdTerms(ctx, station?.siteId ?? null),
    db
      .select({ currency: sql<string>`upper(${chargingSessions.currency})` })
      .from(chargingSessions)
      .where(eq(chargingSessions.id, sessionId)),
  ]);
  const inserted = await recordGuestHold(
    {
      sessionId,
      sitePaymentConfigId: terms.sitePaymentConfigId,
      provider: guest.provider,
      paymentId: guest.providerPaymentId,
      currency: session?.currency ?? (await getCompanyCurrency()),
      preAuthAmountCents: guest.preAuthAmountCents,
    },
    ctx,
  );
  if (inserted != null) return inserted;
  return (await findSessionRecord(sessionId))?.id ?? null;
}

/**
 * Links the guest checkout whose token an event of this session carries
 * (any event: the token can first come after the start) when no link was
 * made yet. The backstop of a finalization that runs before any link
 * (finding G1). Null when no such guest checkout exists.
 */
async function linkGuestOfSession(
  sessionId: string,
  ctx: PaymentContext,
): Promise<GuestLinkResult | null> {
  const rows = await db.execute<{ session_token: string; station_ocpp_id: string }>(sql`
    SELECT gs.session_token, gs.station_ocpp_id
    FROM charging_sessions cs
    JOIN charging_stations st ON st.id = cs.station_id
    JOIN guest_sessions gs ON gs.station_ocpp_id = st.station_id
    WHERE cs.id = ${sessionId}
      AND gs.charging_session_id IS NULL
      AND gs.status IN ('payment_authorized', 'charging')
      AND EXISTS (
        SELECT 1 FROM transaction_events te
        WHERE te.session_id = cs.id AND te.payload->>'idToken' = gs.session_token
      )
    LIMIT 1
  `);
  const row = rows[0];
  if (row == null) return null;
  ctx.logger.warn(
    { chargingSessionId: sessionId },
    'Guest session was not linked before its transaction ended; linking it now',
  );
  return linkGuestSessionToCharging(
    { token: row.session_token, stationOcppId: row.station_ocpp_id, sessionId },
    ctx,
  );
}

/**
 * Not (a transaction at the guest checkout's station carries its token,
 * since shortly before the checkout was created). A raw SQL condition on the
 * `guest_sessions` row of the enclosing statement (named by its table, so it
 * never binds to the subquery's own `created_at`): a cleanup claim refuses a
 * guest whose start was reported but not linked (a lost bridge publish,
 * finding G2).
 */
export const guestTransactionNotStarted = (): SQL => sql`NOT EXISTS (
  SELECT 1 FROM charging_sessions cs
  JOIN charging_stations st ON st.id = cs.station_id
  JOIN transaction_events te ON te.session_id = cs.id
  WHERE st.station_id = guest_sessions.station_ocpp_id
    AND cs.created_at >= guest_sessions.created_at - interval '5 minutes'
    AND te.payload->>'idToken' = guest_sessions.session_token
)`;

/**
 * Links the guest checkout to the charging session of a transaction that
 * carries its token (finding G2): a cleanup that finds the start reported
 * links the guest instead of releasing a hold that pays for a running
 * session. Only a guest not linked yet (`payment_authorized`, no charging
 * session): a guest the Started projection already linked is skipped, so no
 * warning is logged for it. Null when no unlinked guest's token is carried.
 */
export async function linkStartedGuestSession(
  guestSessionId: number,
  ctx: PaymentContext,
): Promise<GuestLinkResult | null> {
  const rows = await db.execute<{
    session_id: string;
    session_token: string;
    station_ocpp_id: string;
  }>(sql`
    SELECT cs.id AS session_id, guest_sessions.session_token, guest_sessions.station_ocpp_id
    FROM guest_sessions
    JOIN charging_stations st ON st.station_id = guest_sessions.station_ocpp_id
    JOIN charging_sessions cs ON cs.station_id = st.id
      AND cs.created_at >= guest_sessions.created_at - interval '5 minutes'
    JOIN transaction_events te ON te.session_id = cs.id
      AND te.payload->>'idToken' = guest_sessions.session_token
    WHERE guest_sessions.id = ${guestSessionId}
      AND guest_sessions.charging_session_id IS NULL
      AND guest_sessions.status = 'payment_authorized'
    ORDER BY te.id
    LIMIT 1
  `);
  const row = rows[0];
  if (row == null) return null;
  ctx.logger.warn(
    { guestSessionId, chargingSessionId: row.session_id },
    'Guest transaction started but was not linked; linking it instead of releasing the hold',
  );
  return linkGuestSessionToCharging(
    { token: row.session_token, stationOcppId: row.station_ocpp_id, sessionId: row.session_id },
    ctx,
  );
}

/**
 * A guest session whose charging session the CSMS faulted unbilled (stale
 * session cleanup, a session end that failed) becomes `failed` (finding G5),
 * so the guest page stops showing it as charging. Only from
 * `payment_authorized` or `charging` (P5: a completed, failed or expired
 * guest session keeps its state). The caller cancels the hold. Fail-open
 * (P9): the session is already faulted, so a failure is logged at warn.
 */
export async function failGuestSessionOfFaultedSession(
  sessionId: string,
  ctx: PaymentContext,
): Promise<boolean> {
  try {
    const failed = await db
      .update(guestSessions)
      .set({ status: 'failed', updatedAt: new Date() })
      .where(
        and(
          eq(guestSessions.chargingSessionId, sessionId),
          sql`${guestSessions.status} IN ('payment_authorized', 'charging')`,
        ),
      )
      .returning({ id: guestSessions.id });
    const guest = failed[0];
    if (guest == null) return false;
    ctx.logger.info(
      { chargingSessionId: sessionId, guestSessionId: guest.id },
      'Guest session failed with its faulted charging session',
    );
    return true;
  } catch (err) {
    ctx.logger.warn(
      { err, chargingSessionId: sessionId },
      'Failed to fail the guest session of a faulted charging session',
    );
    return false;
  }
}

// Sticky terminal states (P5): a guest session already failed (CSMS fault,
// declined capture) or expired is never turned back into completed.
async function completeGuestSession(
  guestSessionId: number,
  options: { paidLate: boolean } = { paidLate: false },
): Promise<void> {
  await db
    .update(guestSessions)
    .set({ status: 'completed', updatedAt: new Date() })
    .where(
      and(
        eq(guestSessions.id, guestSessionId),
        // Failed after a day without an answer (`endGuestSessions`), paid after all.
        options.paidLate
          ? sql`${guestSessions.status} <> 'expired'`
          : sql`${guestSessions.status} NOT IN ('failed', 'expired')`,
      ),
    );
}

/**
 * Captures the guest's hold at the session's final cost. The hold is the
 * session's cost ceiling (stamped at Started), so the cost assembly bills at
 * most the hold and keeps a tariff price above it in the cost breakdown
 * (pricedGrossCents). A session without a ceiling (started before it was
 * stamped) can still end above the hold: the capture stays at the hold, as a
 * guest has no saved card for a top-up, and the uncollected rest is recorded
 * as `Guest shortfall:` (not picked up by the daily top-up retry). A cost of
 * 0 cancels the hold.
 *
 * Failures (finding J7):
 * - A refusal of the provider marks the record failed, fails the guest session
 *   and releases the hold at once (P4). No retry.
 * - Anything else (provider 5xx or timeout, a database error, also one after
 *   the provider captured) leaves the call open and throws, so the BullMQ retry
 *   asks again with the same `captureKey` (P7). After the last attempt the
 *   settlement job goes on: an outage is never a declined payment.
 *
 * Idempotent: a record already captured or cancelled is not sent to the
 * provider again; a retry only completes the guest session (and sends the
 * receipt) when an earlier run recorded the payment but stopped before that.
 */
async function finalizeGuestPayment(sessionId: string, deps: GuestEventDeps): Promise<void> {
  const findGuest = () =>
    db
      .select({
        id: guestSessions.id,
        guestEmail: guestSessions.guestEmail,
        language: guestSessions.language,
        stationOcppId: guestSessions.stationOcppId,
        status: guestSessions.status,
        provider: guestSessions.provider,
        providerPaymentId: guestSessions.providerPaymentId,
        preAuthAmountCents: guestSessions.preAuthAmountCents,
        paymentTerminal: guestSessions.paymentTerminal,
      })
      .from(guestSessions)
      .where(eq(guestSessions.chargingSessionId, sessionId));
  let [guest] = await findGuest();
  if (guest == null) {
    // The end ran before any link (the link job runs later or failed, finding
    // G1): link the guest whose token the transaction carries first, so its
    // hold is captured or released instead of left open.
    if ((await linkGuestOfSession(sessionId, deps)) == null) return;
    [guest] = await findGuest();
    if (guest == null) return;
  }

  let record = await findSessionRecord(sessionId);
  if (record == null && guest.providerPaymentId != null) {
    // A link that stopped between the guest session update and the record
    // insert: write the hold's record now, never treat a held guest as free.
    await recordHoldOfGuest(guest, sessionId, deps);
    record = await findSessionRecord(sessionId);
  }
  if (record?.status === 'failed') {
    // Only a decline or the exhausted hook fails the record, and both fail the
    // guest session and release the hold. A retry that finds it failed (the
    // earlier run stopped before the guest session update) finishes that now
    // (P4); the cancel is keyed by the hold, so a second one is harmless.
    deps.logger.warn(
      { guestSessionId: guest.id, paymentRecordId: record.id },
      'Guest capture failed earlier; failing the guest session and releasing the hold',
    );
    await failGuestSessionAndReleaseHold(sessionId, record, deps);
    return;
  }
  if (record != null && (record.status === 'captured' || record.status === 'cancelled')) {
    const paidLate = guest.status === 'failed' && record.status === 'captured';
    if (guest.status === 'charging' || paidLate) {
      // An earlier run recorded the payment and stopped before completing the
      // guest session, so it sent no receipt either. A release below the
      // provider minimum (a cancel with a reason) charged nothing: no receipt.
      // A capture the provider has not confirmed yet gets its receipt from
      // the confirming webhook (finding JB-3).
      deps.logger.warn(
        { guestSessionId: guest.id, paymentRecordId: record.id, status: record.status },
        'Guest payment recorded earlier; completing the guest session',
      );
      await completeGuestSession(guest.id, { paidLate });
      if (
        (record.status === 'captured' && record.pendingOperation !== 'capture') ||
        (record.status === 'cancelled' && record.failureReason == null)
      ) {
        await sendGuestReceipt(guest, sessionId, deps);
      }
      return;
    }
    deps.logger.info(
      { guestSessionId: guest.id, paymentRecordId: record.id, status: record.status },
      'Skipping guest payment finalization, already terminal',
    );
    return;
  }
  const paymentId = record?.providerPaymentId ?? null;
  if (record == null || paymentId == null) {
    // No hold to capture. A free session completes as free; a session that
    // ended with a cost (the Started gate stops a free checkout at a paid
    // tariff) is a shortfall: logged at error for the
    // operator, the guest session failed, no receipt claiming a free charge.
    const [ended] = await db
      .select({ finalCostCents: chargingSessions.finalCostCents })
      .from(chargingSessions)
      .where(eq(chargingSessions.id, sessionId));
    const shortfallCents = ended?.finalCostCents ?? 0;
    if (guest.paymentTerminal) {
      // A CSMS payment terminal (features/payment-terminals.md): the CSMS
      // captures the final cost at the terminal provider (C24.FR.10). An
      // unknown capture outcome leaves the guest session charging; the
      // reconciliation retries the capture with its key and finishes it.
      let paidLate = false;
      if (deps.terminals != null && (await terminalTransactionOfSession(sessionId)) != null) {
        const settled = await settleTerminalSession(sessionId, deps);
        paidLate = settled.kind === 'captured';
        if (settled.kind === 'pending' || settled.kind === 'not_ended') return;
        if (settled.kind === 'failed') {
          await db
            .update(guestSessions)
            .set({ status: 'failed', updatedAt: new Date() })
            .where(
              and(
                eq(guestSessions.id, guest.id),
                sql`${guestSessions.status} NOT IN ('completed', 'failed', 'expired')`,
              ),
            );
          return;
        }
      }
      // A third-party ad hoc payment: the payment terminal or provider that
      // authorized the card settles the session (OCPP 2.1 C24.FR.10,
      // C25.FR.40), so a cost is not a shortfall.
      await completeGuestSession(guest.id, { paidLate });
      deps.logger.info({ guestSessionId: guest.id }, 'Payment terminal guest session completed');
      await sendGuestReceipt(guest, sessionId, deps);
      return;
    }
    if (shortfallCents > 0) {
      deps.logger.error(
        { guestSessionId: guest.id, chargingSessionId: sessionId, shortfallCents },
        'Guest shortfall: the session ended with a cost and no card hold; uncollected',
      );
      await db
        .update(guestSessions)
        .set({ status: 'failed', updatedAt: new Date() })
        .where(
          and(
            eq(guestSessions.id, guest.id),
            sql`${guestSessions.status} NOT IN ('completed', 'failed', 'expired')`,
          ),
        );
      return;
    }
    await completeGuestSession(guest.id);
    deps.logger.info({ guestSessionId: guest.id }, 'Free guest session completed');
    await sendGuestReceipt(guest, sessionId, deps);
    return;
  }

  const [session] = await db
    .select({
      finalCostCents: chargingSessions.finalCostCents,
      tariffTaxRate: chargingSessions.tariffTaxRate,
      costBreakdown: chargingSessions.costBreakdown,
      // The session's own site, not the one the station is at now.
      siteId: sql<string | null>`COALESCE(${chargingSessions.siteId}, ${chargingStations.siteId})`,
      onInvoice: sql<boolean>`${chargingSessions.invoiceId} IS NOT NULL`,
      unpriced: unpricedSql(),
    })
    .from(chargingSessions)
    .innerJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
    .where(eq(chargingSessions.id, sessionId));
  if (session == null) return;

  const left =
    record.openCall == null
      ? holdLeftTo(record, { onInvoice: session.onInvoice, costKnown: !session.unpriced })
      : record.openCall.stoppedAt != null
        ? 'operator'
        : null;
  if (left != null) {
    if (left === 'invoice') await keepHoldForOperator(record.id);
    // The settlement job tells operators and ends the guest session (payment-watch.ts).
    deps.logger.warn(
      { guestSessionId: guest.id, paymentRecordId: record.id, left },
      'Guest hold not settled: somebody else decides about it',
    );
    return;
  }

  const outcome =
    record.openCall != null
      ? // An earlier run asked and got no answer: ask the same again.
        await driveOpenCall(record, deps, { again: true })
      : await askGuestHold(record, { ...session, id: sessionId }, guest.id, deps);
  if (outcome.state === 'unknown') {
    // The hold stays open with its call: BullMQ retries this job, and after its
    // last attempt the settlement job goes on with the same key.
    throw outcome.noAnswer
      ? new PaymentProviderUnavailableError(outcome.reason)
      : new PaymentOutcomePendingError(outcome.reason);
  }
  if (outcome.record.status === 'failed') {
    // Definitive: a retry would be declined again.
    deps.logger.error(
      { guestSessionId: guest.id, reason: outcome.record.failureReason },
      'Guest capture declined; failing the guest session and releasing the hold',
    );
    await failGuestSessionAndReleaseHold(sessionId, outcome.record, deps);
    return;
  }
  await completeGuestSession(guest.id, { paidLate: outcome.record.status === 'captured' });
  // An async capture is not final until the provider confirms it: the
  // confirming webhook sends the receipt, a failure sends none (JB-3). A
  // release below the provider minimum charged nothing: no receipt.
  const { status, pendingOperation, failureReason } = outcome.record;
  if (status === 'cancelled' ? failureReason == null : pendingOperation !== 'capture') {
    await sendGuestReceipt(guest, sessionId, deps);
  }
}

/** Stores and asks what settles a guest's hold at the final cost (`finalizeGuestPayment`). */
async function askGuestHold(
  record: PaymentRecord,
  session: {
    id: string;
    finalCostCents: number | null;
    tariffTaxRate: string | null;
    costBreakdown: unknown;
    siteId: string | null;
  },
  guestSessionId: number,
  deps: GuestEventDeps,
): Promise<OpenCallOutcome> {
  const provider = await pinnedProvider(deps.registry, record.provider);
  const merchantReference = `sess_${session.id}`;
  const finalCost = session.finalCostCents ?? 0;
  const minimumCents =
    finalCost > 0 ? belowMinimumCharge(provider, record.currency, finalCost) : null;
  let call: OpenPaymentCall;
  if (minimumCents != null || finalCost <= 0) {
    // The provider refuses a charge below its minimum, and every retry of a
    // refused capture failed until the hold was released: release it now.
    if (minimumCents != null) {
      deps.logger.warn(
        { guestSessionId, finalCost, minimumCents },
        'Guest cost below the provider minimum charge; the hold is released, cost uncollected',
      );
    }
    call = cancelCall(record, {
      merchantReference,
      failureReason:
        minimumCents != null
          ? belowMinimumCaptureReason(finalCost, minimumCents, record.currency)
          : null,
      onRefusal: 'fail',
    });
  } else {
    const holdCents = record.preAuthAmountCents ?? finalCost;
    const captureCents = Math.min(finalCost, holdCents);
    const shortfallCents = finalCost - captureCents;
    const pricedCents = parseSessionCostBreakdown(session.costBreakdown)?.pricedGrossCents;
    if (shortfallCents > 0) {
      deps.logger.warn(
        { guestSessionId, finalCost, holdCents, shortfallCents },
        'Guest session cost exceeds the hold; capturing the hold, shortfall uncollected',
      );
    } else if (pricedCents != null) {
      deps.logger.info(
        { guestSessionId, amountCents: captureCents, pricedCents },
        'Capturing the guest payment at the hold; the tariff price above it is not billed',
      );
    }
    call = captureCall(record, {
      feeTax: sessionChargeTax(session),
      platformFeePercent: await getPlatformFeePercent(session.siteId),
      amountCents: captureCents,
      merchantReference,
      authorizedCents: null,
      failureReason:
        shortfallCents > 0
          ? `Guest shortfall: hold ${String(holdCents)}c captured, ${String(shortfallCents)}c uncollected (no saved card for a top-up)`
          : null,
      onRefusal: 'fail',
      next: null,
    });
  }
  const opened = await openPaymentCall(record, call);
  if (opened == null) {
    throw new PaymentProviderUnavailableError('The guest payment is settled by another process');
  }
  return driveOpenCall(opened, deps);
}

/**
 * The guest's session.Receipt once the provider confirmed an async capture
 * (`dispatchPaymentWebhookNotices`, finding JB-3). Nothing for a session
 * without a guest session.
 */
export async function sendGuestReceiptForSession(
  sessionId: string,
  deps: Pick<GuestEventDeps, 'templatesDirs' | 'logger'>,
): Promise<void> {
  const [guest] = await db
    .select({
      id: guestSessions.id,
      guestEmail: guestSessions.guestEmail,
      language: guestSessions.language,
      stationOcppId: guestSessions.stationOcppId,
    })
    .from(guestSessions)
    .where(eq(guestSessions.chargingSessionId, sessionId));
  if (guest == null) return;
  await sendGuestReceipt(guest, sessionId, deps);
}

/**
 * Sends the guest receipt once per session: the claim (`receipt_notified_at`,
 * the column the driver receipt uses) also requires that the session's
 * payment is final, neither failed nor waiting for an async capture or
 * adjustment, so a finalization rerun and the confirming webhook send it once.
 */
async function sendGuestReceipt(
  guest: { id: number; guestEmail: string; language: string | null; stationOcppId: string },
  sessionId: string,
  deps: Pick<GuestEventDeps, 'templatesDirs' | 'logger'>,
): Promise<void> {
  if (guest.guestEmail === '') return;
  try {
    const claimed = await db
      .update(chargingSessions)
      .set({ receiptNotifiedAt: new Date() })
      .where(
        and(
          eq(chargingSessions.id, sessionId),
          sql`${chargingSessions.receiptNotifiedAt} IS NULL AND NOT EXISTS (
            SELECT 1 FROM (
              SELECT pr.status, pr.pending_operation, pr.open_call FROM payment_records pr
              WHERE pr.session_id = ${sessionId}
              ORDER BY pr.id LIMIT 1
            ) first_record
            WHERE first_record.status = 'failed'
              OR first_record.pending_operation IN ('capture', 'adjust')
              OR first_record.open_call IS NOT NULL
          )`,
        ),
      )
      .returning({ id: chargingSessions.id });
    if (claimed.length === 0) return;
    const [session] = await db
      .select({
        transactionId: chargingSessions.transactionId,
        energyDeliveredWh: chargingSessions.energyDeliveredWh,
        finalCostCents: chargingSessions.finalCostCents,
        netCents: chargingSessions.netCents,
        taxCents: chargingSessions.taxCents,
        costBreakdown: chargingSessions.costBreakdown,
        currency: sql<string>`upper(${chargingSessions.currency})`,
        startedAt: chargingSessions.startedAt,
        endedAt: chargingSessions.endedAt,
        siteName: sites.name,
      })
      .from(chargingSessions)
      .leftJoin(chargingStations, eq(chargingStations.id, chargingSessions.stationId))
      .leftJoin(
        sites,
        eq(sites.id, sql`COALESCE(${chargingSessions.siteId}, ${chargingStations.siteId})`),
      )
      .where(eq(chargingSessions.id, sessionId));
    if (session == null) return;
    const startedAt = session.startedAt != null ? new Date(session.startedAt) : new Date();
    const endedAt = session.endedAt != null ? new Date(session.endedAt) : new Date();
    // The capture as recorded: a guest shortfall (a cost above the hold, no
    // saved card for a top-up) leaves it below the final cost, so the receipt
    // says what was charged and what is unpaid.
    const paid = await findSessionRecord(sessionId);
    await dispatchSystemNotification(
      client,
      'session.Receipt',
      // The guest's checkout language; null leaves the company language.
      { email: guest.guestEmail, ...(guest.language != null ? { language: guest.language } : {}) },
      sessionReceiptVariables({
        siteName: session.siteName,
        stationId: guest.stationOcppId,
        transactionId: session.transactionId,
        energyDeliveredWh:
          session.energyDeliveredWh != null ? Number(session.energyDeliveredWh) : 0,
        finalCostCents: session.finalCostCents ?? 0,
        netCents: session.netCents,
        taxCents: session.taxCents,
        costBreakdown: session.costBreakdown,
        capturedCents:
          paid != null ? receiptCapturedCents(paid.status, paid.capturedAmountCents) : null,
        currency: session.currency,
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        // A release below the provider minimum sends no guest receipt.
        notCharged: false,
        billingMode: null,
        billedTo: null,
        billedToMember: false,
      }),
      deps.templatesDirs,
    );
    deps.logger.info({ guestSessionId: guest.id }, 'Guest receipt notification sent');
  } catch (err) {
    deps.logger.error(
      { err, guestSessionId: guest.id },
      'Failed to send guest receipt notification',
    );
  }
}

/**
 * After the last finalization attempt. A payment that is still open is left to
 * the settlement job, which goes on with the same key: running out of attempts
 * says nothing about the payment. A payment the provider refused gets its
 * guest session failed and its hold released, should an attempt have stopped
 * before that.
 */
export async function failExhaustedGuestCapture(
  sessionId: string,
  reason: string,
  ctx: PaymentContext,
): Promise<void> {
  const record = await findSessionRecord(sessionId);
  if (record?.status === 'pre_authorized') {
    ctx.logger.error(
      { sessionId, paymentRecordId: record.id, reason },
      'Guest payment not settled by its job; the settlement job goes on',
    );
    return;
  }
  await failGuestSessionAndReleaseHold(sessionId, record?.status === 'failed' ? record : null, ctx);
}

/**
 * Fails the guest session of a charging session and cancels the hold of its
 * failed payment record (best effort, keyed by the hold, so a second call
 * sends the same cancel). `record` null: nothing to cancel.
 */
async function failGuestSessionAndReleaseHold(
  sessionId: string,
  record: PaymentRecord | null,
  ctx: PaymentContext,
): Promise<void> {
  await db
    .update(guestSessions)
    .set({ status: 'failed', updatedAt: new Date() })
    .where(eq(guestSessions.chargingSessionId, sessionId));
  const paymentId = record?.providerPaymentId ?? null;
  if (record == null || paymentId == null) return;
  try {
    const provider = await pinnedProvider(ctx.registry, record.provider);
    await provider.cancelHold({
      paymentId,
      merchantReference: `sess_${sessionId}`,
      idempotencyKey: cancelKey(paymentId),
    });
  } catch (err) {
    ctx.logger.warn(
      { sessionId, paymentRecordId: record.id, err },
      'Failed to cancel the guest hold after the capture failed; it expires by itself',
    );
  }
}

/**
 * Guest checkouts that never started charging before their token expired.
 * Each row is claimed first (P5): `expired` only while still
 * `pending_payment` or `payment_authorized`, without a charging session and
 * without a transaction that carries its token. Only a claimed row's hold is
 * cancelled (best effort; it expires by itself). A row whose transaction
 * started but was never linked (a lost bridge publish, finding G2) is linked
 * instead, so its hold is captured at the end. Returns the number expired.
 */
export async function expireGuestSessions(ctx: PaymentContext): Promise<number> {
  const candidates = await db
    .select({ id: guestSessions.id })
    .from(guestSessions)
    .where(
      and(
        sql`${guestSessions.status} IN ('pending_payment', 'payment_authorized')`,
        lte(guestSessions.expiresAt, new Date()),
      ),
    );
  let expiredCount = 0;
  for (const candidate of candidates) {
    let claimed:
      | {
          id: number;
          provider: string | null;
          providerPaymentId: string | null;
          sessionToken: string;
        }
      | undefined;
    try {
      [claimed] = await db
        .update(guestSessions)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(
          and(
            eq(guestSessions.id, candidate.id),
            sql`${guestSessions.status} IN ('pending_payment', 'payment_authorized')`,
            sql`${guestSessions.chargingSessionId} IS NULL`,
            guestTransactionNotStarted(),
          ),
        )
        .returning({
          id: guestSessions.id,
          provider: guestSessions.provider,
          providerPaymentId: guestSessions.providerPaymentId,
          sessionToken: guestSessions.sessionToken,
        });
    } catch (err) {
      ctx.logger.error(
        { guestSessionId: candidate.id, err },
        'Failed to mark guest session expired',
      );
      continue;
    }
    if (claimed == null) {
      try {
        await linkStartedGuestSession(candidate.id, ctx);
      } catch (err) {
        ctx.logger.warn(
          { guestSessionId: candidate.id, err },
          'Failed to link a started guest session found on expiry; the end links it',
        );
      }
      continue;
    }
    expiredCount++;
    if (claimed.providerPaymentId == null) continue;
    try {
      const provider = await pinnedProvider(ctx.registry, claimed.provider);
      await provider.cancelHold({
        paymentId: claimed.providerPaymentId,
        merchantReference: `${GUEST_REFERENCE_PREFIX}${claimed.sessionToken}`,
        idempotencyKey: cancelKey(claimed.providerPaymentId),
      });
    } catch (err) {
      ctx.logger.warn(
        { guestSessionId: claimed.id, err },
        'Failed to cancel the guest hold on expiry; it expires by itself',
      );
    }
  }
  return expiredCount;
}
