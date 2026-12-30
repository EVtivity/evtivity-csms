// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isStartable } from '@evtivity/lib/charger-status';
import { EMAIL_ADDRESS_MAX } from '@evtivity/lib/email-address';
import { PAYMENT_FAILURE_KINDS, paymentFailure } from '@evtivity/lib/payment-failure';
import crypto from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import { z } from 'zod';
import { eq, and, or, asc, sql, isNull, type SQL } from 'drizzle-orm';
import {
  sessionPowerReadings,
  db,
  client,
  getCompanyCountry,
  getCompanyCurrency,
  getCompanyTaxBasis,
  getGuestVelocityLimits,
  isStationLevelUnavailable,
  remoteStartTimeoutDelayMs,
  isSplitBillingEnabled,
  isStationChargingFree,
  resolveStationPricing,
  loadEvseChargingKind,
  resolvableKind,
  startChargingKinds,
  guestLegalAcceptanceRecord,
  LegalAcceptanceRequiredError,
} from '@evtivity/database';
import { isUiLanguage, publishOcppCommand, sessionCostLines, TAX_BASES } from '@evtivity/lib';
import { chargePriceDetails, chargePriceFields } from '../../lib/charge-prices.js';
import { pausedByField, sessionPausedBySql } from '../../lib/session-list-state.js';
import { idleFeeStartsAt } from '../../lib/idle-fee-start.js';
import { costLinesField } from '../../lib/session-cost-lines.js';
import {
  SESSION_END_REASONS,
  type SessionEndReason,
  sessionEndReason,
} from '@evtivity/lib/session-end-reason';
import { paidStartTokenType } from '@evtivity/lib/ocpp-version';
import type { OwedLegalDocument } from '@evtivity/lib/legal-acceptance';
import {
  chargingStations,
  connectors,
  evses,
  guestSessions,
  chargingSessions,
  meterValues,
  paymentRecords,
  sites,
  stationUnits,
} from '@evtivity/database';
import { checkStationOnboarded } from '../../lib/onboarding-gate.js';
import { publicStationServed } from '../../lib/public-station.js';
import { zodSchema } from '../../lib/zod-schema.js';
import { sessionCurrencySql } from '@evtivity/services/company-currency';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { scheduleGuestStartTimeout } from '../../lib/remote-start-timeout.js';
import {
  successResponse,
  itemResponse,
  errorWith,
  badRequestWith,
} from '../../lib/response-schemas.js';
import {
  legalAcceptanceRequiredFields,
  legalAcceptancesBody,
  legalAnswersInput,
} from '../../lib/legal-acceptances-body.js';
import { owedForClients } from '../../lib/legal-owed-item.js';
import { ERROR_CODES } from '../../lib/error-codes.generated.js';
import { sendOcppCommandAndWait } from '@evtivity/services/ocpp-command';
import { commandOutcome, recordStationCommandAudit } from '../../lib/station-command-audit.js';
import {
  cachedStatusUnlessNewer,
  sendStatusCheckError,
  triggerAndWaitForStatus,
} from '../../lib/station-status-check.js';
import {
  isStationCheckRateLimited,
  isGuestSessionRateLimited,
  setCachedConnectorStatus,
  pendingStatusCheck,
  shareStatusCheck,
} from '../../lib/rate-limiters.js';
import {
  authorizeGuestHold,
  closeExpiredRemoteStart,
  EvseTakenError,
  otherGuestStartOpen,
  takeEvse,
  claimGuestStart,
  continueGuestHold,
  guestHoldTerms,
  rollbackGuestStart,
  findGuestStart,
  isKeyOfGuestSession,
  refusedStartHoldReleased,
  guestStartResult,
  receiveGuestStart,
  resumeGuestStart,
  settleGuestStart,
} from '@evtivity/payments';
import type { PaymentActor } from '@evtivity/payments';
import { activePaymentProvider, paymentContext } from '../../lib/payments.js';
import { sessionLimitReached } from '../../lib/session-limit.js';
import { config as apiConfig } from '../../lib/config.js';
import { portalBrowserBase } from '../../lib/portal-url.js';
import {
  originMismatchError,
  shopperBrowserBody,
  shopperBrowserContext,
} from '../../lib/shopper-browser.js';
import { EVSE_ALREADY_IN_USE, evseTakenAnswer, reservationRefusal } from '../../lib/evse-in-use.js';
import { reservationAccess } from '@evtivity/payments/reservation-access';
import { getActiveMaintenanceForStation } from '@evtivity/services/maintenance.service';
import { checkQrCodeUrl } from '../../services/web-payment.service.js';
import { evseHeldByScan, holdEvseAfterScan } from '../../services/web-payment-hold.service.js';
import { signGuestQrToken, verifyGuestQrToken } from '../../lib/guest-qr-token.js';
import { maskEmailAddress } from '../../lib/access-log-redaction.js';
import { hashGuestLinkToken, sendGuestSessionLink } from '../../lib/guest-session-link.js';
import { checkRecaptcha } from '../../lib/recaptcha-check.js';
import {
  checkGuestDeclines,
  countGuestDecline,
  countGuestStart,
  guestVelocityClientIp,
} from '../../lib/guest-velocity.js';

const RUNNING_GUEST_SESSION_ROUTES = [
  '/v1/portal/guest/start-result/',
  // The bank's check of a start already recorded: it finishes, or its hold is released.
  '/v1/portal/guest/payment-details/',
  '/v1/portal/guest/status/',
  '/v1/portal/guest/stop/',
  '/v1/portal/guest/power-history/',
  '/v1/portal/guest/energy-history/',
  '/v1/portal/guest/receipt-email/',
];

/** The routes of a guest session that was started; they stay open when guest charging is off. */
export function isRunningGuestSessionRoute(path: string): boolean {
  return RUNNING_GUEST_SESSION_ROUTES.some((prefix) => path.startsWith(prefix));
}

/** Guests have no account: their payment writes name `system`, label `guest`. */
const GUEST_PAYMENT_ACTOR: PaymentActor = { actor: 'system', actorLabel: 'guest' };

/** What a guest reads about the card. */
const GUEST_PAYMENT_STATES = [
  'held',
  'settling',
  'charged',
  'released',
  'failed',
  'never_held',
  'hold_may_remain',
] as const;
type GuestPaymentState = (typeof GUEST_PAYMENT_STATES)[number];

const guestPricingInfo = z
  .object({
    currency: z.string().length(3).describe('Company currency (ISO 4217) of every price'),
    pricePerKwh: z.string().nullable().describe('Energy price per kWh in major currency units'),
    pricePerMinute: z
      .string()
      .nullable()
      .describe('Time price per minute while charging in major currency units'),
    pricePerSession: z.string().nullable().describe('Flat session fee in major currency units'),
    idleFeePricePerMinute: z
      .string()
      .nullable()
      .describe('Idle fee per minute (after grace period) in major currency units'),
    taxRate: z.string().nullable().describe('Sales tax rate as a decimal (e.g. 0.0875 = 8.75%)'),
    taxBasis: z
      .enum(TAX_BASES)
      .describe(
        'How the prices above are entered (company setting company.taxBasis): net prices exclude the tax rate, gross prices include it. Convert with the tax rate to show a price the other way.',
      ),
    isFreeVend: z
      .boolean()
      .optional()
      .describe('True when the station&#39;s site has free vend enabled'),
    restrictions: z
      .unknown()
      .nullable()
      .optional()
      .describe('When the prices above apply (time, days, season, holidays); null for always'),
    timezone: z
      .string()
      .nullable()
      .optional()
      .describe('IANA timezone of the site, the one the times above are in'),
    ...chargePriceFields,
  })
  .loose();

const guestUnitNameField = z
  .string()
  .nullable()
  .optional()
  .describe(
    'On a station with units, the name of the unit (charger box) holding the EVSE; null when the EVSE has none or the station is not served to drivers',
  );

const chargerConfigResponse = z
  .object({
    paymentEnabled: z
      .boolean()
      .describe('Whether a payment provider is configured and payment is required'),
    isFree: z.boolean().describe('Whether the station is free to use (no payment required)'),
    publishableKey: z
      .string()
      .max(255)
      .optional()
      .describe('Stripe publishable key for the configured Stripe account'),
    paymentProvider: z
      .object({
        provider: z.string().describe('Provider id the guest checkout loads its payment UI for'),
        onBehalfOf: z
          .string()
          .nullable()
          .optional()
          .describe(
            'Stripe only: the connected payout account the hold is a destination charge to (on_behalf_of), for the deferred Elements of Apple Pay and Google Pay. Null without a ready payout account',
          ),
      })
      .loose()
      .nullable()
      .describe(
        'Browser-safe client config of the active payment provider. Null when payments are off.',
      ),
    currency: z.string().length(3).optional().describe('ISO 4217 currency code'),
    countryCode: z
      .string()
      .max(2)
      .nullable()
      .optional()
      .describe(
        'ISO 3166-1 alpha-2 country of the company (company.country), null when unset. Card UIs that need the shopper country (Adyen Web) read it',
      ),
    preAuthAmountCents: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Pre-authorization hold amount in cents'),
    pricing: guestPricingInfo
      .optional()
      .describe('Resolved pricing for this station (null when no tariff is assigned)'),
    unitName: guestUnitNameField,
    connectorType: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Type of the EVSE's first connector in service as the station reports it (the plug-in animation draws its face); null when unknown",
      ),
  })
  .loose();

const guestActionSchema = z
  .object({
    provider: z.string().describe('Provider whose client UI handles the action'),
    data: z.unknown().describe('Provider action data (Adyen: the 3D Secure action)').optional(),
  })
  .loose()
  .describe(
    'Action for the card UI; post its result to POST /v1/portal/guest/payment-details/{sessionToken}',
  );

// 256 random bits the page makes before it sends the start. It opens the guest's
// session, so it travels in a body only and is stored hashed.
const startKeyField = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'startKey must be 64 hex characters')
  .describe(
    'Secret key of this start, 32 random bytes in hex, made and kept by the client before it sends the start. A repeat with the same key never starts or holds twice',
  );

const holdDetails = {
  details: z
    .object({
      holdReleased: z
        .boolean()
        .optional()
        .describe(
          'False when a hold may still show on the card (the payment provider did not confirm its release); true when none is left',
        ),
      reason: z
        .string()
        .optional()
        .describe('Decline code of the card (card_declined, insufficient_funds, expired_card)'),
    })
    .loose()
    .optional()
    .describe('What is left of the payment of a refused start'),
};

/** The 400 of a start: the documents still owed, and what is left of the payment. */
const startRefusedFields = {
  details: legalAcceptanceRequiredFields.details
    .unwrap()
    .partial()
    .extend(holdDetails.details.unwrap().shape)
    .optional(),
};

const guestStartResultBody = z.object({ startKey: startKeyField });

const guestStartResultResponse = z
  .object({
    result: z
      .enum(['session', 'processing', 'payment_open', 'refused', 'unknown'])
      .describe(
        'session: started, open its page with sessionToken. processing: still running, ask again. payment_open: the 3D Secure step was not finished, nothing is held. refused: nothing started. unknown: the server stopped in the middle and does not know',
      ),
    sessionToken: z.string().optional().describe('The guest session (result session)'),
    sessionStatus: z
      .enum(['pending_payment', 'payment_authorized', 'charging', 'completed', 'failed', 'expired'])
      .optional()
      .describe('Guest session lifecycle state (result session)'),
    code: z.string().optional().describe('Error code the start was refused with (result refused)'),
    holdReleased: z
      .boolean()
      .optional()
      .describe('Result refused: whether no hold is left on the card'),
  })
  .loose();

const guestStartResponse = z
  .object({
    status: z
      .enum(['started', 'action_required'])
      .describe(
        'started: the hold is authorized and the station accepted the start. action_required: the card needs 3D Secure first',
      ),
    sessionToken: z
      .string()
      .length(20)
      .describe('Opaque session token used to track the guest session lifecycle'),
    action: guestActionSchema.optional().describe('Present when status is action_required'),
  })
  .loose();

const guestDetailsBody = z.object({
  details: z
    .unknown()
    .describe(
      'Result of the 3D Secure action. Adyen: the onAdditionalDetails state.data, or { details: { redirectResult } } from the return page',
    )
    .optional(),
});

const limitReachedField = z
  .enum(['cost', 'energy', 'time'])
  .nullable()
  .optional()
  .describe(
    'Transaction limit the station reported reaching (cost: the hold amount, energy, time); it then suspends charging. Null when none',
  );

const guestStatusResponse = z
  .object({
    limitReached: limitReachedField,
    status: z
      .enum(['pending_payment', 'payment_authorized', 'charging', 'completed', 'failed', 'expired'])
      .describe('Guest session lifecycle state'),
    stationOcppId: z.string().max(255).describe('OCPP station identity'),
    evseId: z.number().int().min(1).describe('EVSE ID on the station'),
    unitName: guestUnitNameField,
    isSimulator: z
      .boolean()
      .optional()
      .describe('Whether the station is a simulator (drives portal hints)'),
    energyDeliveredWh: z.coerce
      .number()
      .min(0)
      .nullable()
      .optional()
      .describe('Energy delivered so far in Watt-hours'),
    currentCostCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .optional()
      .describe('Running cost in cents'),
    finalCostCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .optional()
      .describe('Final captured cost in cents (set when the session completes)'),
    taxCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .optional()
      .describe(
        'Tax contained in the cost (finalCostCents, else currentCostCents) in cents, as stored with it. Above 0 when the cost includes tax',
      ),
    currency: z
      .string()
      .length(3)
      .optional()
      .describe('ISO 4217 currency the charging session is billed in, once one is linked'),
    isFree: z
      .boolean()
      .optional()
      .describe('True when the site had free vend on: the charging session costs nothing'),
    failureReason: z
      .string()
      .max(500)
      .nullable()
      .optional()
      .describe(
        `Why the payment failed when status is failed, as a code: ${PAYMENT_FAILURE_KINDS.join(', ')}`,
      ),
    faulted: z
      .boolean()
      .optional()
      .describe(
        'True when the linked charging session ended faulted or failed. The guest session then reads failed and was not billed',
      ),
    costLines: costLinesField,
    endReason: z
      .enum(SESSION_END_REASONS)
      .nullable()
      .optional()
      .describe('Why the session ended or never started; null while it runs'),
    startExpiresAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe('Until when the cable must be plugged in, while the start waits for it'),
    stationOnline: z.boolean().optional().describe('Whether the charger is connected now'),
    payment: z
      .object({
        heldCents: z.number().int().min(0).describe('Amount held on the card at the start'),
        chargedCents: z
          .number()
          .int()
          .min(0)
          .nullable()
          .describe('Amount taken from the card; null until that is known'),
        state: z
          .enum(GUEST_PAYMENT_STATES)
          .describe(
            'held: the session runs. settling: it ended, the amount is being taken. charged: the rest of the hold is released. released: nothing was charged. failed: the amount could not be taken. never_held: the bank approved nothing. hold_may_remain: the provider gave no answer, so a hold may show for a few days',
          ),
        currency: z.string().length(3).describe('ISO 4217 currency of both amounts'),
      })
      .nullable()
      .optional()
      .describe('The card of a paid session; null for a free one'),
    receiptEmail: z
      .string()
      .nullable()
      .optional()
      .describe('Where the receipt goes, the name part shortened (w***@example.com)'),
    startedAt: z.coerce.date().nullable().optional().describe('Charging start timestamp'),
    endedAt: z.coerce.date().nullable().optional().describe('Charging end timestamp'),
    idleStartedAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe('Timestamp the EV stopped drawing power, used to bill idle fees'),
    pausedBy: pausedByField.optional(),
    idleFeeStartsAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe('When the idle fee starts or started, null while the car charges or without a fee'),
  })
  .loose();

const guestPowerHistoryItem = z
  .object({
    timestamp: z.coerce.date().describe('Meter sample timestamp'),
    powerW: z.number().min(0).describe('Active power in Watts'),
  })
  .loose();

const guestEnergyHistoryItem = z
  .object({
    timestamp: z.coerce.date().describe('Meter sample timestamp'),
    energyWh: z
      .number()
      .min(0)
      .describe('Cumulative energy delivered in Watt-hours since session start'),
  })
  .loose();

const chargerConfigParams = z.object({
  stationId: z.string().min(1).max(255).describe('OCPP station identifier'),
  evseId: z.coerce.number().int().min(1).describe('EVSE ID on the station'),
});

// The optional limits come from the QR code URL parameters maxenergy, maxtime,
// and maxcost (OCPP 2.1 C25.FR.04-06) and are returned to the station as
// transactionLimit when the transaction starts (C25.FR.24).
const guestStartBody = z.object({
  paymentMethodId: z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe(
      'Stripe PaymentMethod id of the one-time card (the Stripe form of paymentMethod). Send one of paymentMethodId and paymentMethod, not both',
    ),
  paymentMethod: z
    .object({
      provider: z
        .string()
        .min(1)
        .describe('Provider whose card UI collected the card (charger-config paymentProvider)'),
      payload: z
        .unknown()
        .describe(
          'The one-time card. Stripe: the PaymentMethod id string. Test provider: { testCard }. Adyen: the Card component state.data',
        )
        .optional(),
      browser: shopperBrowserBody
        .optional()
        .describe(
          'The browser the card UI runs in, for a 3D Secure step (required by Adyen). The issuer returns the guest to <portal URL>/payments/return (the Company Portal URL or PORTAL_URL whose origin the browser sent)?flow=guest&token=<sessionToken>, built by the server',
        ),
    })
    .optional()
    .describe('The one-time card, tagged with the provider that collected it'),
  onBehalfOf: z
    .string()
    .min(1)
    .max(255)
    .nullable()
    .optional()
    .describe(
      'Stripe only: charger-config paymentProvider.onBehalfOf that the card form was built for (null for none). When it differs from the payout account of the site now, no hold is placed and the start answers 409 PAYMENT_SETUP_CHANGED (reload charger-config and pay again). Omitted, nothing is compared',
    ),
  guestEmail: z.email().max(EMAIL_ADDRESS_MAX).optional(),
  maxEnergyWh: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Energy limit in Wh requested by the EV driver (QR code maxenergy)'),
  maxTimeSeconds: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Duration limit in seconds requested by the EV driver (QR code maxtime)'),
  maxCostCents: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Cost limit in cents requested by the EV driver (QR code maxcost). A paid session never exceeds the pre-authorized amount',
    ),
  qrToken: z
    .string()
    .max(200)
    .optional()
    .describe(
      'Scan token from POST /v1/portal/guest/qr/validate (qrToken). Optional: only while the scan of another driver holds the EVSE is a start without a valid one refused (403 QR_SCAN_REQUIRED)',
    ),
  recaptchaToken: z
    .string()
    .max(4096)
    .optional()
    .describe('reCAPTCHA v3 token (action guest_start). Required when reCAPTCHA is enabled'),
  language: z
    .string()
    .max(35)
    .optional()
    .describe(
      'UI language of the guest (en, de, es, zh, zh-TW). Guest notices use it; any other value is ignored and the company language applies',
    ),
  legalAcceptances: legalAcceptancesBody,
  startKey: startKeyField.optional(),
});

const sessionTokenParams = z.object({
  // Generated tokens are 20-char hex (10 random bytes) per the OCPP 1.6
  // idTag maxLength constraint. Pin the validator to that exact format
  // so a malformed token (typo, SQLi attempt, brute-force enumeration)
  // fails fast at parse time without burning a DB lookup.
  sessionToken: z
    .string()
    .regex(/^[0-9a-f]{20}$/, 'sessionToken must be 20 hex characters')
    .describe('Guest session token returned from the start endpoint (20-char hex)'),
});

const receiptEmailBody = z.object({
  startKey: startKeyField.describe(
    'The key of the start (startKey): only the device that started the session holds it',
  ),
  email: z.email().max(EMAIL_ADDRESS_MAX).describe('The corrected address'),
});

/** A mistyped address needs one correction; more would be a way to email strangers. */
const MAX_GUEST_EMAIL_CHANGES = 3;

const qrValidateBody = z.object({
  url: z.string().min(1).max(2048).describe('Full URL the EV driver opened from the QR code'),
});

const qrValidateResponse = z
  .object({
    valid: z
      .boolean()
      .describe('Whether the QR code URL decodes and its one-time password is valid'),
    stationId: z.string().optional().describe('OCPP station identity decoded from the URL'),
    evseId: z.number().int().optional().describe('EVSE decoded from the URL'),
    qrToken: z
      .string()
      .optional()
      .describe(
        'Scan token for a valid URL, bound to the station and EVSE. Send it as qrToken on POST /v1/portal/guest/start; valid for 10 minutes',
      ),
    qrTokenExpiresAt: z.coerce.date().optional().describe('When the scan token expires'),
    reason: z
      .enum([
        'malformed_url',
        'missing_parameter',
        'unknown_station',
        'unsupported_version',
        'invalid_totp',
        'unknown_evse',
      ])
      .optional()
      .describe('Why the URL is not valid'),
  })
  .loose();

/**
 * Records a guest start or stop on the station's audit log
 * (`station.command_dispatched`, actor `system` labelled `guest`). A guest
 * session names its station by OCPP identity, so the internal id is looked up.
 * Fail-open: a failed lookup is logged and the command goes on.
 */
async function auditGuestCommand(
  input: {
    stationOcppId: string;
    command: string;
    sessionId: string | null;
    evseId?: number;
    outcome: string;
  },
  log: FastifyBaseLogger,
): Promise<void> {
  try {
    const [station] = await db
      .select({ id: chargingStations.id })
      .from(chargingStations)
      .where(eq(chargingStations.stationId, input.stationOcppId));
    if (station == null) return;
    await recordStationCommandAudit(
      {
        stationId: station.id,
        actor: { actor: 'system', actorLabel: 'guest' },
        command: input.command,
        sessionId: input.sessionId,
        ...(input.evseId != null ? { evseId: input.evseId } : {}),
        outcome: input.outcome,
      },
      log,
    );
  } catch (err) {
    log.warn({ err, stationOcppId: input.stationOcppId }, 'guest command audit failed');
  }
}

interface GuestStartFailure {
  statusCode: 502 | 504;
  body: { error: string; code: string; details: { holdReleased: boolean } };
}

/**
 * Sends RequestStartTransaction for a guest session and waits for the
 * station's answer, so an offline station or a dropped command is reported
 * before the guest is sent to the session page. On a timeout or rejection
 * the guest session is deleted and its hold cancelled (the card is not held
 * for a session that never started); the failure reply is returned. An
 * accepted start schedules its close-out (`scheduleGuestStartTimeout`).
 */
async function dispatchGuestStart(
  input: {
    sessionToken: string;
    stationOcppId: string;
    evseId: number;
    paymentId: string | null;
    ocppProtocol: string | null;
  },
  log: FastifyBaseLogger,
): Promise<GuestStartFailure | null> {
  const cmdResult = await sendOcppCommandAndWait(
    input.stationOcppId,
    'RequestStartTransaction',
    {
      evseId: input.evseId,
      remoteStartId: Math.floor(Math.random() * 2_147_483_647),
      // A paid session is an ad hoc payment (OCPP 2.1 C25.FR.23); 2.0.1 and 1.6 have no DirectPayment.
      idToken: {
        idToken: input.sessionToken,
        type: input.paymentId != null ? paidStartTokenType(input.ocppProtocol) : 'Central',
      },
    },
    undefined,
    { noQueue: true },
  );
  await auditGuestCommand(
    {
      stationOcppId: input.stationOcppId,
      command: 'RequestStartTransaction',
      sessionId: null,
      evseId: input.evseId,
      outcome: commandOutcome(cmdResult),
    },
    log,
  );
  const cmdStatus = cmdResult.response?.['status'] as string | undefined;
  if (cmdResult.error == null && cmdStatus === 'Accepted') {
    await settleGuestStart(input.sessionToken, null);
    // The way back for a guest who lost the page. Not awaited: a slow mail
    // server never holds up the reply.
    void sendGuestSessionLink(input.sessionToken, log);
    // Closes the start if the guest never plugs in (no transaction by the
    // station's connection timeout): the guest session fails, the hold is cancelled.
    await scheduleGuestStartTimeout(input.sessionToken, log);
    return null;
  }

  const holdReleased = await rollbackGuestStart(
    { sessionToken: input.sessionToken, paymentId: input.paymentId },
    paymentContext(log, GUEST_PAYMENT_ACTOR),
  );
  const code = cmdResult.error != null ? 'STATION_TIMEOUT' : 'STATION_REJECTED';
  await settleGuestStart(input.sessionToken, { code, holdReleased });
  if (cmdResult.error != null) {
    return {
      statusCode: 504,
      body: { error: 'Station did not respond', code, details: { holdReleased } },
    };
  }
  return {
    statusCode: 502,
    body: {
      error: `Station rejected start: ${cmdStatus ?? 'Unknown'}`,
      code,
      details: { holdReleased },
    },
  };
}

type GuestRow = typeof guestSessions.$inferSelect;

/**
 * Why a guest session without a transaction ended. Before the station was asked it was the
 * payment: refused by the bank (`failed`), or its step never finished (`expired`).
 */
function neverStartedReason(guest: GuestRow): SessionEndReason {
  if (guest.startRequestedAt != null) return 'not_plugged_in';
  return guest.status === 'failed' ? 'payment_refused' : 'payment_not_finished';
}

/** Until when the start waits for the cable (the station's connection timeout). */
async function plugInDeadline(
  guest: GuestRow,
  station: { id: string; ocppProtocol: string | null } | undefined,
): Promise<Date | null> {
  if (guest.status !== 'payment_authorized' || guest.startRequestedAt == null) return null;
  if (station == null) return null;
  return new Date(guest.startRequestedAt.getTime() + (await remoteStartTimeoutDelayMs(station)));
}

/** What happened to the guest's card, from the payment record of the session. */
async function guestPaymentView(
  guest: GuestRow,
  status: string,
): Promise<{
  heldCents: number;
  chargedCents: number | null;
  state: GuestPaymentState;
  currency: string;
} | null> {
  if (guest.providerPaymentId == null || guest.preAuthAmountCents == null) return null;
  const heldCents = guest.preAuthAmountCents;
  const [record] =
    guest.chargingSessionId != null
      ? await db
          .select({
            status: paymentRecords.status,
            pendingOperation: paymentRecords.pendingOperation,
            capturedCents: paymentRecords.capturedAmountCents,
            currency: paymentRecords.currency,
          })
          .from(paymentRecords)
          .where(eq(paymentRecords.sessionId, guest.chargingSessionId))
          .orderBy(asc(paymentRecords.id))
          .limit(1)
      : [];
  const currency = (record?.currency ?? (await getCompanyCurrency())).toUpperCase();
  const view = (state: GuestPaymentState, chargedCents: number | null) => ({
    heldCents,
    chargedCents,
    state,
    currency,
  });
  if (record == null) {
    const ended = status === 'failed' || status === 'expired';
    if (ended && guest.startRequestedAt == null) {
      // The bank never approved it. A refusal without an answer may still show a hold.
      return (await refusedStartHoldReleased(guest.sessionToken)) === false
        ? view('hold_may_remain', null)
        : view('never_held', 0);
    }
    // No session ran: the hold was cancelled with the guest session.
    return status === 'failed' || status === 'expired' ? view('released', 0) : view('held', null);
  }
  if (record.pendingOperation != null) return view('settling', null);
  switch (record.status) {
    case 'captured':
    case 'partially_refunded':
    case 'refunded':
      return view('charged', record.capturedCents ?? 0);
    case 'cancelled':
      return view('released', 0);
    case 'failed':
      return view('failed', null);
    default:
      return status === 'charging' ? view('held', null) : view('settling', null);
  }
}

/** Why the card was declined, for the page to say in the guest's language. */
function declineDetails(reason: string | null): { details?: { reason: string } } {
  return reason != null ? { details: { reason } } : {};
}

/** A repeated start without a session to open: the page asks for the result of its key. */
function repeatedStartRefusal(result: 'processing' | 'payment_open' | 'refused' | 'unknown') {
  return result === 'processing' || result === 'unknown'
    ? { error: 'This start is still running', code: 'GUEST_START_IN_PROGRESS' }
    : { error: 'This start was closed. Start again', code: 'GUEST_START_CLOSED' };
}

/** The session a page or an emailed link opens: by its own token or by the link's. */
function guestByToken(token: string): SQL {
  return or(
    eq(guestSessions.sessionToken, token),
    eq(guestSessions.linkTokenHash, hashGuestLinkToken(token)),
  ) as SQL;
}

export function portalGuestRoutes(app: FastifyInstance): void {
  app.post(
    '/portal/guest/qr/validate',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Validate a dynamic QR code URL',
        description:
          'Decodes a scanned dynamic QR code URL (qr/{chargingstationid}/{evse}/{totp}/{version}) and checks its time-based one-time password against the shared secret the CSMS set in the station WebPaymentsCtrlr, accepting the current, previous, and next interval (OCPP 2.1 C25.FR.07-09). The portal continues to payment only for a valid URL (C25.FR.08, C25.FR.20). When Settings > Payment turns on Hold EVSE after QR scan, a valid URL of a newer code than the last hold also sends NotifyWebPaymentStarted to the station (C25.FR.21: the EVSE from the URL, timeout the hold seconds), at most one hold per EVSE until the last one ended and one per station for each code; the reply never waits for it and never changes with its result. Rate limited 10/min per IP.',
        operationId: 'portalGuestValidateQrCode',
        security: [],
        body: zodSchema(qrValidateBody),
        response: { 200: itemResponse(qrValidateResponse) },
      },
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request) => {
      const { url } = request.body as z.infer<typeof qrValidateBody>;
      const { result, scan: qrScan } = await checkQrCodeUrl(url);
      if (!result.valid) {
        request.log.info({ reason: result.reason }, 'QR code URL refused');
        return result;
      }
      // The EVSE hold never delays or changes this reply: it is not awaited
      // and logs its own failures.
      if (qrScan != null) void holdEvseAfterScan(qrScan, request.log);
      // The scan token lets this driver start while the scan holds the EVSE.
      const scan = signGuestQrToken({ stationId: result.stationId, evseId: result.evseId });
      return { ...result, qrToken: scan.token, qrTokenExpiresAt: scan.expiresAt };
    },
  );

  const guestCheckStatusParams = z.object({
    stationId: z.string().describe('Station OCPP ID'),
    evseId: z.coerce.number().describe('EVSE ID'),
  });

  app.post(
    '/portal/guest/check-status/:stationId/:evseId',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        tags: ['Portal Guest'],
        summary: 'Check connector status via TriggerMessage (guest)',
        description:
          'Public version of the check-status flow used by the guest charging UI. Dispatches OCPP TriggerMessage(StatusNotification) and waits up to 10s for a fresh status report. Refused before any check at a connector that a reservation keeps for a driver: 403 CONNECTOR_RESERVED during the reservation, 409 RESERVATION_BUFFER_ACTIVE within the Buffer Time before it. Rate limited per client address: 20 requests a minute, and 5 TriggerMessage dispatches a minute per station (a fresh cached status costs none).',
        operationId: 'guestCheckConnectorStatus',
        security: [],
        params: zodSchema(guestCheckStatusParams),
        response: {
          200: itemResponse(
            z
              .object({
                connectorStatus: z.string().describe('Refreshed connector status'),
              })
              .loose(),
          ),
          400: errorWith('Station is offline', [ERROR_CODES.STATION_OFFLINE]),
          403: errorWith('Reserved for another driver', [ERROR_CODES.CONNECTOR_RESERVED]),
          404: errorWith('Resource not found', [
            ERROR_CODES.CONNECTOR_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith('Reserved for another driver soon', [
            ERROR_CODES.RESERVATION_BUFFER_ACTIVE,
          ]),
          429: errorWith('Rate limit exceeded', [ERROR_CODES.RATE_LIMITED]),
          502: errorWith('Station rejected the status check', [ERROR_CODES.STATUS_CHECK_REJECTED]),
          504: errorWith('Station did not report a fresh status in time', [
            ERROR_CODES.STATION_TIMEOUT,
            ERROR_CODES.STATUS_CHECK_TIMEOUT,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { stationId, evseId } = request.params as z.infer<typeof guestCheckStatusParams>;

      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(and(eq(chargingStations.stationId, stationId), publicStationServed()));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }
      if (!station.isOnline) {
        await sendStatusCheckError(reply, 'STATION_OFFLINE');
        return;
      }

      // Reservation, then cable, then payment: a guest is refused here, before
      // the checkout form, at a connector that is kept for a driver.
      const { refusal } = await reservationAccess({ stationOcppId: stationId, evseId }, null);
      if (refusal != null) {
        const answer = reservationRefusal(refusal);
        await reply.status(answer.statusCode).send(answer.body);
        return;
      }

      // Cache lookup before rate-limit charge so concurrent drivers at a busy
      // station share one TriggerMessage round-trip instead of locking each
      // other out at the 5-per-minute station ceiling.
      const cached = await cachedStatusUnlessNewer(stationId, evseId, station.id);
      if (cached != null) {
        if (cached.errorCode != null) {
          await sendStatusCheckError(reply, cached.errorCode);
          return;
        }
        return { connectorStatus: cached.status };
      }

      // A check already running for this EVSE answers this request too, without
      // charging its budget or sending a second TriggerMessage (PP2 Info 4).
      const running = pendingStatusCheck(stationId, evseId);
      if (running != null) {
        const shared = await running;
        if (shared.errorCode != null) {
          await sendStatusCheckError(reply, shared.errorCode);
          return;
        }
        return { connectorStatus: shared.status };
      }

      if (isStationCheckRateLimited(stationId, request.ip)) {
        await reply
          .status(429)
          .send({ error: 'Too many status checks for this station', code: 'RATE_LIMITED' });
        return;
      }

      const connectorRows = await db.execute<{ connector_id: number }>(
        sql`SELECT c.connector_id FROM connectors c
            JOIN evses e ON c.evse_id = e.id
            WHERE e.station_id = ${station.id} AND e.evse_id = ${evseId}
              AND e.retired_at IS NULL AND c.retired_at IS NULL
            ORDER BY c.connector_id ASC LIMIT 1`,
      );
      const connectorRow = connectorRows[0];
      if (connectorRow == null) {
        await reply.status(404).send({ error: 'Connector not found', code: 'CONNECTOR_NOT_FOUND' });
        return;
      }
      const connectorId = connectorRow.connector_id;

      const result = await shareStatusCheck(stationId, evseId, () =>
        triggerAndWaitForStatus(
          stationId,
          evseId,
          connectorId,
          station.id,
          station.ocppProtocol ?? undefined,
        ),
      );

      setCachedConnectorStatus(stationId, evseId, result);
      if (result.errorCode != null) {
        await sendStatusCheckError(reply, result.errorCode);
        return;
      }
      return { connectorStatus: result.status };
    },
  );

  app.get(
    '/portal/guest/charger-config/:stationId/:evseId',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Get charger payment configuration for guest charging',
        operationId: 'portalGuestGetChargerConfig',
        security: [],
        params: zodSchema(chargerConfigParams),
        response: {
          200: itemResponse(chargerConfigResponse),
          404: errorWith('Resource not found', [
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      const params = request.params as z.infer<typeof chargerConfigParams>;

      const [station] = await db
        .select({
          id: chargingStations.id,
          siteId: chargingStations.siteId,
          isSimulator: chargingStations.isSimulator,
          freeVendEnabled: sites.freeVendEnabled,
        })
        .from(chargingStations)
        .leftJoin(sites, eq(chargingStations.siteId, sites.id))
        .where(and(eq(chargingStations.stationId, params.stationId), publicStationServed()));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // Verify EVSE exists
      const [evse] = await db
        .select({ id: evses.id, unitName: stationUnits.name })
        .from(evses)
        .leftJoin(stationUnits, eq(stationUnits.id, evses.unitId))
        .where(
          and(
            eq(evses.stationId, station.id),
            eq(evses.evseId, params.evseId),
            isNull(evses.retiredAt),
          ),
        );

      if (evse == null) {
        await reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
        return;
      }
      const [firstConnector] = await db
        .select({ connectorType: connectors.connectorType })
        .from(connectors)
        .where(and(eq(connectors.evseId, evse.id), isNull(connectors.retiredAt)))
        .orderBy(asc(connectors.connectorId))
        .limit(1);
      const connectorType = firstConnector?.connectorType ?? null;

      // Free-vend overrides any tariff: event-projections skips the payment
      // gate and bills $0 regardless of what tariff is configured. The guest
      // checkout must treat it as free so the UI doesn't ask for a card and
      // the start endpoint doesn't try to pre-auth.
      // The EVSE's charging kind (AC and DC tariffs); a mixed EVSE is
      // priced from the Both tariffs until its connector is named (D-E).
      const chargingKind = resolvableKind(await loadEvseChargingKind(client, evse.id));
      const resolved = await resolveStationPricing(
        {
          stationUuid: station.id,
          driverUuid: null,
          chargingKind,
        },
        client,
      );
      const tariff = resolved?.tariff ?? null;
      // Free or paid as the start decides it: a mixed EVSE is free only when
      // free at Both, AC and DC (the session is re-priced once named).
      const isFree = await isStationChargingFree(
        {
          stationUuid: station.id,
          driverUuid: null,
          reserved: false,
          freeVend: station.freeVendEnabled === true,
          chargingKinds: await startChargingKinds(client, {
            stationUuid: station.id,
            evseUuid: evse.id,
          }),
        },
        client,
      );

      // Free-vend overrides whatever tariff is assigned. Return a pricing
      // object with isFreeVend: true so the portal PricingDisplay renders
      // the Free Vend badge instead of the (irrelevant) paid breakdown.
      // When no tariff is assigned at a free-vend site, synthesize a zeroed
      // pricing object so the badge still surfaces.
      const currency = await getCompanyCurrency();
      const taxBasis = await getCompanyTaxBasis();
      const pricing =
        station.freeVendEnabled === true
          ? {
              currency,
              pricePerKwh: null,
              pricePerMinute: null,
              pricePerSession: null,
              idleFeePricePerMinute: null,
              taxRate: null,
              taxBasis,
              isFreeVend: true,
            }
          : tariff != null
            ? {
                currency,
                pricePerKwh: tariff.pricePerKwh,
                pricePerMinute: tariff.pricePerMinute,
                pricePerSession: tariff.pricePerSession,
                idleFeePricePerMinute: tariff.idleFeePricePerMinute,
                taxRate: tariff.taxRate,
                taxBasis,
                restrictions: tariff.restrictions ?? null,
                timezone: tariff.timezone,
                ...(await chargePriceDetails(
                  [{ tariff, groupTariffs: resolved?.groupTariffs ?? [], chargingKind }],
                  {
                    siteId: station.siteId ?? null,
                    splitBilling: await isSplitBillingEnabled(),
                    forDriver: false,
                  },
                )),
              }
            : undefined;

      const provider = await activePaymentProvider(request.log);
      if (provider == null) {
        return {
          paymentEnabled: false,
          isFree,
          isSimulator: station.isSimulator,
          unitName: evse.unitName ?? null,
          connectorType,
          paymentProvider: null,
          pricing,
        };
      }
      const [terms, countryCode] = await Promise.all([
        guestHoldTerms(
          paymentContext(request.log, GUEST_PAYMENT_ACTOR),
          station.siteId ?? null,
          params.stationId,
        ),
        getCompanyCountry(),
      ]);
      const clientConfig = provider.clientConfig();

      return {
        paymentEnabled: true,
        isFree,
        isSimulator: station.isSimulator,
        unitName: evse.unitName ?? null,
        connectorType,
        // The guest checkout loads the payment UI of paymentProvider.provider.
        // publishableKey stays for portal bundles cached before the descriptor.
        paymentProvider:
          clientConfig.provider === 'stripe'
            ? { ...clientConfig, onBehalfOf: terms.payoutAccountId }
            : clientConfig,
        ...(clientConfig.provider === 'stripe' && typeof clientConfig.publishableKey === 'string'
          ? { publishableKey: clientConfig.publishableKey }
          : {}),
        currency,
        countryCode,
        preAuthAmountCents: terms.preAuthAmountCents,
        pricing,
      };
    },
  );

  app.post(
    '/portal/guest/start/:stationId/:evseId',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Start a guest charging session with payment',
        description:
          'Creates a guest_sessions row with a 20-character session token (unique per guest), creates a Stripe PaymentIntent with capture_method=manual for paid sessions (free sessions skip Stripe), and dispatches RequestStartTransaction with the token as the OCPP idToken (type DirectPayment for paid sessions on an OCPP 2.1 station, Central for free sessions and for paid sessions on OCPP 2.0.1 and 1.6, whose idToken types have no DirectPayment). An OCPP 2.1 station receives the limits as transactionLimit when the transaction starts: maxCost is the pre-authorized amount (or the lower maxCostCents), maxEnergy and maxTime come from maxEnergyWh and maxTimeSeconds. Rate limited 5/min per IP. Returns 504 if the station does not ack within 35s (cancels the pre-auth and rolls back the row). The one-time card is paymentMethod { provider, payload, browser? } (400 PAYMENT_PROVIDER_NOT_CONFIGURED when provider is not the active one) or, for Stripe, paymentMethodId; both give 400 VALIDATION_ERROR. legalAcceptances must hold the current version of every owed legal document (GET /v1/portal/legal/current; the page shows one checkbox for both), else 400 LEGAL_ACCEPTANCE_REQUIRED with details.owed; the accepted versions are stored on the guest session (503 LEGAL_ACCEPTANCE_UNAVAILABLE when the documents cannot be read). Answers status started, or status action_required with the 3D Secure action when the card needs it and browser was sent (browser.origin must be the origin of the Company Portal URL or of PORTAL_URL, else 400 VALIDATION_ERROR): the session then waits in pending_payment and POST /v1/portal/guest/payment-details/{sessionToken} continues it.',
        operationId: 'portalGuestStartCharging',
        security: [],
        params: zodSchema(chargerConfigParams),
        body: zodSchema(guestStartBody),
        response: {
          200: itemResponse(guestStartResponse),
          400: badRequestWith(
            'Bad request',
            [
              ERROR_CODES.CONNECTOR_NOT_AVAILABLE,
              ERROR_CODES.EMAIL_REQUIRED,
              ERROR_CODES.LEGAL_ACCEPTANCE_REQUIRED,
              ERROR_CODES.PAYMENT_FAILED,
              ERROR_CODES.PAYMENT_METHOD_REQUIRED,
              ERROR_CODES.PAYMENT_NOT_CONFIGURED,
              ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
              ERROR_CODES.RECAPTCHA_REQUIRED,
              ERROR_CODES.STATION_OFFLINE,
              ERROR_CODES.VALIDATION_ERROR,
            ],
            startRefusedFields,
          ),
          403: errorWith(
            'Forbidden',
            [
              ERROR_CODES.CONNECTOR_RESERVED,
              ERROR_CODES.QR_SCAN_REQUIRED,
              ERROR_CODES.RECAPTCHA_FAILED,
              ERROR_CODES.STATION_BLOCKED,
              ERROR_CODES.STATION_OFFLINE,
              ERROR_CODES.STATION_PENDING,
            ],
            holdDetails,
          ),
          404: errorWith('Resource not found', [
            ERROR_CODES.EVSE_NOT_FOUND,
            ERROR_CODES.STATION_NOT_FOUND,
          ]),
          409: errorWith(
            'Conflict',
            [
              ERROR_CODES.EVSE_IN_USE,
              ERROR_CODES.RESERVATION_BUFFER_ACTIVE,
              ERROR_CODES.MAINTENANCE_ACTIVE,
              ERROR_CODES.STATION_UNAVAILABLE,
              ERROR_CODES.PAYMENT_SETUP_CHANGED,
              ERROR_CODES.GUEST_START_IN_PROGRESS,
              ERROR_CODES.GUEST_START_CLOSED,
            ],
            holdDetails,
          ),
          429: errorWith('Too many guest starts or declined cards from this address', [
            ERROR_CODES.RATE_LIMITED,
          ]),
          502: errorWith('Station rejected', [ERROR_CODES.STATION_REJECTED], holdDetails),
          503: errorWith('The legal documents cannot be read right now', [
            ERROR_CODES.LEGAL_ACCEPTANCE_UNAVAILABLE,
          ]),
          504: errorWith(
            'Station did not respond within timeout',
            [ERROR_CODES.STATION_TIMEOUT],
            holdDetails,
          ),
        },
      },
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const params = request.params as z.infer<typeof chargerConfigParams>;
      const body = request.body as z.infer<typeof guestStartBody>;

      if (body.paymentMethodId != null && body.paymentMethod != null) {
        await reply.status(400).send({
          error: 'Send either paymentMethodId or paymentMethod, not both',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      // A repeat of a start this server knows gets its result: the lost reply of a
      // start that ran, never a second hold.
      const place = { stationOcppId: params.stationId, evseId: params.evseId };
      if (body.startKey != null) {
        const known = await findGuestStart({ ...place, startKey: body.startKey });
        if (known != null) {
          if (known.result === 'session') {
            return { status: 'started', sessionToken: known.sessionToken };
          }
          await reply.status(409).send(repeatedStartRefusal(known.result));
          return;
        }
      }

      // Card testing: reCAPTCHA (no-op when disabled), then the per-IP
      // velocity limit, before any lookup or hold.
      if (!(await checkRecaptcha(body.recaptchaToken, reply, 'guest_start'))) return;
      // Per-IP limits only when the real client IP is known.
      const velocityIp = guestVelocityClientIp(request);
      const velocityLimits = await getGuestVelocityLimits();
      const startRefusal = await countGuestStart(
        velocityIp,
        velocityLimits.startsPerIpPerHour,
        request.log,
      );
      if (startRefusal != null) {
        await reply
          .header('Retry-After', String(startRefusal.retryAfterSeconds))
          .status(429)
          .send({ error: 'Too many guest starts from this address', code: 'RATE_LIMITED' });
        return;
      }
      // The guest's one checkbox covers every owed legal document (OD-3).
      // Checked here before any station lookup or hold, and again under the
      // documents' locks with the guest session insert (LA-L3).
      const legalAnswers = legalAnswersInput(body.legalAcceptances);
      try {
        await guestLegalAcceptanceRecord(legalAnswers);
      } catch (err) {
        if (err instanceof LegalAcceptanceRequiredError) {
          await reply.status(400).send({
            error: 'Accept or acknowledge the legal documents to continue',
            code: 'LEGAL_ACCEPTANCE_REQUIRED',
            details: { owed: owedForClients(err.owed) },
          });
          return;
        }
        request.log.warn({ err }, 'Legal documents read failed, refusing the guest start');
        await reply.status(503).send({
          error: 'The legal documents cannot be checked right now. Try again shortly.',
          code: 'LEGAL_ACCEPTANCE_UNAVAILABLE',
        });
        return;
      }
      // Guest notices use the guest's UI language; anything else falls back
      // to the company language.
      const guestLanguage = isUiLanguage(body.language) ? body.language : null;

      // Find station
      const [station] = await db
        .select({
          id: chargingStations.id,
          stationId: chargingStations.stationId,
          siteId: chargingStations.siteId,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
          disabledReason: chargingStations.disabledReason,
          firmwareState: chargingStations.firmwareState,
          reportedStatus: chargingStations.reportedStatus,
          onboardingStatus: chargingStations.onboardingStatus,
        })
        .from(chargingStations)
        // A pending or blocked station answers like an unknown one.
        .where(and(eq(chargingStations.stationId, params.stationId), publicStationServed()));

      if (station == null) {
        await reply.status(404).send({ error: 'Station not found', code: 'STATION_NOT_FOUND' });
        return;
      }

      // Second layer (P11): the onboarding gate runs before any other state.
      if (!(await checkStationOnboarded(station, reply))) return;

      const guestActiveMaintenance = await getActiveMaintenanceForStation(station.id);
      if (guestActiveMaintenance != null) {
        await reply.status(409).send({
          error: 'Site is currently under maintenance',
          code: 'MAINTENANCE_ACTIVE',
          plannedEndAt: guestActiveMaintenance.plannedEndAt.toISOString(),
        });
        return;
      }

      if (!station.isOnline) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      if (isStationLevelUnavailable(station)) {
        await reply
          .status(409)
          .send({ error: 'Station is unavailable', code: 'STATION_UNAVAILABLE' });
        return;
      }

      // Check EVSE availability
      const [evse] = await db
        .select({ id: evses.id })
        .from(evses)
        .where(
          and(
            eq(evses.stationId, station.id),
            eq(evses.evseId, params.evseId),
            isNull(evses.retiredAt),
          ),
        );

      if (evse == null) {
        await reply.status(404).send({ error: 'EVSE not found', code: 'EVSE_NOT_FOUND' });
        return;
      }

      const [connector] = await db
        .select({ status: connectors.status })
        .from(connectors)
        .where(and(eq(connectors.evseId, evse.id), isNull(connectors.retiredAt)))
        .limit(1);

      // Reservation gate: guest checkout is never allowed against an EVSE
      // that a reservation keeps for its driver, from the Buffer Time before it
      // until its end, regardless of connector status. The
      // connector flips to `preparing` / `occupied` when the holder plugs
      // in -- without this check a guest could race the holder and start
      // a paid session against the holder&#39;s plug.
      const { refusal: reserved } = await reservationAccess(place, null);
      if (reserved != null) {
        const answer = reservationRefusal(reserved);
        await reply.status(answer.statusCode).send(answer.body);
        return;
      }

      // 'finishing' (OCPP 1.6) means cable is still plugged after a previous
      // stop; real stations accept a new RemoteStart from this state. The
      // OCPP 2.1 equivalent is 'occupied' which is already in the set.
      if (connector != null && !isStartable(connector.status)) {
        await reply.status(400).send({
          error: 'Connector is not available for charging',
          code: 'CONNECTOR_NOT_AVAILABLE',
        });
        return;
      }

      // Defense-in-depth: refuse start if an active session already exists on this EVSE,
      // even when the connector status reads 'occupied' or 'available'. Connector status
      // can be momentarily out of sync with the chargingState (e.g. after a manual
      // StatusNotification refresh during a transaction), and we must never allow two
      // concurrent sessions on the same EVSE.
      const [evseActiveSession] = await db
        .select({ id: chargingSessions.id, remoteStartId: chargingSessions.remoteStartId })
        .from(chargingSessions)
        .where(and(eq(chargingSessions.evseId, evse.id), eq(chargingSessions.status, 'active')))
        .limit(1);
      // The open start of a driver with an account is an active session and
      // refuses the guest, until the station's connection timeout has passed.
      if (
        evseActiveSession != null &&
        (evseActiveSession.remoteStartId == null ||
          !(await closeExpiredRemoteStart(
            evseActiveSession.id,
            paymentContext(request.log, GUEST_PAYMENT_ACTOR),
            getPubSub(),
          )))
      ) {
        await reply.status(409).send({
          error: 'Another session is already active on this connector',
          code: 'EVSE_IN_USE',
        });
        return;
      }

      // The start of another guest waits here for its session (payment
      // confirmed, cable maybe not plugged in): refused before a card is held.
      // Decided again under the EVSE's lock when this start is recorded.
      if (await otherGuestStartOpen({ stationOcppId: station.stationId, evseId: params.evseId })) {
        await reply.status(409).send(EVSE_ALREADY_IN_USE);
        return;
      }

      // Another driver just scanned the dynamic QR code of this EVSE and is
      // paying: a guest who came by the printed link waits until that hold ends.
      // A scan of the code on the screen (its token) starts at any time. Asked
      // here only: a guest the bank approved is not refused for a later scan.
      if (
        !verifyGuestQrToken(body.qrToken, {
          stationId: station.stationId,
          evseId: params.evseId,
        }) &&
        (await evseHeldByScan(station.id, { id: evse.id, evseId: params.evseId }))
      ) {
        await reply.status(403).send({
          error: 'Someone is already starting a session here. Please try again in a few minutes.',
          code: 'QR_SCAN_REQUIRED',
        });
        return;
      }

      // Check if charging is free. Free-vend wins over the tariff lookup:
      // event-projections skips the payment gate for free-vend sites, so
      // requiring a payment method here would block guests from starting at
      // a free-vend site that happens to have a paid tariff assigned.
      const [siteFreeVend] = await db
        .select({ freeVendEnabled: sites.freeVendEnabled })
        .from(chargingStations)
        .leftJoin(sites, eq(chargingStations.siteId, sites.id))
        .where(eq(chargingStations.id, station.id));
      const chargingIsFree = await isStationChargingFree(
        {
          stationUuid: station.id,
          driverUuid: null,
          reserved: false,
          freeVend: siteFreeVend?.freeVendEnabled === true,
          chargingKinds: await startChargingKinds(client, {
            stationUuid: station.id,
            evseUuid: evse.id,
          }),
        },
        client,
      );

      // Generate session token. Capped at 20 chars to fit OCPP 1.6 idTag
      // maxLength constraint. 10 bytes = 20 hex chars = 80 bits of entropy,
      // plenty for a 15-minute single-use token.
      const sessionToken = crypto.randomBytes(10).toString('hex');
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes

      // From here on every way out settles the key, so the page can learn the result.
      if (
        body.startKey != null &&
        !(await receiveGuestStart({ ...place, startKey: body.startKey, sessionToken }))
      ) {
        // The same key arrived twice at once, or the page closed it meanwhile.
        const known = await findGuestStart({ ...place, startKey: body.startKey });
        await reply
          .status(409)
          .send(repeatedStartRefusal(known?.result === 'refused' ? 'refused' : 'processing'));
        return;
      }
      const refuse = async (
        statusCode: 400 | 403 | 409 | 429,
        refusal: { error: string; code: string; details?: Record<string, unknown> },
        holdReleased = true,
      ): Promise<void> => {
        await settleGuestStart(sessionToken, { code: refusal.code, holdReleased });
        await reply
          .status(statusCode)
          .send({ ...refusal, details: { ...refusal.details, holdReleased } });
      };

      try {
        // Hoisted so the rollback block at the end can cancel the pre-auth if
        // the station never acks RequestStartTransaction.
        let paymentIntentId: string | null = null;

        if (chargingIsFree) {
          // Free charging: skip payment, insert guest session directly, its
          // legal answers checked under the documents' locks in the same transaction.
          let legalRefusal: OwedLegalDocument[] | null = null;
          try {
            await db.transaction(async (tx) => {
              const legalAcceptances = await guestLegalAcceptanceRecord(legalAnswers, tx);
              await takeEvse(tx, {
                stationOcppId: station.stationId,
                evseId: params.evseId,
                sessionToken,
              });
              await tx.insert(guestSessions).values({
                stationOcppId: station.stationId,
                evseId: params.evseId,
                guestEmail: body.guestEmail ?? '',
                language: guestLanguage,
                status: 'payment_authorized',
                startRequestedAt: new Date(),
                sessionToken,
                expiresAt,
                maxCostCents: body.maxCostCents ?? null,
                maxEnergyWh: body.maxEnergyWh ?? null,
                maxTimeSeconds: body.maxTimeSeconds ?? null,
                legalAcceptances,
              });
            });
          } catch (err) {
            if (err instanceof EvseTakenError) {
              const answer = evseTakenAnswer(err.reservation);
              await refuse(answer.statusCode, answer.body);
              return;
            }
            if (!(err instanceof LegalAcceptanceRequiredError)) throw err;
            legalRefusal = err.owed;
          }
          if (legalRefusal != null) {
            await refuse(400, {
              error: 'Accept or acknowledge the legal documents to continue',
              code: 'LEGAL_ACCEPTANCE_REQUIRED',
              details: { owed: owedForClients(legalRefusal) },
            });
            return;
          }
        } else {
          // Paid charging: require payment method and email
          const methodPayload: unknown = body.paymentMethod?.payload ?? body.paymentMethodId;
          if (body.paymentMethod == null && body.paymentMethodId == null) {
            await refuse(400, {
              error: 'Payment method required',
              code: 'PAYMENT_METHOD_REQUIRED',
            });
            return;
          }
          if (body.guestEmail == null) {
            await refuse(400, {
              error: 'Email required for paid charging',
              code: 'EMAIL_REQUIRED',
            });
            return;
          }
          // The 3DS return page continues the hold with the session token.
          const browserInput = body.paymentMethod?.browser;
          const portalBase =
            browserInput != null ? await portalBrowserBase(browserInput.origin) : null;
          const browser =
            browserInput != null && portalBase != null
              ? shopperBrowserContext(browserInput, portalBase, '/payments/return', {
                  flow: 'guest',
                  token: sessionToken,
                })
              : undefined;
          if (browser === null && portalBase != null) {
            await refuse(400, originMismatchError(portalBase));
            return;
          }
          // A card collected by another provider's UI (the active provider
          // changed after the page loaded) is refused before any hold.
          if (body.paymentMethod != null) {
            const active = await activePaymentProvider(request.log);
            if (active != null && active.id !== body.paymentMethod.provider) {
              await refuse(400, {
                error: 'The card was collected for another payment provider; reload the page',
                code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
              });
              return;
            }
          }

          // Card testing: an address with too many declined cards this hour
          // places no new hold.
          const declineRefusal = await checkGuestDeclines(
            velocityIp,
            velocityLimits.declinesPerIpPerHour,
            request.log,
          );
          if (declineRefusal != null) {
            void reply.header('Retry-After', String(declineRefusal.retryAfterSeconds));
            await refuse(429, {
              error: 'Too many declined cards from this address',
              code: 'RATE_LIMITED',
            });
            return;
          }

          // The hold (shopper present, one-time card) and the guest session
          // row; the service cancels the hold when the row cannot be stored.
          const hold = await authorizeGuestHold(
            {
              sessionToken,
              stationOcppId: station.stationId,
              evseId: params.evseId,
              siteId: station.siteId ?? null,
              methodPayload,
              ...(browser != null ? { browser } : {}),
              guestEmail: body.guestEmail,
              language: guestLanguage,
              maxCostCents: body.maxCostCents ?? null,
              maxEnergyWh: body.maxEnergyWh ?? null,
              maxTimeSeconds: body.maxTimeSeconds ?? null,
              legalAnswers,
              expiresAt,
              ...(body.onBehalfOf !== undefined
                ? { expectedPayoutAccountId: body.onBehalfOf }
                : {}),
            },
            paymentContext(request.log, GUEST_PAYMENT_ACTOR),
          );
          if (hold.outcome === 'legal_required') {
            await refuse(
              400,
              {
                error: 'Accept or acknowledge the legal documents to continue',
                code: 'LEGAL_ACCEPTANCE_REQUIRED',
                details: { owed: owedForClients(hold.owed) },
              },
              hold.holdReleased,
            );
            return;
          }
          if (hold.outcome === 'evse_in_use') {
            const answer = evseTakenAnswer(hold.reservation);
            await refuse(answer.statusCode, answer.body, hold.holdReleased);
            return;
          }
          if (hold.outcome === 'setup_changed') {
            await refuse(409, {
              error: 'The payment setup of this charger changed. Reload the payment form',
              code: 'PAYMENT_SETUP_CHANGED',
            });
            return;
          }
          if (hold.outcome === 'not_configured') {
            await refuse(400, {
              error: 'Payment not configured for this station',
              code: 'PAYMENT_NOT_CONFIGURED',
            });
            return;
          }
          if (hold.outcome === 'declined') {
            await countGuestDecline(velocityIp, request.log);
            await refuse(
              400,
              { error: hold.reason, code: 'PAYMENT_FAILED', ...declineDetails(hold.code) },
              hold.holdReleased,
            );
            return;
          }
          if (hold.outcome === 'action_required') {
            // 3D Secure: the session waits in pending_payment; the details
            // route authorizes the hold and starts charging.
            await settleGuestStart(sessionToken, null);
            return { status: 'action_required', sessionToken, action: hold.action };
          }
          paymentIntentId = hold.paymentId;
        }

        const failure = await dispatchGuestStart(
          {
            sessionToken,
            stationOcppId: station.stationId,
            evseId: params.evseId,
            paymentId: paymentIntentId,
            ocppProtocol: station.ocppProtocol,
          },
          request.log,
        );
        if (failure != null) {
          await reply.status(failure.statusCode).send(failure.body);
          return;
        }
        return { status: 'started', sessionToken };
      } catch (err) {
        // Where it stopped is not known, so the page may not say that no hold is left.
        await settleGuestStart(sessionToken, { code: 'INTERNAL_ERROR', holdReleased: false });
        throw err;
      }
    },
  );

  app.post(
    '/portal/guest/start-result/:stationId/:evseId',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Get what became of a guest start',
        description:
          'Answers with the key the page made before it sent POST /v1/portal/guest/start (startKey). A page that lost the reply, or was closed and opened again, finds its session here instead of starting twice. A key the server never received is closed first, so a start still on its way is refused (409 GUEST_START_CLOSED) and takes no money. holdReleased says whether no hold is left on the card. Stays open when guest charging is switched off. Rate limited like the session polling: 30 a minute per address and key, 120 per address.',
        operationId: 'portalGuestGetStartResult',
        security: [],
        params: zodSchema(chargerConfigParams),
        body: zodSchema(guestStartResultBody),
        response: {
          200: itemResponse(guestStartResultResponse),
          429: errorWith('Rate limited', [ERROR_CODES.RATE_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const params = request.params as z.infer<typeof chargerConfigParams>;
      const { startKey } = request.body as z.infer<typeof guestStartResultBody>;
      if (isGuestSessionRateLimited(request.ip, startKey)) {
        await reply.status(429).send({ error: 'Too many requests', code: 'RATE_LIMITED' });
        return;
      }
      return guestStartResult({
        startKey,
        stationOcppId: params.stationId,
        evseId: params.evseId,
      });
    },
  );

  app.post(
    '/portal/guest/payment-details/:sessionToken',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Continue a guest payment after 3D Secure and start charging',
        description:
          'Second step of a guest start that answered status action_required: sends the 3D Secure result (the card UI onAdditionalDetails data, or the redirectResult the return page <portal URL>/payments/return (the Company Portal URL or PORTAL_URL whose origin the browser sent)?flow=guest&token= received) to the provider the guest session is pinned to. An authorized hold moves the session to payment_authorized and dispatches RequestStartTransaction exactly once, also when the provider webhook attached the hold first; a replay after the start answers status started without a second start. When another guest or driver started at the connector meanwhile, or a session runs there, the hold is cancelled and nothing is started (409 EVSE_IN_USE). The same when a reservation of a driver keeps the connector by then (403 CONNECTOR_RESERVED, 409 RESERVATION_BUFFER_ACTIVE). A further action answers status action_required. A refused card is 400 PAYMENT_FAILED and the session fails. 404 SESSION_NOT_FOUND when no session under the token waits for its payment (unknown, expired, failed). Station rejection or timeout rolls back the session and cancels the hold (502/504). Rate limited like the auth routes.',
        operationId: 'portalGuestContinuePayment',
        security: [],
        params: zodSchema(sessionTokenParams),
        body: zodSchema(guestDetailsBody),
        response: {
          200: itemResponse(guestStartResponse),
          400: errorWith(
            'Bad request',
            [ERROR_CODES.PAYMENT_FAILED, ERROR_CODES.PAYMENT_NOT_CONFIGURED],
            holdDetails,
          ),
          403: errorWith(
            'A reservation has begun at the connector meanwhile; the hold is cancelled',
            [ERROR_CODES.CONNECTOR_RESERVED],
            holdDetails,
          ),
          404: errorWith('No guest session waits for its payment', [ERROR_CODES.SESSION_NOT_FOUND]),
          409: errorWith(
            'Another guest, session or upcoming reservation took the connector meanwhile, or the start was closed; the hold is cancelled',
            [
              ERROR_CODES.EVSE_IN_USE,
              ERROR_CODES.GUEST_START_CLOSED,
              ERROR_CODES.RESERVATION_BUFFER_ACTIVE,
            ],
            holdDetails,
          ),
          502: errorWith('Station rejected', [ERROR_CODES.STATION_REJECTED], holdDetails),
          504: errorWith(
            'Station did not respond within timeout',
            [ERROR_CODES.STATION_TIMEOUT],
            holdDetails,
          ),
        },
      },
      config: {
        rateLimit: {
          max: apiConfig.AUTH_RATE_LIMIT_MAX,
          timeWindow: apiConfig.AUTH_RATE_LIMIT_WINDOW,
        },
      },
    },
    async (request, reply) => {
      const { sessionToken } = request.params as z.infer<typeof sessionTokenParams>;
      const body = request.body as z.infer<typeof guestDetailsBody>;

      // The key of the start (when it has one) follows this second step too.
      await resumeGuestStart(sessionToken);
      const refuse = async (
        statusCode: 400 | 403 | 409,
        refusal: { error: string; code: string; details?: Record<string, unknown> },
        holdReleased: boolean,
      ): Promise<void> => {
        await settleGuestStart(sessionToken, { code: refusal.code, holdReleased });
        await reply
          .status(statusCode)
          .send({ ...refusal, details: { ...refusal.details, holdReleased } });
      };
      const continued = await continueGuestHold(
        { sessionToken, details: body.details },
        paymentContext(request.log, GUEST_PAYMENT_ACTOR),
      );
      if (continued.outcome === 'not_configured') {
        await refuse(
          400,
          {
            error: 'Payment not configured for this station',
            code: 'PAYMENT_NOT_CONFIGURED',
          },
          true,
        );
        return;
      }
      if (continued.outcome === 'other_payment') {
        // The start still waits for its own result; the attempt counts against the address.
        await countGuestDecline(guestVelocityClientIp(request), request.log);
        await settleGuestStart(sessionToken, null);
        await reply.status(400).send({
          error: 'This result belongs to another payment',
          code: 'PAYMENT_FAILED',
          details: { holdReleased: true },
        });
        return;
      }
      if (continued.outcome === 'declined') {
        // A card refused after 3D Secure counts against the address too.
        await countGuestDecline(guestVelocityClientIp(request), request.log);
        await refuse(
          400,
          { error: continued.reason, code: 'PAYMENT_FAILED', ...declineDetails(continued.code) },
          continued.holdReleased,
        );
        return;
      }
      if (continued.outcome === 'action_required') {
        await settleGuestStart(sessionToken, null);
        return { status: 'action_required', sessionToken, action: continued.action };
      }

      if (continued.outcome === 'closed') {
        // Expired or closed while the bank checked: said with what became of the hold.
        await refuse(
          409,
          { error: 'This start was closed. Start again', code: 'GUEST_START_CLOSED' },
          continued.holdReleased,
        );
        return;
      }

      // authorized, or not_pending for a session that already moved on (a
      // replayed details post after the start): the claim tells which.
      const claim = await claimGuestStart(sessionToken);
      if (claim.claim === 'already_requested') return { status: 'started', sessionToken };
      if (claim.claim === 'evse_in_use') {
        const holdReleased = await rollbackGuestStart(
          { sessionToken, paymentId: claim.paymentId },
          paymentContext(request.log, GUEST_PAYMENT_ACTOR),
        );
        const answer = evseTakenAnswer(claim.reservation);
        await refuse(answer.statusCode, answer.body, holdReleased);
        return;
      }
      if (claim.claim === 'not_startable') {
        await settleGuestStart(sessionToken, null);
        await reply.status(404).send({
          error: 'No guest session waits for its payment under this token',
          code: 'SESSION_NOT_FOUND',
        });
        return;
      }
      const [claimedStation] = await db
        .select({ ocppProtocol: chargingStations.ocppProtocol })
        .from(chargingStations)
        .where(eq(chargingStations.stationId, claim.stationOcppId));
      const failure = await dispatchGuestStart(
        {
          sessionToken,
          stationOcppId: claim.stationOcppId,
          evseId: claim.evseId,
          paymentId: claim.paymentId,
          ocppProtocol: claimedStation?.ocppProtocol ?? null,
        },
        request.log,
      );
      if (failure != null) {
        await reply.status(failure.statusCode).send(failure.body);
        return;
      }
      return { status: 'started', sessionToken };
    },
  );

  app.get(
    '/portal/guest/status/:sessionToken',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Get the status of a guest charging session',
        operationId: 'portalGuestGetSessionStatus',
        security: [],
        params: zodSchema(sessionTokenParams),
        response: {
          200: itemResponse(guestStatusResponse),
          404: errorWith('Session not found', [ERROR_CODES.SESSION_NOT_FOUND]),
          429: errorWith('Rate limited', [ERROR_CODES.RATE_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const { sessionToken } = request.params as z.infer<typeof sessionTokenParams>;
      if (isGuestSessionRateLimited(request.ip, sessionToken)) {
        await reply.status(429).send({ error: 'Too many requests', code: 'RATE_LIMITED' });
        return;
      }

      const [guest] = await db.select().from(guestSessions).where(guestByToken(sessionToken));

      if (guest == null) {
        await reply.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        return;
      }

      // Look up isSimulator on the parent station so the portal can show
      // simulator-specific instructions in confirmation dialogs.
      const [parentStation] = await db
        .select({
          id: chargingStations.id,
          isSimulator: chargingStations.isSimulator,
          isOnline: chargingStations.isOnline,
          ocppProtocol: chargingStations.ocppProtocol,
        })
        .from(chargingStations)
        .where(eq(chargingStations.stationId, guest.stationOcppId));

      // The unit (charger box) of the session's EVSE, named only while the
      // station is served to drivers and the EVSE is in service (case 394).
      const [evseUnit] = await db
        .select({ unitName: stationUnits.name })
        .from(evses)
        .innerJoin(chargingStations, eq(chargingStations.id, evses.stationId))
        .innerJoin(stationUnits, eq(stationUnits.id, evses.unitId))
        .where(
          and(
            eq(chargingStations.stationId, guest.stationOcppId),
            eq(evses.evseId, guest.evseId),
            isNull(evses.retiredAt),
            publicStationServed(),
          ),
        );

      const result: Record<string, unknown> = {
        status: guest.status,
        stationOcppId: guest.stationOcppId,
        evseId: guest.evseId,
        unitName: evseUnit?.unitName ?? null,
        isSimulator: parentStation?.isSimulator ?? false,
        stationOnline: parentStation?.isOnline ?? false,
        receiptEmail: guest.guestEmail !== '' ? maskEmailAddress(guest.guestEmail) : null,
        startExpiresAt: await plugInDeadline(guest, parentStation),
        endReason: guest.status === 'expired' ? neverStartedReason(guest) : null,
        payment: null,
      };
      let stoppedReason: string | null = null;

      // If we have a linked charging session, include live data
      if (guest.chargingSessionId != null) {
        const [session] = await db
          .select({
            status: chargingSessions.status,
            energyDeliveredWh: chargingSessions.energyDeliveredWh,
            currentCostCents: chargingSessions.currentCostCents,
            finalCostCents: chargingSessions.finalCostCents,
            taxCents: chargingSessions.taxCents,
            costBreakdown: chargingSessions.costBreakdown,
            currency: sessionCurrencySql(),
            startedAt: chargingSessions.startedAt,
            endedAt: chargingSessions.endedAt,
            idleStartedAt: chargingSessions.idleStartedAt,
            pausedBy: sessionPausedBySql(),
            stoppedReason: chargingSessions.stoppedReason,
            freeVend: chargingSessions.freeVend,
          })
          .from(chargingSessions)
          .where(eq(chargingSessions.id, guest.chargingSessionId));

        if (session != null) {
          result['energyDeliveredWh'] = session.energyDeliveredWh;
          result['currentCostCents'] = session.currentCostCents;
          result['finalCostCents'] = session.finalCostCents;
          result['taxCents'] = session.taxCents;
          result['costLines'] = sessionCostLines({
            costCents: session.finalCostCents ?? session.currentCostCents,
            costBreakdown: session.costBreakdown,
          });
          result['currency'] = session.currency;
          result['isFree'] = session.freeVend;
          result['startedAt'] = session.startedAt;
          result['endedAt'] = session.endedAt;
          result['idleStartedAt'] = session.idleStartedAt;
          result['pausedBy'] = session.pausedBy;
          result['idleFeeStartsAt'] =
            session.idleStartedAt != null ? await idleFeeStartsAt(guest.chargingSessionId) : null;
          result['limitReached'] = await sessionLimitReached(guest.chargingSessionId);
          if (session.status !== 'active') stoppedReason = session.stoppedReason;
          // A faulted or failed charging session is terminal and unbilled
          // (P5): the guest sees it failed even when the guest row was not
          // updated (an end path without the guest fail step, or a fail-open
          // update that failed).
          if (session.status === 'faulted' || session.status === 'failed') {
            result['faulted'] = true;
            if (guest.status !== 'expired') result['status'] = 'failed';
          }
        }

        // The kind only: the text of the payment provider is for operators.
        if (result['status'] === 'failed') {
          const [payment] = await db
            .select({ failureReason: paymentRecords.failureReason })
            .from(paymentRecords)
            .where(eq(paymentRecords.sessionId, guest.chargingSessionId));
          if (payment?.failureReason != null) {
            result['failureReason'] = paymentFailure(payment.failureReason).kind;
          }
        }
      }

      const status = String(result['status']);
      if (guest.status === 'failed' && guest.chargingSessionId == null) {
        // The start timeout failed it: the station reported no transaction.
        result['endReason'] = neverStartedReason(guest);
      } else if (guest.chargingSessionId != null) {
        result['endReason'] = sessionEndReason(stoppedReason);
      }
      result['payment'] = await guestPaymentView(guest, status);
      return result;
    },
  );

  app.post(
    '/portal/guest/receipt-email/:sessionToken',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Correct the email address of a guest session',
        description:
          'Replaces the address the receipt goes to, for a mistyped one. Only the device that started the session can do it (startKey, else 404). The link sent to the old address stops working and a new one goes to the new address. Only while the session waits or charges and at most 3 times per session, else 409 GUEST_EMAIL_LOCKED. Rate limited 5/min per IP.',
        operationId: 'portalGuestChangeReceiptEmail',
        security: [],
        params: zodSchema(sessionTokenParams),
        body: zodSchema(receiptEmailBody),
        response: {
          200: itemResponse(
            z
              .object({
                receiptEmail: z.string().describe('The new address, the name part shortened'),
              })
              .loose(),
          ),
          404: errorWith('Session not found', [ERROR_CODES.SESSION_NOT_FOUND]),
          409: errorWith('The address cannot be changed any more', [
            ERROR_CODES.GUEST_EMAIL_LOCKED,
          ]),
        },
      },
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { sessionToken } = request.params as z.infer<typeof sessionTokenParams>;
      const { email, startKey } = request.body as z.infer<typeof receiptEmailBody>;
      const [guest] = await db
        .select({ sessionToken: guestSessions.sessionToken })
        .from(guestSessions)
        .where(guestByToken(sessionToken));
      if (guest == null || !(await isKeyOfGuestSession(startKey, guest.sessionToken))) {
        await reply.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        return;
      }
      const own = eq(guestSessions.sessionToken, guest.sessionToken);
      const changed = await db
        .update(guestSessions)
        .set({
          guestEmail: email,
          // The link in the hands of a stranger ends here, whatever becomes of the new one.
          linkTokenHash: null,
          emailChanges: sql`${guestSessions.emailChanges} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            own,
            sql`${guestSessions.status} IN ('payment_authorized', 'charging')`,
            sql`${guestSessions.guestEmail} <> ''`,
            sql`${guestSessions.emailChanges} < ${MAX_GUEST_EMAIL_CHANGES}`,
          ),
        )
        .returning({ id: guestSessions.id });
      if (changed.length === 0) {
        await reply.status(409).send({
          error: 'The email address of this session cannot be changed any more',
          code: 'GUEST_EMAIL_LOCKED',
        });
        return;
      }
      void sendGuestSessionLink(guest.sessionToken, request.log);
      return { receiptEmail: maskEmailAddress(email) };
    },
  );

  app.post(
    '/portal/guest/stop/:sessionToken',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Stop a guest charging session',
        description:
          'Fire-and-forget RequestStopTransaction dispatched via pub/sub for the guest session linked to the supplied sessionToken. The portal polls /status to detect the actual stop. Rate limited 10/min. Returns 400 if the session is not in charging state, or STATION_OFFLINE when the charger is not connected (nothing is sent).',
        operationId: 'portalGuestStopCharging',
        security: [],
        params: zodSchema(sessionTokenParams),
        response: {
          200: successResponse,
          400: errorWith('Bad request', [
            ERROR_CODES.NOT_CHARGING,
            ERROR_CODES.NO_CHARGING_SESSION,
            ERROR_CODES.STATION_OFFLINE,
            ERROR_CODES.SESSION_NOT_FOUND,
          ]),
          404: errorWith('Session not found', [ERROR_CODES.SESSION_NOT_FOUND]),
        },
      },
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { sessionToken } = request.params as z.infer<typeof sessionTokenParams>;

      const [guest] = await db.select().from(guestSessions).where(guestByToken(sessionToken));

      if (guest == null) {
        await reply.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        return;
      }

      if (guest.status !== 'charging') {
        await reply.status(400).send({
          error: 'Session is not currently charging',
          code: 'NOT_CHARGING',
        });
        return;
      }

      if (guest.chargingSessionId == null) {
        await reply.status(400).send({
          error: 'No linked charging session',
          code: 'NO_CHARGING_SESSION',
        });
        return;
      }

      // Get the transaction ID for the stop command
      const [session] = await db
        .select({ transactionId: chargingSessions.transactionId, status: chargingSessions.status })
        .from(chargingSessions)
        .where(eq(chargingSessions.id, guest.chargingSessionId));

      if (session == null) {
        await reply.status(400).send({
          error: 'Charging session not found',
          code: 'SESSION_NOT_FOUND',
        });
        return;
      }

      // The guest row stays `charging` until the end is settled: the token
      // stops only a running transaction, never one that ended, so a token seen in a log later can send nothing.
      if (session.status !== 'active') {
        await reply.status(400).send({
          error: 'Session is not currently charging',
          code: 'NOT_CHARGING',
        });
        return;
      }

      // The command would be lost: say so instead of letting the page wait for it.
      const [station] = await db
        .select({ isOnline: chargingStations.isOnline })
        .from(chargingStations)
        .where(eq(chargingStations.stationId, guest.stationOcppId));
      if (station?.isOnline === false) {
        await reply.status(400).send({ error: 'Station is offline', code: 'STATION_OFFLINE' });
        return;
      }

      await publishOcppCommand(getPubSub(), {
        stationId: guest.stationOcppId,
        action: 'RequestStopTransaction',
        payload: {
          transactionId: session.transactionId,
        },
      });
      await auditGuestCommand(
        {
          stationOcppId: guest.stationOcppId,
          command: 'RequestStopTransaction',
          sessionId: guest.chargingSessionId,
          evseId: guest.evseId,
          outcome: 'sent',
        },
        request.log,
      );

      return { success: true };
    },
  );

  app.get(
    '/portal/guest/power-history/:sessionToken',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Get power history for a guest charging session',
        operationId: 'portalGuestGetPowerHistory',
        security: [],
        params: zodSchema(sessionTokenParams),
        response: {
          200: itemResponse(
            z
              .object({
                data: z
                  .array(guestPowerHistoryItem)
                  .describe('Time-ordered power samples for the guest session'),
              })
              .loose(),
          ),
          404: errorWith('Session not found', [ERROR_CODES.SESSION_NOT_FOUND]),
          429: errorWith('Rate limited', [ERROR_CODES.RATE_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const { sessionToken } = request.params as z.infer<typeof sessionTokenParams>;
      if (isGuestSessionRateLimited(request.ip, sessionToken)) {
        await reply.status(429).send({ error: 'Too many requests', code: 'RATE_LIMITED' });
        return;
      }

      const [guest] = await db
        .select({ chargingSessionId: guestSessions.chargingSessionId })
        .from(guestSessions)
        .where(guestByToken(sessionToken));

      if (guest == null) {
        await reply.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        return;
      }

      if (guest.chargingSessionId == null) {
        return { data: [] };
      }

      return { data: await sessionPowerReadings(guest.chargingSessionId) };
    },
  );

  app.get(
    '/portal/guest/energy-history/:sessionToken',
    {
      schema: {
        tags: ['Portal Guest'],
        summary: 'Get energy history for a guest charging session',
        operationId: 'portalGuestGetEnergyHistory',
        security: [],
        params: zodSchema(sessionTokenParams),
        response: {
          200: itemResponse(
            z
              .object({
                data: z
                  .array(guestEnergyHistoryItem)
                  .describe('Time-ordered cumulative energy samples for the guest session'),
              })
              .loose(),
          ),
          404: errorWith('Session not found', [ERROR_CODES.SESSION_NOT_FOUND]),
          429: errorWith('Rate limited', [ERROR_CODES.RATE_LIMITED]),
        },
      },
    },
    async (request, reply) => {
      const { sessionToken } = request.params as z.infer<typeof sessionTokenParams>;
      if (isGuestSessionRateLimited(request.ip, sessionToken)) {
        await reply.status(429).send({ error: 'Too many requests', code: 'RATE_LIMITED' });
        return;
      }

      const [guest] = await db
        .select({ chargingSessionId: guestSessions.chargingSessionId })
        .from(guestSessions)
        .where(guestByToken(sessionToken));

      if (guest == null) {
        await reply.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        return;
      }

      if (guest.chargingSessionId == null) {
        return { data: [] };
      }

      const [session] = await db
        .select({ meterStart: chargingSessions.meterStart })
        .from(chargingSessions)
        .where(eq(chargingSessions.id, guest.chargingSessionId));

      const meterStart = session?.meterStart ?? 0;

      const rows = await db
        .select({
          timestamp: meterValues.timestamp,
          // Energy registers are stored in the station's unit (Wh or kWh); meterStart is Wh.
          energyWh: sql<number>`(CASE WHEN ${meterValues.unit} = 'kWh' THEN ${meterValues.value}::double precision * 1000 ELSE ${meterValues.value}::double precision END - ${meterStart})`,
        })
        .from(meterValues)
        .where(
          and(
            eq(meterValues.sessionId, guest.chargingSessionId),
            eq(meterValues.measurand, 'Energy.Active.Import.Register'),
          ),
        )
        .orderBy(asc(meterValues.timestamp));

      return { data: rows };
    },
  );
}
