// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  pgEnum,
  bigserial,
  text,
  serial,
  varchar,
  integer,
  bigint,
  numeric,
  boolean,
  timestamp,
  date,
  smallint,
  check,
  index,
  uniqueIndex,
  unique,
  primaryKey,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { VehicleBodyType, VehicleColor } from '@evtivity/lib/vehicle-appearance';
import { createId } from '../lib/id.js';
import { chargingStations, sites, stationUnits } from './assets.js';
import { chargingSessions } from './charging.js';
import { invoiceTemplates } from './invoice-templates.js';

export const guestSessionStatusEnum = pgEnum('guest_session_status', [
  'pending_payment',
  'payment_authorized',
  'charging',
  'completed',
  'failed',
  'expired',
]);

export const drivers = pgTable(
  'drivers',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('driver')),
    firstName: varchar('first_name', { length: 100 }).notNull(),
    lastName: varchar('last_name', { length: 100 }).notNull(),
    email: varchar('email', { length: 255 }),
    // The address the driver corrected a mistyped, unverified one to. It replaces `email`
    // only when the link sent to it is opened (services/driver-email.service.ts).
    pendingEmail: varchar('pending_email', { length: 255 }),
    phone: varchar('phone', { length: 50 }),
    passwordHash: varchar('password_hash', { length: 255 }),
    registrationSource: varchar('registration_source', { length: 20 }).notNull().default('admin'),
    language: varchar('language', { length: 10 }).notNull().default('en'),
    timezone: varchar('timezone', { length: 50 }).notNull().default('America/New_York'),
    themePreference: varchar('theme_preference', { length: 10 }).notNull().default('light'),
    // The UI theme (default, soft, high-contrast; @evtivity/lib/ui-theme). theme_preference is the mode.
    uiTheme: varchar('ui_theme', { length: 20 }).notNull().default('default'),
    distanceUnit: varchar('distance_unit', { length: 10 }).notNull().default('miles'),
    // 'gross' or 'net'. Null follows the company setting company.priceDisplay.
    priceDisplay: varchar('price_display', { length: 10 }),
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    mfaMethod: varchar('mfa_method', { length: 20 }),
    totpSecretEnc: varchar('totp_secret_enc', { length: 500 }),
    // The last TOTP time step a portal sign-in or proof accepted: a code of that
    // step or an earlier one is refused, so an observed code cannot be replayed.
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    isActive: boolean('is_active').notNull().default(true),
    // Raised by every change that must end the access tokens issued before it
    // (sign-out, password reset or change, portal activation, deactivation,
    // erasure, a replayed refresh token). An access token carries the version
    // it was issued under (`sv`).
    sessionVersion: integer('session_version').notNull().default(0),
    // Per-account sign-in backoff, as on users: failed portal sign-ins in a row
    // and the time until which the next one is refused, then the same for MFA.
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    loginLockedUntil: timestamp('login_locked_until', { withTimezone: true }),
    mfaFailedCount: integer('mfa_failed_count').notNull().default(0),
    mfaLockedUntil: timestamp('mfa_locked_until', { withTimezone: true }),
    // The same for factor proofs from a signed-in session, apart from sign-in.
    proofFailedCount: integer('proof_failed_count').notNull().default(0),
    proofLockedUntil: timestamp('proof_locked_until', { withTimezone: true }),
    emailVerified: boolean('email_verified').notNull().default(false),
    // An operator (or an API key) set the email: an unverified address the
    // driver did not type never receives a password reset link.
    emailSetByOperator: boolean('email_set_by_operator').notNull().default(false),
    // Which round of legal answers counts: a password reset that takes back an
    // unverified address starts a new round, so the answers of whoever
    // registered with it no longer count and the owner answers again.
    legalAnswersRound: integer('legal_answers_round').notNull().default(0),
    lastNotificationReadAt: timestamp('last_notification_read_at', { withTimezone: true }),
    // The driver's billing address, the bill-to block of a member invoice (a
    // fleet that invoices each member, features/fleet-billing.md). Null name:
    // first and last name. Edited by the driver and the operator.
    billingName: varchar('billing_name', { length: 255 }),
    billingStreet: varchar('billing_street', { length: 255 }),
    billingCity: varchar('billing_city', { length: 100 }),
    billingState: varchar('billing_state', { length: 100 }),
    billingZip: varchar('billing_zip', { length: 20 }),
    billingCountry: varchar('billing_country', { length: 100 }),
    // When the driver's personal data was erased (POST /v1/drivers/:id/erase).
    // The row stays as an anonymized stub for the sessions and invoices.
    erasedAt: timestamp('erased_at', { withTimezone: true }),
    // A test driver of the simulator: its cards are refused at every station that is
    // not a simulator station. Set only by the seed.
    simulatorOnly: boolean('simulator_only').notNull().default(false),
    // The invoice template of the driver's invoices; null uses the default template.
    invoiceTemplateId: text('invoice_template_id').references(
      (): AnyPgColumn => invoiceTemplates.id,
      { onDelete: 'restrict' },
    ),
    // The driver's avatar, written only by the driver avatar service:
    // 'generated' with the DiceBear options (@evtivity/lib/account-avatar), or
    // 'image' with the clean S3 object of an uploaded picture. Null: initials.
    avatarKind: varchar('avatar_kind', { length: 16 }),
    avatarOptions: jsonb('avatar_options'),
    avatarS3Key: text('avatar_s3_key'),
    avatarS3Bucket: text('avatar_s3_bucket'),
    avatarUpdatedAt: timestamp('avatar_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_drivers_email').on(table.email),
    index('idx_drivers_invoice_template_id')
      .on(table.invoiceTemplateId)
      .where(sql`invoice_template_id IS NOT NULL`),
    check('drivers_ui_theme_check', sql`"ui_theme" IN ('default', 'soft', 'high-contrast')`),
    check(
      'drivers_avatar_check',
      sql`(${table.avatarKind} IS NULL AND ${table.avatarOptions} IS NULL AND ${table.avatarS3Key} IS NULL AND ${table.avatarS3Bucket} IS NULL)
        OR (${table.avatarKind} = 'generated' AND ${table.avatarOptions} IS NOT NULL AND ${table.avatarS3Key} IS NULL AND ${table.avatarS3Bucket} IS NULL)
        OR (${table.avatarKind} = 'image' AND ${table.avatarOptions} IS NULL AND ${table.avatarS3Key} IS NOT NULL AND ${table.avatarS3Bucket} IS NOT NULL)`,
    ),
    // Partial unique index on LOWER(email) is defined in migration
    // 0052_drivers_email_partial_unique.sql (Drizzle's uniqueIndex does not
    // support expression columns or partial WHERE clauses, so the index is
    // SQL-only). Combined with email normalization in the API layer, this
    // enforces case-insensitive uniqueness on non-null driver emails.
  ],
);

export const driverNotificationPreferences = pgTable(
  'driver_notification_preferences',
  {
    id: serial('id').primaryKey(),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    emailEnabled: boolean('email_enabled').notNull().default(true),
    smsEnabled: boolean('sms_enabled').notNull().default(true),
    pushEnabled: boolean('push_enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('uq_driver_notification_prefs_driver').on(table.driverId)],
);

// A driver's choice of one notification event on one channel (discussion 56).
// No row: the channel switch above decides. Only driver preference events
// (`DRIVER_PREFERENCE_EVENT_TYPES`) have rows; a channel the operator made
// mandatory is sent whatever is stored. Written only by
// `lib/driver-notification-settings.ts`.
export const driverNotificationEventPreferences = pgTable(
  'driver_notification_event_preferences',
  {
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    eventType: varchar('event_type', { length: 255 }).notNull(),
    channel: varchar('channel', { length: 10 }).notNull(),
    enabled: boolean('enabled').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.driverId, table.eventType, table.channel] }),
    check(
      'driver_notification_event_prefs_channel_check',
      sql`${table.channel} IN ('email', 'sms', 'push')`,
    ),
  ],
);

export const guestSessions = pgTable(
  'guest_sessions',
  {
    id: serial('id').primaryKey(),
    stationOcppId: varchar('station_ocpp_id', { length: 255 }).notNull(),
    evseId: integer('evse_id').notNull(),
    chargingSessionId: text('charging_session_id').references(() => chargingSessions.id, {
      onDelete: 'cascade',
    }),
    // Provider of the guest's hold and its payment id. Null for a free guest
    // session.
    provider: varchar('provider', { length: 32 }),
    providerPaymentId: varchar('provider_payment_id', { length: 255 }),
    guestEmail: varchar('guest_email', { length: 255 }).notNull(),
    // UI language of the guest at checkout (en, de, es, zh, zh-TW); guest
    // notices use it. Null: the company language.
    language: varchar('language', { length: 10 }),
    // How often the guest corrected the address on the session page.
    emailChanges: integer('email_changes').notNull().default(0),
    // The token of the last emailed link, as a hash; it opens the session like sessionToken.
    linkTokenHash: varchar('link_token_hash', { length: 64 }),
    preAuthAmountCents: integer('pre_auth_amount_cents'),
    // An ad hoc payment (POST /v1/ad-hoc-payments, OCPP 2.1 C24, C25): a
    // stand-alone payment terminal or a payment provider authorized the card
    // and settles the session, so the row has no CSMS hold. The payment gate
    // counts it as the hold; the end completes it without a shortfall. Only
    // the ad hoc payment service sets it.
    paymentTerminal: boolean('payment_terminal').notNull().default(false),
    // Transaction limit returned in the OCPP 2.1 TransactionEventResponse when
    // the transaction starts (C24.FR.02, C25.FR.24). Null means no limit.
    maxCostCents: integer('max_cost_cents'),
    maxEnergyWh: integer('max_energy_wh'),
    maxTimeSeconds: integer('max_time_seconds'),
    status: guestSessionStatusEnum('status').notNull().default('pending_payment'),
    sessionToken: varchar('session_token', { length: 64 }).notNull().unique(),
    // Payments P10 Part B: set by the one request that sends
    // RequestStartTransaction for this session (the start route, or the
    // 3DS details route, which can run more than once). Null until then.
    startRequestedAt: timestamp('start_requested_at', { withTimezone: true }),
    // The legal document versions the guest accepted at checkout
    // ([{ documentType, versionId, versionNumber, kind }]), written once with the row.
    legalAcceptances: jsonb('legal_acceptances'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_guest_sessions_station').on(table.stationOcppId, table.evseId),
    index('idx_guest_sessions_token').on(table.sessionToken),
    index('idx_guest_sessions_status').on(table.status),
    // One guest checkout per charging session.
    uniqueIndex('uq_guest_sessions_charging_session').on(table.chargingSessionId),
    uniqueIndex('uq_guest_sessions_link_token').on(table.linkTokenHash),
    // One payment at the provider holds for one guest session.
    uniqueIndex('uq_guest_sessions_provider_payment')
      .on(table.provider, table.providerPaymentId)
      .where(sql`${table.providerPaymentId} IS NOT NULL`),
  ],
);

/**
 * One row per start key a guest page sent (or asked about), written before the
 * hold and settled before the reply. `packages/payments/src/guest-start-request.ts`
 * is its only writer and reader. The key itself is never stored, only its hash:
 * it opens the guest's session.
 */
export const guestStartRequests = pgTable(
  'guest_start_requests',
  {
    keyHash: varchar('key_hash', { length: 64 }).primaryKey(),
    stationOcppId: varchar('station_ocpp_id', { length: 255 }).notNull(),
    evseId: integer('evse_id').notNull(),
    // Null: the page asked about a key the server never received, so it is closed.
    sessionToken: varchar('session_token', { length: 64 }).unique(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    // Null while the hold and the station command run.
    settledAt: timestamp('settled_at', { withTimezone: true }),
    // Why the start was refused (an API error code). Null: it was not refused.
    refusalCode: varchar('refusal_code', { length: 64 }),
    // Whether the server knows that no hold is left on the card of a refused start.
    holdReleased: boolean('hold_released'),
  },
  (table) => [index('idx_guest_start_requests_received').on(table.receivedAt)],
);

export const driverTokens = pgTable(
  'driver_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('driverToken')),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
    idToken: varchar('id_token', { length: 255 }).notNull(),
    tokenType: varchar('token_type', { length: 20 }).notNull(),
    // Free-text label the operator or the driver gives the token, e.g.
    // "Pool card fleet 3". Not sent to stations or OCPI partners.
    label: varchar('label', { length: 100 }),
    isActive: boolean('is_active').notNull().default(true),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: varchar('revoked_reason', { length: 100 }),
    // Who deactivated the token: 'operator', 'driver', 'system' or 'fleet' (a fleet
    // user). Null while active. A driver may reactivate only a token the driver
    // deactivated.
    deactivatedBy: varchar('deactivated_by', { length: 10 }).$type<
      'operator' | 'driver' | 'system' | 'fleet'
    >(),
    // Prepaid credit in cents of the company currency (OCPP 2.1 C17). Null
    // means the token is not prepaid. Zero or less is answered NoCredit.
    prepaidBalanceCents: integer('prepaid_balance_cents'),
    // The vehicle this card belongs to (a card per bus is common). Must be a
    // vehicle of the token's driver; the session started with the card charges
    // that vehicle (route-aware charging).
    vehicleId: text('vehicle_id').references(() => vehicles.id, { onDelete: 'set null' }),
    // The fleet that owns this card (a fleet RFID card), null for a driver's own card.
    // A fleet that still owns cards cannot be deleted.
    fleetId: text('fleet_id').references(() => fleets.id, { onDelete: 'restrict' }),
    // The most a fleet card may cost in one calendar month of the system
    // timezone, in cents of the company currency. Null means no limit.
    monthlyLimitCents: integer('monthly_limit_cents'),
    // Where a fleet card may charge (FLEET_CARD_CHARGE_SCOPES of
    // @evtivity/lib/fleet-usage-limits): the operator's whole network, the
    // fleet's stations, or the sites in driver_token_charge_sites. A card
    // without a fleet is always 'network'.
    chargeScope: varchar('charge_scope', { length: 16 }).notNull().default('network'),
    // Usage limits of a fleet card (null: none): sessions per calendar day,
    // sessions at once, and kWh per calendar month (system timezone).
    dailySessionLimit: integer('daily_session_limit'),
    concurrentSessionLimit: integer('concurrent_session_limit'),
    monthlyEnergyLimitKwh: integer('monthly_energy_limit_kwh'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_driver_tokens_id_token').on(table.idToken),
    // Stations look card ids up regardless of letter case (OCPP idTokens).
    index('idx_driver_tokens_id_token_lower').on(sql`lower(${table.idToken})`),
    index('idx_driver_tokens_driver_id').on(table.driverId),
    index('idx_driver_tokens_expires_at').on(table.expiresAt),
    index('idx_driver_tokens_vehicle_id').on(table.vehicleId),
    index('idx_driver_tokens_fleet_id')
      .on(table.fleetId)
      .where(sql`${table.fleetId} IS NOT NULL`),
    uniqueIndex('uq_driver_tokens_id_token_type').on(table.idToken, table.tokenType),
    check(
      'driver_tokens_deactivated_by_check',
      sql`${table.deactivatedBy} IS NULL OR ${table.deactivatedBy} IN ('operator', 'driver', 'system', 'fleet')`,
    ),
    check(
      'driver_tokens_monthly_limit_check',
      sql`${table.monthlyLimitCents} IS NULL OR ${table.monthlyLimitCents} > 0`,
    ),
    check(
      'driver_tokens_charge_scope_check',
      sql`${table.chargeScope} IN ('network', 'fleet_stations', 'sites')`,
    ),
    check(
      'driver_tokens_usage_limits_check',
      sql`(${table.dailySessionLimit} IS NULL OR ${table.dailySessionLimit} > 0) AND (${table.concurrentSessionLimit} IS NULL OR ${table.concurrentSessionLimit} > 0) AND (${table.monthlyEnergyLimitKwh} IS NULL OR ${table.monthlyEnergyLimitKwh} > 0)`,
    ),
  ],
);

/** The sites a fleet card with charge scope 'sites' may charge at. */
export const driverTokenChargeSites = pgTable(
  'driver_token_charge_sites',
  {
    tokenId: text('token_id')
      .notNull()
      .references(() => driverTokens.id, { onDelete: 'cascade' }),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'driver_token_charge_sites_pkey', columns: [table.tokenId, table.siteId] }),
    index('idx_driver_token_charge_sites_site').on(table.siteId),
  ],
);

// A token value that no longer exists: the token was deleted, or its value or
// type changed. OCPI cannot delete a Token (12.1.1): the eMSP Tokens sender
// serves these as valid = false with last_updated = invalidated_at, so a CPO
// that cached the token learns it on its next pull. Written only by the token
// service. A live token with the same value and type supersedes it.
export const driverTokenTombstones = pgTable(
  'driver_token_tombstones',
  {
    id: serial('id').primaryKey(),
    idToken: varchar('id_token', { length: 255 }).notNull(),
    tokenType: varchar('token_type', { length: 20 }).notNull(),
    invalidatedAt: timestamp('invalidated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_driver_token_tombstones_token').on(table.idToken, table.tokenType),
    index('idx_driver_token_tombstones_invalidated_at').on(table.invalidatedAt),
  ],
);

// tokenAuditLog moved to schema/audit.ts as part of the unified per-entity
// audit scheme (migration 0035). Re-exported here for backward compatibility
// with importers that still reach into schema/drivers.
export { tokenAuditLog, tokenAuditActionEnum } from './audit.js';

export const authorizeOutcomeEnum = pgEnum('authorize_outcome', [
  'accepted',
  'invalid',
  'blocked',
  'expired',
  'no_credit',
  'concurrent_tx',
  'unknown',
  'db_error',
  'not_at_this_location',
  'not_at_this_time',
]);

export const authorizeAttempts = pgTable(
  'authorize_attempts',
  {
    id: serial('id').primaryKey(),
    stationId: text('station_id'),
    idToken: varchar('id_token', { length: 255 }).notNull(),
    tokenType: varchar('token_type', { length: 20 }),
    matchedTokenId: text('matched_token_id'),
    matchedDriverId: text('matched_driver_id'),
    outcome: authorizeOutcomeEnum('outcome').notNull(),
    ocppVersion: varchar('ocpp_version', { length: 10 }),
    reason: varchar('reason', { length: 200 }),
    // The vehicle id the start carried (the token itself, a 2.1 additionalInfo
    // entry or a vehicle-shaped 1.6 idTag), normalized, refused starts included.
    vehicleIdValue: varchar('vehicle_id_value', { length: 255 }),
    vehicleIdType: varchar('vehicle_id_type', { length: 20 }),
    // The Autocharge vehicle that authorized (or refused) the start. No foreign
    // key, so the log survives a deleted vehicle.
    matchedVehicleId: text('matched_vehicle_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_authorize_attempts_station_created_at').on(table.stationId, table.createdAt),
    index('idx_authorize_attempts_id_token').on(table.idToken),
    index('idx_authorize_attempts_outcome').on(table.outcome),
    index('idx_authorize_attempts_created_at').on(table.createdAt),
    index('idx_authorize_attempts_matched_token_id').on(table.matchedTokenId),
    index('idx_authorize_attempts_matched_driver_id').on(table.matchedDriverId),
  ],
);

export const vehicles = pgTable(
  'vehicles',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('vehicle')),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    make: varchar('make', { length: 100 }),
    model: varchar('model', { length: 100 }),
    year: varchar('year', { length: 4 }),
    // Stored normalized (uppercase, @evtivity/lib/vehicle-id).
    vin: varchar('vin', { length: 17 }),
    licensePlate: varchar('license_plate', { length: 20 }),
    // How the vehicle looks (@evtivity/lib/vehicle-appearance): the 3D site
    // layout draws a car of this body type in this color. Both optional.
    color: varchar('color', { length: 20 }).$type<VehicleColor>(),
    bodyType: varchar('body_type', { length: 20 }).$type<VehicleBodyType>(),
    // The EV charging controller id (ISO 15118 EVCCID, the MAC address for
    // ISO 15118-2 and DIN 70121) as normalized by @evtivity/lib/vehicle-id:
    // a MAC address as 12 uppercase hex digits.
    evccid: varchar('evccid', { length: 255 }),
    // Autocharge (charge by plugging in): a start the charger sends with this
    // vehicle's VIN or EVCCID is authorized as the vehicle's driver.
    autochargeEnabled: boolean('autocharge_enabled').notNull().default(false),
    // Set by an operator block: the vehicle's ids are refused like a blocked
    // token and the driver cannot turn Autocharge back on.
    autochargeBlockedAt: timestamp('autocharge_blocked_at', { withTimezone: true }),
    // Usable battery size, needed for state of charge departure targets
    // (route-aware charging).
    batteryCapacityKwh: numeric('battery_capacity_kwh', { precision: 7, scale: 2 }),
    // What the vehicle accepts. Null: the charger maximum.
    maxChargePowerKw: numeric('max_charge_power_kw', { precision: 7, scale: 2 }),
    // Power the vehicle draws while it preconditions (heating, cooling, battery
    // conditioning); the charging plan reserves it in a preconditioning window.
    // Null reserves nothing (features/vdv-463.md).
    preconditioningPowerKw: numeric('preconditioning_power_kw', { precision: 6, scale: 2 }),
    // Length of an automatic preconditioning window that names no start time.
    preconditioningMinutes: smallint('preconditioning_minutes').notNull().default(30),
    // AC phases the onboard charger uses (1 or 3). Null: not known.
    acPhases: smallint('ac_phases'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_vehicles_driver_id').on(table.driverId),
    index('idx_vehicles_evccid').on(table.evccid),
    index('idx_vehicles_vin').on(table.vin),
    // One Autocharge vehicle per id, so a start resolves to one driver.
    uniqueIndex('uq_vehicles_autocharge_evccid')
      .on(table.evccid)
      .where(sql`${table.autochargeEnabled} AND ${table.evccid} IS NOT NULL`),
    uniqueIndex('uq_vehicles_autocharge_vin')
      .on(table.vin)
      .where(sql`${table.autochargeEnabled} AND ${table.vin} IS NOT NULL`),
    check(
      'vehicles_autocharge_id_check',
      sql`NOT ${table.autochargeEnabled} OR ${table.evccid} IS NOT NULL OR ${table.vin} IS NOT NULL`,
    ),
    check(
      'vehicles_color_check',
      sql`${table.color} IS NULL OR ${table.color} IN ('white', 'black', 'silver', 'grey', 'blue', 'red', 'green', 'brown_beige', 'yellow_orange', 'other')`,
    ),
    check(
      'vehicles_body_type_check',
      sql`${table.bodyType} IS NULL OR ${table.bodyType} IN ('sedan', 'hatchback', 'suv', 'pickup_truck', 'van', 'box_truck', 'bus', 'semi_truck')`,
    ),
    check(
      'vehicles_battery_capacity_check',
      sql`${table.batteryCapacityKwh} IS NULL OR ${table.batteryCapacityKwh} BETWEEN 1 AND 2000`,
    ),
    check(
      'vehicles_max_charge_power_check',
      sql`${table.maxChargePowerKw} IS NULL OR ${table.maxChargePowerKw} BETWEEN 1 AND 3750`,
    ),
    check(
      'vehicles_preconditioning_power_check',
      sql`${table.preconditioningPowerKw} IS NULL OR ${table.preconditioningPowerKw} BETWEEN 0.5 AND 500`,
    ),
    check(
      'vehicles_preconditioning_minutes_check',
      sql`${table.preconditioningMinutes} BETWEEN 5 AND 240`,
    ),
    check(
      'vehicles_ac_phases_check',
      sql`${table.acPhases} IS NULL OR ${table.acPhases} IN (1, 3)`,
    ),
  ],
);

/**
 * Who a fleet's account invoices are addressed to: the fleet (one invoice per
 * month to the billing contacts) or each member (one invoice per member per
 * month to the driver). fleets.account_invoice_recipient.
 */
export const ACCOUNT_INVOICE_RECIPIENTS = ['fleet', 'member'] as const;
export type AccountInvoiceRecipient = (typeof ACCOUNT_INVOICE_RECIPIENTS)[number];

/**
 * The date of a fleet's account invoices (fleet and member invoices):
 * `run_date` (the day it is issued) or `period_end` (the last day of the
 * billed month, system timezone, when issued after it).
 */
export const INVOICE_DATE_MODES = ['run_date', 'period_end'] as const;
export type InvoiceDateMode = (typeof INVOICE_DATE_MODES)[number];

export const fleets = pgTable(
  'fleets',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('fleet')),
    name: varchar('name', { length: 255 }).notNull(),
    description: varchar('description', { length: 500 }),
    // Charge on account: the members' sessions are billed to the fleet (no card,
    // no hold). Off: the members pay by card. See features/fleet-billing.md.
    accountBillingEnabled: boolean('account_billing_enabled').notNull().default(false),
    // Who the account invoices go to ('fleet' or 'member'). The members'
    // sessions are stamped with it at start (charging_sessions.member_billed).
    accountInvoiceRecipient: varchar('account_invoice_recipient', { length: 8 })
      .$type<AccountInvoiceRecipient>()
      .notNull()
      .default('fleet'),
    // Fleet billing profile (who the fleet invoice goes to and how). Written
    // only by updateFleetBillingProfile in fleet.service.ts.
    billingContactEmails: text('billing_contact_emails')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    billingLegalName: varchar('billing_legal_name', { length: 255 }),
    billingStreet: varchar('billing_street', { length: 255 }),
    billingCity: varchar('billing_city', { length: 100 }),
    billingState: varchar('billing_state', { length: 100 }),
    billingZip: varchar('billing_zip', { length: 20 }),
    billingCountry: varchar('billing_country', { length: 100 }),
    billingTaxId: varchar('billing_tax_id', { length: 50 }),
    invoiceLanguage: varchar('invoice_language', { length: 10 }).notNull().default('en'),
    // Days from issue to due date; null uses the invoice.paymentTermsDays setting.
    paymentTermsDays: integer('payment_terms_days'),
    // The monthly run invoices the fleet automatically (needs a billing contact).
    autoInvoice: boolean('auto_invoice').notNull().default(false),
    // The invoice date of the fleet's account invoices (INVOICE_DATE_MODES).
    invoiceDateMode: varchar('invoice_date_mode', { length: 16 })
      .$type<InvoiceDateMode>()
      .notNull()
      .default('run_date'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // Credit limit of the account billing (cents of the company currency, null:
    // no limit). An account start is refused while the fleet's exposure is at or
    // above it; the billing contacts are warned at the warning percent. See
    // features/fleet-billing.md (credit limit).
    creditLimitCents: integer('credit_limit_cents'),
    creditLimitWarningPercent: smallint('credit_limit_warning_percent').notNull().default(80),
    // Usage limits of the fleet's account sessions and roaming CDRs (null:
    // none; calendar day and month of the system timezone), and the percent
    // of a limit at which the fleet managers and operators are warned.
    // Written only by setFleetUsageLimits (fleet.service.ts).
    dailySessionLimit: integer('daily_session_limit'),
    concurrentSessionLimit: integer('concurrent_session_limit'),
    monthlyEnergyLimitKwh: integer('monthly_energy_limit_kwh'),
    monthlySpendLimitCents: integer('monthly_spend_limit_cents'),
    memberMonthlySpendLimitCents: integer('member_monthly_spend_limit_cents'),
    usageAlertPercent: smallint('usage_alert_percent').notNull().default(80),
    // The invoice template of the fleet's invoices and its members' invoices;
    // null uses the default template.
    invoiceTemplateId: text('invoice_template_id').references(
      (): AnyPgColumn => invoiceTemplates.id,
      { onDelete: 'restrict' },
    ),
    // The line discount of the fleet's and its members' account invoices,
    // applied at issue and frozen on the lines. Written only by
    // updateFleetBillingProfile (fleet.service.ts).
    invoiceDiscountKind: varchar('invoice_discount_kind', { length: 8 }).$type<
      'percent' | 'fixed'
    >(),
    invoiceDiscountPercent: numeric('invoice_discount_percent', { precision: 5, scale: 2 }),
    invoiceDiscountFixedCents: integer('invoice_discount_fixed_cents'),
    invoiceDiscountLabel: varchar('invoice_discount_label', { length: 100 }),
    // Reverse charge: the fleet's invoices carry no VAT and say the recipient owes
    // it (VAT Directive Art. 196, 226(11a)); needs the fleet's VAT ID. Written only
    // by updateFleetBillingProfile (fleet.service.ts).
    reverseCharge: boolean('reverse_charge').notNull().default(false),
    // The fleet's e-invoice buyer reference (BT-10, the Leitweg-ID of a German
    // public buyer).
    einvoiceBuyerReference: varchar('einvoice_buyer_reference', { length: 100 }),
    // The fleet's registered e-invoice endpoint (Peppol participant id, BT-49): an
    // EAS scheme of four digits and the id. Peppol BIS and PINT need it.
    einvoiceEndpointScheme: varchar('einvoice_endpoint_scheme', { length: 4 }),
    einvoiceEndpointId: varchar('einvoice_endpoint_id', { length: 100 }),
  },
  (table) => [
    index('idx_fleets_invoice_template_id')
      .on(table.invoiceTemplateId)
      .where(sql`invoice_template_id IS NOT NULL`),
    check(
      'fleets_invoice_discount_check',
      sql`(${table.invoiceDiscountKind} IS NULL AND ${table.invoiceDiscountPercent} IS NULL AND ${table.invoiceDiscountFixedCents} IS NULL AND ${table.invoiceDiscountLabel} IS NULL)
        OR (${table.invoiceDiscountKind} = 'percent' AND ${table.invoiceDiscountPercent} BETWEEN 0.01 AND 100 AND ${table.invoiceDiscountFixedCents} IS NULL AND ${table.invoiceDiscountLabel} IS NOT NULL AND length(btrim(${table.invoiceDiscountLabel})) BETWEEN 1 AND 100)
        OR (${table.invoiceDiscountKind} = 'fixed' AND ${table.invoiceDiscountFixedCents} > 0 AND ${table.invoiceDiscountPercent} IS NULL AND ${table.invoiceDiscountLabel} IS NOT NULL AND length(btrim(${table.invoiceDiscountLabel})) BETWEEN 1 AND 100)`,
    ),
    check(
      'fleets_reverse_charge_vat_id_check',
      sql`NOT ${table.reverseCharge} OR length(btrim(coalesce(${table.billingTaxId}, ''))) > 0`,
    ),
    check(
      'fleets_einvoice_endpoint_check',
      sql`(${table.einvoiceEndpointScheme} IS NULL AND ${table.einvoiceEndpointId} IS NULL)
        OR (${table.einvoiceEndpointScheme} ~ '^[0-9]{4}$' AND length(btrim(coalesce(${table.einvoiceEndpointId}, ''))) > 0)`,
    ),
    check(
      'fleets_payment_terms_days_check',
      sql`${table.paymentTermsDays} IS NULL OR ${table.paymentTermsDays} BETWEEN 0 AND 365`,
    ),
    check(
      'fleets_auto_invoice_contact_check',
      sql`NOT ${table.autoInvoice} OR cardinality(${table.billingContactEmails}) > 0`,
    ),
    check(
      'fleets_credit_limit_cents_check',
      sql`${table.creditLimitCents} IS NULL OR ${table.creditLimitCents} > 0`,
    ),
    check(
      'fleets_credit_limit_warning_percent_check',
      sql`${table.creditLimitWarningPercent} BETWEEN 1 AND 99`,
    ),
    check(
      'fleets_account_invoice_recipient_check',
      sql`${table.accountInvoiceRecipient} IN ('fleet', 'member')`,
    ),
    check(
      'fleets_usage_limits_check',
      sql`(${table.dailySessionLimit} IS NULL OR ${table.dailySessionLimit} > 0) AND (${table.concurrentSessionLimit} IS NULL OR ${table.concurrentSessionLimit} > 0) AND (${table.monthlyEnergyLimitKwh} IS NULL OR ${table.monthlyEnergyLimitKwh} > 0) AND (${table.monthlySpendLimitCents} IS NULL OR ${table.monthlySpendLimitCents} > 0) AND (${table.memberMonthlySpendLimitCents} IS NULL OR ${table.memberMonthlySpendLimitCents} > 0)`,
    ),
    check('fleets_usage_alert_percent_check', sql`${table.usageAlertPercent} BETWEEN 1 AND 99`),
    check(
      'fleets_invoice_date_mode_check',
      sql`${table.invoiceDateMode} IN ('run_date', 'period_end')`,
    ),
  ],
);

/** The credit limit notices of a fleet: a warning and a reached notice. */
export const FLEET_CREDIT_LIMIT_NOTICE_KINDS = ['warning', 'reached'] as const;
export type FleetCreditLimitNoticeKind = (typeof FLEET_CREDIT_LIMIT_NOTICE_KINDS)[number];

/**
 * One row per fleet, calendar month (system timezone), notice kind and limit:
 * the claim that sends fleet.CreditLimitWarning and fleet.CreditLimitReached
 * once per month and limit (P7), so a changed limit notifies again.
 */
export const fleetCreditLimitNotices = pgTable(
  'fleet_credit_limit_notices',
  {
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    periodStart: date('period_start').notNull(),
    kind: varchar('kind', { length: 8 }).$type<FleetCreditLimitNoticeKind>().notNull(),
    exposureCents: bigint('exposure_cents', { mode: 'number' }).notNull(),
    limitCents: bigint('limit_cents', { mode: 'number' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'fleet_credit_limit_notices_pkey',
      columns: [table.fleetId, table.periodStart, table.kind, table.limitCents],
    }),
    check('fleet_credit_limit_notices_kind_check', sql`${table.kind} IN ('warning', 'reached')`),
  ],
);

/**
 * One row per fleet RFID card, calendar month (system timezone) and monthly
 * limit: the claim that sends the member holding the card
 * token.MonthlyLimitReached once per month and limit (a raised limit that is
 * reached again notifies again).
 */
export const cardMonthlyLimitNotices = pgTable(
  'card_monthly_limit_notices',
  {
    tokenId: text('token_id')
      .notNull()
      .references(() => driverTokens.id, { onDelete: 'cascade' }),
    periodStart: date('period_start').notNull(),
    limitCents: integer('limit_cents').notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'card_monthly_limit_notices_pkey',
      columns: [table.tokenId, table.periodStart, table.limitCents],
    }),
  ],
);

/**
 * A money limit of a fleet or an RFID card that a save replaced (`kind` as in limit-room.ts, null
 * for none before). A reading that comes late is billed up to the limit that applied when it was
 * measured, the first one replaced after it, or the current one when that is higher. Written by applyLimitsToRunningSessions only.
 */
export const moneyLimitChanges = pgTable(
  'money_limit_changes',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    fleetId: text('fleet_id').references(() => fleets.id, { onDelete: 'cascade' }),
    tokenId: text('token_id').references(() => driverTokens.id, { onDelete: 'cascade' }),
    kind: varchar('kind', { length: 16 }).notNull(),
    limitCents: integer('limit_cents'),
    replacedAt: timestamp('replaced_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_money_limit_changes_fleet')
      .on(table.fleetId, table.replacedAt)
      .where(sql`${table.fleetId} IS NOT NULL`),
    index('idx_money_limit_changes_token')
      .on(table.tokenId, table.replacedAt)
      .where(sql`${table.tokenId} IS NOT NULL`),
    check(
      'money_limit_changes_subject_check',
      sql`num_nonnulls(${table.fleetId}, ${table.tokenId}) = 1`,
    ),
  ],
);

/**
 * The claim of a usage limit alert (fleet.UsageLimitWarning,
 * fleet.UsageLimitReached): one row per fleet, subject (`fleet`,
 * `member:<driverId>` or `card:<tokenId>`), limit kind, level, period and
 * limit value, so each alert goes out once and a changed limit alerts again.
 */
export const fleetUsageLimitNotices = pgTable(
  'fleet_usage_limit_notices',
  {
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    subject: varchar('subject', { length: 80 }).notNull(),
    kind: varchar('kind', { length: 24 }).notNull(),
    level: varchar('level', { length: 8 }).notNull(),
    periodStart: date('period_start').notNull(),
    limitValue: bigint('limit_value', { mode: 'number' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      name: 'fleet_usage_limit_notices_pkey',
      columns: [
        table.fleetId,
        table.subject,
        table.kind,
        table.level,
        table.periodStart,
        table.limitValue,
      ],
    }),
    check(
      'fleet_usage_limit_notices_level_check',
      sql`${table.level} IN ('warning', 'reached', 'too_low')`,
    ),
  ],
);

/**
 * One row per fleet and month (system timezone) whose scheduled invoice job
 * failed for good. `invoice_number` is the live invoice of the month at the
 * failure (issued, email not sent), null when none was issued. The hourly
 * fleet-invoice-run cron claims the rows not reported yet (`reported_at`) and
 * sends one fleet.InvoiceRunFailed digest per month. The scheduled run skips
 * a recorded month: the operator bills it by hand.
 */
export const fleetInvoiceRunFailures = pgTable(
  'fleet_invoice_run_failures',
  {
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    periodStart: date('period_start').notNull(),
    invoiceNumber: text('invoice_number'),
    errorMessage: text('error_message').notNull(),
    failedAt: timestamp('failed_at', { withTimezone: true }).notNull().defaultNow(),
    reportedAt: timestamp('reported_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: 'fleet_invoice_run_failures_pkey',
      columns: [table.fleetId, table.periodStart],
    }),
    index('idx_fleet_invoice_run_failures_unreported')
      .on(table.failedAt)
      .where(sql`${table.reportedAt} IS NULL`),
  ],
);

/**
 * One row per fleet, driver and month (system timezone) whose scheduled member
 * invoice job failed for good, as fleet_invoice_run_failures is per fleet. A
 * table of its own because v0.1.45 upserts on that table's primary key.
 */
export const fleetMemberInvoiceRunFailures = pgTable(
  'fleet_member_invoice_run_failures',
  {
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    periodStart: date('period_start').notNull(),
    invoiceNumber: text('invoice_number'),
    errorMessage: text('error_message').notNull(),
    failedAt: timestamp('failed_at', { withTimezone: true }).notNull().defaultNow(),
    reportedAt: timestamp('reported_at', { withTimezone: true }),
  },
  (table) => [
    primaryKey({
      name: 'fleet_member_invoice_run_failures_pkey',
      columns: [table.fleetId, table.driverId, table.periodStart],
    }),
    index('idx_fleet_member_invoice_run_failures_unreported')
      .on(table.failedAt)
      .where(sql`${table.reportedAt} IS NULL`),
  ],
);

export const fleetDrivers = pgTable(
  'fleet_drivers',
  {
    id: serial('id').primaryKey(),
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    // The member pays by card although the fleet bills on account.
    accountBillingOptOut: boolean('account_billing_opt_out').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_fleet_drivers_fleet_id').on(table.fleetId),
    index('idx_fleet_drivers_driver_id').on(table.driverId),
    unique('uq_fleet_drivers_fleet_driver').on(table.fleetId, table.driverId),
  ],
);

export const fleetStations = pgTable(
  'fleet_stations',
  {
    id: serial('id').primaryKey(),
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_fleet_stations_fleet_id').on(table.fleetId),
    index('idx_fleet_stations_station_id').on(table.stationId),
    unique('uq_fleet_stations_fleet_station').on(table.fleetId, table.stationId),
  ],
);

export const driverFavoriteStations = pgTable(
  'driver_favorite_stations',
  {
    id: serial('id').primaryKey(),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    // A unit of the station, or null for the whole station. Kept on the row's
    // own station and deleted with its unit (composite key below).
    unitId: text('unit_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // NULLS NOT DISTINCT in the migration (0490), which drizzle cannot express;
    // this declaration is for drift detection only.
    uniqueIndex('uq_driver_favorite_stations_unit').on(
      table.driverId,
      table.stationId,
      table.unitId,
    ),
    index('idx_driver_favorite_stations_driver').on(table.driverId),
    foreignKey({
      columns: [table.unitId, table.stationId],
      foreignColumns: [stationUnits.id, stationUnits.stationId],
      name: 'fk_driver_favorite_stations_unit',
    }).onDelete('cascade'),
  ],
);

export const stationWatches = pgTable(
  'station_watches',
  {
    id: serial('id').primaryKey(),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    // Unfired watches auto-expire so stale rows do not linger after a driver
    // forgets about them. The dispatch path filters on expires_at > now().
    expiresAt: timestamp('expires_at', { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '24 hours'`),
    // A unit of the station, or null for the whole station (as favorites).
    unitId: text('unit_id'),
  },
  (table) => [
    // NULLS NOT DISTINCT in the migration (0490); drift detection only.
    uniqueIndex('uq_station_watches_unit').on(table.driverId, table.stationId, table.unitId),
    foreignKey({
      columns: [table.unitId, table.stationId],
      foreignColumns: [stationUnits.id, stationUnits.stationId],
      name: 'fk_station_watches_unit',
    }).onDelete('cascade'),
    index('idx_station_watches_driver').on(table.driverId),
    index('idx_station_watches_station').on(table.stationId),
    // Supports the cache refresh (expires_at > now()) and the prune cron.
    index('idx_station_watches_expires').on(table.expiresAt),
  ],
);

export const vehicleEfficiencyLookup = pgTable(
  'vehicle_efficiency_lookup',
  {
    id: serial('id').primaryKey(),
    make: varchar('make', { length: 100 }).notNull(),
    model: varchar('model', { length: 100 }).notNull(),
    year: varchar('year', { length: 4 }),
    efficiencyMiPerKwh: numeric('efficiency_mi_per_kwh', { precision: 5, scale: 2 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('idx_vel_make_model_year').on(
      sql`LOWER(${table.make})`,
      sql`LOWER(${table.model})`,
      sql`COALESCE(${table.year}, '')`,
    ),
  ],
);
