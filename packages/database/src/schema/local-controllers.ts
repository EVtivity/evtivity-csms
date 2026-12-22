// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  varchar,
  integer,
  boolean,
  timestamp,
  jsonb,
  check,
} from 'drizzle-orm/pg-core';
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
    reportedAt: timestamp('reported_at', { withTimezone: true }),
    // The member list the controller last accepted (sorted station ids, its
    // SHA-256), and when. A list that differs is sent again.
    memberListHash: varchar('member_list_hash', { length: 64 }),
    memberListAcceptedAt: timestamp('member_list_accepted_at', { withTimezone: true }),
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
  ],
);
