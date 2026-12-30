// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  pgEnum,
  text,
  integer,
  varchar,
  timestamp,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { jsonb } from './jsonb.js';
import { chargingStations } from './assets.js';
import {
  chargerCertificateAuthorities,
  chargerServerRoots,
  pkiCsrRequests,
  stationCertificates,
} from './certificates.js';
import { users } from './identity.js';
import { createId } from '../lib/id.js';

// The installation or renewal of one station's client certificate, moved forward step by step.
// `done`, `failed` and `cancelled` are final; every other state is open, and a station has at most
// one open run.
export const certificateInstallStateEnum = pgEnum('certificate_install_state', [
  'queued',
  'preparing',
  'requested',
  'signed',
  'installed',
  'switching',
  'returning',
  'not_back',
  'done',
  'failed',
  'cancelled',
]);

/** The states that end a run. */
export const FINAL_CERTIFICATE_INSTALL_STATES = ['done', 'failed', 'cancelled'] as const;

export const certificateBatchStatusEnum = pgEnum('certificate_batch_status', [
  'running',
  'paused',
  'stopped',
  'cancelled',
  'completed',
]);

export const certificateBatches = pgTable(
  'certificate_batches',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('certificateBatch')),
    kind: varchar('kind', { length: 16 }).$type<'install' | 'renewal' | 'server_root'>().notNull(),
    /** The root a batch `server_root` installs. */
    serverRootId: text('server_root_id').references(() => chargerServerRoots.id),
    status: certificateBatchStatusEnum('status').notNull().default('running'),
    /** What was selected: a list of stations, a site or all, with the filter. */
    scope: jsonb('scope').notNull(),
    groupSize: integer('group_size').notNull().default(10),
    currentGroup: integer('current_group').notNull().default(1),
    /** The station that stopped the batch (Not Back Online). */
    stoppedByStationId: text('stopped_by_station_id').references(() => chargingStations.id, {
      onDelete: 'set null',
    }),
    createdBy: text('created_by').references(() => users.id, { onDelete: 'set null' }),
    /** Why it paused: an operator, or most of a group failed. */
    pauseReason: varchar('pause_reason', { length: 16 }).$type<'operator' | 'group_failed'>(),
    /** When the email about its stop or pause went out; the next one is news again. */
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_certificate_batches_status').on(table.status),
    check('ck_certificate_batches_kind', sql`kind IN ('install', 'renewal', 'server_root')`),
    check(
      'ck_certificate_batches_server_root',
      sql`(kind = 'server_root') = (server_root_id IS NOT NULL)`,
    ),
    check('ck_certificate_batches_group_size', sql`group_size BETWEEN 1 AND 100`),
    check('ck_certificate_batches_pause_reason', sql`pause_reason IN ('operator', 'group_failed')`),
  ],
);

export const certificateInstalls = pgTable(
  'certificate_installs',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('certificateInstall')),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    batchId: text('batch_id').references(() => certificateBatches.id, { onDelete: 'set null' }),
    groupNumber: integer('group_number'),
    kind: varchar('kind', { length: 16 }).$type<'install' | 'renewal' | 'server_root'>().notNull(),
    startedBy: varchar('started_by', { length: 16 })
      .$type<'operator' | 'batch' | 'automatic' | 'setup_code'>()
      .notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    state: certificateInstallStateEnum('state').notNull().default('queued'),
    stateSince: timestamp('state_since', { withTimezone: true }).notNull().defaultNow(),
    /** What the run has done and learned (`InstallProgress` of certificate-install-step.ts). */
    progress: jsonb('progress').notNull().default({}),
    /** Counts every change of the row: a step writes only the version it read. */
    version: integer('version').notNull().default(0),
    /** Errors in a row in the current state: each one makes the next look later. */
    errors: integer('errors').notNull().default(0),
    /** Tries of the current state. */
    tries: integer('tries').notNull().default(0),
    /** The end of the current wait: for an answer, the request or the return of the station. */
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    /** When the worker looks at the run again; null while it waits for an event only. */
    nextActionAt: timestamp('next_action_at', { withTimezone: true }).defaultNow(),
    /** Held by one worker until then. */
    leaseUntil: timestamp('lease_until', { withTimezone: true }),
    /** Why it waits or ended, as a code; the station's own words in `reason_detail`. */
    reason: varchar('reason', { length: 64 }),
    reasonDetail: text('reason_detail'),
    authorityId: text('authority_id').references(() => chargerCertificateAuthorities.id),
    csrId: integer('csr_id').references(() => pkiCsrRequests.id, { onDelete: 'set null' }),
    certificateId: integer('certificate_id').references(() => stationCertificates.id, {
      onDelete: 'set null',
    }),
    /** The network interface the operator named, an OCPP 2.0.1 station only. */
    ocppInterface: varchar('ocpp_interface', { length: 20 }),
    /** The station's NetworkConfigurationPriority before the switch, written back when it stays on the old profile. */
    previousNetworkPriority: text('previous_network_priority'),
    networkSlot: integer('network_slot'),
    /** Set before the restart goes out, so a repeated step never sends a second one blindly. */
    restartSentAt: timestamp('restart_sent_at', { withTimezone: true }),
    /** The station did not come back, and an operator let the others go on without it. */
    excusedAt: timestamp('excused_at', { withTimezone: true }),
    /** When the email about its loss went out. */
    lossAlertedAt: timestamp('loss_alerted_at', { withTimezone: true }),
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    signedAt: timestamp('signed_at', { withTimezone: true }),
    installedAt: timestamp('installed_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_certificate_installs_open_station')
      .on(table.stationId)
      .where(sql`state NOT IN ('done', 'failed', 'cancelled')`),
    index('idx_certificate_installs_due')
      .on(table.nextActionAt)
      .where(sql`state NOT IN ('done', 'failed', 'cancelled')`),
    index('idx_certificate_installs_batch').on(table.batchId, table.groupNumber),
    // The stations that may be out of service now (certificate-gate-sql.ts): few at any time.
    index('idx_certificate_installs_changing')
      .on(table.batchId)
      .where(sql`progress ? 'changing' AND state NOT IN ('done', 'cancelled')`),
    index('idx_certificate_installs_station').on(table.stationId, table.createdAt),
    // What these name is deleted without a look at every run.
    index('idx_certificate_installs_certificate')
      .on(table.certificateId)
      .where(sql`certificate_id IS NOT NULL`),
    index('idx_certificate_installs_csr')
      .on(table.csrId)
      .where(sql`csr_id IS NOT NULL`),
    index('idx_certificate_installs_authority')
      .on(table.authorityId)
      .where(sql`authority_id IS NOT NULL`),
    index('idx_certificate_installs_user')
      .on(table.userId)
      .where(sql`user_id IS NOT NULL`),
    check('ck_certificate_installs_kind', sql`kind IN ('install', 'renewal', 'server_root')`),
    check(
      'ck_certificate_installs_started_by',
      sql`started_by IN ('operator', 'batch', 'automatic', 'setup_code')`,
    ),
  ],
);

/** Which emails about certificates a worker sends right now (services alert-claim.ts). */
export const certificateAlertClaims = pgTable('certificate_alert_claims', {
  key: varchar('key', { length: 64 }).primaryKey(),
  /** Another worker may send them after that. */
  until: timestamp('until', { withTimezone: true }).notNull(),
});
