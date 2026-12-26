// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  text,
  serial,
  varchar,
  boolean,
  timestamp,
  integer,
  uuid,
  bigint,
  index,
  check,
  unique,
  uniqueIndex,
  customType,
} from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import { sql } from 'drizzle-orm';
import type { UserAccessScope } from '@evtivity/lib/user-access-scope';
import { createId } from '../lib/id.js';
import { drivers, fleets } from './drivers.js';
import { sites } from './assets.js';

export const roles = pgTable('roles', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId('role')),
  name: varchar('name', { length: 100 }).notNull().unique(),
  description: varchar('description', { length: 500 }),
  permissions: jsonb('permissions').notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const users = pgTable(
  'users',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('user')),
    email: varchar('email', { length: 255 }).notNull().unique(),
    passwordHash: varchar('password_hash', { length: 255 }).notNull(),
    firstName: varchar('first_name', { length: 100 }),
    lastName: varchar('last_name', { length: 100 }),
    phone: varchar('phone', { length: 50 }),
    roleId: text('role_id')
      .notNull()
      .references(() => roles.id),
    isActive: boolean('is_active').notNull().default(true),
    mustResetPassword: boolean('must_reset_password').notNull().default(false),
    language: varchar('language', { length: 10 }).notNull().default('en'),
    timezone: varchar('timezone', { length: 50 }).notNull().default('America/New_York'),
    themePreference: varchar('theme_preference', { length: 10 }).notNull().default('light'),
    // The UI theme (default, soft, high-contrast; @evtivity/lib/ui-theme). theme_preference is the mode.
    uiTheme: varchar('ui_theme', { length: 20 }).notNull().default('default'),
    hasAllSiteAccess: boolean('has_all_site_access').notNull().default(false),
    // 'sites' (all sites or the assigned sites) or 'fleets' (only the assigned fleets).
    // A fleet user never has all-site access.
    accessScope: varchar('access_scope', { length: 10 })
      .$type<UserAccessScope>()
      .notNull()
      .default('sites'),
    mfaEnabled: boolean('mfa_enabled').notNull().default(false),
    mfaMethod: varchar('mfa_method', { length: 20 }),
    totpSecretEnc: varchar('totp_secret_enc', { length: 500 }),
    // The last TOTP time step a sign-in accepted: a code of that step or an
    // earlier one is refused, so an observed code cannot be replayed.
    totpLastStep: bigint('totp_last_step', { mode: 'number' }),
    // How the account was created: 'password' or 'sso' (auto-provisioned by
    // a SAML sign-in). While SSO is enabled an SSO account has no password
    // sign-in, reset or change.
    authSource: varchar('auth_source', { length: 20 }).notNull().default('password'),
    // The IdP subject (issuer and NameID) of the account's first SSO sign-in: later
    // SSO sign-ins match on it, never on the asserted email alone.
    ssoSubject: text('sso_subject'),
    // An admin, or the user with a fresh proof, allowed SSO to link this password
    // account at its next SSO sign-in (cleared when the subject is stored).
    ssoLinkAllowed: boolean('sso_link_allowed').notNull().default(false),
    // Raised by every change that must end the access tokens issued before it
    // (logout, password, MFA, role, permissions, deactivation). An access
    // token carries the version it was issued under (`sv`).
    sessionVersion: integer('session_version').notNull().default(0),
    // Per-account sign-in backoff: failed password sign-ins in a row and the
    // time until which the next one is refused.
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    loginLockedUntil: timestamp('login_locked_until', { withTimezone: true }),
    // The same for MFA codes after the password step.
    mfaFailedCount: integer('mfa_failed_count').notNull().default(0),
    mfaLockedUntil: timestamp('mfa_locked_until', { withTimezone: true }),
    // The same for factor proofs from a signed-in session, apart from sign-in.
    proofFailedCount: integer('proof_failed_count').notNull().default(0),
    proofLockedUntil: timestamp('proof_locked_until', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    // The user's avatar, written only by the user avatar service: 'generated'
    // with the DiceBear options (@evtivity/lib/account-avatar), or 'image' with
    // the clean S3 object of an uploaded picture. Same shapes as drivers.
    avatarKind: varchar('avatar_kind', { length: 16 }),
    avatarOptions: jsonb('avatar_options'),
    avatarS3Key: text('avatar_s3_key'),
    avatarS3Bucket: text('avatar_s3_bucket'),
    avatarUpdatedAt: timestamp('avatar_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'users_avatar_check',
      sql`(${table.avatarKind} IS NULL AND ${table.avatarOptions} IS NULL AND ${table.avatarS3Key} IS NULL AND ${table.avatarS3Bucket} IS NULL)
        OR (${table.avatarKind} = 'generated' AND ${table.avatarOptions} IS NOT NULL AND ${table.avatarS3Key} IS NULL AND ${table.avatarS3Bucket} IS NULL)
        OR (${table.avatarKind} = 'image' AND ${table.avatarOptions} IS NULL AND ${table.avatarS3Key} IS NOT NULL AND ${table.avatarS3Bucket} IS NOT NULL)`,
    ),
    index('idx_users_email').on(table.email),
    index('idx_users_role_id').on(table.roleId),
    uniqueIndex('idx_users_sso_subject')
      .on(table.ssoSubject)
      .where(sql`"sso_subject" IS NOT NULL`),
    check('users_auth_source_check', sql`"auth_source" IN ('password', 'sso')`),
    check('users_ui_theme_check', sql`"ui_theme" IN ('default', 'soft', 'high-contrast')`),
    check('users_access_scope_check', sql`"access_scope" IN ('sites', 'fleets')`),
    check('users_fleet_scope_check', sql`"access_scope" <> 'fleets' OR NOT "has_all_site_access"`),
  ],
);

export const userTokens = pgTable(
  'user_tokens',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 255 }).notNull(),
    type: varchar('type', { length: 20 }).notNull(),
    // A verification link confirms only the address it was sent to: SHA-256 of that
    // address in lower case. Null for every other type and for links of older releases.
    emailHash: varchar('email_hash', { length: 64 }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_user_tokens_user_id').on(table.userId),
    index('idx_user_tokens_driver_id').on(table.driverId),
    index('idx_user_tokens_token_hash').on(table.tokenHash),
    check(
      'user_tokens_exactly_one_actor',
      sql`("user_id" IS NOT NULL AND "driver_id" IS NULL) OR ("user_id" IS NULL AND "driver_id" IS NOT NULL)`,
    ),
  ],
);

// A browser that signed in to the account before (OWASP device cookies): the
// SHA-256 of its cookie, and its own password failure count and lock, so the
// account lockout another client causes never locks this browser out.
export const signInDevices = pgTable(
  'sign_in_devices',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    failedCount: integer('failed_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('idx_sign_in_devices_token_hash').on(table.tokenHash),
    index('idx_sign_in_devices_user_id').on(table.userId),
    index('idx_sign_in_devices_driver_id').on(table.driverId),
    check('sign_in_devices_one_account', sql`("user_id" IS NOT NULL) <> ("driver_id" IS NOT NULL)`),
  ],
);

// Name of the temporary API key the OCTT conformance runner creates. The auth
// layer exempts this key from the per-key rate limit because the runner fires
// CSMS-initiated OCPP commands in bursts that legitimately exceed the limit.
export const OCTT_API_KEY_NAME = 'OCTT Runner (temporary)';

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
    tokenHash: varchar('token_hash', { length: 255 }).notNull(),
    type: varchar('type', { length: 20 }).notNull().default('session'),
    name: varchar('name', { length: 255 }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    // The sign-in this session token comes from: every renewal hands it on, so a
    // sign-out ends all its tokens. Null before the first renewal by v0.1.57.
    familyId: uuid('family_id'),
    // The session token that replaced this one at a renewal. No foreign key: a
    // successor the retention job deleted counts as not live (session-renewal.service.ts).
    replacedById: integer('replaced_by_id'),
    permissions: jsonb('permissions'),
    tokenSuffix: varchar('token_suffix', { length: 8 }),
    deviceId: varchar('device_id', { length: 64 }),
    // 'mobile' for a driver refresh token issued to the app, else null.
    client: varchar('client', { length: 16 }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_refresh_tokens_user_id').on(table.userId),
    index('idx_refresh_tokens_driver_id').on(table.driverId),
    index('idx_refresh_tokens_token_hash').on(table.tokenHash),
    check(
      'refresh_tokens_exactly_one_actor',
      sql`("user_id" IS NOT NULL AND "driver_id" IS NULL) OR ("user_id" IS NULL AND "driver_id" IS NOT NULL)`,
    ),
  ],
);

export const userPermissions = pgTable(
  'user_permissions',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    permission: varchar('permission', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('idx_user_permissions_user_perm').on(table.userId, table.permission),
    index('idx_user_permissions_user_id').on(table.userId),
  ],
);

export const mfaChallenges = pgTable(
  'mfa_challenges',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
    codeHash: varchar('code_hash', { length: 255 }).notNull(),
    method: varchar('method', { length: 20 }).notNull(),
    // sign_in, proof or setup: a code confirms only its own purpose.
    purpose: varchar('purpose', { length: 16 }).notNull().default('sign_in'),
    // SHA-256 of the phone number an SMS code was sent to, else null.
    destinationHash: varchar('destination_hash', { length: 64 }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    // Codes tried against this challenge: a guarded UPDATE counts each try
    // and refuses the challenge after MFA_CHALLENGE_MAX_ATTEMPTS.
    attempts: integer('attempts').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_mfa_challenges_user_id').on(table.userId),
    index('idx_mfa_challenges_driver_id').on(table.driverId),
    index('idx_mfa_challenges_destination_hash').on(table.destinationHash),
    check(
      'mfa_challenges_exactly_one_actor',
      sql`("user_id" IS NOT NULL AND "driver_id" IS NULL) OR ("user_id" IS NULL AND "driver_id" IS NOT NULL)`,
    ),
  ],
);

// Single-use MFA recovery codes, stored as argon2id hashes. Written only by
// the API's MFA factor service.
export const mfaRecoveryCodes = pgTable(
  'mfa_recovery_codes',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
    codeHash: varchar('code_hash', { length: 255 }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_mfa_recovery_codes_user_id').on(table.userId),
    index('idx_mfa_recovery_codes_driver_id').on(table.driverId),
    check(
      'mfa_recovery_codes_exactly_one_account',
      sql`("user_id" IS NOT NULL AND "driver_id" IS NULL) OR ("user_id" IS NULL AND "driver_id" IS NOT NULL)`,
    ),
  ],
);

const bytea = customType<{ data: Buffer; driverParam: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

/**
 * WebAuthn credentials (passkeys and FIDO2 security keys) of an operator or a
 * driver: a second factor, and a passwordless sign-in when allowed.
 */
export const webauthnCredentials = pgTable(
  'webauthn_credentials',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: bytea('public_key').notNull(),
    counter: bigint('counter', { mode: 'number' }).notNull().default(0),
    transports: text('transports')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    deviceType: varchar('device_type', { length: 20 }).notNull(),
    backedUp: boolean('backed_up').notNull().default(false),
    aaguid: varchar('aaguid', { length: 36 }),
    userHandle: text('user_handle').notNull(),
    name: varchar('name', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [
    index('idx_webauthn_credentials_user_id').on(table.userId),
    index('idx_webauthn_credentials_driver_id').on(table.driverId),
    check(
      'webauthn_credentials_exactly_one_account',
      sql`("user_id" IS NOT NULL AND "driver_id" IS NULL) OR ("user_id" IS NULL AND "driver_id" IS NOT NULL)`,
    ),
  ],
);

export const userSiteAssignments = pgTable(
  'user_site_assignments',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('userSiteAssignment')),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_user_site_assignments_user_id').on(table.userId),
    index('idx_user_site_assignments_site_id').on(table.siteId),
    uniqueIndex('idx_user_site_assignments_unique').on(table.userId, table.siteId),
  ],
);

export const userFleetAssignments = pgTable(
  'user_fleet_assignments',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('userFleetAssignment')),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_user_fleet_assignments_user_id').on(table.userId),
    index('idx_user_fleet_assignments_fleet_id').on(table.fleetId),
    uniqueIndex('idx_user_fleet_assignments_unique').on(table.userId, table.fleetId),
  ],
);

export const FLEET_INVITATION_STATUSES = [
  'pending',
  'accepted',
  'declined',
  'revoked',
  'expired',
] as const;
export type FleetInvitationStatus = (typeof FLEET_INVITATION_STATUSES)[number];

/**
 * An invitation by email to join a fleet. The emailed token is stored only as
 * its SHA-256. A pending row past its expiry counts as expired.
 */
export const fleetInvitations = pgTable(
  'fleet_invitations',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('fleetInvitation')),
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    email: varchar('email', { length: 255 }).notNull(),
    tokenHash: varchar('token_hash', { length: 64 }).notNull().unique(),
    status: varchar('status', { length: 10 })
      .$type<FleetInvitationStatus>()
      .notNull()
      .default('pending'),
    invitedByUserId: text('invited_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    inviterScope: varchar('inviter_scope', { length: 10 }).$type<UserAccessScope>().notNull(),
    inviterName: varchar('inviter_name', { length: 200 }),
    driverId: text('driver_id').references(() => drivers.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    respondedAt: timestamp('responded_at', { withTimezone: true }),
    revokedByUserId: text('revoked_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_fleet_invitations_pending')
      .on(table.fleetId, table.email)
      .where(sql`${table.status} = 'pending'`),
    index('idx_fleet_invitations_fleet').on(table.fleetId, table.createdAt.desc(), table.id.desc()),
    index('idx_fleet_invitations_email_pending')
      .on(table.email)
      .where(sql`${table.status} = 'pending'`),
    index('idx_fleet_invitations_inviter_created').on(table.invitedByUserId, table.createdAt),
    index('idx_fleet_invitations_expiry')
      .on(table.expiresAt)
      .where(sql`${table.status} = 'pending'`),
    check(
      'fleet_invitations_status_check',
      sql`${table.status} IN ('pending', 'accepted', 'declined', 'revoked', 'expired')`,
    ),
    check(
      'fleet_invitations_inviter_scope_check',
      sql`${table.inviterScope} IN ('sites', 'fleets')`,
    ),
  ],
);

export const userNotificationPreferences = pgTable(
  'user_notification_preferences',
  {
    id: serial('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    smsEnabled: boolean('sms_enabled').notNull().default(true),
    /** Opt-in daily AI proposal digest email (migration 0434). */
    aiDigestEmail: boolean('ai_digest_email').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('uq_user_notification_prefs_user').on(table.userId)],
);

/**
 * The Live dashboard layout of a user: chart order and visibility
 * (`DashboardLayout`, `@evtivity/lib/dashboard-layout`). No row: the default
 * layout. Written only through `lib/dashboard-layout.ts`.
 */
export const userDashboardLayouts = pgTable('user_dashboard_layouts', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  layout: jsonb('layout').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
