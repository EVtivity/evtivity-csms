// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { pgTable, text, varchar, integer, boolean, timestamp, check } from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import { chargingStations } from './assets.js';

// An OCPP Local Controller (plan 2026-12-12, section 8.1). Its own connection
// is the charging_stations row `station_id` (kind 'local_controller'), whose
// site_id is the controller's site (no copy here); its
// members carry charging_stations.local_controller_id. Registered by an
// operator before its first connection. Written only by
// local-controller.service.ts (API) and the OCPP local controller writer
// (reported values, member list delivery).
export const localControllers = pgTable(
  'local_controllers',
  {
    stationId: text('station_id')
      .primaryKey()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    // The unique DNS name of its station-side server certificate (LC.019):
    // the only name the CSMS signs an LCCertificate for.
    dnsName: varchar('dns_name', { length: 253 }).notNull().unique(),
    // Reported by the controller (GetVariables LocalController.*).
    lcUrl: varchar('lc_url', { length: 512 }),
    lcPort: integer('lc_port'),
    lcTlsPort: integer('lc_tls_port'),
    functions: varchar('functions', { length: 128 }),
    // CustomizationCtrlr.CustomImplementationEnabled[org.openchargealliance.othercertificate]:
    // the CSMS signs an LCCertificate only while it is reported true (plan 8.3).
    otherCertificateEnabled: boolean('other_certificate_enabled').notNull().default(false),
    // Whether the controller runs the EVtivity extension (MemberList, ZoneConfig,
    // HeldMessages): 'evtivity', 'standard' (an OCA controller without it) or
    // NULL (unknown). Written only from its GetVariables reply by
    // localControllerExtension (services local-controller-sync.ts).
    extension: varchar('extension', { length: 16 }),
    // How the controller is installed: 'image' (a container) or 'native' (a
    // package on the host), its platform and where it takes releases from.
    // Reported (GetVariables EVtivityLocalController.*); a null install kind
    // counts as an image. They decide the form of a software update.
    installKind: varchar('install_kind', { length: 8 }),
    platform: varchar('platform', { length: 32 }),
    releaseBaseUrl: varchar('release_base_url', { length: 512 }),
    // The version of the installed package: the updater, its Node.js and the
    // release keys change only with it, not with a software update.
    packageVersion: varchar('package_version', { length: 64 }),
    // The one open setup code: its SHA-256 and expiry. Creating one replaces
    // it, using it clears it (redeemSetupCode).
    setupCodeHash: varchar('setup_code_hash', { length: 64 }),
    setupCodeExpiresAt: timestamp('setup_code_expires_at', { withTimezone: true }),
    // The SHA-256 of the stored password hash the code was made for: a new
    // password or security profile, whoever sets it, ends the code with it.
    setupCodePasswordRef: varchar('setup_code_password_ref', { length: 64 }),
    reportedAt: timestamp('reported_at', { withTimezone: true }),
    // The member list the controller last accepted (sorted station ids, its
    // SHA-256), and when. A list that differs is sent again.
    memberListHash: varchar('member_list_hash', { length: 64 }),
    memberListAcceptedAt: timestamp('member_list_accepted_at', { withTimezone: true }),
    // The list by which the controller checks the certificates of its chargers: the SHA-256 of the
    // one it accepted last, and whether it does not know the message (asked again after its start).
    // Written by services controller-trust.ts and the boot sync only.
    stationTrustHash: varchar('station_trust_hash', { length: 64 }),
    stationTrustRefused: boolean('station_trust_refused').notNull().default(false),
    // Until then one worker asks the controller. Of a controller that did not answer: when that was.
    stationTrustLeaseUntil: timestamp('station_trust_lease_until', { withTimezone: true }),
    // A setup code was used then, and its certificate installation has not started yet.
    setupRedeemedAt: timestamp('setup_redeemed_at', { withTimezone: true }),
    // Phase 5 (zone configuration and status).
    zoneConfigHash: varchar('zone_config_hash', { length: 64 }),
    zoneStatus: jsonb('zone_status'),
    zoneStatusAt: timestamp('zone_status_at', { withTimezone: true }),
    // The days before its LCCertificate expires for which an alert went out
    // (30, 14, 7); reset when a new certificate is signed.
    certificateAlertDays: integer('certificate_alert_days'),
    // Set by a DNS name change: the operator CA signs the next LCCertificate
    // only after one manual Sign Certificate, which clears it.
    autoSignHeld: boolean('auto_sign_held').notNull().default(false),
    // The LocalController.Functions the CSMS sets (F69): offline capable by
    // default; sent with SetVariables when the reported value differs.
    configuredFunctions: varchar('configured_functions', { length: 128 })
      .notNull()
      .default('AuthorizationCache,LocalAuthorizationList'),
    // EVtivityLocalController.StationCertificateOrganization the CSMS sets
    // (OCPP A00.FR.404 in EVtivity mode): the subject O a profile 3 member's
    // client certificate must name. Null or empty: no check (the default).
    configuredCsoName: varchar('configured_cso_name', { length: 64 }),
    // The value the controller reported (GetVariables) or accepted
    // (SetVariables); null before a report and for a build without the variable.
    csoName: varchar('cso_name', { length: 64 }),
    // When the last localController.Offline alert went out; the next
    // connection claims it and sends one localController.Online alert.
    offlineAlertAt: timestamp('offline_alert_at', { withTimezone: true }),
    // TransactionEvents the controller holds after repeated CSMS refusals
    // (DataTransfer HeldMessages, controller E13): its latest snapshot.
    heldMessages: jsonb('held_messages'),
    heldMessagesAt: timestamp('held_messages_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check(
      'local_controllers_extension_check',
      sql`${table.extension} IS NULL OR ${table.extension} IN ('evtivity', 'standard')`,
    ),
    check(
      'local_controllers_install_kind_check',
      sql`${table.installKind} IS NULL OR ${table.installKind} IN ('image', 'native')`,
    ),
  ],
);
