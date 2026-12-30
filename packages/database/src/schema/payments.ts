// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  pgEnum,
  text,
  serial,
  varchar,
  integer,
  numeric,
  boolean,
  timestamp,
  index,
  uniqueIndex,
  check,
  primaryKey,
  uuid,
} from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { ChargeTax } from '@evtivity/lib';
import { sql } from 'drizzle-orm';
import { sites, chargingStations } from './assets.js';
import { drivers } from './drivers.js';
import { chargingSessions } from './charging.js';
import { users } from './identity.js';
import { reservations } from './reservations.js';
import { invoices } from './invoices.js';

export const paymentStatusEnum = pgEnum('payment_status', [
  'pending',
  'pre_authorized',
  'captured',
  'partially_refunded',
  'refunded',
  'failed',
  'cancelled',
]);

/** Payout account states read from the provider (plan P3.5). */
export const PAYOUT_ACCOUNT_STATES = [
  'onboarding',
  'action_required',
  'pending',
  'active',
  'disabled',
] as const;

export const sitePaymentConfigs = pgTable(
  'site_payment_configs',
  {
    id: serial('id').primaryKey(),
    siteId: text('site_id')
      .notNull()
      .unique()
      .references(() => sites.id, { onDelete: 'cascade' }),
    // The site's payout account at the payment provider (Stripe: acct_...).
    payoutAccountId: varchar('payout_account_id', { length: 255 }),
    preAuthAmountCents: integer('pre_auth_amount_cents').notNull().default(5000),
    platformFeePercent: numeric('platform_fee_percent'),
    isEnabled: boolean('is_enabled').notNull().default(true),
    // The payout account's state as last read from the provider. Null means
    // unknown (never read): the first use reads it.
    payoutAccountStatus: varchar('payout_account_status', { length: 20 }),
    // Capabilities, requirements due and disabled reason of that read.
    payoutAccountDetails: jsonb('payout_account_details'),
    // When that read happened; an older read never overwrites a newer one.
    payoutAccountCheckedAt: timestamp('payout_account_checked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'site_payment_configs_payout_account_status_check',
      sql`${table.payoutAccountStatus} IS NULL OR ${table.payoutAccountStatus} IN ('onboarding', 'action_required', 'pending', 'active', 'disabled')`,
    ),
    index('idx_site_payment_configs_payout_account_id').on(table.payoutAccountId),
  ],
);

/**
 * Onboarding invite links for a site host's payout account (plan P3.5, O4).
 * The raw token goes only into the link; the row keeps its SHA-256.
 */
export const sitePayoutInvites = pgTable(
  'site_payout_invites',
  {
    id: serial('id').primaryKey(),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    sentTo: varchar('sent_to', { length: 255 }),
    createdByUserId: text('created_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('site_payout_invites_token_hash_key').on(table.tokenHash),
    index('idx_site_payout_invites_site_id').on(table.siteId),
  ],
);

export const driverPaymentMethods = pgTable(
  'driver_payment_methods',
  {
    id: serial('id').primaryKey(),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 32 }).notNull(),
    providerCustomerId: varchar('provider_customer_id', { length: 255 }).notNull(),
    providerPaymentMethodId: varchar('provider_payment_method_id', { length: 255 }).notNull(),
    cardBrand: varchar('card_brand', { length: 20 }),
    cardLast4: varchar('card_last4', { length: 4 }),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_driver_payment_methods_driver_id').on(table.driverId),
    // Per driver, not global: before P2 operator saves did not verify methods,
    // so the same method id can sit on two drivers.
    uniqueIndex('uq_driver_payment_methods_driver_provider_method').on(
      table.driverId,
      table.provider,
      table.providerPaymentMethodId,
    ),
    index('idx_driver_payment_methods_provider_method').on(
      table.provider,
      table.providerPaymentMethodId,
    ),
    index('idx_driver_payment_methods_provider_customer').on(
      table.provider,
      table.providerCustomerId,
    ),
  ],
);

/** A driver's customer at each payment provider (P4). */
export const driverPaymentCustomers = pgTable(
  'driver_payment_customers',
  {
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 32 }).notNull(),
    providerCustomerId: varchar('provider_customer_id', { length: 255 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.driverId, table.provider] }),
    index('idx_driver_payment_customers_provider_customer').on(
      table.provider,
      table.providerCustomerId,
    ),
  ],
);

/**
 * What a payment record charges: a charging session (one record per session,
 * session_id set) or a reservation fee (reservation_id set, one record per
 * reservation and fee type).
 */
/** An async operation waiting for the provider's webhook (payments P10, 0126). */
export const PENDING_PAYMENT_OPERATIONS = ['capture', 'cancel', 'adjust'] as const;
export type PendingPaymentOperation = (typeof PENDING_PAYMENT_OPERATIONS)[number];

/**
 * One provider refund of a payment record (`payment_records.provider_refunds`).
 * `refundId` is the provider's reference of the refund (Adyen: the modification
 * pspReference); `paymentId` the charge it refunds (the hold or a top-up).
 * `pending` moves to `succeeded` or `failed`, and `succeeded` to `failed` when a
 * bank returns the refund. The refunded amounts of the record follow from the
 * list (`refund-list.ts` in `@evtivity/payments`).
 */
export interface ProviderRefundEntry {
  refundId: string;
  paymentId: string;
  amountCents: number;
  state: 'pending' | 'succeeded' | 'failed';
  requestedAt: string;
  settledAt?: string;
  /** Our idempotency key; absent when the provider did not say it is ours. */
  key?: string;
  /**
   * An amount an earlier release refunded without listing it, `refundId` made
   * up. Replaced once the refunds of the charge are read at the provider.
   */
  kind?: 'earlier';
  /** It failed after it was done: operators are `to_tell`, then `told` once (the settlement job). */
  cameBack?: 'to_tell' | 'told';
}

/** What every open call holds (`payment_records.open_call`). */
interface OpenPaymentCallBase {
  /** The idempotency key every try of the call sends. */
  key: string;
  /** The first try. The provider keeps the key for a limited time from here. */
  requestedAt: string;
  /** The newest try. */
  triedAt: string;
  /**
   * Set when nobody can answer it any more: the provider no longer keeps the
   * key and cannot look the call up. It is not asked again.
   */
  stoppedAt?: string;
  /**
   * Set with `stoppedAt` when the provider did not know the payment (the key of
   * another account): looked up once a day, in case the key is right again.
   */
  missing?: true;
}

/** The charge of what a hold did not cover, on the payment method of the hold. */
export interface OpenTopUpCall extends OpenPaymentCallBase {
  operation: 'top_up';
  request: {
    capturedCents: number;
    finalCostCents: number;
    feeTax: ChargeTax;
    platformFeePercent: number;
    description: string;
    /** Who asked for it, for the record's last action. */
    askedBy: 'settlement' | 'operator' | 'daily_retry';
    actorUserId: string | null;
  };
}

/** The capture of a hold. */
export interface OpenCaptureCall extends OpenPaymentCallBase {
  operation: 'capture';
  request: {
    amountCents: number;
    merchantReference: string;
    feeTax: ChargeTax;
    platformFeePercent: number;
  };
  /** The hold after an authorisation adjustment raised it. */
  authorizedCents: number | null;
  /** What the record says once captured (a cost no top-up can collect). */
  failureReason: string | null;
  /** What a refusal does: `fail` the payment, or `keep` the hold for the operator who asked. */
  onRefusal: 'fail' | 'keep';
  /** The top-up that becomes the open call when the capture is recorded. */
  next: OpenTopUpCall | null;
}

/** The release of a hold. */
export interface OpenCancelCall extends OpenPaymentCallBase {
  operation: 'cancel';
  request: { merchantReference: string };
  /** Why the cost stays unpaid, when there is one. */
  failureReason: string | null;
  onRefusal: 'fail' | 'keep';
}

/** The part of a refund that one charge gives back. */
export interface RefundPart {
  paymentId: string;
  kind: 'hold' | 'top_up';
  amountCents: number;
  /** Our idempotency key. The refund id for the balance of an RFID card. */
  key: string;
}

/** A refund an operator asked for, as the provider refunds it: one piece per charge. */
export interface OpenRefundCall extends OpenPaymentCallBase {
  operation: 'refund';
  request: {
    /** The amount the operator asked for. */
    amountCents: number;
    merchantReference: string;
    pieces: RefundPart[];
    actorUserId: string | null;
    actionReason: string | null;
  };
}

/** A record of a release that took an unanswered call for a decline: looked up once, never charged. */
export interface OpenCheckCall extends OpenPaymentCallBase {
  operation: 'check';
}

/**
 * A money call whose outcome the CSMS does not know yet: stored before the
 * provider is asked, cleared with the outcome (features/payments.md, "Payment
 * outcomes"). A refused call is never open.
 */
export type OpenPaymentCall =
  | OpenCaptureCall
  | OpenCancelCall
  | OpenTopUpCall
  | OpenRefundCall
  | OpenCheckCall;

export const PAYMENT_CHARGE_TYPES = [
  'session',
  'reservation_cancellation',
  'reservation_no_show',
] as const;
export type PaymentChargeType = (typeof PAYMENT_CHARGE_TYPES)[number];

export const paymentRecords = pgTable(
  'payment_records',
  {
    id: serial('id').primaryKey(),
    sessionId: text('session_id')
      .unique()
      .references(() => chargingSessions.id, { onDelete: 'cascade' }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'set null' }),
    sitePaymentConfigId: integer('site_payment_config_id').references(() => sitePaymentConfigs.id),
    // Provider of the stored ids; null for prepaid and terminal payments.
    provider: varchar('provider', { length: 32 }),
    providerPaymentId: varchar('provider_payment_id', { length: 255 }),
    providerCustomerId: varchar('provider_customer_id', { length: 255 }),
    providerPaymentMethodId: varchar('provider_payment_method_id', { length: 255 }),
    paymentSource: varchar('payment_source', { length: 20 }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull(),
    preAuthAmountCents: integer('pre_auth_amount_cents'),
    capturedAmountCents: integer('captured_amount_cents'),
    refundedAmountCents: integer('refunded_amount_cents').notNull().default(0),
    status: paymentStatusEnum('status').notNull().default('pending'),
    failureReason: varchar('failure_reason', { length: 500 }),
    lastActorUserId: text('last_actor_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    lastActionReason: varchar('last_action_reason', { length: 500 }),
    metadata: jsonb('metadata'),
    chargeType: varchar('charge_type', { length: 30 })
      .$type<PaymentChargeType>()
      .notNull()
      .default('session'),
    reservationId: text('reservation_id').references(() => reservations.id, {
      onDelete: 'set null',
    }),
    // Tax rate (fraction) a reservation fee was taxed at: the station tariff's
    // rate. The amount charged includes it. Null on session records, which
    // carry their rate on the session (tariff_tax_rate).
    taxRate: numeric('tax_rate'),
    // Async providers (payments P10): the operation waiting for its webhook,
    // the provider's reference of it (kept after confirmation, so a late
    // capture failure still matches) and when it was requested.
    pendingOperation: varchar('pending_operation', { length: 16 }).$type<PendingPaymentOperation>(),
    pendingOperationRef: varchar('pending_operation_ref', { length: 64 }),
    pendingOperationAt: timestamp('pending_operation_at', { withTimezone: true }),
    // The money call whose outcome is not known yet; null when none is open.
    openCall: jsonb('open_call').$type<OpenPaymentCall>(),
    // The state operators were told about last, so each state is told once.
    operatorTold: text('operator_told'),
    providerRefunds: jsonb('provider_refunds')
      .$type<ProviderRefundEntry[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    // Opaque provider state of the hold (Adyen adjustAuthorisationData, P10d).
    providerState: jsonb('provider_state').$type<Record<string, string>>(),
    // The invoice that bills this reservation fee charge, set in the invoice
    // transaction only while null. A voided invoice releases it.
    invoiceId: text('invoice_id').references((): AnyPgColumn => invoices.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_payment_records_invoice_id')
      .on(table.invoiceId)
      .where(sql`invoice_id IS NOT NULL`),
    check(
      'payment_records_pending_operation_check',
      sql`${table.pendingOperation} IS NULL OR ${table.pendingOperation} IN ('capture', 'cancel', 'adjust')`,
    ),
    index('idx_payment_records_pending_operation')
      .on(table.pendingOperationAt)
      .where(sql`${table.pendingOperation} IS NOT NULL`),
    index('idx_payment_records_open_call')
      .on(table.id)
      .where(sql`${table.openCall} IS NOT NULL`),
    index('idx_payment_records_pending_refunds')
      .on(table.id)
      .where(sql`${table.providerRefunds} @> '[{"state": "pending"}]'::jsonb`),
    index('idx_payment_records_refunds_to_tell')
      .on(table.id)
      .where(sql`${table.providerRefunds} @> '[{"cameBack": "to_tell"}]'::jsonb`),
    uniqueIndex('uq_payment_records_reservation_charge')
      .on(table.reservationId, table.chargeType)
      .where(sql`${table.reservationId} IS NOT NULL`),
    check(
      'payment_records_charge_type_check',
      sql`${table.chargeType} IN ('session', 'reservation_cancellation', 'reservation_no_show')`,
    ),
    index('idx_payment_records_driver_id').on(table.driverId),
    index('idx_payment_records_status').on(table.status),
    index('idx_payment_records_created_at').on(table.createdAt),
    index('idx_payment_records_site_payment_config_id').on(table.sitePaymentConfigId),
    uniqueIndex('payment_records_provider_payment_id_key').on(
      table.provider,
      table.providerPaymentId,
    ),
    check(
      'payment_records_provider_payment_id_check',
      sql`${table.providerPaymentId} IS NULL OR ${table.provider} IS NOT NULL`,
    ),
    // GIN index idx_payment_records_top_ups on (metadata -> 'topUps')
    // jsonb_path_ops is defined in 0123_payment_provider_indexes.sql (Drizzle
    // cannot express an expression index with an operator class). It serves
    // the top-up lookup metadata -> 'topUps' @> '[{"paymentId": ...}]'.
  ],
);

// The request ids of refunds: a repeated request answers with the refund it made instead of making
// another. What became of the refund is read from the payment record by the keys of its parts.
export const paymentRefundRequests = pgTable(
  'payment_refund_requests',
  {
    requestId: uuid('request_id').primaryKey(),
    paymentRecordId: integer('payment_record_id')
      .notNull()
      .references(() => paymentRecords.id, { onDelete: 'cascade' }),
    // SHA-256 of the amount and the reason: the id with other values is refused.
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    parts: jsonb('parts').$type<RefundPart[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_payment_refund_requests_payment_record_id').on(table.paymentRecordId)],
);

// Dynamic QR code ad hoc payments (OCPP 2.1 C25). One row per station that the
// CSMS configured through WebPaymentsCtrlr. The shared secret is AES-256-GCM
// ciphertext (SETTINGS_ENCRYPTION_KEY); the station holds it write-only.
export const stationWebPaymentConfigs = pgTable('station_web_payment_configs', {
  stationId: text('station_id')
    .primaryKey()
    .references(() => chargingStations.id, { onDelete: 'cascade' }),
  sharedSecretEnc: text('shared_secret_enc').notNull(),
  validitySeconds: integer('validity_seconds').notNull(),
  totpLength: integer('totp_length').notNull(),
  totpVersion: varchar('totp_version', { length: 10 }).notNull(),
  urlTemplate: text('url_template').notNull(),
  // WebPaymentsCtrlr.QRCodeQuality the station accepted at the last Enable or
  // Rotate; null when none was sent or the station did not accept it.
  qrCodeQuality: varchar('qr_code_quality', { length: 10 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// The newest dynamic QR code change of each station (enable or disable, from the
// station page or a site batch), one row per station. `queued` and `running` with
// `lease_until` in the future is a live claim: only its holder (`claim_token`) may
// change the station. A lease that ended reads as interrupted.
export const stationWebPaymentChanges = pgTable(
  'station_web_payment_changes',
  {
    stationId: text('station_id')
      .primaryKey()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 10 }).notNull(),
    status: varchar('status', { length: 10 }).notNull(),
    // Why the change failed or was skipped (WebPaymentChangeReason).
    reason: varchar('reason', { length: 32 }),
    // The site batch the change belongs to; null for a change from the station page.
    batchId: text('batch_id'),
    // The site the batch ran at: a station moved since keeps the batch out of its new site.
    batchSiteId: text('batch_site_id'),
    // An enable may have changed the secret at the station without the CSMS
    // knowing (no answer, a stopped process), until a later change succeeds.
    unconfirmed: boolean('unconfirmed').notNull().default(false),
    // When the station last answered that it has no dynamic QR codes.
    notSupportedAt: timestamp('not_supported_at', { withTimezone: true }),
    claimToken: text('claim_token').notNull(),
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'station_web_payment_changes_action_check',
      sql`${table.action} IN ('enable', 'disable')`,
    ),
    check(
      'station_web_payment_changes_status_check',
      sql`${table.status} IN ('queued', 'running', 'done', 'failed', 'skipped')`,
    ),
  ],
);

// The EVSE holds the CSMS sent after a valid dynamic QR code scan
// (NotifyWebPaymentStarted, OCPP 2.1 C25.FR.21), one row per EVSE. A new hold
// goes out only after held_until and only for a code newer than the last one.
export const stationWebPaymentHolds = pgTable(
  'station_web_payment_holds',
  {
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    evseId: integer('evse_id').notNull(),
    heldUntil: timestamp('held_until', { withTimezone: true }).notNull(),
    codeStartedAt: timestamp('code_started_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.stationId, t.evseId] })],
);

// The code intervals that held an EVSE of a station (I2b): one code holds at
// most one EVSE, also after that EVSE moved on to a newer code. Rows older than
// any code that can still validate are removed by the claim.
export const stationWebPaymentHoldCodes = pgTable(
  'station_web_payment_hold_codes',
  {
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    codeStartedAt: timestamp('code_started_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.stationId, t.codeStartedAt] })],
);
