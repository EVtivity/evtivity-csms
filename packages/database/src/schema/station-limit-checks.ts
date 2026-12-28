// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, varchar } from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import { createId } from '../lib/id.js';
import { chargingStations } from './assets.js';
import { users } from './identity.js';

// One run of the Charging Limit Check of a station. Its writer is
// packages/services/src/station-limit-check.service.ts; the applied columns belong to the
// limit method writer (lib/load-management-state.ts, recordMethodUse).
export const stationLimitChecks = pgTable(
  'station_limit_checks',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('stationLimitCheck')),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    status: varchar('status', { length: 16 }).notNull().default('running'),
    incompleteReason: varchar('incomplete_reason', { length: 32 }),
    ocppProtocol: varchar('ocpp_protocol', { length: 20 }),
    firmwareVersion: varchar('firmware_version', { length: 255 }),
    startedBy: text('started_by').references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    busyUntil: timestamp('busy_until', { withTimezone: true }),
    /** When an operator cancelled the run; the process that holds it ends it. */
    cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }),
    steps: jsonb('steps')
      .notNull()
      .default(sql`'[]'::jsonb`),
    knownProfiles: jsonb('known_profiles'),
    pendingClears: jsonb('pending_clears')
      .notNull()
      .default(sql`'[]'::jsonb`),
    result: jsonb('result'),
    appliedMethod: varchar('applied_method', { length: 32 }),
    appliedBy: text('applied_by').references(() => users.id, { onDelete: 'set null' }),
    appliedAt: timestamp('applied_at', { withTimezone: true }),
    followState: varchar('follow_state', { length: 16 }).notNull().default('pending'),
    followEvidence: jsonb('follow_evidence'),
    outOfDateAt: timestamp('out_of_date_at', { withTimezone: true }),
    /** Not used any more. It stays while servers of an earlier version may write it during an update. */
    evseSet: text('evse_set'),
  },
  (table) => [
    index('idx_station_limit_checks_station').on(
      table.stationId,
      table.startedAt.desc(),
      table.id.desc(),
    ),
    uniqueIndex('uq_station_limit_checks_running')
      .on(table.stationId)
      .where(sql`${table.status} = 'running'`),
    check(
      'station_limit_checks_status_check',
      sql`${table.status} IN ('running', 'completed', 'incomplete', 'cancelled')`,
    ),
    check(
      'station_limit_checks_method_check',
      sql`${table.appliedMethod} IS NULL OR ${table.appliedMethod} IN ('station_max', 'evse_defaults_l1', 'evse_defaults_l0')`,
    ),
    check(
      'station_limit_checks_incomplete_reason_check',
      sql`${table.incompleteReason} IS NULL OR ${table.incompleteReason} IN ('session_started', 'station_not_idle', 'station_offline', 'abandoned', 'interrupted', 'controller_zone', 'command_failed')`,
    ),
    check(
      'station_limit_checks_follow_check',
      sql`${table.followState} IN ('pending', 'confirmed', 'not_followed')`,
    ),
  ],
);
