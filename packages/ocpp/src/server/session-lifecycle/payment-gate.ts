// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  checkFleetCreditLimit,
  checkUsageLimits,
  loadCardChargePlace,
  loadMemberChargePlace,
  fleetCreditNoticesClaimed,
  readFleetCreditLimit,
  readUsageLimits,
  startUnderLimits,
  sessionGroupHasPaidTariff,
  stampFleetCardBilling,
  stampSessionBilling,
  withBookedReservationFee,
} from '@evtivity/database';
import type {
  CardChargePlace,
  MoneyLimitKind,
  FleetCreditCheck,
  UsageLimitsCheck,
  SessionBilling,
  TariffPriceSnapshot,
} from '@evtivity/database';
import type { UsageNoticeSubject } from '@evtivity/payments';
import {
  authorizeSessionHold,
  classifySessionPayment,
  dispatchFleetCreditLimitNotices,
  dispatchTooLittleLeftNotice,
  dispatchUsageLimitNotices,
  failGuestSessionOfFaultedSession,
  withPaymentActor,
} from '@evtivity/payments';
import type { HoldOutcome } from '@evtivity/payments';
import { isTariffFree } from '@evtivity/lib';
import type { UsageLimitKind, UsageLimitScope } from '@evtivity/lib/fleet-usage-limits';
import {
  dispatchDriverNotification,
  dispatchSystemNotification,
  ALL_TEMPLATES_DIRS,
} from '../notification-dispatcher.js';
import { driverPayment } from '../../lib/payments.js';
import type { ProjectionDeps } from '../projection-support/context.js';
import { stopSessionForPayment } from './payment-stop.js';
import type { FleetCreditThrottle } from './state.js';

// Payment gate on session start: decides whether a started session may keep
// charging (allow, place a card hold, or stop), then applies that decision.

/** What the Started projection knows about the session when it runs the gate. */
export interface PaymentGateInput {
  sessionId: string;
  transactionId: string;
  driverId: string | null;
  /**
   * The fleet of the session's token when it is a fleet card, held by a member
   * or not: the session is billed on account to that fleet only, never to the
   * member. Absent or null for every other session.
   */
  fleetCardFleetId?: string | null;
  /**
   * The RFID card (driver token) the session was started with, null or
   * absent for none. A fleet card with a monthly spending limit is checked
   * against it at the start (startUnderLimits).
   */
  tokenId?: string | null;
  stationDbId: string;
  ocppStationId: string;
  siteId: string | null;
  isRoaming: boolean;
  idToken: string | undefined;
  guestStatus: string | null;
  /**
   * True when the guest session holds a card hold (`provider_payment_id`) or
   * a payment terminal authorization (`payment_terminal`, an ad hoc payment
   * the terminal settles). A guest who checked out free has neither: it is
   * allowed only while the session's tariff is free. Absent counts as no hold.
   */
  guestHasHold?: boolean;
  guestEmail: string | null;
  /** UI language the guest chose at checkout, for its notices; null or absent for the company language. */
  guestLanguage?: string | null;
  /** Balance of the session's prepaid token; null when the token is not prepaid. */
  prepaidBalanceCents: number | null;
  /** True when the session started from a reservation (its holding fee is billed). */
  reserved: boolean;
  /** The tariff snapshotted on the session at Started (null: no tariff applies). */
  sessionTariff: TariffPriceSnapshot | null;
  /**
   * True when the session can move to a paid tariff while it charges (split
   * billing on and a paid tariff in the pricing group it started in): a free
   * start tariff then does not make the session free (B3). runPaymentGate
   * reads it from the database when not given.
   */
  paidAhead?: boolean;
  /**
   * The gate runs for an idToken first presented in TransactionEvent Ended
   * (`linkFirstPresentedToken`): a stop faults the session but sends the
   * station no RequestStopTransaction, the transaction is over.
   */
  transactionEnded?: boolean;
  /**
   * The CSMS refused the start itself for no fleet credit (a 1.6
   * StartTransaction answered Blocked, `startRefusal: 'no_credit'` on the
   * Started event). A credit limit stop then faults the session at once but
   * leaves the station a grace period to end the transaction before the
   * stop (stopSessionForPayment).
   */
  startRefused?: boolean;
}

interface PreAuthFailedNotice {
  kind: 'preAuthFailed';
  driverId: string;
  reason: string;
}

interface MissingPaymentMethodNotice {
  kind: 'missingPaymentMethod';
  driverId: string;
}

interface GuestPreAuthFailedNotice {
  kind: 'guestPreAuthFailed';
  email: string;
  /** The guest's checkout language; absent for the company language. */
  language?: string;
}

type GateNotice = PreAuthFailedNotice | MissingPaymentMethodNotice | GuestPreAuthFailedNotice;

export type PaymentGateDecision =
  | {
      kind: 'allow';
      why:
        | 'roaming'
        | 'free_vend'
        | 'prepaid_funded'
        | 'account'
        | 'free_tariff'
        | 'payments_off'
        | 'hold_authorized'
        | 'hold_exists'
        | 'guest_authorized';
    }
  | { kind: 'hold'; driverId: string }
  | { kind: 'stop'; why: 'prepaid_no_credit'; reason: 'PaymentFailed'; notice: null }
  | {
      kind: 'stop';
      why: 'no_payment_method';
      reason: 'MissingPaymentMethod';
      notice: MissingPaymentMethodNotice;
    }
  | {
      kind: 'stop';
      why: 'hold_declined';
      reason: 'PaymentFailed';
      /** `declined`: the provider refused the card. `provider_error`: the provider call failed. */
      failure: 'declined' | 'provider_error';
      notice: PreAuthFailedNotice;
    }
  | {
      kind: 'stop';
      /** The session's hold record already ended `failed` or `cancelled` (P5: terminal). */
      why: 'hold_terminal';
      reason: 'PaymentFailed';
      status: 'failed' | 'cancelled';
      notice: null;
    }
  | {
      kind: 'stop';
      why: 'hold_record_failed';
      reason: 'PaymentFailed';
      notice: PreAuthFailedNotice;
    }
  | {
      kind: 'stop';
      why: 'guest_not_authorized';
      reason: 'GuestPaymentNotAuthorized';
      notice: GuestPreAuthFailedNotice | null;
      /**
       * The guest checked out free (no hold) and the session's tariff is paid:
       * the session is faulted unbilled before the stop and the guest session
       * failed.
       */
      unheld?: true;
    }
  | { kind: 'stop'; why: 'anonymous'; reason: 'AnonymousSession'; notice: null }
  | {
      kind: 'stop';
      /**
       * A fleet card no member holds whose fleet cannot bill it (Fleets off or
       * the fleet's account billing off): nobody pays for the session.
       */
      why: 'fleet_card_not_billable';
      reason: 'MissingPaymentMethod';
      fleetId: string;
      notice: null;
    }
  | {
      kind: 'stop';
      /**
       * A payment provider is selected but this process cannot use it (no
       * credentials, or simulated while PAYMENTS_ALLOW_SIMULATED=false): the
       * session is stopped unbilled, never charged for free as with payments
       * off. An operator fixes the setting.
       */
      why: 'provider_unavailable';
      reason: 'PaymentFailed';
      providerId: string;
      notice: null;
    }
  | {
      kind: 'stop';
      /**
       * The billing fleet has no credit left for the session: its exposure is
       * at or above the limit, or the reservations of its other
       * sessions leave a cost ceiling of 0.
       */
      why: 'account_credit_limit';
      reason: 'AccountCreditLimit';
      fleetId: string;
      /** The driver's notice goes out from stopSessionForPayment, once. */
      notice: null;
    }
  | {
      kind: 'stop';
      /**
       * The session's fleet RFID card has no monthly spending limit left: its
       * sessions of the month reached it, or the reservations of its other
       * running sessions leave a cost ceiling of 0.
       */
      why: 'card_monthly_limit';
      reason: 'CardMonthlyLimit';
      tokenId: string;
      notice: null;
    }
  | {
      kind: 'stop';
      /**
       * The fleet card may not charge at this station (its charge scope), or
       * a member's account start without a card (portal or app) outside the
       * scope of the member's cards of the billing fleet (tokenId null).
       */
      why: 'card_charge_scope';
      reason: 'CardChargeScope';
      tokenId: string | null;
      notice: null;
    }
  | {
      kind: 'stop';
      /**
       * A usage limit of the card, the billing fleet or its member is reached
       * (daily sessions, sessions at once, energy, pool or member spending).
       */
      why: 'usage_limit';
      reason: 'UsageLimit';
      limitKind: UsageLimitKind;
      limitScope: UsageLimitScope;
      notice: null;
    };

type StopDecision = Extract<PaymentGateDecision, { kind: 'stop' }>;

/**
 * The gate decision from what the Started projection knows, the session's
 * billing stamp (`billing`, written by runPaymentGate or the portal start;
 * null when the session has none) and, for an account session, the billing
 * fleet's credit check (`credit`, null when the fleet has no limit): an
 * exposure at or above the limit stops the session, and so does a money limit
 * that leaves too little to charge for (`refusedBy`). `hold` means a card session on a
 * priced tariff: the only path that reads the active provider
 * (runPaymentGate), so roaming, prepaid, account, guest and anonymous
 * sessions never read payment settings.
 */
export function planPaymentGate(
  input: PaymentGateInput,
  billing: SessionBilling | null = null,
  credit: Pick<FleetCreditCheck, 'fleetId' | 'level'> | null = null,
  scope: Pick<CardChargePlace, 'allowed'> | null = null,
  usage: Pick<UsageLimitsCheck, 'reached'> | null = null,
  /** The money limit that leaves too little for the start (startUnderLimits), else null. */
  refusedBy: MoneyLimitKind | null = null,
): PaymentGateDecision {
  const {
    driverId,
    isRoaming,
    guestStatus,
    guestEmail,
    prepaidBalanceCents,
    reserved,
    sessionTariff,
  } = input;

  // The session is billed at the tariff snapshotted on Started, so the gate
  // decides from that same tariff (no tariff: free). The reservation holding
  // fee makes the session paid only when it started from a reservation.
  // Under split billing a session that starts on a free tariff is paid when
  // its group has a paid tariff it can move to (paidAhead).
  const tariffIsFree = isTariffFree(sessionTariff, { reserved }) && input.paidAhead !== true;

  // How the session is paid (one definition with the settlement on Ended).
  // Free vend never reaches the gate (the Started handler skips it).
  const mode = classifySessionPayment({
    isRoaming,
    freeVend: false,
    prepaid: prepaidBalanceCents != null,
    account: billing?.mode === 'account',
    driverId,
    fleetCard: input.fleetCardFleetId != null,
    guestSession: guestStatus != null,
  });

  // Roaming: billing handled by the eMSP via the CDR.
  if (mode === 'roaming' || mode === 'free_vend') return { kind: 'allow', why: mode };

  // Prepaid token (OCPP 2.1 C17): the station enforces the remaining credit
  // (transactionLimit.maxCost) and the settlement debits the final cost when
  // the session ends, so no card pre-authorization. A prepaid token without
  // credit is stopped (a station started it without asking first).
  if (mode === 'prepaid') {
    if (prepaidBalanceCents != null && prepaidBalanceCents > 0) {
      return { kind: 'allow', why: 'prepaid_funded' };
    }
    return { kind: 'stop', why: 'prepaid_no_credit', reason: 'PaymentFailed', notice: null };
  }

  // A fleet card outside its charge scope never charges at this station, nor
  // a member's account start outside the scope of the member's cards.
  if (scope != null && !scope.allowed) {
    return {
      kind: 'stop',
      why: 'card_charge_scope',
      reason: 'CardChargeScope',
      tokenId: input.tokenId ?? null,
      notice: null,
    };
  }

  // A fleet card at its monthly spending limit charges nothing more this
  // month, whoever holds it and however the session is paid.
  if (refusedBy === 'card_spend' && input.tokenId != null) {
    return {
      kind: 'stop',
      why: 'card_monthly_limit',
      reason: 'CardMonthlyLimit',
      tokenId: input.tokenId,
      notice: null,
    };
  }

  // A usage limit of the card, its billing fleet or the member is reached.
  if (usage?.reached != null) {
    return {
      kind: 'stop',
      why: 'usage_limit',
      reason: 'UsageLimit',
      limitKind: usage.reached.kind,
      limitScope: usage.reached.scope,
      notice: null,
    };
  }

  // A fleet card is billed only to its own fleet on account, whoever holds it:
  // no stamp means its fleet cannot bill it (Fleets off or account billing
  // off), and the member is never charged instead.
  if (mode !== 'account' && input.fleetCardFleetId != null) {
    return {
      kind: 'stop',
      why: 'fleet_card_not_billable',
      reason: 'MissingPaymentMethod',
      fleetId: input.fleetCardFleetId,
      notice: null,
    };
  }

  // Charge on account: billed to the fleet on its invoice, so no card and no
  // hold, whatever the tariff (works with payments.provider none). A fleet at
  // its credit limit refuses the start, and so does a fleet whose
  // running sessions reserve the rest of the limit (a cost ceiling
  // of 0). A session with credit runs up to its ceiling.
  if (mode === 'account') {
    if (credit != null && (credit.level === 'reached' || refusedBy === 'fleet_credit')) {
      return {
        kind: 'stop',
        why: 'account_credit_limit',
        reason: 'AccountCreditLimit',
        fleetId: credit.fleetId,
        notice: null,
      };
    }
    return { kind: 'allow', why: 'account' };
  }

  if (mode === 'card' && driverId != null) {
    // A free session needs no payment method and no hold.
    if (tariffIsFree) return { kind: 'allow', why: 'free_tariff' };
    return { kind: 'hold', driverId };
  }

  // Token resolution already happened in the first subscriber:
  //   driver_tokens -> ocpi_external_tokens -> guest_sessions
  // guestStatus/guestEmail are pre-resolved from that chain.
  if (mode === 'guest') {
    // Pre-auth done at checkout. A guest who checked out at a free station
    // has no hold: it charges only while the session's tariff is free. A
    // tariff that turned paid before the plug-in (a time-of-day tariff, an
    // operator change, the settings cache) stops it, as the segment gate does
    // for a guest whose session moves to a paid tariff.
    if (guestStatus === 'payment_authorized' && (input.guestHasHold === true || tariffIsFree)) {
      return { kind: 'allow', why: 'guest_authorized' };
    }
    return {
      kind: 'stop',
      why: 'guest_not_authorized',
      reason: 'GuestPaymentNotAuthorized',
      ...(guestStatus === 'payment_authorized' ? { unheld: true as const } : {}),
      notice:
        guestEmail != null
          ? {
              kind: 'guestPreAuthFailed',
              email: guestEmail,
              ...(input.guestLanguage != null ? { language: input.guestLanguage } : {}),
            }
          : null,
    };
  }

  return { kind: 'stop', why: 'anonymous', reason: 'AnonymousSession', notice: null };
}

export function decideAfterHold(outcome: HoldOutcome, driverId: string): PaymentGateDecision {
  switch (outcome.outcome) {
    case 'authorized':
      return { kind: 'allow', why: 'hold_authorized' };
    case 'exists':
      // A failed or cancelled hold is terminal (P5): the session has no
      // valid authorization, so it stops. The trigger that ended the hold
      // (portal start, earlier gate run, operator) already informed the
      // driver, so no second notice.
      if (outcome.status === 'failed' || outcome.status === 'cancelled') {
        return {
          kind: 'stop',
          why: 'hold_terminal',
          reason: 'PaymentFailed',
          status: outcome.status,
          notice: null,
        };
      }
      return { kind: 'allow', why: 'hold_exists' };
    case 'no_method':
      return {
        kind: 'stop',
        why: 'no_payment_method',
        reason: 'MissingPaymentMethod',
        notice: { kind: 'missingPaymentMethod', driverId },
      };
    case 'not_configured':
      // The hold runs only while a payment provider is active (payments off
      // allows before it), so this is a card saved with a provider that is
      // gone: stop and ask for a card, as without one: a payment
      // gate decision fails loud.
      return {
        kind: 'stop',
        why: 'no_payment_method',
        reason: 'MissingPaymentMethod',
        notice: { kind: 'missingPaymentMethod', driverId },
      };
    case 'declined':
      return {
        kind: 'stop',
        why: 'hold_declined',
        reason: 'PaymentFailed',
        failure: outcome.failure,
        notice: { kind: 'preAuthFailed', driverId, reason: outcome.reason },
      };
    case 'record_failed':
      // The service cancelled the hold it could not record.
      return {
        kind: 'stop',
        why: 'hold_record_failed',
        reason: 'PaymentFailed',
        notice: {
          kind: 'preAuthFailed',
          driverId,
          reason: 'Payment recording failed. Please contact support.',
        },
      };
    default: {
      // A new HoldOutcome must be decided here (compile error). At runtime an
      // unknown outcome fails loud (P9: payment gate decisions throw) instead
      // of returning no decision.
      const unknown: never = outcome;
      throw new Error(
        `Unknown hold outcome: ${String((unknown as { outcome?: unknown }).outcome)}`,
      );
    }
  }
}

export async function runPaymentGate(
  deps: ProjectionDeps,
  gateInput: PaymentGateInput,
): Promise<PaymentGateDecision> {
  const { logger, payments } = deps;
  const { sessionId, siteId } = gateInput;
  // Paid or free by the reservation fee the session is billed: the booked one.
  const input =
    gateInput.reserved && gateInput.sessionTariff != null
      ? {
          ...gateInput,
          sessionTariff: await withBookedReservationFee(
            deps.sql,
            sessionId,
            gateInput.sessionTariff,
          ),
        }
      : gateInput;

  // How a driver session is paid, stamped once before the start is allowed
  // (P4, P5): only after roaming and prepaid are ruled out (free vend never
  // reaches the gate). A stamp the portal start or an earlier run wrote is
  // kept, so a fleet change never changes a started session.
  // A fleet card is stamped on account to its own fleet, whoever holds it,
  // only while the fleet can bill it; never by the member's billing rule.
  const stampable = !input.isRoaming && input.prepaidBalanceCents == null;
  const billing = !stampable
    ? null
    : input.fleetCardFleetId != null
      ? await stampFleetCardBilling(deps.sql, sessionId, input.fleetCardFleetId)
      : input.driverId != null
        ? await stampSessionBilling(deps.sql, sessionId, input.driverId)
        : null;

  // The billing fleet's credit limit, read under the fleet row lock
  // (checkFleetCreditLimit) with this session left out of the exposure. A
  // failed check throws (P9: the limit check is critical) and the gate runs
  // again (memo('started:gate')).
  const credit =
    billing?.mode === 'account'
      ? await checkFleetCreditLimit(deps.sql, billing.fleetId, { excludeSessionId: sessionId })
      : null;

  // Where a fleet card may charge (its charge scope), decided for this
  // station; for a member's account session without a fleet card (a portal
  // or app start), the scope of the member's cards of the billing fleet. A
  // failed read throws (critical): the gate runs again.
  const scope =
    input.tokenId != null && input.fleetCardFleetId != null && !input.isRoaming
      ? await loadCardChargePlace(deps.sql, input.tokenId, input.stationDbId)
      : input.fleetCardFleetId == null && billing?.mode === 'account' && input.driverId != null
        ? await loadMemberChargePlace(deps.sql, input.driverId, billing.fleetId, input.stationDbId)
        : null;

  // The usage limits of the card, the billing fleet and its member, under
  // the fleet row lock: a reached limit stops the start; else the energy left
  // is stamped for the meter loop. Not for a card outside its scope (it
  // stops anyway). A failed check throws (critical).
  const accountFleetId = billing?.mode === 'account' ? billing.fleetId : null;
  const usageTokenId = input.fleetCardFleetId != null ? (input.tokenId ?? null) : null;
  let usage =
    !input.isRoaming &&
    input.prepaidBalanceCents == null &&
    scope?.allowed !== false &&
    (usageTokenId != null || accountFleetId != null)
      ? await checkUsageLimits(
          deps.sql,
          {
            tokenId: usageTokenId,
            fleetId: accountFleetId,
            driverId: accountFleetId != null ? input.driverId : null,
          },
          { reserveForSessionId: sessionId },
        )
      : null;

  // Every money limit that covers the session (fleet credit, fleet and member
  // spending, the monthly limit of its RFID card), under the fleet row locks:
  // the start gets its first ceiling, or the limit without the room for it
  // refuses it (startUnderLimits, R5). Not for a start something else already
  // stops. A failed read throws (critical).
  const start =
    (billing?.mode === 'account' || (billing != null && usageTokenId != null)) &&
    scope?.allowed !== false &&
    credit?.level !== 'reached' &&
    usage?.reached == null
      ? await startUnderLimits(deps.sql, sessionId)
      : null;
  const refusal = start?.refusal ?? null;
  const refusedBy = refusal?.kind ?? null;
  if (refusal != null) {
    void deps.eventBus.track(
      dispatchTooLittleLeftNotice(
        refusal,
        {
          tokenId: usageTokenId,
          fleetId: accountFleetId,
          driverId: accountFleetId != null ? input.driverId : null,
          cardFleetId: input.fleetCardFleetId ?? null,
        },
        { templatesDirs: ALL_TEMPLATES_DIRS },
        logger,
      ),
    );
  }
  if (usage != null && (refusedBy === 'fleet_spend' || refusedBy === 'member_spend')) {
    const kind = refusedBy === 'fleet_spend' ? 'pool_spend' : 'member_spend';
    usage = { ...usage, reached: usage.states.find((s) => s.kind === kind) ?? null };
  }

  // A free start tariff with a paid tariff ahead in the session's group
  // (split billing) is gated as paid, so the hold is placed now (B3).
  const paidAhead =
    input.paidAhead ??
    (isTariffFree(input.sessionTariff, { reserved: input.reserved }) &&
      (await sessionGroupHasPaidTariff(deps.sql, sessionId)));

  let decision = planPaymentGate({ ...input, paidAhead }, billing, credit, scope, usage, refusedBy);

  // Usage limit alerts (warning and reached) to the fleet managers and the
  // operators, once per limit, subject and period. Fire-and-forget and
  // fail-open (P9).
  if (usage != null) {
    void deps.eventBus.track(
      dispatchUsageLimitNotices(
        usage,
        {
          tokenId: usageTokenId,
          fleetId: accountFleetId,
          driverId: accountFleetId != null ? input.driverId : null,
          cardFleetId: input.fleetCardFleetId ?? null,
        },
        { templatesDirs: ALL_TEMPLATES_DIRS },
        logger,
      ),
    );
  }

  // Warning and reached notices to the fleet, once per month each.
  // Fire-and-forget and fail-open (P9).
  if (credit != null && credit.level !== 'ok') {
    void deps.eventBus.track(
      dispatchFleetCreditLimitNotices(credit, { templatesDirs: ALL_TEMPLATES_DIRS }, logger),
    );
  }

  // Payments off (payments.provider = none): no hold, as the portal start.
  // A selected provider this process cannot use
  // stops the session unbilled instead: it is a
  // misconfiguration, not payments off. Holds already placed still settle
  // through their pinned provider. Resolved only for a hold, the one path
  // that would charge.
  // The same reading refuses a start before it (`startPaymentProblem`).
  if (decision.kind === 'hold') {
    const state = await driverPayment(decision.driverId, logger);
    if (state.kind === 'provider_unavailable') {
      decision = {
        kind: 'stop',
        why: 'provider_unavailable',
        reason: 'PaymentFailed',
        providerId: state.providerId,
        notice: null,
      };
    } else if (state.kind === 'off') {
      decision = { kind: 'allow', why: 'payments_off' };
    } else if (state.kind === 'no_payment_method') {
      decision = decideAfterHold({ outcome: 'no_method' }, decision.driverId);
    }
  }

  if (decision.kind === 'hold') {
    // The hold on the driver's default card, through the provider the card
    // is saved with (key preauth_<sessionId>, shared with the portal start:
    // an existing record means the portal start already placed it).
    const hold = await authorizeSessionHold(
      {
        sessionId,
        driverId: decision.driverId,
        methodRowId: null,
        siteId,
        trigger: 'projection_gate',
      },
      withPaymentActor(payments, { actor: 'ocpp', actorLabel: 'payment-gate' }),
    );
    decision = decideAfterHold(hold, decision.driverId);
  }

  if (decision.kind === 'allow' && decision.why === 'payments_off') {
    logger.warn({ sessionId }, 'No active payment provider; session not pre-authorized');
  }

  if (decision.kind === 'stop') {
    logStop(deps, input, decision);
    const unheldGuest = decision.why === 'guest_not_authorized' && decision.unheld === true;
    await stopSessionForPayment(
      deps,
      {
        sessionId,
        transactionId: input.transactionId,
        ocppStationId: input.ocppStationId,
        stationDbId: input.stationDbId,
      },
      decision.reason,
      {
        transactionEnded: input.transactionEnded === true,
        startRefused:
          (decision.why === 'account_credit_limit' ||
            decision.why === 'card_monthly_limit' ||
            decision.why === 'usage_limit' ||
            decision.why === 'card_charge_scope') &&
          input.startRefused === true,
        ...(unheldGuest ? { faultUnbilled: true } : {}),
      },
    );
    // Fail-open inside (P9): the session is already faulted.
    if (unheldGuest) await failGuestSessionOfFaultedSession(sessionId, deps.payments);
    if (decision.notice != null) await sendNotice(deps, input, decision.notice);
  }

  return decision;
}

/**
 * The fleet credit limit notices while an account session charges:
 * its running cost raises the fleet's exposure, so the warning and reached
 * notices go out when it passes them, once per fleet and month each (the
 * claim in dispatchFleetCreditLimitNotices). Reads the limit and exposure
 * without the fleet row lock and reserves nothing. Fire-and-forget and
 * fail-open (P9): a failure is logged at warn.
 *
 * P6, a hot path (every meter reading of every account session): at most one
 * check per fleet and throttle interval in this process, and the fleet-wide
 * exposure aggregate runs only while a notice of this month is still
 * unclaimed (fleetCreditNoticesClaimed reads the claim rows by primary key).
 */
export function trackRunningFleetCreditNotices(
  deps: Pick<ProjectionDeps, 'sql' | 'eventBus' | 'logger'>,
  fleetId: string,
  throttle: FleetCreditThrottle,
  now: number = Date.now(),
): void {
  const { sql, eventBus, logger } = deps;
  if (!throttle.due('notices', fleetId, now)) return;
  throttle.mark('notices', fleetId, now);
  void eventBus.track(
    (async () => {
      try {
        if (await fleetCreditNoticesClaimed(sql, fleetId)) return;
        const check = await readFleetCreditLimit(sql, fleetId);
        if (check == null || check.level === 'ok') return;
        await dispatchFleetCreditLimitNotices(check, { templatesDirs: ALL_TEMPLATES_DIRS }, logger);
      } catch (err) {
        logger.warn({ err, fleetId }, 'Fleet credit limit notice check failed; continuing');
      }
    })(),
  );
}

/**
 * Usage limit alerts (warning and reached) while a session charges: its
 * energy and cost raise the use of the card and fleet limits, so the alerts
 * also go out between gate checks, once per limit, subject and period (the
 * claim in dispatchUsageLimitNotices). Read without a lock, nothing is
 * reserved. At most one read per fleet and throttle interval in this
 * process. Fire-and-forget and fail-open (P9): a failure is logged at warn.
 */
export function trackRunningUsageLimitNotices(
  deps: Pick<ProjectionDeps, 'sql' | 'eventBus' | 'logger'>,
  subject: UsageNoticeSubject,
  throttle: FleetCreditThrottle,
  now: number = Date.now(),
): void {
  const { sql, eventBus, logger } = deps;
  const throttleFleetId = subject.fleetId ?? subject.cardFleetId;
  if (throttleFleetId == null) return;
  if (!throttle.due('usage', throttleFleetId, now)) return;
  throttle.mark('usage', throttleFleetId, now);
  void eventBus.track(
    (async () => {
      try {
        const usage = await readUsageLimits(sql, {
          tokenId: subject.tokenId,
          fleetId: subject.fleetId,
          driverId: subject.driverId,
        });
        if (usage == null) return;
        await dispatchUsageLimitNotices(
          usage,
          subject,
          { templatesDirs: ALL_TEMPLATES_DIRS },
          logger,
        );
      } catch (err) {
        logger.warn(
          { err, fleetId: throttleFleetId, tokenId: subject.tokenId },
          'Running usage limit alert check failed; continuing',
        );
      }
    })(),
  );
}

function logStop(deps: ProjectionDeps, input: PaymentGateInput, decision: StopDecision): void {
  const { logger } = deps;
  const { sessionId, transactionId, idToken } = input;
  switch (decision.why) {
    case 'prepaid_no_credit':
      logger.warn(`Prepaid token without credit started session ${transactionId}, stopping`);
      return;
    case 'no_payment_method':
      logger.warn(
        `Driver ${decision.notice.driverId} has no payment method for non-free session ${transactionId}, stopping`,
      );
      return;
    case 'hold_declined':
      // A card decline is an expected driver outcome (warn). A provider
      // failure (unreachable, rejected credentials) needs an operator (error).
      if (decision.failure === 'declined') {
        logger.warn(
          { sessionId, reason: decision.notice.reason },
          'Auto pre-auth declined, stopping session',
        );
      } else {
        logger.error(
          { sessionId, reason: decision.notice.reason },
          'Auto pre-auth failed, stopping session',
        );
      }
      return;
    case 'hold_terminal':
      logger.warn(
        { sessionId, status: decision.status },
        'Session hold record is not valid, stopping session',
      );
      return;
    case 'hold_record_failed':
      return;
    case 'provider_unavailable':
      logger.error(
        { sessionId, providerId: decision.providerId },
        'Selected payment provider is not usable in this process, stopping session unbilled',
      );
      return;
    case 'guest_not_authorized':
      logger.warn(
        `No valid guest session for idToken ${String(idToken).slice(0, 8)}..., stopping session ${transactionId}`,
      );
      return;
    case 'anonymous':
      logger.warn(
        `Anonymous session ${transactionId} has no driver, no roaming token, and no guest session, stopping`,
      );
      return;
    case 'account_credit_limit':
      logger.warn(
        { sessionId, fleetId: decision.fleetId },
        'Fleet credit limit reached, stopping account session',
      );
      return;
    case 'fleet_card_not_billable':
      logger.warn(
        { sessionId, fleetId: decision.fleetId },
        'Fleet card session whose fleet does not bill on account, stopping',
      );
      return;
    case 'card_monthly_limit':
      logger.warn(
        { sessionId, tokenId: decision.tokenId },
        'Fleet card monthly limit reached, stopping session',
      );
      return;
    case 'card_charge_scope':
      logger.warn(
        { sessionId, tokenId: decision.tokenId },
        'Fleet card outside its charge scope, stopping session',
      );
      return;
    case 'usage_limit':
      logger.warn(
        { sessionId, limitKind: decision.limitKind, limitScope: decision.limitScope },
        'Fleet usage limit reached, stopping session',
      );
      return;
  }
}

// Notices are fail-open: the stop already happened and is the decision.
/**
 * Refreshes the operator session and Payments pages after a refused or
 * missing payment (`csms_events`). Ids only and the session's site: the
 * decline reason never goes on the stream.
 */
async function publishGateRefresh(
  deps: ProjectionDeps,
  eventType: 'payment.preAuthFailed' | 'payment.missingPaymentMethod',
  ocppStationId: string,
  sessionId: string,
): Promise<void> {
  const stationUuid = await deps.lookups.resolveStationUuid(ocppStationId);
  const siteId = stationUuid == null ? null : await deps.lookups.resolveSiteId(stationUuid);
  await deps.pubsub.publish(
    'csms_events',
    JSON.stringify({ eventType, stationId: stationUuid, siteId, sessionId }),
  );
}

async function sendNotice(
  deps: ProjectionDeps,
  input: PaymentGateInput,
  notice: GateNotice,
): Promise<void> {
  const { sql, eventBus, pubsub, logger } = deps;
  const { sessionId, transactionId, ocppStationId } = input;

  switch (notice.kind) {
    case 'preAuthFailed':
      try {
        void eventBus.track(
          dispatchDriverNotification(
            sql,
            'payment.PreAuthFailed',
            notice.driverId,
            {
              stationId: ocppStationId,
              transactionId,
              reason: notice.reason.slice(0, 200),
            },
            ALL_TEMPLATES_DIRS,
            pubsub,
          ),
        );
      } catch (err) {
        logger.debug(
          { err, driverId: notice.driverId, sessionId },
          'PreAuthFailed notification dispatch failed; continuing',
        );
      }
      try {
        await publishGateRefresh(deps, 'payment.preAuthFailed', ocppStationId, sessionId);
      } catch (err) {
        logger.debug({ err, sessionId }, 'PreAuthFailed SSE publish failed; continuing');
      }
      return;
    case 'missingPaymentMethod':
      try {
        void eventBus.track(
          dispatchDriverNotification(
            sql,
            'payment.MissingPaymentMethod',
            notice.driverId,
            {
              stationId: ocppStationId,
              transactionId,
            },
            ALL_TEMPLATES_DIRS,
            pubsub,
          ),
        );
      } catch (notifyErr) {
        logger.error({ err: notifyErr }, 'Failed to notify driver of missing payment method');
      }
      try {
        await publishGateRefresh(deps, 'payment.missingPaymentMethod', ocppStationId, sessionId);
      } catch (err) {
        logger.debug({ err, sessionId }, 'MissingPaymentMethod SSE publish failed; continuing');
      }
      return;
    case 'guestPreAuthFailed':
      try {
        void eventBus.track(
          dispatchSystemNotification(
            sql,
            'payment.PreAuthFailed',
            // The guest's checkout language; none leaves the company language.
            {
              email: notice.email,
              ...(notice.language != null ? { language: notice.language } : {}),
            },
            {
              stationId: ocppStationId,
              transactionId,
              reason: 'Payment authorization not found',
            },
            ALL_TEMPLATES_DIRS,
          ),
        );
      } catch (notifyErr) {
        logger.error({ err: notifyErr }, 'Failed to notify guest of session stop');
      }
      return;
  }
}
