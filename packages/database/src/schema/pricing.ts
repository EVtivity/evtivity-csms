// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  text,
  serial,
  integer,
  varchar,
  numeric,
  boolean,
  timestamp,
  date,
  index,
  unique,
  uniqueIndex,
  primaryKey,
  check,
} from 'drizzle-orm/pg-core';
import { jsonb } from './jsonb.js';
import { sql } from 'drizzle-orm';
import { createId } from '../lib/id.js';
import { chargingStations, sites } from './assets.js';
import { drivers, fleets } from './drivers.js';

// Migration 0031 adds a partial unique index `uq_pricing_groups_one_default`
// ON pricing_groups ((true)) WHERE is_default = true. Enforces at most one
// system-wide default pricing group, which the resolver expects when no
// driver/fleet/station/site assignment matches. Drizzle-kit cannot model
// partial unique indexes from the schema DSL, so the constraint lives in raw
// SQL outside this file -- preserve it on any future schema change.
export const pricingGroups = pgTable('pricing_groups', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId('pricingGroup')),
  name: varchar('name', { length: 255 }).notNull(),
  description: varchar('description', { length: 500 }),
  isDefault: boolean('is_default').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tariffs = pgTable(
  'tariffs',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('tariff')),
    pricingGroupId: text('pricing_group_id')
      .notNull()
      .references(() => pricingGroups.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 255 }).notNull(),
    pricePerKwh: numeric('price_per_kwh'),
    pricePerMinute: numeric('price_per_minute'),
    pricePerSession: numeric('price_per_session'),
    idleFeePricePerMinute: numeric('idle_fee_price_per_minute'),
    reservationFeePerMinute: numeric('reservation_fee_per_minute'),
    taxRate: numeric('tax_rate'),
    restrictions: jsonb('restrictions'),
    isActive: boolean('is_active').notNull().default(true),
    priority: integer('priority').notNull().default(0),
    isDefault: boolean('is_default').notNull().default(false),
    // AC, DC or both (migration 0490, CHECK tariffs_charging_type_check).
    chargingType: varchar('charging_type', { length: 4 }).notNull().default('both'),
    // all or selected (tariff_sites lists the sites; CHECK tariffs_site_scope_check).
    siteScope: varchar('site_scope', { length: 8 }).notNull().default('all'),
    // Maximum charging current per phase in A (6 to 500) load management gives
    // each session on this tariff; null: no limit. Not on a DC tariff.
    maxCurrentA: numeric('max_current_a', { precision: 5, scale: 1, mode: 'number' }),
    // Load Management Priority, 1 (lowest) to 10 (highest): under the Priority strategy it
    // ranks this tariff's sessions among sessions whose stations have the same priority.
    loadPriority: integer('load_priority').notNull().default(5),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  // Migration 0031 adds a partial unique index `uq_tariffs_one_default_per_group`
  // ON tariffs (pricing_group_id) WHERE is_default = true. Drizzle-kit does
  // not support partial unique indexes via the schema DSL, so the constraint
  // is declared in raw SQL and lives outside this file. Do not add a second
  // index here for the same column or generate would treat them as duplicates.
  (table) => [
    index('idx_tariffs_group_active').on(table.pricingGroupId, table.isActive),
    check('tariffs_charging_type_check', sql`${table.chargingType} IN ('ac', 'dc', 'both')`),
    check('tariffs_site_scope_check', sql`${table.siteScope} IN ('all', 'selected')`),
    check(
      'tariffs_default_unscoped_check',
      sql`NOT ${table.isDefault} OR (${table.chargingType} = 'both' AND ${table.siteScope} = 'all')`,
    ),
    check(
      'tariffs_max_current_a_check',
      sql`${table.maxCurrentA} IS NULL OR (${table.maxCurrentA} >= 6 AND ${table.maxCurrentA} <= 500)`,
    ),
    check(
      'tariffs_max_current_a_dc_check',
      sql`${table.maxCurrentA} IS NULL OR ${table.chargingType} <> 'dc'`,
    ),
    check('tariffs_load_priority_check', sql`${table.loadPriority} BETWEEN 1 AND 10`),
  ],
);

// The sites of a Selected Sites tariff (migration 0490). Written only by the
// tariff routes, in the tariff's transaction.
export const tariffSites = pgTable(
  'tariff_sites',
  {
    tariffId: text('tariff_id')
      .notNull()
      .references(() => tariffs.id, { onDelete: 'cascade' }),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tariffId, table.siteId] }),
    index('idx_tariff_sites_site_id').on(table.siteId),
  ],
);

export const pricingGroupStations = pgTable(
  'pricing_group_stations',
  {
    id: serial('id').primaryKey(),
    pricingGroupId: text('pricing_group_id')
      .notNull()
      .references(() => pricingGroups.id, { onDelete: 'cascade' }),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pricing_group_stations_group_id').on(table.pricingGroupId),
    index('idx_pricing_group_stations_station_id').on(table.stationId),
    unique('uq_pricing_group_stations_station').on(table.stationId),
  ],
);

export const pricingGroupDrivers = pgTable(
  'pricing_group_drivers',
  {
    id: serial('id').primaryKey(),
    pricingGroupId: text('pricing_group_id')
      .notNull()
      .references(() => pricingGroups.id, { onDelete: 'cascade' }),
    driverId: text('driver_id')
      .notNull()
      .references(() => drivers.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pricing_group_drivers_group_id').on(table.pricingGroupId),
    index('idx_pricing_group_drivers_driver_id').on(table.driverId),
    unique('uq_pricing_group_drivers_driver').on(table.driverId),
  ],
);

export const pricingGroupSites = pgTable(
  'pricing_group_sites',
  {
    id: serial('id').primaryKey(),
    pricingGroupId: text('pricing_group_id')
      .notNull()
      .references(() => pricingGroups.id, { onDelete: 'cascade' }),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pricing_group_sites_group_id').on(table.pricingGroupId),
    index('idx_pricing_group_sites_site_id').on(table.siteId),
    unique('uq_pricing_group_sites_site').on(table.siteId),
  ],
);

export const pricingGroupFleets = pgTable(
  'pricing_group_fleets',
  {
    id: serial('id').primaryKey(),
    pricingGroupId: text('pricing_group_id')
      .notNull()
      .references(() => pricingGroups.id, { onDelete: 'cascade' }),
    fleetId: text('fleet_id')
      .notNull()
      .references(() => fleets.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_pricing_group_fleets_group_id').on(table.pricingGroupId),
    index('idx_pricing_group_fleets_fleet_id').on(table.fleetId),
    unique('uq_pricing_group_fleets_fleet').on(table.fleetId),
  ],
);

export const pricingHolidays = pgTable(
  'pricing_holidays',
  {
    id: serial('id').primaryKey(),
    name: varchar('name', { length: 255 }).notNull(),
    date: date('date').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [unique('uq_pricing_holidays_date').on(table.date)],
);

// The pricing_audit_log discriminated table was retired in migration 0035.
// Per-entity audit tables live in schema/audit.ts now and are accessed via
// AUDIT_TABLES. Use writeAudit() with the entity-specific table reference
// (pricingGroupAuditLog, tariffAuditLog, holidayAuditLog,
// pricingAssignmentAuditLog).

// tariff_id references tariffs(id) with the drizzle default ON DELETE NO ACTION
// (the FK was created that way in migration 0000). This is intentional: a tariff
// referenced by any historical segment must NOT silently vanish, otherwise the
// per-segment cost trail in this table loses its tariff anchor and disputes can
// no longer be reconstructed. The pricing.ts DELETE handler enforces the same
// invariant at the API layer with a 409 TARIFF_IN_USE check against this table.
export const sessionTariffSegments = pgTable(
  'session_tariff_segments',
  {
    id: serial('id').primaryKey(),
    sessionId: text('session_id').notNull(),
    tariffId: text('tariff_id')
      .notNull()
      .references(() => tariffs.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    energyWhStart: numeric('energy_wh_start').notNull().default('0'),
    energyWhEnd: numeric('energy_wh_end'),
    durationMinutes: numeric('duration_minutes'),
    idleMinutes: numeric('idle_minutes').notNull().default('0'),
    costCents: integer('cost_cents'),
    // The tariff prices copied when the segment opened (issue #33): a
    // segment is priced from these, never from the editable tariff row.
    // price_snapshot is false on rows written before the snapshot existed.
    priceSnapshot: boolean('price_snapshot').notNull().default(false),
    pricePerKwh: numeric('price_per_kwh'),
    pricePerMinute: numeric('price_per_minute'),
    pricePerSession: numeric('price_per_session'),
    idleFeePricePerMinute: numeric('idle_fee_price_per_minute'),
    reservationFeePerMinute: numeric('reservation_fee_per_minute'),
    taxRate: numeric('tax_rate'),
    maxCurrentA: numeric('max_current_a', { precision: 5, scale: 1, mode: 'number' }),
    loadPriority: integer('load_priority'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_session_tariff_segments_session').on(table.sessionId),
    // At most one open segment per session (migration 0330, finding B1).
    uniqueIndex('uq_session_tariff_segments_open')
      .on(table.sessionId)
      .where(sql`ended_at IS NULL`),
  ],
);
