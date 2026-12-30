// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { PRE_AUTH_AMOUNT_MAX_CENTS, PRE_AUTH_AMOUNT_MIN_CENTS } from '@evtivity/lib/currency';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, desc, sql, and, getTableColumns, inArray, like, isNull } from 'drizzle-orm';
import {
  db,
  client,
  writeAudit,
  siteAuditLog,
  settingAuditLog,
  pgErrorCode,
  PG_FOREIGN_KEY_VIOLATION,
} from '@evtivity/database';
import {
  sitePaymentConfigs,
  driverPaymentMethods,
  paymentRecords,
  paymentReconciliationRuns,
  chargingSessions,
  settings,
  chargingStations,
  sites,
  reservations,
} from '@evtivity/database';
import { getAuditActor } from '../lib/audit-actor.js';
import {
  encryptString,
  dispatchDriverNotification,
  formatCurrencyAmount,
  notificationMoney,
} from '@evtivity/lib';
import {
  authorizeSessionHold,
  captureSessionHold,
  continueDriverMethodSetup,
  dispatchFeeRefundNotification,
  PaymentProviderNotConfiguredError,
  PaymentProviderPermissionError,
  PaymentProviderUnavailableError,
  PaymentValidationError,
  refundPaymentRecord,
  removeDriverMethod,
  retryShortfallForRecord,
  runPaymentReconciliation,
  saveDriverMethod,
  setSitePayoutAccountId,
  setDefaultDriverMethod,
  startDriverMethodSetup,
  STRIPE_CONNECT_EVENTS,
  STRIPE_PLATFORM_EVENTS,
  dispatchPaymentWebhookNotices,
  settleStoppedCall,
  operatorQuestion,
  STRIPE_WEBHOOK_API_VERSION,
  submitDriverMethodSetup,
  WebhookExistsError,
  companyPreAuthAmountCents,
} from '@evtivity/payments';
import type {
  PaymentMethodDomainStatus,
  PaymentProvider,
  RefundOutcome,
  WebhookEndpointInfo,
  WebhookRegistration,
  WebhookRegistrationInput,
} from '@evtivity/payments';
import { zodSchema } from '../lib/zod-schema.js';
import { holdFeeCheck } from '../lib/hold-fee-check.js';
import {
  sendSetupStepOutcome,
  setupDetailsBody,
  setupStepResponses,
  setupSubmitBody,
} from '../lib/method-setup-step.js';
import { originMismatchError, shopperBrowserContext } from '../lib/shopper-browser.js';
import { ID_PARAMS } from '../lib/id-validation.js';
import { paginationQuery } from '../lib/pagination.js';
import {
  PAYMENT_ATTENTION_DESCRIPTION,
  PAYMENT_ATTENTION_REASONS,
  paymentAttentionSql,
} from '@evtivity/services/payment-attention';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import type { JwtPayload } from '../plugins/auth.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import { getUserSiteIds, requireAllSiteAccess, userCanAccessSite } from '../lib/site-access.js';
import {
  paymentRecordsAtSites,
  paymentRecordsOfOperatorStations,
} from '../lib/payment-site-scope.js';
import { revokePayoutInvites } from '../services/payout-onboarding.service.js';
import { config as apiConfig } from '../lib/config.js';
import {
  openRequestField,
  openRequestOf,
  settleCentsField,
  settleRequestedAtField,
} from '../lib/payment-attention-fields.js';
import { paymentReplies, paymentReply } from '../lib/payment-reply.js';
import { storeLateCancellationFee } from '@evtivity/services/reservation-cancel';
import { portalUrl } from '../lib/portal-url.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  arrayResponse,
  errorWith,
} from '../lib/response-schemas.js';

import { ERROR_CODES } from '../lib/error-codes.generated.js';
const sitePaymentConfigItem = z
  .object({
    id: z.string().describe('Site payment configuration ID'),
    siteId: z.string().describe('Site ID this payment configuration belongs to'),
    payoutAccountId: z
      .string()
      .max(255)
      .nullable()
      .describe(
        'Payout account of the site at the payment provider (a Stripe connected account ID), null when the site has none',
      ),
    preAuthAmountCents: z.number().int().min(0).describe('Pre-authorization hold amount in cents'),
    platformFeePercent: z
      .string()
      .nullable()
      .describe(
        'Site-level platform fee percentage override (numeric string, null = use global default)',
      ),
    isEnabled: z
      .boolean()
      .describe(
        'Whether the site uses its own payout account, hold and platform fee; false: the company payment settings apply',
      ),
    payoutAccountStatus: z
      .enum(['onboarding', 'action_required', 'pending', 'active', 'disabled'])
      .nullable()
      .describe(
        'State of the connected account as last read from Stripe; only active receives destination charges (holds at the site are refused otherwise). Null when never read.',
      ),
    payoutAccountDetails: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        'Capabilities, requirements due and disabled reason of the last read (see GET /v1/sites/{id}/payout-account)',
      ),
    payoutAccountCheckedAt: z.coerce
      .date()
      .nullable()
      .describe('When the connected account was last read from Stripe'),
    createdAt: z.coerce.date().describe('Timestamp when the configuration was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the configuration was last updated'),
  })
  .loose();

const stripeSettingsResponse = z
  .object({
    publishableKey: z
      .unknown()
      .nullable()
      .describe('Stripe publishable API key for client-side Stripe.js')
      .optional(),
    secretKey: z
      .null()
      .describe('Stripe secret API key. Never returned: always null (see secretKeyConfigured).'),
    secretKeyConfigured: z.boolean().describe('A Stripe secret API key is stored'),
    webhookSecret: z
      .null()
      .describe(
        'Signing secret of the platform webhook endpoint at /v1/webhooks/payments/stripe. Never returned: always null (see webhookSecretConfigured).',
      ),
    webhookSecretConfigured: z
      .boolean()
      .describe('A signing secret of the platform webhook endpoint is stored'),
    connectWebhookSecret: z
      .null()
      .describe(
        'Signing secret of the Connect webhook endpoint (connected account events) at /v1/webhooks/payments/stripe. Never returned: always null (see connectWebhookSecretConfigured).',
      ),
    connectWebhookSecretConfigured: z
      .boolean()
      .describe('A signing secret of the Connect webhook endpoint is stored'),
  })
  .loose()
  .describe(
    'Stripe settings. The secrets are never returned: they are null, and each `*Configured` flag says whether one is stored. The pre-authorization amount and platform fee are in GET /v1/settings/payments.',
  );

const driverPaymentMethodItem = z
  .object({
    id: z.string().describe('Payment method ID'),
    driverId: z.string().describe('Driver ID this payment method belongs to'),
    provider: z
      .string()
      .max(32)
      .nullable()
      .describe('Payment provider that stores the card (stripe, simulated, adyen)'),
    providerCustomerId: z
      .string()
      .max(255)
      .nullable()
      .describe('Customer identifier of the driver at the payment provider'),
    providerPaymentMethodId: z
      .string()
      .max(255)
      .nullable()
      .describe('Payment method identifier at the payment provider'),
    cardBrand: z
      .string()
      .max(20)
      .nullable()
      .describe('Card network (visa, mastercard, amex, etc.)'),
    cardLast4: z.string().length(4).nullable().describe('Last 4 digits of the card used'),
    isDefault: z.boolean().describe('True if this is the default payment method for the driver'),
    createdAt: z.coerce.date().describe('Timestamp when the payment method was added'),
    updatedAt: z.coerce.date().describe('Timestamp when the payment method was last updated'),
  })
  .loose();

const setupIntentResponse = z
  .object({
    provider: z.string().describe('Payment provider the card is added with (stripe, simulated)'),
    clientSecret: z
      .string()
      .nullable()
      .describe('Stripe SetupIntent client secret used to confirm the setup on the client'),
    customerId: z.string().max(255).describe('Stripe Customer identifier for the driver'),
    publishableKey: z
      .string()
      .max(255)
      .describe('Stripe publishable API key for client-side Stripe.js'),
    session: methodSetupSessionSchema,
  })
  .loose();

const paymentRecordItem = z
  .object({
    id: z.string().describe('Payment record ID'),
    sessionId: z.string().nullable().describe('Charging session ID linked to this payment'),
    driverId: z.string().nullable().describe('Driver ID linked to this payment'),
    sitePaymentConfigId: z
      .string()
      .nullable()
      .describe('Site payment configuration ID used for this payment'),
    provider: z
      .string()
      .max(32)
      .nullable()
      .describe(
        'Payment provider of this payment (stripe, simulated); null for prepaid and terminal payments',
      ),
    providerPaymentId: z
      .string()
      .max(255)
      .nullable()
      .describe('Payment identifier at the payment provider (the hold or charge)'),
    providerCustomerId: z
      .string()
      .max(255)
      .nullable()
      .describe('Customer identifier of the driver at the payment provider'),
    providerPaymentMethodId: z
      .string()
      .max(255)
      .nullable()
      .describe('Payment method identifier at the payment provider used for this payment'),
    paymentSource: z
      .string()
      .max(50)
      .nullable()
      .describe(
        'Who started the payment: web_portal (driver), guest, prepaid, ocpp_terminal, or operator (re-bill and reservation fee charges)',
      ),
    currency: z.string().length(3).describe('ISO 4217 currency code'),
    preAuthAmountCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe(
        'Pre-authorization hold amount in cents, null for a payment without a hold (a reservation fee)',
      ),
    capturedAmountCents: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe('Amount captured from the pre-authorization in cents'),
    refundedAmountCents: z.number().int().min(0).describe('Total amount refunded in cents'),
    status: z
      .enum([
        'pending',
        'pre_authorized',
        'captured',
        'partially_refunded',
        'refunded',
        'failed',
        'cancelled',
      ])
      .describe('Payment lifecycle state'),
    failureReason: z
      .string()
      .max(500)
      .nullable()
      .describe('Error message returned by Stripe when the payment failed'),
    lastActorUserId: z
      .string()
      .nullable()
      .optional()
      .describe('Operator user ID that performed the most recent action (refund, retry capture)'),
    lastActionReason: z
      .string()
      .max(500)
      .nullable()
      .optional()
      .describe('Reason recorded for the most recent operator action'),
    pendingOperation: pendingOperationSchema,
    pendingOperationAt: z.coerce
      .date()
      .nullable()
      .optional()
      .describe('When the pending operation was requested'),
    providerRefunds: providerRefundsSchema,
    refundableCents: refundableCentsField,
    createdAt: z.coerce.date().describe('Timestamp when the payment record was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the payment record was last updated'),
  })
  .loose();

const refundResponseItem = paymentRecordItem
  .extend({
    refundStatus: z
      .enum(['succeeded', 'pending'])
      .describe(
        'succeeded: the refund is done and counted in refundedAmountCents. pending: an asynchronous provider (Adyen) accepted it and confirms it by webhook; providerRefunds lists it as pending until then.',
      ),
  })
  .loose();

const RESERVATION_FEE_CHARGE_TYPES = ['reservation_cancellation', 'reservation_no_show'] as const;

const feePaymentItem = paymentRecordItem
  .extend({
    chargeType: z
      .enum(RESERVATION_FEE_CHARGE_TYPES)
      .describe('reservation_cancellation (cancellation fee) or reservation_no_show (no-show fee)'),
    reservationId: z.string().nullable().describe('Reservation the fee was charged for'),
    taxRate: z
      .string()
      .nullable()
      .describe('Tax rate the fee was charged at, as a decimal (e.g. 0.19)'),
  })
  .loose();

const feePaymentListItem = feePaymentItem
  .extend({
    attentionReason: z
      .enum(PAYMENT_ATTENTION_REASONS)
      .nullable()
      .describe(`Why an operator has to act. ${PAYMENT_ATTENTION_DESCRIPTION}`),
    openRequest: openRequestField,
    settleCents: settleCentsField,
    settleRequestedAt: settleRequestedAtField,
  })
  .loose();

const feeRefundResponseItem = feePaymentItem
  .extend({ refundStatus: refundResponseItem.shape.refundStatus })
  .loose();

const preAuthFailedResponse = z
  .object({
    error: z.string().describe('Human-readable error message describing the pre-auth failure'),
    code: z.string().describe('Stable machine-readable error code'),
    paymentRecord: paymentRecordItem
      .nullable()
      .optional()
      .describe(
        'Payment record of the failed pre-authorization (the session already had one when not new). Absent on a 400 VALIDATION_ERROR of the body',
      ),
  })
  .loose();

const reconciliationRunItem = z
  .object({
    id: z.string().describe('Reconciliation run ID'),
    checkedCount: z
      .number()
      .int()
      .min(0)
      .describe('Number of payment records checked against Stripe'),
    matchedCount: z
      .number()
      .int()
      .min(0)
      .describe('Number of payment records that matched Stripe state'),
    discrepancyCount: z
      .number()
      .int()
      .min(0)
      .describe('Number of payment records that did not match Stripe state'),
    errorCount: z
      .number()
      .int()
      .min(0)
      .describe('Number of payment records that errored during reconciliation'),
    discrepancies: z
      .array(z.unknown())
      .nullable()
      .describe(
        'Detailed discrepancy entries from this reconciliation run. Each names the record (paymentRecordId), provider, providerPaymentId, field, localValue and providerValue.',
      ),
    errors: z
      .array(z.unknown())
      .nullable()
      .describe('Detailed error entries from this reconciliation run'),
    createdAt: z.coerce.date().describe('Timestamp when the reconciliation run completed'),
  })
  .loose();

const reconciliationResultItem = z
  .object({
    checked: z.number().int().min(0).describe('Number of payment records checked against Stripe'),
    matched: z
      .number()
      .int()
      .min(0)
      .describe('Number of payment records that matched Stripe state'),
    discrepancies: z
      .array(z.unknown())
      .describe(
        'Detailed discrepancy entries found during reconciliation. Each names the record (paymentRecordId), provider, providerPaymentId, field, localValue and providerValue.',
      ),
    errors: z
      .array(z.unknown())
      .describe('Detailed error entries encountered during reconciliation'),
  })
  .loose();
import { authorize, authorizeDriverAccounts, authorizeSiteSettings } from '../middleware/rbac.js';
import { clearPaymentCaches, paymentContext, paymentRegistry } from '../lib/payments.js';
import { writePaymentSettings } from '../lib/payment-settings-writes.js';
import {
  methodSetupSessionSchema,
  pendingOperationSchema,
  providerRefundsSchema,
  refundableCentsField,
} from '../lib/payment-provider-schemas.js';
import {
  checkPaymentWebhookLookupUrl,
  checkPaymentWebhookUrl,
  splitWebhookEndpoints,
} from '../lib/payment-webhook-url.js';
import {
  refundRequestId,
  sendCaptureFailure,
  sendRefundFailure,
  sendRefundIdReused,
} from '../lib/provider-failure.js';
import { isStoredSecret } from '../lib/settings-crypto.js';
import { siteInScope } from '../lib/site-scope.js';

// Company-wide configuration: a site-restricted user gets this 404 before any
// read or write (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_PAYMENT_NOT_FOUND = {
  error: 'Payment not found',
  code: 'PAYMENT_NOT_FOUND',
} as const;
const ALL_SITES_SETTING_NOT_FOUND = {
  error: 'Setting not found',
  code: 'SETTING_NOT_FOUND',
} as const;

const siteIdParams = z.object({ id: ID_PARAMS.siteId.describe('Site ID') });
const driverIdParams = z.object({ id: ID_PARAMS.driverId.describe('Driver ID') });
const sessionIdParams = z.object({ id: ID_PARAMS.sessionId.describe('Charging session ID') });
const paymentMethodParams = z.object({
  id: ID_PARAMS.driverId.describe('Driver ID'),
  pmId: z.coerce.number().int().min(1).describe('Payment method ID'),
});
const reservationIdParams = z.object({ id: ID_PARAMS.reservationId.describe('Reservation ID') });
const feePaymentParams = reservationIdParams.extend({
  paymentId: z.coerce.number().int().min(1).describe('Payment record ID of the fee'),
});

/**
 * Answers a refund that was not made, for the session and the reservation
 * fee refund routes alike.
 */
async function sendRefundRefusal(
  reply: FastifyReply,
  outcome: Exclude<RefundOutcome, { status: 'refunded' }>,
): Promise<void> {
  switch (outcome.status) {
    case 'not_found':
      await reply.status(404).send({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' });
      return;
    case 'no_captured_payment':
      await reply.status(400).send({
        error: 'No captured payment to refund',
        code: 'NO_CAPTURED_PAYMENT',
      });
      return;
    case 'request_id_reused':
      await sendRefundIdReused(reply);
      return;
    case 'missing_payment_id':
      await reply.status(400).send({
        error: 'Payment intent missing',
        code: 'MISSING_PAYMENT_INTENT',
      });
      return;
    case 'prepaid_card_moved':
      await reply.status(409).send({
        error: 'The RFID card of this session belongs to another driver now',
        code: 'PREPAID_CARD_MOVED',
      });
      return;
    case 'prepaid_card_unusable':
      await reply.status(409).send({
        error: 'The RFID card of this session cannot be used now',
        code: 'PREPAID_CARD_UNUSABLE',
        details: outcome.card,
      });
      return;
    case 'prepaid_balance_gone':
      await reply.status(409).send({
        error: 'The RFID card of this session has no prepaid balance any more',
        code: 'PREPAID_BALANCE_GONE',
      });
      return;
    case 'not_configured':
      await reply.status(400).send({
        error: 'No payment provider configured',
        code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
      });
      return;
    case 'nothing_refundable':
    case 'exceeds_remaining': {
      const requested = outcome.status === 'exceeds_remaining' ? outcome.requestedCents : 0;
      await reply.status(409).send({
        error: `Refund amount ${String(requested)} exceeds remaining refundable balance ${String(outcome.remainingCents)}`,
        code: 'REFUND_EXCEEDS_REMAINING',
      });
      return;
    }
    case 'top_up_unknown':
      // A retry top-up made before v0.1.37 has no stored payment id, so
      // only the charges EVtivity knows can be refunded here.
      await reply.status(409).send({
        error: `This payment includes a top-up charge of ${formatCurrencyAmount(outcome.unlistedCents, outcome.currency)} with no recorded payment id. Refund up to ${formatCurrencyAmount(outcome.refundableCents, outcome.currency)} here and refund the top-up in the payment provider's dashboard.`,
        code: 'REFUND_TOP_UP_UNKNOWN',
      });
      return;
    case 'operation_pending':
      // O3: a refund of a capture the provider may still fail is refused.
      await reply.status(409).send({
        error:
          "The payment has an operation waiting for the provider's confirmation. Try again later.",
        code: 'PAYMENT_OPERATION_PENDING',
      });
      return;
    case 'provider_refused':
    case 'provider_unavailable':
      await sendRefundFailure(reply, outcome);
      return;
  }
}

function getEncryptionKey(): string {
  const key = apiConfig.SETTINGS_ENCRYPTION_KEY;
  if (key === '') {
    throw new Error('SETTINGS_ENCRYPTION_KEY environment variable is required');
  }
  return key;
}

/** The EVtivity webhooks of a provider that supports webhook registration. */
function listProviderWebhooks(provider: PaymentProvider): Promise<WebhookEndpointInfo[]> {
  if (provider.listWebhooks == null) {
    throw new Error(`Payment provider ${provider.id} cannot list webhooks`);
  }
  return provider.listWebhooks();
}

/** Registers the EVtivity webhooks of a provider that supports webhook registration. */
function registerProviderWebhook(
  provider: PaymentProvider,
  input: WebhookRegistrationInput,
): Promise<WebhookRegistration> {
  if (provider.registerWebhook == null) {
    throw new Error(`Payment provider ${provider.id} cannot register webhooks`);
  }
  return provider.registerWebhook(input);
}

/**
 * The hostname Apple Pay and Google Pay run on: the guest checkout's origin,
 * the portal URL (the guest start checks the same origin). Null when Stripe
 * cannot verify it: not https, localhost, an IP address or a name without a dot.
 */
function portalWalletDomain(portal: string): string | null {
  const url = URL.parse(portal);
  if (url == null || url.protocol !== 'https:') return null;
  const host = url.hostname;
  if (host === 'localhost' || !host.includes('.') || isIP(host.replace(/^\[|\]$/g, '')) !== 0) {
    return null;
  }
  return host;
}

/**
 * Audit key of the portal domain registration at Stripe. It names no settings
 * row: the registration lives in the Stripe account, and its changes are
 * recorded in the setting history under this key.
 */
const STRIPE_PAYMENT_METHOD_DOMAIN_AUDIT_KEY = 'stripe.paymentMethodDomain';

/** The portal domain registration of a provider with wallet payment method domains. */
function getProviderPaymentMethodDomain(
  provider: PaymentProvider,
  domain: string,
): Promise<PaymentMethodDomainStatus | null> {
  if (provider.getPaymentMethodDomain == null) {
    throw new Error(`Payment provider ${provider.id} cannot read payment method domains`);
  }
  return provider.getPaymentMethodDomain(domain);
}

/** Registers the portal domain with a provider that has wallet payment method domains. */
function registerProviderPaymentMethodDomain(
  provider: PaymentProvider,
  domain: string,
): Promise<PaymentMethodDomainStatus> {
  if (provider.registerPaymentMethodDomain == null) {
    throw new Error(`Payment provider ${provider.id} cannot register payment method domains`);
  }
  return provider.registerPaymentMethodDomain(domain);
}

/** A Stripe API error (StripeAuthenticationError, StripeInvalidRequestError, ...). */
function isStripeApiError(err: unknown): err is Error {
  const type = (err as { type?: unknown } | null)?.type;
  return err instanceof Error && typeof type === 'string' && type.startsWith('Stripe');
}

/**
 * 400 for a Stripe account setup call (webhooks, payment method domains) that
 * Stripe or the configuration refused. `call` names the call in the log line.
 * Any other error is rethrown: it is not a connection failure, and the error
 * handler answers 500.
 */
async function sendStripeSetupError(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
  call: string,
): Promise<void> {
  if (err instanceof PaymentProviderNotConfiguredError) {
    await reply
      .status(400)
      .send({ error: 'Stripe is not configured', code: 'PAYMENT_PROVIDER_NOT_CONFIGURED' });
    return;
  }
  if (err instanceof PaymentProviderPermissionError) {
    await reply.status(400).send({
      error: err.message,
      code: 'PAYMENT_PROVIDER_PERMISSION_MISSING',
      permission: err.permission,
    });
    return;
  }
  if (
    err instanceof PaymentValidationError ||
    err instanceof PaymentProviderUnavailableError ||
    isStripeApiError(err)
  ) {
    request.log.warn({ error: err.message }, `Stripe ${call} call failed`);
    await reply
      .status(400)
      .send({ error: err.message, code: 'PAYMENT_PROVIDER_CONNECTION_FAILED' });
    return;
  }
  throw err;
}

// --- Site payment config ---

const upsertSitePaymentConfigBody = z.object({
  create: z
    .boolean()
    .optional()
    .describe(
      'True: the caller takes the site for one without payment settings and only creates them. When the site has some, or another save creates them at the same moment, nothing is saved and the answer is 409 SITE_PAYMENT_CONFIG_EXISTS. Omitted or false creates or updates',
    ),
  payoutAccountId: z
    .string()
    .max(255)
    .nullable()
    .optional()
    .describe(
      'Payout account of the site at the payment provider (a Stripe connected account acct_... onboarded outside EVtivity); null or empty clears it, omitted keeps the current account',
    ),
  stripeConnectedAccountId: z
    .unknown()
    .optional()
    .describe(
      'Removed in v0.1.39. A body that contains it is refused with 400 VALIDATION_ERROR; send the account in payoutAccountId',
    ),
  preAuthAmountCents: z
    .number()
    .int()
    .min(PRE_AUTH_AMOUNT_MIN_CENTS)
    .max(PRE_AUTH_AMOUNT_MAX_CENTS)
    .optional()
    .describe(
      'Pre-authorization hold amount in cents, 1 to 1,000,000 like the default hold. Omitted keeps the current amount (the default hold of the company on a new config)',
    ),
  platformFeePercent: z
    .number()
    .min(0)
    .max(100)
    .nullable()
    .optional()
    .describe(
      'Site-level platform fee override (null = use global default). Omitted keeps the current override (none on a new config). Only a user with access to every site changes it: the platform fee is the platform share of destination charges, and a site-restricted user that sends another value gets 403 INSUFFICIENT_PERMISSIONS',
    ),
  isEnabled: z
    .boolean()
    .optional()
    .describe(
      'Whether the site uses its own payment settings (payout account, hold and platform fee). False: the company payment settings apply, payments go to the platform account, and the values of the site are kept but not used. Omitted keeps the current value; the first save of a site sets it to true',
    ),
});

const sitePaymentConfigSaveItem = sitePaymentConfigItem.extend({
  sessionFeeCents: z
    .number()
    .int()
    .describe(
      'Highest session fee, tax included, in cents, among the tariffs that apply at the site to a driver without a pricing group (0 for a free vend site)',
    ),
  holdBelowSessionFee: z
    .boolean()
    .describe(
      'True when preAuthAmountCents is below sessionFeeCents: a guest then holds the session fee plus preAuthAmountCents at start, so raise the hold to cover the fee',
    ),
});

// --- Driver payment methods ---

const savePaymentMethodBody = z.object({
  stripePaymentMethodId: z.string().min(1).describe('Stripe payment method ID'),
  stripeCustomerId: z.string().min(1).describe('Stripe customer ID'),
  cardBrand: z.string().max(20).optional().describe('Card brand (e.g. Visa, Mastercard)'),
  cardLast4: z.string().max(4).optional().describe('Last 4 digits of the card number'),
});

// --- Session payments ---

const preAuthorizeBody = z.object({
  paymentMethodId: z.coerce.number().int().min(1).describe('Payment method ID to charge'),
  amountCents: z
    .number()
    .int()
    // 1 to 1,000,000 like every other hold bound: a 0 hold is no hold (PP2 Info 6).
    .min(1)
    .max(PRE_AUTH_AMOUNT_MAX_CENTS)
    .optional()
    .describe('Override pre-auth amount in cents, 1 to 1,000,000'),
});

const captureBody = z.object({
  amountCents: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe(
      'Amount to capture in cents, defaults to session cost. At most the held amount (400 VALIDATION_ERROR)',
    ),
});

/** Two replies of the routes that charge a payment. */
const SESSION_ON_INVOICE = {
  error: 'The session is on an invoice, which collects the cost',
  code: 'SESSION_ON_INVOICE',
} as const;
const REQUEST_NOT_SETTLED = {
  error: 'An earlier request may have gone through; say first whether it was taken',
  code: 'PAYMENT_REQUEST_NOT_SETTLED',
} as const;

const settleRequestBody = z.object({
  outcome: z
    .enum(['taken', 'not_taken'])
    .describe('taken: the payment provider carried the request out; not_taken: it did not'),
  requestedAt: z.iso
    .datetime()
    .describe('When the request was made (openRequest.requestedAt): it names the request'),
  amountCents: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Required for taken, not for attention reason taken_refused: what was taken, in cents, at most what was asked (attention.settleCents)',
    ),
  reference: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_.:-]+$/)
    .optional()
    .describe(
      'Required for taken, not for attention reason taken_refused: the reference of this charge at the payment provider (Adyen: PSP reference)',
    ),
});

const refundBody = z.object({
  requestId: refundRequestId,
  amountCents: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('Partial refund amount in cents, defaults to full refund'),
  reason: z
    .string()
    .max(500)
    .optional()
    .describe('Free-text reason recorded on the audit trail for this refund'),
  acceptUnusableCard: z
    .boolean()
    .optional()
    .describe(
      'Refund a prepaid session to its RFID card although that card is inactive or expired (409 PREPAID_CARD_UNUSABLE without it)',
    ),
});

// --- System Stripe settings ---

const updateStripeSettingsBody = z.object({
  secretKey: z
    .string()
    .optional()
    .describe('Stripe secret API key (stored encrypted). An empty string clears it.'),
  publishableKey: z
    .string()
    .optional()
    .describe('Stripe publishable API key. An empty string clears it.'),
  webhookSecret: z
    .string()
    .optional()
    .describe(
      'Signing secret (whsec_...) of the platform webhook endpoint at /v1/webhooks/payments/stripe (stored encrypted). An empty string clears it.',
    ),
  connectWebhookSecret: z
    .string()
    .optional()
    .describe(
      'Signing secret (whsec_...) of the Connect webhook endpoint at /v1/webhooks/payments/stripe (stored encrypted). An empty string clears it.',
    ),
});

// --- Stripe webhook setup ---

const webhookEndpointItem = z
  .object({
    id: z.string().describe('Provider id of the webhook endpoint (we_... for Stripe)'),
    url: z.string().describe('URL the provider sends the events to'),
    scope: z
      .string()
      .describe('platform (payment events) or connect (connected account events) for Stripe'),
    enabledEvents: z.array(z.string()).describe('Event types the endpoint receives'),
    apiVersion: z
      .string()
      .nullable()
      .describe('API version of the event payloads; null when the account default applies'),
    active: z.boolean().describe('Whether the provider currently sends events to the endpoint'),
  })
  .loose();

const otherWebhookEndpoints = z
  .array(webhookEndpointItem)
  .describe(
    'EVtivity endpoints of other deployments sharing the provider account (another URL). Creating or replacing the webhook never changes them.',
  );

const stripeWebhookSetupResponse = z
  .object({
    endpoints: z
      .array(webhookEndpointItem)
      .describe(
        'Webhook endpoints EVtivity created in the Stripe account at the url query (every EVtivity endpoint without url)',
      ),
    otherEndpoints: otherWebhookEndpoints,
    platformSecretConfigured: z
      .boolean()
      .describe('Whether the platform signing secret (stripe.webhookSecretEnc) is stored'),
    connectSecretConfigured: z
      .boolean()
      .describe('Whether the Connect signing secret (stripe.connectWebhookSecretEnc) is stored'),
    events: z
      .object({
        platform: z.array(z.string()).describe('Events of the platform endpoint'),
        connect: z.array(z.string()).describe('Events of the Connect endpoint'),
      })
      .loose()
      .describe('Events a new registration subscribes to'),
    apiVersion: z.string().describe('Stripe API version of the endpoints EVtivity creates'),
  })
  .loose();

const stripeWebhookRegistrationResponse = z
  .object({
    endpoints: z
      .array(webhookEndpointItem)
      .describe(
        'The endpoints created, followed by any earlier endpoint at this URL Stripe did not delete',
      ),
  })
  .loose();

const webhookExistsResponse = z
  .object({
    error: z.string().describe('Default: "An EVtivity webhook already exists for this provider"'),
    code: z.literal('PAYMENT_WEBHOOK_EXISTS').describe('Error code returned at this status'),
    endpoints: z
      .array(webhookEndpointItem)
      .describe('The endpoints at the requested URL; send replace: true to replace them'),
    otherEndpoints: otherWebhookEndpoints,
  })
  .loose()
  .describe('An EVtivity webhook already exists');

const createStripeWebhookBody = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    .describe(
      'Public https URL of this API ending in exactly /v1/webhooks/payments/stripe (the CSMS shows it; edit it for a tunnel)',
    ),
  replace: z
    .boolean()
    .describe(
      'Replace the endpoints that already exist at this URL (after the operator confirms). Endpoints of other EVtivity deployments at other URLs are never changed.',
    ),
});

// --- Stripe payment method domain (Apple Pay, Google Pay) ---

const walletDomainStatusItem = z
  .object({
    status: z
      .enum(['active', 'inactive'])
      .describe('Whether the wallet shows on the guest checkout at this domain'),
    errorMessage: z
      .string()
      .nullable()
      .describe("Stripe's reason for an inactive wallet; null when active or none given"),
  })
  .loose();

const stripePaymentMethodDomainResponse = z
  .object({
    portalUrl: z
      .string()
      .describe(
        'The portal URL of this deployment (Settings > Company > Portal URL, else PORTAL_URL), the guest checkout origin',
      ),
    domain: z
      .string()
      .nullable()
      .describe(
        'Hostname of the portal URL that Apple Pay and Google Pay run on; null when the portal URL is not a public https URL Stripe can verify (http, localhost, an IP address)',
      ),
    registration: z
      .object({
        id: z.string().describe('Stripe id of the payment method domain (pmd_...)'),
        domain: z.string().describe('Registered hostname'),
        enabled: z
          .boolean()
          .describe('Whether wallets show at the domain; a disabled domain is enabled on register'),
        applePay: walletDomainStatusItem.describe('Apple Pay on the domain'),
        googlePay: walletDomainStatusItem.describe('Google Pay on the domain'),
      })
      .loose()
      .nullable()
      .describe(
        'The registration on the platform Stripe account; null when the domain is not registered. Destination charges to payout accounts use the platform registration.',
      ),
  })
  .loose();

const stripeWebhookSetupQuery = z.object({
  url: z
    .string()
    .min(1)
    .max(2048)
    .optional()
    .describe(
      'Webhook URL of this deployment (http or https, ending in /v1/webhooks/payments/stripe). Splits the EVtivity endpoints into the ones at this URL and the ones of other deployments.',
    ),
});

export function paymentRoutes(app: FastifyInstance): void {
  // ---- Site Payment Config ----

  app.get(
    '/sites/:id/payment-config',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Payments'],
        summary: 'Get payment configuration for a site',
        operationId: 'getSitePaymentConfig',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteIdParams),
        response: {
          200: itemResponse(sitePaymentConfigItem),
          404: errorWith('Payment config not found', [ERROR_CODES.PAYMENT_CONFIG_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteIdParams>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({
          error: 'No payment config for this site',
          code: 'PAYMENT_CONFIG_NOT_FOUND',
        });
        return;
      }

      const [config] = await db
        .select({
          id: sitePaymentConfigs.id,
          siteId: sitePaymentConfigs.siteId,
          payoutAccountId: sitePaymentConfigs.payoutAccountId,
          preAuthAmountCents: sitePaymentConfigs.preAuthAmountCents,
          platformFeePercent: sitePaymentConfigs.platformFeePercent,
          isEnabled: sitePaymentConfigs.isEnabled,
          payoutAccountStatus: sitePaymentConfigs.payoutAccountStatus,
          payoutAccountDetails: sitePaymentConfigs.payoutAccountDetails,
          payoutAccountCheckedAt: sitePaymentConfigs.payoutAccountCheckedAt,
          createdAt: sitePaymentConfigs.createdAt,
          updatedAt: sitePaymentConfigs.updatedAt,
        })
        .from(sitePaymentConfigs)
        .where(eq(sitePaymentConfigs.siteId, id));

      if (config == null) {
        await reply.status(404).send({
          error: 'No payment config for this site',
          code: 'PAYMENT_CONFIG_NOT_FOUND',
        });
        return;
      }
      return config;
    },
  );

  async function writeSitePaymentConfigAudit(
    request: FastifyRequest,
    siteId: string,
    before: Record<string, unknown> | null | undefined,
    after: Record<string, unknown> | null | undefined,
  ): Promise<void> {
    const actor = getAuditActor(request);
    await writeAudit(
      { table: siteAuditLog, idColumn: 'site_id' },
      {
        entityId: siteId,
        entityIdSnapshot: siteId,
        action: 'payment_config_changed',
        ...actor,
        before: before ?? null,
        after: after ?? null,
      },
      db,
      request.log,
    );
  }

  /**
   * The connected account field of the site config goes through the payout
   * account service (the only writer of the account columns): a changed id
   * forgets the old status, is read from Stripe (fail open) and revokes the
   * open onboarding links of the old account.
   */
  async function applyPayoutAccountId(
    request: FastifyRequest,
    siteId: string,
    accountId: string | null,
  ): Promise<void> {
    if (
      await setSitePayoutAccountId(
        siteId,
        accountId,
        paymentContext(request.log, getAuditActor(request)),
      )
    ) {
      await revokePayoutInvites(siteId);
    }
  }

  /**
   * Whether a site-restricted operator may link this account to the site:
   * the site holds it now, or the site's audit history shows it on the site
   * (`payment_config_changed`: the create flow or an earlier link), and no
   * site outside the operator's sites uses it.
   */
  async function payoutAccountOfSite(
    siteId: string,
    accountId: string,
    siteIds: string[],
  ): Promise<boolean> {
    const linked = await db
      .select({ siteId: sitePaymentConfigs.siteId })
      .from(sitePaymentConfigs)
      .where(eq(sitePaymentConfigs.payoutAccountId, accountId));
    if (linked.some((row) => !siteIds.includes(row.siteId))) return false;
    if (linked.some((row) => row.siteId === siteId)) return true;
    const [history] = await db
      .select({ id: siteAuditLog.id })
      .from(siteAuditLog)
      .where(
        and(
          eq(siteAuditLog.siteId, siteId),
          eq(siteAuditLog.action, 'payment_config_changed'),
          sql`${siteAuditLog.after}->>'payoutAccountId' = ${accountId}`,
        ),
      )
      .limit(1);
    return history != null;
  }

  app.put(
    '/sites/:id/payment-config',
    {
      onRequest: [authorizeSiteSettings('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Create or update payment configuration for a site',
        description:
          'Saves the hold amount, platform fee override, connected account (payoutAccountId) and switch (isEnabled) of the site. The first save of a site turns its own payment settings on, unless the body has isEnabled false: from then on holds and charges at the site use them. While isEnabled is false the company payment settings apply, and the money goes to the platform account, also with a payoutAccountId stored. A body with the removed stripeConnectedAccountId is refused with 400 VALIDATION_ERROR. With payoutAccountId omitted the account and its open onboarding link are kept; null or empty clears the account. A changed connected account ID is read from Stripe at once (payoutAccountStatus in the response) and revokes the open onboarding link. A config with a connected account that is not active still saves, but holds at the site are refused (409 PAYOUT_ACCOUNT_NOT_READY on the operator pre-auth) until the account is active.',
        operationId: 'upsertSitePaymentConfig',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteIdParams),
        body: zodSchema(upsertSitePaymentConfigBody),
        response: {
          200: itemResponse(sitePaymentConfigSaveItem),
          400: errorWith(
            'The body contains the removed stripeConnectedAccountId, or a site-restricted user sent a payoutAccountId that is not an account of this site (one the create flow or an earlier link put on the site) or that a site outside its access uses',
            [ERROR_CODES.VALIDATION_ERROR],
          ),
          403: errorWith('A site-restricted user changed the platform fee', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Site or payment config not found', [
            ERROR_CODES.SITE_NOT_FOUND,
            ERROR_CODES.PAYMENT_CONFIG_NOT_FOUND,
          ]),
          409: errorWith('The body has create true and the site has payment settings already', [
            ERROR_CODES.SITE_PAYMENT_CONFIG_EXISTS,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteIdParams>;
      const body = request.body as z.infer<typeof upsertSitePaymentConfigBody>;

      // stripeConnectedAccountId was removed in v0.1.39: refuse it rather than
      // ignore it, so a client that still sends it learns its account was not saved.
      if (body.stripeConnectedAccountId !== undefined) {
        await reply.status(400).send({
          error:
            'stripeConnectedAccountId was removed in v0.1.39. Send the account in payoutAccountId, or create or link it on the site payout account card',
          code: ERROR_CODES.VALIDATION_ERROR,
          details: {
            stripeConnectedAccountId: 'Removed in v0.1.39. Use payoutAccountId instead',
          },
        });
        return;
      }
      // Null and empty both clear the account.
      const normalizedAccountId = (value: string | null | undefined): string | null =>
        value == null || value.trim() === '' ? null : value.trim();
      // Undefined (not sent, e.g. the enabled toggle) keeps the account and
      // its open onboarding link; null or empty clears it.
      const accountId = body.payoutAccountId;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({
          error: 'No payment config for this site',
          code: 'PAYMENT_CONFIG_NOT_FOUND',
        });
        return;
      }

      // A site-restricted operator may only link a connected account the
      // payout account flows produced for this site (the create flow, or an
      // id an operator linked to it before: the site's own account history)
      // and that no site outside its access uses. Otherwise it could route
      // this site's payments to, or read the status of, another account
      // (P11). Every refused id gets the same answer.
      const requestedAccountId = normalizedAccountId(accountId);
      if (
        siteIds != null &&
        requestedAccountId != null &&
        !(await payoutAccountOfSite(id, requestedAccountId, siteIds))
      ) {
        await reply.status(400).send({
          error: 'The payout account is not a payout account of this site',
          code: ERROR_CODES.VALIDATION_ERROR,
          details: { payoutAccountId: 'Not a payout account of this site' },
        });
        return;
      }

      // The siteIds filter above only guards non-all-access operators.
      // All-site-access admins still need an explicit site existence check
      // so the INSERT below cannot create a row with a dangling siteId FK.
      const [siteRow] = await db.select({ id: sites.id }).from(sites).where(eq(sites.id, id));
      if (siteRow == null) {
        await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
        return;
      }

      const [existing] = await db
        .select()
        .from(sitePaymentConfigs)
        .where(eq(sitePaymentConfigs.siteId, id));

      const alreadyExists = {
        error: 'Another person has just saved payment settings for this site; nothing was saved',
        code: 'SITE_PAYMENT_CONFIG_EXISTS',
      };
      if (body.create === true && existing != null) {
        await reply.status(409).send(alreadyExists);
        return;
      }

      // The platform fee is the platform's share of the site's destination
      // charges: only a user with access to every site changes it. A
      // restricted user's save that sends the stored value passes.
      const storedFee =
        existing?.platformFeePercent != null ? Number(existing.platformFeePercent) : null;
      if (
        siteIds != null &&
        body.platformFeePercent !== undefined &&
        body.platformFeePercent !== storedFee
      ) {
        await reply.status(403).send({
          error: 'Only a user with access to every site changes the platform fee',
          code: 'INSUFFICIENT_PERMISSIONS',
        });
        return;
      }

      // Only what was sent is written: a site-restricted save must not put back a value
      // another user changed meanwhile.
      const sent = {
        // Omitted fields keep their stored value (the enabled toggle
        // sends only isEnabled); an explicit null fee clears the override.
        ...(body.isEnabled !== undefined && { isEnabled: body.isEnabled }),
        ...(body.preAuthAmountCents !== undefined && {
          preAuthAmountCents: body.preAuthAmountCents,
        }),
        // A site-restricted save never writes the fee, even the value it
        // checked above: an all-site change committed in between would
        // otherwise be put back.
        ...(siteIds == null &&
          body.platformFeePercent !== undefined && {
            platformFeePercent:
              body.platformFeePercent != null ? String(body.platformFeePercent) : null,
          }),
        updatedAt: new Date(),
      };

      let stored: typeof sitePaymentConfigs.$inferSelect | undefined = existing;
      // A first save turns the site's own settings on: a payout account that waited for a second
      // step would leave the money with the platform account.
      let created: typeof sitePaymentConfigs.$inferSelect | undefined;
      if (stored == null) {
        try {
          [created] = await db
            .insert(sitePaymentConfigs)
            .values({
              siteId: id,
              preAuthAmountCents: body.preAuthAmountCents ?? (await companyPreAuthAmountCents()),
              platformFeePercent:
                body.platformFeePercent != null ? String(body.platformFeePercent) : null,
              isEnabled: body.isEnabled ?? true,
            })
            .onConflictDoNothing({ target: sitePaymentConfigs.siteId })
            .returning();
        } catch (err) {
          // Pre-check is non-transactional, so the site can be deleted between
          // the check and this INSERT. Map the FK violation back to 404.
          if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
            await reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
            return;
          }
          throw err;
        }
        if (created == null) {
          // Another first save got there meanwhile (the insert decides, not the read above).
          if (body.create === true) {
            await reply.status(409).send(alreadyExists);
            return;
          }
          // Without the marker this one adds what it sent to that row.
          [stored] = await db
            .select()
            .from(sitePaymentConfigs)
            .where(eq(sitePaymentConfigs.siteId, id));
        }
      }

      if (created == null) {
        await db.update(sitePaymentConfigs).set(sent).where(eq(sitePaymentConfigs.siteId, id));
        if (accountId !== undefined) {
          await applyPayoutAccountId(request, id, normalizedAccountId(accountId));
        }
        clearPaymentCaches();
        const [updated] = await db
          .select()
          .from(sitePaymentConfigs)
          .where(eq(sitePaymentConfigs.siteId, id));
        await writeSitePaymentConfigAudit(request, id, stored, updated);
        return { ...updated, ...(await holdFeeCheck(id, updated?.preAuthAmountCents ?? 0)) };
      }

      const newAccountId = normalizedAccountId(accountId);
      if (newAccountId != null) {
        await applyPayoutAccountId(request, id, newAccountId);
        [created] = await db
          .select()
          .from(sitePaymentConfigs)
          .where(eq(sitePaymentConfigs.siteId, id));
      }
      clearPaymentCaches();
      await writeSitePaymentConfigAudit(request, id, null, created);
      return { ...created, ...(await holdFeeCheck(id, created?.preAuthAmountCents ?? 0)) };
    },
  );

  app.delete(
    '/sites/:id/payment-config',
    {
      onRequest: [authorizeSiteSettings('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Delete payment configuration for a site',
        description:
          'Deletes the site payment configuration with its connected account, and revokes the open payout onboarding links of the site. A configuration that payments were made with cannot be deleted (409 SITE_PAYMENT_CONFIG_IN_USE): disable it instead (isEnabled false).',
        operationId: 'deleteSitePaymentConfig',
        security: [{ bearerAuth: [] }],
        params: zodSchema(siteIdParams),
        response: {
          200: successResponse,
          403: errorWith('A site-restricted user deleted a config with a platform fee', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Payment config not found', [ERROR_CODES.PAYMENT_CONFIG_NOT_FOUND]),
          409: errorWith('Payments were made with this config', [
            ERROR_CODES.SITE_PAYMENT_CONFIG_IN_USE,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof siteIdParams>;

      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (!siteInScope(siteIds, id)) {
        await reply.status(404).send({
          error: 'No payment config for this site',
          code: 'PAYMENT_CONFIG_NOT_FOUND',
        });
        return;
      }

      // Deleting the config drops its platform fee override, which only an
      // all-site user changes: a site-restricted user's
      // delete matches only a config without one, in the same statement, so
      // an override set meanwhile is never dropped.
      let deleted;
      try {
        [deleted] = await db
          .delete(sitePaymentConfigs)
          .where(
            and(
              eq(sitePaymentConfigs.siteId, id),
              siteIds != null ? isNull(sitePaymentConfigs.platformFeePercent) : undefined,
            ),
          )
          .returning();
      } catch (err) {
        // payment_records.site_payment_config_id references this row with no
        // cascade: a config payments were made with is kept for their history.
        if (pgErrorCode(err) === PG_FOREIGN_KEY_VIOLATION) {
          await reply.status(409).send({
            error:
              "This site's payment configuration has payments and cannot be deleted. Disable it instead.",
            code: 'SITE_PAYMENT_CONFIG_IN_USE',
          });
          return;
        }
        throw err;
      }

      if (deleted == null && siteIds != null) {
        const [kept] = await db
          .select({ platformFeePercent: sitePaymentConfigs.platformFeePercent })
          .from(sitePaymentConfigs)
          .where(eq(sitePaymentConfigs.siteId, id));
        if (kept?.platformFeePercent != null) {
          await reply.status(403).send({
            error: 'Only a user with access to every site changes the platform fee',
            code: 'INSUFFICIENT_PERMISSIONS',
          });
          return;
        }
      }

      if (deleted == null) {
        await reply.status(404).send({
          error: 'No payment config for this site',
          code: 'PAYMENT_CONFIG_NOT_FOUND',
        });
        return;
      }
      // The connected account went with the config, so its open onboarding
      // links must not stay usable (as when the account id changes).
      await revokePayoutInvites(id);
      clearPaymentCaches();
      await writeSitePaymentConfigAudit(request, id, deleted, null);
      return { success: true };
    },
  );

  // ---- System Stripe Settings ----

  app.get(
    '/settings/stripe',
    {
      onRequest: [authorize('settings.payment:read')],
      schema: {
        tags: ['Payments'],
        summary: 'Get system Stripe settings',
        description:
          'Returns the Stripe settings and whether each secret is stored. The secret key and the webhook signing secrets are never returned: they are null, and each `*Configured` flag says whether one is stored.',
        operationId: 'getStripeSettings',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(stripeSettingsResponse),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      // Push the stripe.* prefix filter to Postgres so the admin Settings
      // page doesn't drag the entire settings table over the wire just to
      // pick a few keys. Stored secrets are never returned (case 759): null,
      // and a Configured flag says whether each one is stored.
      const rows = await db.select().from(settings).where(like(settings.key, 'stripe.%'));
      const map = new Map<string, unknown>();
      for (const row of rows) {
        map.set(row.key, row.value);
      }
      const stored = (key: string): boolean => isStoredSecret(map.get(key));
      return {
        publishableKey: map.get('stripe.publishableKey') ?? null,
        secretKey: null,
        secretKeyConfigured: stored('stripe.secretKeyEnc'),
        webhookSecret: null,
        webhookSecretConfigured: stored('stripe.webhookSecretEnc'),
        connectWebhookSecret: null,
        connectWebhookSecretConfigured: stored('stripe.connectWebhookSecretEnc'),
      };
    },
  );

  app.put(
    '/settings/stripe',
    {
      onRequest: [authorize('settings.payment:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Update system Stripe settings',
        description:
          'Updates the given Stripe settings. Secrets (secretKey, webhookSecret, connectWebhookSecret) are stored encrypted; an omitted field keeps its value and an empty string clears it. Saving does not select Stripe for new payments, and the pre-authorization amount and platform fee are set with PUT /v1/settings/payments.',
        operationId: 'updateStripeSettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(updateStripeSettingsBody),
        response: {
          200: successResponse,
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof updateStripeSettingsBody>;
      const encryptionKey = getEncryptionKey();

      const pairs: Array<{ key: string; value: unknown }> = [];
      // Secrets: omitted keeps the stored value, empty clears it.
      const secret = (value: string): string =>
        value === '' ? '' : encryptString(value, encryptionKey);

      if (body.secretKey !== undefined) {
        pairs.push({ key: 'stripe.secretKeyEnc', value: secret(body.secretKey) });
      }
      if (body.publishableKey != null) {
        pairs.push({ key: 'stripe.publishableKey', value: body.publishableKey });
      }
      if (body.webhookSecret !== undefined) {
        pairs.push({ key: 'stripe.webhookSecretEnc', value: secret(body.webhookSecret) });
      }
      if (body.connectWebhookSecret !== undefined) {
        pairs.push({
          key: 'stripe.connectWebhookSecretEnc',
          value: secret(body.connectWebhookSecret),
        });
      }
      await writePaymentSettings(request, pairs);

      return { success: true };
    },
  );

  // ---- Stripe Connection Test ----

  app.post(
    '/settings/stripe/test',
    {
      onRequest: [authorize('settings.payment:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Test Stripe API connection',
        operationId: 'testStripeConnection',
        security: [{ bearerAuth: [] }],
        response: {
          200: successResponse,
          400: errorWith('Bad request', [
            ERROR_CODES.PAYMENT_PROVIDER_CONNECTION_FAILED,
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
          ]),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      try {
        const provider = await paymentRegistry.getPaymentProvider('stripe');
        await provider.testConnection();
        return { success: true };
      } catch (err: unknown) {
        if (err instanceof PaymentProviderNotConfiguredError) {
          await reply.status(400).send({
            error: 'Stripe is not configured',
            code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          });
          return;
        }
        const message = err instanceof Error ? err.message : 'Connection failed';
        await reply.status(400).send({
          error: message,
          code: 'PAYMENT_PROVIDER_CONNECTION_FAILED',
        });
        return;
      }
    },
  );

  // ---- Stripe Webhook Setup ----

  app.get(
    '/settings/stripe/webhook',
    {
      onRequest: [authorize('settings.payment:read')],
      schema: {
        tags: ['Payments'],
        summary: 'Get the Stripe webhook setup',
        description:
          'Lists the webhook endpoints EVtivity created in the Stripe account (marked with metadata evtivity_scope), whether the platform and Connect signing secrets are stored, and the events and API version a new registration uses. With url, endpoints holds the ones at that URL and otherEndpoints the ones of other EVtivity deployments sharing the Stripe account.',
        operationId: 'getStripeWebhookSetup',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(stripeWebhookSetupQuery),
        response: {
          200: itemResponse(stripeWebhookSetupResponse),
          400: errorWith('Invalid URL, or Stripe is not configured or refused the call', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
            ERROR_CODES.PAYMENT_PROVIDER_PERMISSION_MISSING,
            ERROR_CODES.PAYMENT_PROVIDER_CONNECTION_FAILED,
          ]),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const query = request.query as z.infer<typeof stripeWebhookSetupQuery>;
      let url: string | undefined;
      if (query.url !== undefined) {
        const checked = checkPaymentWebhookLookupUrl(query.url, 'stripe');
        if (!checked.ok) {
          await reply.status(400).send({
            error: 'Invalid webhook URL',
            code: 'VALIDATION_ERROR',
            details: { url: checked.problem },
          });
          return;
        }
        url = checked.url;
      }
      let endpoints: WebhookEndpointInfo[];
      try {
        const provider = await paymentRegistry.getPaymentProvider('stripe');
        endpoints = await listProviderWebhooks(provider);
      } catch (err) {
        await sendStripeSetupError(request, reply, err, 'webhook setup');
        return;
      }
      const rows = await db
        .select({ key: settings.key, value: settings.value })
        .from(settings)
        .where(
          inArray(settings.key, ['stripe.webhookSecretEnc', 'stripe.connectWebhookSecretEnc']),
        );
      const stored = (key: string): boolean =>
        rows.some((row) => row.key === key && typeof row.value === 'string' && row.value !== '');
      return {
        ...splitWebhookEndpoints(endpoints, url),
        platformSecretConfigured: stored('stripe.webhookSecretEnc'),
        connectSecretConfigured: stored('stripe.connectWebhookSecretEnc'),
        events: { platform: [...STRIPE_PLATFORM_EVENTS], connect: [...STRIPE_CONNECT_EVENTS] },
        apiVersion: STRIPE_WEBHOOK_API_VERSION,
      };
    },
  );

  app.post(
    '/settings/stripe/webhook',
    {
      onRequest: [authorize('settings.payment:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Create the Stripe webhooks',
        description:
          'Creates two webhook endpoints in the Stripe account at the given URL: the platform endpoint (payment_intent.payment_failed, charge.refunded, refund.updated, refund.failed, charge.dispute.created) and the Connect endpoint (account.updated of connected accounts), and stores their signing secrets encrypted (stripe.webhookSecretEnc, stripe.connectWebhookSecretEnc). The URL must be https and end in exactly /v1/webhooks/payments/stripe. Existing EVtivity endpoints at the same URL (same origin and path) are replaced only with replace: true (deleted after the new ones exist). EVtivity endpoints of other deployments sharing the Stripe account (another URL) are never deleted; the 409 lists them in otherEndpoints. The signing secrets are never returned: GET /v1/settings/stripe says only whether each one is stored (webhookSecretConfigured, connectWebhookSecretConfigured).',
        operationId: 'createStripeWebhook',
        security: [{ bearerAuth: [] }],
        body: zodSchema(createStripeWebhookBody),
        response: {
          200: itemResponse(stripeWebhookRegistrationResponse),
          400: errorWith('Invalid URL, or Stripe is not configured or refused the call', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
            ERROR_CODES.PAYMENT_PROVIDER_PERMISSION_MISSING,
            ERROR_CODES.PAYMENT_PROVIDER_CONNECTION_FAILED,
          ]),
          409: itemResponse(webhookExistsResponse),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof createStripeWebhookBody>;
      const checked = checkPaymentWebhookUrl(body.url, 'stripe');
      if (!checked.ok) {
        await reply.status(400).send({
          error: 'Invalid webhook URL',
          code: 'VALIDATION_ERROR',
          details: { url: checked.problem },
        });
        return;
      }

      let registration: WebhookRegistration;
      try {
        const provider = await paymentRegistry.getPaymentProvider('stripe');
        registration = await registerProviderWebhook(provider, {
          url: checked.url,
          replace: body.replace,
        });
      } catch (err) {
        if (err instanceof WebhookExistsError) {
          await reply.status(409).send({
            error: 'An EVtivity webhook already exists for this provider',
            code: 'PAYMENT_WEBHOOK_EXISTS',
            endpoints: err.endpoints,
            otherEndpoints: err.otherEndpoints,
          });
          return;
        }
        await sendStripeSetupError(request, reply, err, 'webhook setup');
        return;
      }

      const encryptionKey = getEncryptionKey();
      const pairs = registration.settings.map(({ key, value, secret }) => ({
        key,
        value: secret ? encryptString(String(value), encryptionKey) : value,
      }));
      try {
        await writePaymentSettings(request, pairs);
      } catch (err) {
        // The endpoints exist in Stripe without stored secrets. Creating the
        // webhook again with replace finds and replaces them.
        request.log.error(
          { err, endpoints: registration.endpoints.map((e) => e.id) },
          'Stripe webhook endpoints created but their signing secrets could not be stored',
        );
        throw err;
      }
      request.log.info(
        { endpoints: registration.endpoints.map((e) => e.id), replace: body.replace },
        'Stripe webhook endpoints created',
      );
      return { endpoints: registration.endpoints };
    },
  );

  // ---- Stripe Payment Method Domain ----

  app.get(
    '/settings/stripe/payment-method-domain',
    {
      onRequest: [authorize('settings.payment:read')],
      schema: {
        tags: ['Payments'],
        summary: 'Get the Stripe payment method domain of the portal',
        description:
          'Reads the registration of the portal domain (the hostname of the portal URL: Settings > Company > Portal URL, else PORTAL_URL) in the Stripe account, which Apple Pay and Google Pay need on the guest checkout, with the status of each wallet. Stripe is not called when the portal URL is not a public https URL (domain null).',
        operationId: 'getStripePaymentMethodDomain',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(stripePaymentMethodDomainResponse),
          400: errorWith('Stripe is not configured or refused the call', [
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
            ERROR_CODES.PAYMENT_PROVIDER_PERMISSION_MISSING,
            ERROR_CODES.PAYMENT_PROVIDER_CONNECTION_FAILED,
          ]),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const portal = await portalUrl();
      const domain = portalWalletDomain(portal);
      if (domain == null) return { portalUrl: portal, domain, registration: null };
      try {
        const provider = await paymentRegistry.getPaymentProvider('stripe');
        const registration = await getProviderPaymentMethodDomain(provider, domain);
        return { portalUrl: portal, domain, registration };
      } catch (err) {
        await sendStripeSetupError(request, reply, err, 'payment method domain');
        return;
      }
    },
  );

  app.post(
    '/settings/stripe/payment-method-domain',
    {
      onRequest: [authorize('settings.payment:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Register the portal domain with Stripe',
        description:
          'Registers the portal domain (the hostname of the portal URL: Settings > Company > Portal URL, else PORTAL_URL) as a payment method domain in the Stripe account, so Apple Pay and Google Pay show on the guest checkout. An existing registration is enabled when disabled, or else checked again by Stripe (validate). Only the platform account is registered: holds to payout accounts are destination charges, which use it. Registrations of other domains are never changed. A restricted key needs the Payment Method Domains write permission.',
        operationId: 'registerStripePaymentMethodDomain',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(stripePaymentMethodDomainResponse),
          400: errorWith(
            'The portal URL is not a public https URL, or Stripe is not configured or refused the call',
            [
              ERROR_CODES.VALIDATION_ERROR,
              ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
              ERROR_CODES.PAYMENT_PROVIDER_PERMISSION_MISSING,
              ERROR_CODES.PAYMENT_PROVIDER_CONNECTION_FAILED,
            ],
          ),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const portal = await portalUrl();
      const domain = portalWalletDomain(portal);
      if (domain == null) {
        await reply.status(400).send({
          error: 'The portal URL is not a public https URL',
          code: 'VALIDATION_ERROR',
          details: { portalUrl: 'Stripe verifies only a public https domain' },
        });
        return;
      }
      let before: PaymentMethodDomainStatus | null;
      let registration: PaymentMethodDomainStatus;
      try {
        const provider = await paymentRegistry.getPaymentProvider('stripe');
        before = await getProviderPaymentMethodDomain(provider, domain);
        registration = await registerProviderPaymentMethodDomain(provider, domain);
      } catch (err) {
        await sendStripeSetupError(request, reply, err, 'payment method domain registration');
        return;
      }
      // A check of a registration Stripe reports unchanged writes no audit row.
      if (isDeepStrictEqual(before, registration)) {
        request.log.info(
          { domain, id: registration.id },
          'Stripe payment method domain checked, unchanged',
        );
        return { portalUrl: portal, domain, registration };
      }
      await writeAudit(
        { table: settingAuditLog, idColumn: 'setting_key' },
        {
          entityId: STRIPE_PAYMENT_METHOD_DOMAIN_AUDIT_KEY,
          entityIdSnapshot: STRIPE_PAYMENT_METHOD_DOMAIN_AUDIT_KEY,
          action: 'updated',
          ...getAuditActor(request),
          before: { key: STRIPE_PAYMENT_METHOD_DOMAIN_AUDIT_KEY, value: before },
          after: { key: STRIPE_PAYMENT_METHOD_DOMAIN_AUDIT_KEY, value: registration },
        },
        db,
        request.log,
      );
      request.log.info(
        { domain, id: registration.id, created: before == null },
        'Stripe payment method domain registered',
      );
      return { portalUrl: portal, domain, registration };
    },
  );

  // ---- All Site Payment Configs ----

  app.get(
    '/sites/payment-configs',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Payments'],
        summary: 'List all site payment configurations',
        operationId: 'listSitePaymentConfigs',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(sitePaymentConfigItem) },
      },
    },
    async (request) => {
      const { userId } = request.user as { userId: string };
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return [];
      if (siteIds != null) {
        return db
          .select()
          .from(sitePaymentConfigs)
          .where(inArray(sitePaymentConfigs.siteId, siteIds));
      }
      return db.select().from(sitePaymentConfigs);
    },
  );

  // ---- Driver Payment Methods ----

  app.get(
    '/drivers/:id/payment-methods',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Payments'],
        summary: 'List payment methods for a driver',
        operationId: 'listDriverPaymentMethods',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverIdParams),
        response: { 200: arrayResponse(driverPaymentMethodItem) },
      },
    },
    async (request) => {
      const { id } = request.params as z.infer<typeof driverIdParams>;
      return db.select().from(driverPaymentMethods).where(eq(driverPaymentMethods.driverId, id));
    },
  );

  app.post(
    '/drivers/:id/payment-methods/setup-intent',
    {
      onRequest: [authorizeDriverAccounts('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Create a Stripe setup intent for a driver',
        operationId: 'createDriverSetupIntent',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverIdParams),
        response: {
          200: itemResponse(setupIntentResponse),
          400: errorWith('Stripe not configured', [ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED]),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverIdParams>;
      const result = await startDriverMethodSetup(
        { driverId: id, channel: 'web' },
        paymentContext(request.log, getAuditActor(request)),
      );
      if (result.status === 'driver_not_found') {
        await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
        return;
      }
      if (result.status === 'not_configured') {
        await reply.status(400).send({
          error: 'No payment provider configured',
          code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
        });
        return;
      }
      if (result.status === 'failed') {
        await reply.status(400).send({
          error: `The payment provider rejected the request: ${result.reason}`,
          code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
        });
        return;
      }
      const session = result.session as { clientSecret?: unknown; publishableKey?: unknown };
      return {
        provider: result.providerId,
        clientSecret: typeof session.clientSecret === 'string' ? session.clientSecret : null,
        customerId: result.customerId,
        publishableKey: typeof session.publishableKey === 'string' ? session.publishableKey : '',
        session: result.session,
      };
    },
  );

  app.post(
    '/drivers/:id/payment-methods',
    {
      onRequest: [authorizeDriverAccounts('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Save a payment method for a driver',
        operationId: 'createDriverPaymentMethod',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverIdParams),
        body: zodSchema(savePaymentMethodBody),
        response: {
          201: itemResponse(driverPaymentMethodItem),
          400: errorWith('Payment provider not configured', [
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
          ]),
          403: errorWith('Method not attached to the customer', [ERROR_CODES.FORBIDDEN]),
          404: errorWith('Driver not found', [ERROR_CODES.DRIVER_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverIdParams>;
      const body = request.body as z.infer<typeof savePaymentMethodBody>;
      // The operator adds a card for the driver: a driver without a customer
      // takes the customer of the setup; the provider checks the method is
      // attached to it.
      const result = await saveDriverMethod(
        {
          driverId: id,
          customerId: body.stripeCustomerId,
          methodId: body.stripePaymentMethodId,
          adoptCustomer: true,
        },
        paymentContext(request.log, getAuditActor(request)),
      );
      switch (result.status) {
        case 'saved':
          await reply.status(201).send(result.method);
          return;
        case 'driver_not_found':
          await reply.status(404).send({ error: 'Driver not found', code: 'DRIVER_NOT_FOUND' });
          return;
        case 'forbidden':
          await reply.status(403).send({ error: 'Forbidden', code: 'FORBIDDEN' });
          return;
        case 'not_initialized':
        case 'not_configured':
          await reply.status(400).send({
            error: 'No payment provider configured',
            code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          });
          return;
        case 'verify_failed':
          await reply.status(400).send({
            error: 'Could not verify payment method',
            code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          });
          return;
      }
    },
  );

  app.post(
    '/drivers/:id/payment-methods/setup/submit',
    {
      onRequest: [authorizeDriverAccounts('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Submit a card collected for a driver by the payment provider card UI',
        description:
          "Saves the card the active provider's card UI collected after POST /v1/drivers/{id}/payment-methods/setup-intent. The customer is the driver's own at that provider (created when the driver has none). Returns 201 with the saved method, or 200 with an action (3D Secure, test provider challenge) whose result goes to setup/details. A card that can ask for 3D Secure (Adyen) needs browser: the issuer returns the operator to CSMS_URL/payments/return?flow=method&provider=&attemptId=&driverId=, and browser.origin must be the CSMS_URL origin (else 400 VALIDATION_ERROR). A refused card is 400 PAYMENT_FAILED with details.reason. The same attemptId returns the same method.",
        operationId: 'submitDriverPaymentMethodSetup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverIdParams),
        body: zodSchema(setupSubmitBody),
        response: setupStepResponses(driverPaymentMethodItem),
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverIdParams>;
      const body = request.body as z.infer<typeof setupSubmitBody>;
      // The dashboard's 3DS return page posts the redirect result to
      // setup/details with the driver, provider and attemptId from its query.
      const browser =
        body.browser != null
          ? shopperBrowserContext(body.browser, apiConfig.CSMS_URL, '/payments/return', {
              flow: 'method',
              provider: body.provider,
              attemptId: body.attemptId,
              driverId: id,
            })
          : undefined;
      if (browser === null) {
        await reply.status(400).send(originMismatchError(apiConfig.CSMS_URL));
        return;
      }
      // The operator adds a card for the driver: a driver without a customer
      // at the provider gets one, as on the Stripe save route.
      const outcome = await submitDriverMethodSetup(
        {
          driverId: id,
          providerId: body.provider,
          attemptId: body.attemptId,
          payload: body.payload,
          ...(browser != null ? { browser } : {}),
          adoptCustomer: true,
        },
        paymentContext(request.log, getAuditActor(request)),
      );
      await sendSetupStepOutcome(reply, outcome, (method) => method);
    },
  );

  app.post(
    '/drivers/:id/payment-methods/setup/details',
    {
      onRequest: [authorizeDriverAccounts('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Continue a card setup for a driver after a client action',
        description:
          'Sends the result of the action setup/submit returned (3D Secure, test provider challenge) with the same attemptId. Returns 201 with the saved method, 200 with a further action, or 400 PAYMENT_FAILED when the card is refused.',
        operationId: 'continueDriverPaymentMethodSetup',
        security: [{ bearerAuth: [] }],
        params: zodSchema(driverIdParams),
        body: zodSchema(setupDetailsBody),
        response: setupStepResponses(driverPaymentMethodItem),
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof driverIdParams>;
      const body = request.body as z.infer<typeof setupDetailsBody>;
      const outcome = await continueDriverMethodSetup(
        {
          driverId: id,
          providerId: body.provider,
          attemptId: body.attemptId,
          details: body.details,
        },
        paymentContext(request.log, getAuditActor(request)),
      );
      await sendSetupStepOutcome(reply, outcome, (method) => method);
    },
  );

  app.delete(
    '/drivers/:id/payment-methods/:pmId',
    {
      onRequest: [authorizeDriverAccounts('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Delete a payment method for a driver',
        operationId: 'deleteDriverPaymentMethod',
        security: [{ bearerAuth: [] }],
        params: zodSchema(paymentMethodParams),
        response: {
          200: successResponse,
          404: errorWith('Payment method not found', [ERROR_CODES.PAYMENT_METHOD_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, pmId } = request.params as z.infer<typeof paymentMethodParams>;
      const result = await removeDriverMethod(
        { driverId: id, methodRowId: pmId, blockWhenInUse: false },
        paymentContext(request.log, getAuditActor(request)),
      );
      if (result.status === 'not_found') {
        await reply.status(404).send({
          error: 'Payment method not found',
          code: 'PAYMENT_METHOD_NOT_FOUND',
        });
        return;
      }
      return { success: true };
    },
  );

  app.patch(
    '/drivers/:id/payment-methods/:pmId/default',
    {
      onRequest: [authorizeDriverAccounts('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Set a payment method as default for a driver',
        operationId: 'setDefaultDriverPaymentMethod',
        security: [{ bearerAuth: [] }],
        params: zodSchema(paymentMethodParams),
        response: {
          200: itemResponse(driverPaymentMethodItem),
          404: errorWith('Payment method not found', [ERROR_CODES.PAYMENT_METHOD_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id, pmId } = request.params as z.infer<typeof paymentMethodParams>;
      const updated = await setDefaultDriverMethod(
        id,
        pmId,
        paymentContext(request.log, getAuditActor(request)),
      );
      if (updated == null) {
        await reply.status(404).send({
          error: 'Payment method not found',
          code: 'PAYMENT_METHOD_NOT_FOUND',
        });
        return;
      }
      return updated;
    },
  );

  // ---- Session Payments ----

  /**
   * Whether the operator may act on the session's payment: the session
   * happened at a site the operator has access to (charging_sessions.site_id). An unknown session is
   * not accessible, so a foreign and an unknown session get the same answer
   * (the route's own not-found code, before any payment state).
   */
  async function sessionAccessible(userId: string, sessionId: string): Promise<boolean> {
    const [row] = await db
      .select({ siteId: chargingSessions.siteId })
      .from(chargingSessions)
      .where(eq(chargingSessions.id, sessionId));
    if (row == null) return false;
    return userCanAccessSite(userId, row.siteId);
  }

  /**
   * Whether the operator may act on a payment: one made at their sites (a session's or a
   * reservation's station). A payment that does not exist answers in the service.
   */
  async function paymentAccessible(userId: string, id: number): Promise<boolean> {
    const siteIds = await getUserSiteIds(userId);
    if (siteIds == null) return true;
    const [row] = await db
      .select({ id: paymentRecords.id })
      .from(paymentRecords)
      .where(and(eq(paymentRecords.id, id), paymentRecordsAtSites(siteIds)));
    return row != null;
  }

  app.post(
    '/sessions/:id/pre-authorize',
    {
      onRequest: [authorizeDriverAccounts('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Pre-authorize a payment for a charging session',
        operationId: 'preAuthorizeSessionPayment',
        security: [{ bearerAuth: [] }],
        params: zodSchema(sessionIdParams),
        body: zodSchema(preAuthorizeBody),
        response: {
          200: itemResponse(paymentRecordItem),
          400: itemResponse(preAuthFailedResponse),
          404: errorWith('Resource not found', [
            ERROR_CODES.PAYMENT_METHOD_NOT_FOUND,
            ERROR_CODES.SESSION_NOT_FOUND,
          ]),
          409: itemResponse(
            preAuthFailedResponse.describe(
              'PAYOUT_ACCOUNT_NOT_READY: the payout account of the site cannot receive payments yet (not active in Stripe); no hold was placed and a failed payment record was written',
            ),
          ),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof sessionIdParams>;
      const body = request.body as z.infer<typeof preAuthorizeBody>;

      const [session] = await db
        .select({
          id: chargingSessions.id,
          driverId: chargingSessions.driverId,
          // The site the session happened at: its payout account takes the hold.
          siteId: chargingSessions.siteId,
        })
        .from(chargingSessions)
        .where(eq(chargingSessions.id, id));
      // A session at a site outside the operator's access answers like a
      // missing one, before any payment state (P11).
      const { userId } = request.user as JwtPayload;
      if (session == null || !(await userCanAccessSite(userId, session.siteId))) {
        await reply.status(404).send({ error: 'Session not found', code: 'SESSION_NOT_FOUND' });
        return;
      }

      // Same key as the portal start and the OCPP gate (preauth_<sessionId>,
      // P7): a retried request, or a pre-auth after the gate already placed
      // one, returns the existing record instead of a second hold.
      const outcome = await authorizeSessionHold(
        {
          sessionId: session.id,
          driverId: session.driverId,
          methodRowId: body.paymentMethodId,
          siteId: session.siteId,
          ...(body.amountCents != null ? { amountCents: body.amountCents } : {}),
          trigger: 'operator',
        },
        paymentContext(request.log, getAuditActor(request)),
      );
      const recordOf = async (recordId: number | null): Promise<unknown> => {
        if (recordId == null) return null;
        const [row] = await db.select().from(paymentRecords).where(eq(paymentRecords.id, recordId));
        return paymentReply(request, row);
      };
      switch (outcome.outcome) {
        case 'authorized':
          return recordOf(outcome.paymentRecordId);
        case 'exists': {
          const existing = await recordOf(outcome.paymentRecordId);
          if (outcome.status === 'pre_authorized') return existing;
          await reply.status(400).send({
            error: 'The session already has a payment record',
            code: 'PRE_AUTH_FAILED',
            paymentRecord: existing,
          });
          return;
        }
        case 'declined': {
          const [record] =
            outcome.paymentRecordId != null
              ? await db
                  .select()
                  .from(paymentRecords)
                  .where(eq(paymentRecords.id, outcome.paymentRecordId))
              : await db.select().from(paymentRecords).where(eq(paymentRecords.sessionId, id));
          if (outcome.code === 'payout_account_not_ready') {
            await reply.status(409).send({
              error: "The site's payout account cannot receive payments yet",
              code: 'PAYOUT_ACCOUNT_NOT_READY',
              paymentRecord: await paymentReply(request, record),
            });
            return;
          }
          await reply.status(400).send({
            error: outcome.reason,
            code: 'PRE_AUTH_FAILED',
            paymentRecord: await paymentReply(request, record),
          });
          return;
        }
        case 'no_method':
          await reply.status(404).send({
            error: 'Payment method not found',
            code: 'PAYMENT_METHOD_NOT_FOUND',
          });
          return;
        case 'not_configured':
          // The 400 body of this route carries the payment record (none here).
          await reply.status(400).send({
            error: 'No payment provider configured',
            code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
            paymentRecord: null,
          });
          return;
        case 'record_failed':
          // The hold was cancelled again; the global handler answers 500.
          throw new Error(`Failed to record the pre-authorization: ${outcome.reason}`);
      }
    },
  );

  app.post(
    '/sessions/:id/capture',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Capture a pre-authorized payment for a session',
        description:
          'Captures a previously pre-authorized PaymentIntent in Stripe up to the supplied amount and updates the payment record to captured. When the requested amount is zero, the PaymentIntent is cancelled instead. Returns 404 NO_PRE_AUTH without a held payment, 409 PAYMENT_CAPTURE_REFUSED when the provider refuses, 409 SESSION_ON_INVOICE for a capture of a session on an invoice (a cancel stays possible), 409 PAYMENT_REQUEST_NOT_SETTLED while an earlier capture nobody can look up waits for POST /v1/payments/{id}/settle-request, and 503 PAYMENT_CAPTURE_NOT_CONFIRMED when it does not answer.',
        operationId: 'captureSessionPayment',
        security: [{ bearerAuth: [] }],
        params: zodSchema(sessionIdParams),
        body: zodSchema(captureBody),
        response: {
          200: itemResponse(paymentRecordItem),
          400: errorWith('Bad request', [
            ERROR_CODES.MISSING_PAYMENT_INTENT,
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('No pre auth', [ERROR_CODES.NO_PRE_AUTH]),
          409: errorWith(
            'The payment provider refused, the session is on an invoice, or an earlier request waits for an operator; the held amount did not change',
            [
              ERROR_CODES.PAYMENT_CAPTURE_REFUSED,
              ERROR_CODES.SESSION_ON_INVOICE,
              ERROR_CODES.PAYMENT_REQUEST_NOT_SETTLED,
            ],
          ),
          503: errorWith('The payment provider did not answer', [
            ERROR_CODES.PAYMENT_CAPTURE_NOT_CONFIRMED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof sessionIdParams>;
      const body = request.body as z.infer<typeof captureBody>;
      const { userId } = request.user as JwtPayload;
      // Site access first, before any payment-state answer: a session at a
      // site outside the operator's access answers like one with no hold.
      if (!(await sessionAccessible(userId, id))) {
        await reply.status(404).send({
          error: 'No pre-authorized payment for this session',
          code: 'NO_PRE_AUTH',
        });
        return;
      }
      // The session's final cost when no amount is given; a 0 amount cancels
      // the hold. The platform fee is a percent of the net amount captured.
      const outcome = await captureSessionHold(
        { sessionId: id, ...(body.amountCents != null ? { amountCents: body.amountCents } : {}) },
        paymentContext(request.log, getAuditActor(request)),
      );
      switch (outcome.status) {
        case 'no_hold':
          await reply.status(404).send({
            error: 'No pre-authorized payment for this session',
            code: 'NO_PRE_AUTH',
          });
          return;
        case 'missing_payment_id':
          await reply.status(400).send({
            error: 'Payment intent missing',
            code: 'MISSING_PAYMENT_INTENT',
          });
          return;
        case 'not_configured':
          await reply.status(400).send({
            error: 'No payment provider configured',
            code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          });
          return;
        case 'exceeds_hold':
          await reply.status(400).send({
            error: `The capture is above the held amount (${String(outcome.holdCents)} cents)`,
            code: 'VALIDATION_ERROR',
            details: { amountCents: 'Above the held amount' },
          });
          return;
        case 'on_invoice':
          await reply.status(409).send(SESSION_ON_INVOICE);
          return;
        case 'not_settled':
          await reply.status(409).send(REQUEST_NOT_SETTLED);
          return;
        case 'provider_refused':
        case 'provider_unavailable':
          await sendCaptureFailure(reply, outcome);
          return;
        default:
          return paymentReply(request, outcome.record);
      }
    },
  );

  app.post(
    '/sessions/:id/refund',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Refund a captured payment for a session',
        description:
          'Refunds the payment record for the session through the provider it was made with; a session paid from a prepaid RFID card goes back to the prepaid balance (409 PREPAID_BALANCE_GONE when the RFID card has none any more, 409 PREPAID_CARD_MOVED when it belongs to another driver now). Supports partial refunds via amountCents; defaults to a full refund of the remaining captured balance. Validates that the requested refund does not exceed the unrefunded captured amount (refunds still pending at the provider count as refunded). Locks the payment record row with SELECT FOR UPDATE so a concurrent capture or refund cannot interleave. refundStatus is succeeded when the refund is done, or pending when an asynchronous provider (Adyen) confirms it later by webhook; the driver is notified when it is done. Returns 409 REFUND_EXCEEDS_REMAINING when the requested amount is greater than what is still refundable, 409 REFUND_TOP_UP_UNKNOWN when the refund reaches a top-up charge with no recorded payment id (a retry top-up made before v0.1.37), 409 PAYMENT_OPERATION_PENDING while the provider has not confirmed the capture, 409 REFUND_REFUSED when the provider refuses the refund (nothing was refunded), 409 REFUND_PARTLY_REFUSED when it refuses a later charge of the payment (the refunds made are recorded), and 503 REFUND_NOT_CONFIRMED when it does not answer. Send a requestId so that a request sent again after a lost answer is not a second refund.',
        operationId: 'refundSessionPayment',
        security: [{ bearerAuth: [] }],
        params: zodSchema(sessionIdParams),
        body: zodSchema(refundBody),
        response: {
          200: itemResponse(refundResponseItem),
          400: errorWith('Bad request', [
            ERROR_CODES.MISSING_PAYMENT_INTENT,
            ERROR_CODES.NO_CAPTURED_PAYMENT,
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
          ]),
          404: errorWith('Payment not found', [ERROR_CODES.PAYMENT_NOT_FOUND]),
          409: errorWith(
            'Refund exceeds remaining, reaches an unrecorded top-up, or the capture is not confirmed yet',
            [
              ERROR_CODES.REFUND_EXCEEDS_REMAINING,
              ERROR_CODES.REFUND_TOP_UP_UNKNOWN,
              ERROR_CODES.PAYMENT_OPERATION_PENDING,
              ERROR_CODES.PAYMENT_REQUEST_ID_REUSED,
              ERROR_CODES.PREPAID_BALANCE_GONE,
              ERROR_CODES.PREPAID_CARD_MOVED,
              ERROR_CODES.PREPAID_CARD_UNUSABLE,
              ERROR_CODES.REFUND_REFUSED,
              ERROR_CODES.REFUND_PARTLY_REFUSED,
            ],
          ),
          503: errorWith('The payment provider did not answer', [
            ERROR_CODES.REFUND_NOT_CONFIRMED,
            ERROR_CODES.REFUND_PARTLY_NOT_CONFIRMED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof sessionIdParams>;
      const body = request.body as z.infer<typeof refundBody>;
      const { userId } = request.user as JwtPayload;

      // Site access first, before any payment-state answer: otherwise an
      // operator without access could probe a restricted site's sessions
      // through the response codes.
      if (!(await sessionAccessible(userId, id))) {
        await reply.status(404).send({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' });
        return;
      }

      // The record is locked for the refund, and the request key
      // refund_<paymentId>_<refundedSoFar>_<amount>_<ledger> makes a retry reuse the refund
      // while a later partial refund gets its own (P7).
      const outcome = await refundPaymentRecord(
        {
          sessionId: id,
          ...(body.amountCents != null ? { amountCents: body.amountCents } : {}),
          ...(body.acceptUnusableCard === true ? { acceptUnusableCard: true } : {}),
          actorUserId: userId,
          actionReason: (full) => body.reason ?? (full ? 'Full refund' : 'Partial refund'),
          ...(body.requestId != null
            ? { requestId: body.requestId, reason: body.reason ?? null }
            : {}),
        },
        paymentContext(request.log, getAuditActor(request)),
      );
      if (outcome.status !== 'refunded') {
        await sendRefundRefusal(reply, outcome);
        return;
      }
      const updated = outcome.record;
      const refundedNowCents = outcome.refundedNowCents;

      // Driver notification: payment refunded. Fire-and-forget so a slow
      // SMTP/Twilio call does not delay the response; a failure is logged.
      // A pending refund notifies when the provider confirms it (webhook).
      if (
        updated.driverId != null &&
        outcome.refundStatus === 'succeeded' &&
        outcome.repeated !== true
      ) {
        dispatchDriverNotification(
          client,
          'payment.Refunded',
          updated.driverId,
          {
            amountCents: refundedNowCents,
            amountFormatted: notificationMoney(refundedNowCents, updated.currency),
            currency: updated.currency,
            transactionId: updated.sessionId,
          },
          ALL_TEMPLATES_DIRS,
          getPubSub(),
        ).catch((err: unknown) => {
          request.log.warn(
            { err, paymentRecordId: updated.id, driverId: updated.driverId },
            'Failed to dispatch payment.Refunded notification',
          );
        });
      }

      return { ...(await paymentReply(request, updated)), refundStatus: outcome.refundStatus };
    },
  );

  // ---- Reservation fee payments ----

  /**
   * Whether the operator may see the reservation's payments: the reservation
   * exists and its station's site is one the operator has access to.
   */
  async function reservationAccessible(userId: string, reservationId: string): Promise<boolean> {
    const [row] = await db
      .select({ siteId: chargingStations.siteId })
      .from(reservations)
      .innerJoin(chargingStations, eq(chargingStations.id, reservations.stationId))
      .where(eq(reservations.id, reservationId));
    if (row == null) return false;
    return userCanAccessSite(userId, row.siteId);
  }

  app.get(
    '/reservations/:id/fee-payments',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Payments'],
        summary: 'List the fee payments of a reservation',
        description:
          'Returns the cancellation and no-show fee payment records of the reservation, oldest first, with their refund ledger. Empty when no fee was charged.',
        operationId: 'listReservationFeePayments',
        security: [{ bearerAuth: [] }],
        params: zodSchema(reservationIdParams),
        response: {
          200: arrayResponse(feePaymentListItem),
          404: errorWith('Reservation not found', [ERROR_CODES.RESERVATION_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof reservationIdParams>;
      const { userId } = request.user as JwtPayload;
      if (!(await reservationAccessible(userId, id))) {
        await reply
          .status(404)
          .send({ error: 'Reservation not found', code: 'RESERVATION_NOT_FOUND' });
        return;
      }
      const fees = await db
        .select({
          ...getTableColumns(paymentRecords),
          attentionReason: paymentAttentionSql('charging_sessions', 'payment_records'),
        })
        .from(paymentRecords)
        // A fee has no session: the join gives the attention rule its (empty) session row.
        .leftJoin(chargingSessions, eq(chargingSessions.id, paymentRecords.sessionId))
        .where(
          and(
            eq(paymentRecords.reservationId, id),
            inArray(paymentRecords.chargeType, [...RESERVATION_FEE_CHARGE_TYPES]),
          ),
        )
        .orderBy(paymentRecords.createdAt, paymentRecords.id);
      const shown = await paymentReplies(request, fees);
      return fees.map((fee, i) => {
        const question =
          fee.attentionReason == null ? null : operatorQuestion({ ...fee, finalCostCents: null });
        return {
          ...shown[i],
          openRequest: openRequestOf(fee.openCall),
          settleCents: question?.amountCents ?? null,
          settleRequestedAt: question?.requestedAt ?? null,
        };
      });
    },
  );

  app.post(
    '/reservations/:id/fee-payments/:paymentId/refund',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Refund a reservation fee payment',
        description:
          'Refunds a cancellation or no-show fee of the reservation through the provider it was charged with, with the rules of a session refund: partial refunds via amountCents (default: everything still refundable), refunds still pending at the provider count as refunded, the payment record row is locked, and the idempotency key refund_<paymentId>_<refundedSoFar>_<amount>_<ledgerEntries> makes a retry reuse the provider refund. refundStatus is pending when an asynchronous provider (Adyen) confirms the refund later by webhook; the driver is notified (payment.FeeRefunded) when it is done. Returns 404 PAYMENT_NOT_FOUND when the payment is not a fee of this reservation, 409 REFUND_EXCEEDS_REMAINING when the amount is greater than what is still refundable, 409 PAYMENT_OPERATION_PENDING while the provider has not confirmed an operation, 409 REFUND_REFUSED when the provider refuses the refund, and 503 REFUND_NOT_CONFIRMED when it does not answer. Send a requestId so that a request sent again after a lost answer is not a second refund.',
        operationId: 'refundReservationFeePayment',
        security: [{ bearerAuth: [] }],
        params: zodSchema(feePaymentParams),
        body: zodSchema(refundBody),
        response: {
          200: itemResponse(feeRefundResponseItem),
          400: errorWith('Bad request', [
            ERROR_CODES.MISSING_PAYMENT_INTENT,
            ERROR_CODES.NO_CAPTURED_PAYMENT,
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
          ]),
          404: errorWith('Payment not found', [ERROR_CODES.PAYMENT_NOT_FOUND]),
          409: errorWith('Refund exceeds remaining, or an operation is not confirmed yet', [
            ERROR_CODES.REFUND_EXCEEDS_REMAINING,
            ERROR_CODES.REFUND_TOP_UP_UNKNOWN,
            ERROR_CODES.PAYMENT_OPERATION_PENDING,
            ERROR_CODES.PAYMENT_REQUEST_ID_REUSED,
            ERROR_CODES.REFUND_REFUSED,
            ERROR_CODES.REFUND_PARTLY_REFUSED,
          ]),
          503: errorWith('The payment provider did not answer', [
            ERROR_CODES.REFUND_NOT_CONFIRMED,
            ERROR_CODES.REFUND_PARTLY_NOT_CONFIRMED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id, paymentId } = request.params as z.infer<typeof feePaymentParams>;
      const body = request.body as z.infer<typeof refundBody>;
      const { userId } = request.user as JwtPayload;

      // Site access and ownership first, before any payment-state answer, so
      // an operator cannot probe other sites' payments through the codes.
      const [fee] = await db
        .select({ id: paymentRecords.id })
        .from(paymentRecords)
        .where(and(eq(paymentRecords.id, paymentId), eq(paymentRecords.reservationId, id)));
      if (fee == null || !(await reservationAccessible(userId, id))) {
        await reply.status(404).send({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' });
        return;
      }

      // The session refund's path: record locked, key over the refunded total (P7).
      const outcome = await refundPaymentRecord(
        {
          feeRecordId: paymentId,
          ...(body.amountCents != null ? { amountCents: body.amountCents } : {}),
          actorUserId: userId,
          actionReason: (full) => body.reason ?? (full ? 'Full refund' : 'Partial refund'),
          ...(body.requestId != null
            ? { requestId: body.requestId, reason: body.reason ?? null }
            : {}),
        },
        paymentContext(request.log, getAuditActor(request)),
      );
      if (outcome.status !== 'refunded') {
        await sendRefundRefusal(reply, outcome);
        return;
      }
      // Driver notification (payment.FeeRefunded), fire-and-forget like the
      // session refund. A pending refund notifies when the provider confirms it
      // (webhook notice), so each refund notifies once.
      if (outcome.refundStatus === 'succeeded' && outcome.repeated !== true) {
        const record = outcome.record;
        dispatchFeeRefundNotification(record, outcome.refundedNowCents, {
          templatesDirs: ALL_TEMPLATES_DIRS,
          pubsub: getPubSub(),
        }).catch((err: unknown) => {
          request.log.warn(
            { err, paymentRecordId: record.id, driverId: record.driverId },
            'Failed to dispatch payment.FeeRefunded notification',
          );
        });
      }
      return {
        ...(await paymentReply(request, outcome.record)),
        refundStatus: outcome.refundStatus,
      };
    },
  );

  app.get(
    '/sessions/:id/payment',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Payments'],
        summary: 'Get payment record for a session',
        operationId: 'getSessionPayment',
        security: [{ bearerAuth: [] }],
        params: zodSchema(sessionIdParams),
        response: {
          200: itemResponse(paymentRecordItem),
          404: errorWith('Payment not found', [ERROR_CODES.PAYMENT_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as z.infer<typeof sessionIdParams>;
      const { userId } = request.user as JwtPayload;

      if (!(await sessionAccessible(userId, id))) {
        await reply.status(404).send({
          error: 'No payment record for this session',
          code: 'PAYMENT_NOT_FOUND',
        });
        return;
      }

      const [record] = await db
        .select()
        .from(paymentRecords)
        .where(eq(paymentRecords.sessionId, id));

      if (record == null) {
        await reply.status(404).send({
          error: 'No payment record for this session',
          code: 'PAYMENT_NOT_FOUND',
        });
        return;
      }
      return paymentReply(request, record);
    },
  );

  app.post(
    '/payments/:id/retry-capture',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Retry capture or top-up for a payment record',
        description:
          'Re-attempts capture for a payment record where the final cost exceeded the pre-auth and the top-up PaymentIntent previously failed (status=captured AND captured_amount_cents < session.final_cost_cents). Charges the unpaid rest on the same payment method. Returns 409 PAYMENT_RECORD_NOT_RECOVERABLE when the record has no shortfall or is not captured, 409 SESSION_ON_INVOICE while its session is on an invoice, 409 PAYMENT_REQUEST_NOT_SETTLED while an earlier charge nobody can look up waits for POST /v1/payments/{id}/settle-request, and 503 PAYMENT_TOP_UP_NOT_CONFIRMED when the payment provider does not answer: the same charge is asked again automatically with the same idempotency key, so the driver is never charged twice.',
        operationId: 'retryPaymentCapture',
        security: [{ bearerAuth: [] }],
        params: zodSchema(z.object({ id: z.coerce.number().int().min(1) })),
        response: {
          200: itemResponse(paymentRecordItem),
          404: errorWith('Payment not found', [ERROR_CODES.PAYMENT_NOT_FOUND]),
          409: errorWith('Payment record cannot be recovered or Stripe not configured', [
            ERROR_CODES.PAYMENT_RECORD_NOT_RECOVERABLE,
            ERROR_CODES.PAYMENT_PROVIDER_NOT_CONFIGURED,
            ERROR_CODES.SESSION_ON_INVOICE,
            ERROR_CODES.PAYMENT_REQUEST_NOT_SETTLED,
          ]),
          502: errorWith('Stripe rejected the top-up payment intent', [
            ERROR_CODES.PAYMENT_TOP_UP_FAILED,
          ]),
          503: errorWith('The payment provider did not answer', [
            ERROR_CODES.PAYMENT_TOP_UP_NOT_CONFIRMED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const { userId } = request.user as JwtPayload;

      if (!(await paymentAccessible(userId, id))) {
        await reply.status(404).send({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' });
        return;
      }

      // Same card and payout account, the platform fee of the increment, key
      // topup_retry_<paymentId>_<captured>_<refused tries> shared with the daily retry.
      const outcome = await retryShortfallForRecord(
        { recordId: id, actorUserId: userId },
        paymentContext(request.log, getAuditActor(request)),
      );
      switch (outcome.status) {
        case 'not_found':
          await reply.status(404).send({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' });
          return;
        case 'on_invoice':
          await reply.status(409).send(SESSION_ON_INVOICE);
          return;
        case 'not_settled':
          await reply.status(409).send(REQUEST_NOT_SETTLED);
          return;
        case 'not_recoverable':
          await reply.status(409).send({
            error: outcome.reason,
            code: 'PAYMENT_RECORD_NOT_RECOVERABLE',
          });
          return;
        case 'not_configured':
          await reply.status(409).send({
            error: 'Payment provider not configured',
            code: 'PAYMENT_PROVIDER_NOT_CONFIGURED',
          });
          return;
        case 'failed':
          await reply.status(502).send({
            error: `The payment provider rejected the top-up: ${outcome.reason}`,
            code: 'PAYMENT_TOP_UP_FAILED',
          });
          return;
        case 'unconfirmed':
          await reply.status(503).send({
            error: `The payment provider did not answer: ${outcome.reason}`,
            code: 'PAYMENT_TOP_UP_NOT_CONFIRMED',
          });
          return;
        case 'recovered':
          return paymentReply(request, outcome.record);
      }
    },
  );

  app.post(
    '/payments/:id/settle-request',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Say what became of a payment request without an answer',
        description:
          'Ends a request the payment provider never answered and can no longer be asked about (a capture, a top-up, or the lookup of a payment of an earlier release), after an operator looked the payment up in the dashboard of the payment provider. taken records the amount with the reference of the payment provider; not_taken closes the request, and the amount is owed again. A payment recorded as taken that the payment provider refused afterwards (attention reason taken_refused) is answered the same way once more: taken leaves it as it is recorded (no amount and no reference), not_taken takes exactly that part off the payment, 409 PAYMENT_PART_REFUNDED when that part was refunded. Nothing is sent to the payment provider. requestedAt names the request: 409 PAYMENT_REQUEST_CLOSED when an answer arrived meanwhile, when it is another request, or when the CSMS can still ask the payment provider by itself (Stripe, unless the payment is not in the account whose key is saved now). 400 VALIDATION_ERROR when the amount is above what was asked, 409 PAYMENT_REFERENCE_IN_USE when another payment has the reference.',
        operationId: 'settlePaymentRequest',
        security: [{ bearerAuth: [] }],
        params: zodSchema(z.object({ id: z.coerce.number().int().min(1) })),
        body: zodSchema(settleRequestBody),
        response: {
          200: itemResponse(paymentRecordItem),
          400: errorWith('The amount is above what was asked, or the body is not valid', [
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('Payment not found', [ERROR_CODES.PAYMENT_NOT_FOUND]),
          409: errorWith('The request is not open any more, or another payment has the reference', [
            ERROR_CODES.PAYMENT_REQUEST_CLOSED,
            ERROR_CODES.PAYMENT_REFERENCE_IN_USE,
            ERROR_CODES.PAYMENT_PART_REFUNDED,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { id } = request.params as { id: number };
      const body = request.body as z.infer<typeof settleRequestBody>;
      const { userId } = request.user as JwtPayload;
      if (!(await paymentAccessible(userId, id))) {
        await reply.status(404).send({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' });
        return;
      }
      const { amountCents, reference } = body;
      const taken = body.outcome === 'taken';
      const outcome = await settleStoppedCall(
        {
          recordId: id,
          requestedAt: body.requestedAt,
          answer: taken ? { taken, amountCents, reference } : { taken: false },
          actorUserId: userId,
        },
        paymentContext(request.log, getAuditActor(request)),
      );
      switch (outcome.status) {
        case 'not_found':
          await reply.status(404).send({ error: 'Payment not found', code: 'PAYMENT_NOT_FOUND' });
          return;
        case 'not_open':
          await reply.status(409).send({
            error: 'This request is not open any more',
            code: 'PAYMENT_REQUEST_CLOSED',
          });
          return;
        case 'reference_taken':
          await reply.status(409).send({
            error: 'Another payment already has this payment reference',
            code: 'PAYMENT_REFERENCE_IN_USE',
          });
          return;
        case 'refunded':
          await reply.status(409).send({
            error: 'This part of the payment was refunded, so it was taken',
            code: 'PAYMENT_PART_REFUNDED',
          });
          return;
        case 'incomplete':
          await reply.status(400).send({
            error: 'The amount and the reference of the payment provider are required',
            code: 'VALIDATION_ERROR',
            details: {
              ...(amountCents == null ? { amountCents: 'Required' } : {}),
              ...(reference == null ? { reference: 'Required' } : {}),
            },
          });
          return;
        case 'exceeds_request':
          await reply.status(400).send({
            error: `The amount is above what was asked (${String(outcome.askedCents)} cents)`,
            code: 'VALIDATION_ERROR',
            details: { amountCents: 'Above the amount that was asked' },
          });
          return;
        case 'settled':
          break;
      }
      const { record } = outcome;
      if (
        taken &&
        record.chargeType === 'reservation_cancellation' &&
        record.reservationId != null
      ) {
        // As a fee whose answer came late: the reservation shows it.
        await storeLateCancellationFee({
          reservationId: record.reservationId,
          grossCents: record.capturedAmountCents ?? 0,
        });
      }
      // The receipt that waited for the answer, and the open pages. Fail-open.
      await dispatchPaymentWebhookNotices(
        [
          taken && record.chargeType === 'session'
            ? { kind: 'capture_confirmed', record }
            : { kind: 'record_changed', record },
        ],
        {
          templatesDirs: ALL_TEMPLATES_DIRS,
          csmsUrl: apiConfig.CSMS_URL,
          pubsub: getPubSub(),
          logger: request.log,
        },
      );
      return paymentReply(request, record);
    },
  );

  // ---- Reconciliation ----

  app.get(
    '/payments/reconciliation',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Payments'],
        summary: 'List payment reconciliation runs',
        operationId: 'listReconciliationRuns',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paginationQuery),
        response: {
          200: paginatedResponse(reconciliationRunItem),
          404: errorWith('Payment not found, or the user is restricted to some sites', [
            ERROR_CODES.PAYMENT_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_PAYMENT_NOT_FOUND))) return;
      const { page, limit } = request.query as z.infer<typeof paginationQuery>;
      const offset = (page - 1) * limit;

      const [data, countRows] = await Promise.all([
        db
          .select()
          .from(paymentReconciliationRuns)
          .orderBy(desc(paymentReconciliationRuns.createdAt), desc(paymentReconciliationRuns.id))
          .limit(limit)
          .offset(offset),
        db.select({ count: sql<number>`count(*)::int` }).from(paymentReconciliationRuns),
      ]);

      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );

  app.post(
    '/payments/reconciliation/run',
    {
      onRequest: [authorize('payments:write')],
      schema: {
        tags: ['Payments'],
        summary: 'Run payment reconciliation against Stripe',
        operationId: 'runReconciliation',
        security: [{ bearerAuth: [] }],
        response: {
          200: itemResponse(reconciliationResultItem),
          404: errorWith('Payment not found, or the user is restricted to some sites', [
            ERROR_CODES.PAYMENT_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_PAYMENT_NOT_FOUND))) return;
      return runPaymentReconciliation(paymentContext(request.log, getAuditActor(request)));
    },
  );

  app.get(
    '/payments',
    {
      onRequest: [authorize('payments:read')],
      schema: {
        tags: ['Payments'],
        summary: 'List all payment records',
        operationId: 'listPayments',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(paginationQuery),
        response: { 200: paginatedResponse(paymentRecordItem) },
      },
    },
    async (request) => {
      const { page, limit } = request.query as z.infer<typeof paginationQuery>;
      const { userId } = request.user as JwtPayload;
      const offset = (page - 1) * limit;

      // Site-access enforcement: payment records carry sensitive data
      // (Stripe PI IDs, customer IDs, captured amounts) and must be filtered
      // to the operator's allowed sites: a session record through its
      // session's station, a reservation fee through its reservation's.
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) {
        return { data: [], total: 0 } satisfies PaginatedResponse<never>;
      }

      // Records of conformance (OCTT) stations are left out.
      const whereClause = and(
        paymentRecordsOfOperatorStations(),
        siteIds != null ? paymentRecordsAtSites(siteIds) : undefined,
      );

      const [records, countRows] = await Promise.all([
        db
          .select()
          .from(paymentRecords)
          .where(whereClause)
          .orderBy(desc(paymentRecords.createdAt), desc(paymentRecords.id))
          .limit(limit)
          .offset(offset),
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(paymentRecords)
          .where(whereClause),
      ]);

      const data = await paymentReplies(request, records);
      return { data, total: countRows[0]?.count ?? 0 } satisfies PaginatedResponse<
        (typeof data)[number]
      >;
    },
  );
}
