// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  pgTable,
  pgEnum,
  bigint,
  text,
  serial,
  varchar,
  integer,
  numeric,
  boolean,
  timestamp,
  jsonb,
  index,
  unique,
  uniqueIndex,
  check,
  foreignKey,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { LOAD_ALLOCATION_STRATEGIES } from '@evtivity/load-rules/load-allocation';
import type { SiteLayoutSettings } from '@evtivity/lib/site-layout';
import { createId } from '../lib/id.js';
import { users } from './identity.js';

/** What a charging_stations row is: a charging station or a Local Controller. */
export const STATION_KINDS = ['station', 'local_controller'] as const;
export type StationKind = (typeof STATION_KINDS)[number];

export const chargingStationStatusEnum = pgEnum('charging_station_status', [
  'available',
  'unavailable',
  'faulted',
]);

// Why a station is switched off: by an operator, or by the critical-security
// auto-disable. Null means enabled.
export const stationDisabledReasonEnum = pgEnum('station_disabled_reason', [
  'operator',
  'security',
]);

// Firmware install state that affects availability. Null means none.
export const stationFirmwareStateEnum = pgEnum('station_firmware_state', ['installing', 'failed']);

export const onboardingStatusEnum = pgEnum('onboarding_status', ['pending', 'accepted', 'blocked']);

export const connectorStatusEnum = pgEnum('connector_status', [
  'available',
  'occupied',
  'reserved',
  'unavailable',
  'faulted',
  'charging',
  'preparing',
  'suspended_ev',
  'suspended_evse',
  'finishing',
  'idle',
  'discharging',
  'ev_connected',
]);

// A station data plan (features/station-data-plans.md): which set of OCPP
// station settings a station runs. Null on a station or site: not set.
export const stationDataPlanEnum = pgEnum('station_data_plan', ['wifi_or_wired', 'cellular']);

export const sites = pgTable(
  'sites',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('site')),
    name: varchar('name', { length: 255 }).notNull(),
    address: varchar('address', { length: 500 }),
    city: varchar('city', { length: 255 }),
    state: varchar('state', { length: 100 }),
    postalCode: varchar('postal_code', { length: 20 }),
    country: varchar('country', { length: 100 }),
    latitude: varchar('latitude', { length: 20 }),
    longitude: varchar('longitude', { length: 20 }),
    timezone: varchar('timezone', { length: 100 }).notNull().default('America/New_York'),
    contactName: varchar('contact_name', { length: 255 }),
    contactEmail: varchar('contact_email', { length: 255 }),
    contactPhone: varchar('contact_phone', { length: 50 }),
    contactIsPublic: boolean('contact_is_public').notNull().default(false),
    hoursOfOperation: text('hours_of_operation'),
    metadata: jsonb('metadata'),
    reservationsEnabled: boolean('reservations_enabled').notNull().default(true),
    freeVendEnabled: boolean('free_vend_enabled').notNull().default(false),
    freeVendTemplateId21: text('free_vend_template_id_21'),
    freeVendTemplateId16: text('free_vend_template_id_16'),
    // Config templates that push authorization back when free vend is turned
    // off: the values the stations reported when free vend was turned on.
    freeVendRestoreTemplateId21: text('free_vend_restore_template_id_21'),
    freeVendRestoreTemplateId16: text('free_vend_restore_template_id_16'),
    // Autocharge at this site; null follows the autocharge.enabled setting.
    autochargeEnabled: boolean('autocharge_enabled'),
    carbonRegionCode: varchar('carbon_region_code', { length: 20 }),
    // Station display language of the site; null follows stationMessage.language.
    stationMessageLanguage: varchar('station_message_language', { length: 10 }),
    // Selected in the AI insights scope (aiInsights.scope 'selected'); every
    // site is in scope while the scope is 'all'. Written only by
    // ai-insight-scope.service.ts (site create sets the initial value).
    aiInsightsEnabled: boolean('ai_insights_enabled').notNull().default(true),
    // Monthly AI token budget of the site; null follows ai.budget.siteMonthlyTokens, 0 is no limit.
    aiMonthlyTokenBudget: bigint('ai_monthly_token_budget', { mode: 'number' }),
    // AI insight suppression of the whole site set by an operator
    // (site-ai-insights.service.ts is the only writer): no new insight or
    // worker action for the site or any of its stations while suppressed_at is
    // set and suppressed_until is null or ahead.
    aiInsightsSuppressedAt: timestamp('ai_insights_suppressed_at', { withTimezone: true }),
    aiInsightsSuppressedUntil: timestamp('ai_insights_suppressed_until', { withTimezone: true }),
    aiInsightsSuppressedBy: text('ai_insights_suppressed_by'),
    aiInsightsSuppressedReason: varchar('ai_insights_suppressed_reason', { length: 500 }),
    // The site's data plan; its stations without their own choice and without
    // a confirmed SIM run it. Null: not set (Wi-Fi or wired). Written only by
    // setSiteDataPlan (lib/station-data-plan.ts).
    dataPlan: stationDataPlanEnum('data_plan'),
    // The layout settings: the paved lot and the transformers on the grass
    // (@evtivity/lib/site-layout-schema). Null: never set, the default 10 by 2
    // lot grown to hold the stations, with one transformer. Written only by
    // saveSiteLayout (lib/station-layout.ts).
    layoutSettings: jsonb('layout_settings').$type<SiteLayoutSettings>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    unique('sites_name_unique').on(table.name),
    check(
      'sites_layout_settings_check',
      sql`${table.layoutSettings} IS NULL OR jsonb_typeof(${table.layoutSettings}) = 'object'`,
    ),
    check(
      'sites_station_message_language_check',
      sql`${table.stationMessageLanguage} IN ('en', 'de', 'es', 'zh', 'zh-TW')`,
    ),
    check('sites_ai_monthly_token_budget_check', sql`${table.aiMonthlyTokenBudget} >= 0`),
  ],
);

export const vendors = pgTable('vendors', {
  id: text('id')
    .primaryKey()
    .$defaultFn(() => createId('vendor')),
  name: varchar('name', { length: 255 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const chargingStations = pgTable(
  'charging_stations',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('station')),
    stationId: varchar('station_id', { length: 255 }).notNull().unique(),
    siteId: text('site_id').references(() => sites.id),
    vendorId: text('vendor_id').references(() => vendors.id),
    model: varchar('model', { length: 255 }),
    serialNumber: varchar('serial_number', { length: 255 }),
    // When a BootNotification last reported the model, and the serial number.
    // Set, the field is the station's own and the CSMS refuses to change it.
    modelReportedAt: timestamp('model_reported_at', { withTimezone: true }),
    serialNumberReportedAt: timestamp('serial_number_reported_at', { withTimezone: true }),
    firmwareVersion: varchar('firmware_version', { length: 255 }),
    iccid: varchar('iccid', { length: 20 }),
    imsi: varchar('imsi', { length: 20 }),
    // Who wrote the ICCID: `reported` by a BootNotification, `entered` by a
    // person through the station PATCH, with that person (null when the user
    // is deleted) and whether they had access to every site. A Refresh
    // attaches an entered ICCID as `entered`, never as reported.
    iccidSource: varchar('iccid_source', { length: 16 })
      .$type<'reported' | 'entered'>()
      .notNull()
      .default('reported'),
    iccidEnteredBy: text('iccid_entered_by').references(() => users.id, { onDelete: 'set null' }),
    iccidEnteredWithAllSites: boolean('iccid_entered_with_all_sites').notNull().default(false),
    availability: chargingStationStatusEnum('availability').notNull().default('available'),
    // The status the station reports for itself as a whole: OCPP 1.6
    // connector 0, OCPP 2.x NotifyEvent ChargingStation AvailabilityState.
    reportedStatus: chargingStationStatusEnum('reported_status'),
    // The station's own timestamp of reported_status. An older report does not
    // overwrite it (station-status.ts).
    reportedStatusAt: timestamp('reported_status_at', { withTimezone: true }),
    disabledReason: stationDisabledReasonEnum('disabled_reason'),
    firmwareState: stationFirmwareStateEnum('firmware_state'),
    onboardingStatus: onboardingStatusEnum('onboarding_status').notNull().default('pending'),
    lastHeartbeat: timestamp('last_heartbeat', { withTimezone: true }),
    isOnline: boolean('is_online').notNull().default(false),
    isSimulator: boolean('is_simulator').notNull().default(false),
    // A conformance test station (OCTT). The conformance runners set it when
    // they create the station; every operator list, count, aggregate and
    // target leaves it out (lib/conformance-stations.ts).
    isConformance: boolean('is_conformance').notNull().default(false),
    // Last connection to this simulator-flagged station that the OCPP server
    // could not attribute to the simulator. The station page asks the
    // operator to confirm a real station. Cleared with the flag.
    simulatorConflictAt: timestamp('simulator_conflict_at', { withTimezone: true }),
    loadPriority: integer('load_priority').notNull().default(5),
    // Lowest power in kW load management gives a charging session at this
    // station; below it the session is stopped (limit 0), lowest priority
    // first. Null: no minimum.
    loadMinPowerKw: numeric('load_min_power_kw'),
    // 'station': one load management limit for the station; 'evse': a limit per
    // charging EVSE. Sessions on a tariff with a current limit use 'evse' too.
    loadBalancingMode: varchar('load_balancing_mode', { length: 8 }).notNull().default('station'),
    // How load management holds the station to its allocation; null: not confirmed
    // (one station limit). Written by setStationLoadLimitMethod, and set to EVSE Default Limits
    // level 1 by the balancing mode and unit budget writers under the same locks.
    loadLimitMethod: varchar('load_limit_method', { length: 24 }),
    // The rate units the station accepted a load management limit in ('A', 'W', 'A,W').
    // Written only by lib/load-management-state.ts.
    loadLimitRateUnits: varchar('load_limit_rate_units', { length: 3 }),
    circuitId: text('circuit_id'),
    securityProfile: integer('security_profile').notNull().default(1),
    pendingSecurityProfile: integer('pending_security_profile'),
    ocppProtocol: varchar('ocpp_protocol', { length: 20 }),
    // The OCPP-J endpoint URL (scheme and host, no station id) of the station's
    // last connection, written at connect. An OCPP 2.0.1 profile upgrade sends it back.
    ocppEndpointUrl: varchar('ocpp_endpoint_url', { length: 512 }),
    basicAuthPasswordHash: varchar('basic_auth_password_hash', { length: 512 }),
    // AI insight suppression set by an operator (station-ai-insights.service.ts
    // is the only writer): no new insight or worker action for the station
    // while suppressed_at is set and suppressed_until is null or ahead.
    aiInsightsSuppressedAt: timestamp('ai_insights_suppressed_at', { withTimezone: true }),
    aiInsightsSuppressedUntil: timestamp('ai_insights_suppressed_until', { withTimezone: true }),
    aiInsightsSuppressedBy: text('ai_insights_suppressed_by'),
    aiInsightsSuppressedReason: varchar('ai_insights_suppressed_reason', { length: 500 }),
    // Turned off in the AI insights scope (false): no insight for the station
    // while the scope is 'selected', even when its site is selected. Written
    // only by ai-insight-scope.service.ts.
    aiInsightsEnabled: boolean('ai_insights_enabled').notNull().default(true),
    metadata: jsonb('metadata'),
    latitude: varchar('latitude', { length: 20 }),
    longitude: varchar('longitude', { length: 20 }),
    reservationsEnabled: boolean('reservations_enabled').notNull().default(true),
    // Listed in the driver portal: its search, map, nearby and location pages.
    // False hides the station there only. A driver still reaches it by its
    // OCPP id (QR code, link, favorites) and can start a session; it is not an
    // access control (api lib/public-station.ts).
    portalListed: boolean('portal_listed').notNull().default(true),
    // The operator groups this station's EVSEs into physical units (a master
    // box and its extenders). Off: the station has no unit and none can be
    // added. Written only by lib/station-units.ts, which refuses off while a
    // unit exists.
    usesUnits: boolean('uses_units').notNull().default(false),
    // The operator's data plan choice for this station; null uses the SIM or
    // site rule (resolveDataPlan). Written only by setStationDataPlan.
    dataPlan: stationDataPlanEnum('data_plan'),
    // 'station': a charging station. 'local_controller': an OCPP Local
    // Controller's own connection (it has a local_controllers row); every
    // station list, count, metric and target leaves it out through the
    // operator station helpers (lib/conformance-stations.ts). Set only at
    // registration (local-controller.service.ts).
    kind: varchar('kind', { length: 24 }).$type<StationKind>().notNull().default('station'),
    // The Local Controller this station connects through (a member), null for
    // a direct station. Written only by local-controller.service.ts.
    localControllerId: text('local_controller_id').references(
      (): AnyPgColumn => chargingStations.id,
    ),
    // A station that is not a registered Local Controller reported a
    // LocalController component: its BootNotifications are Rejected while set
    // (local controllers are registered first, never onboarded by themselves).
    localControllerReportedAt: timestamp('local_controller_reported_at', { withTimezone: true }),
    // An operator cleared the flag: the station is an ordinary station and is
    // never flagged again by its reports (CSMS review L3).
    localControllerFlagClearedAt: timestamp('local_controller_flag_cleared_at', {
      withTimezone: true,
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_charging_stations_local_controller')
      .on(table.localControllerId)
      .where(sql`local_controller_id IS NOT NULL`),
    check('charging_stations_kind_check', sql`${table.kind} IN ('station', 'local_controller')`),
    // A Local Controller has a site (its site_id is the controller's site).
    check(
      'charging_stations_local_controller_site_check',
      sql`${table.kind} <> 'local_controller' OR ${table.siteId} IS NOT NULL`,
    ),
    // A Local Controller is never a member of another one.
    check(
      'charging_stations_local_controller_member_check',
      sql`${table.localControllerId} IS NULL OR ${table.kind} = 'station'`,
    ),
    index('idx_charging_stations_availability').on(table.availability),
    index('idx_charging_stations_onboarding_status').on(table.onboardingStatus),
    index('idx_charging_stations_is_online').on(table.isOnline),
    index('idx_charging_stations_is_simulator').on(table.isSimulator),
    index('idx_charging_stations_is_conformance')
      .on(table.id)
      .where(sql`is_conformance`),
    index('idx_charging_stations_site_id').on(table.siteId),
    index('idx_charging_stations_vendor_id').on(table.vendorId),
    check(
      'charging_stations_iccid_source_check',
      sql`${table.iccidSource} IN ('reported', 'entered')`,
    ),
    check(
      'charging_stations_load_balancing_mode_check',
      sql`${table.loadBalancingMode} IN ('station', 'evse')`,
    ),
    check(
      'charging_stations_load_limit_method_check',
      sql`${table.loadLimitMethod} IS NULL OR ${table.loadLimitMethod} IN ('station_max', 'evse_defaults_l1', 'evse_defaults_l0')`,
    ),
    check(
      'charging_stations_load_limit_rate_units_check',
      sql`${table.loadLimitRateUnits} IS NULL OR ${table.loadLimitRateUnits} IN ('A', 'W', 'A,W')`,
    ),
    // A pending security profile is always an upgrade.
    check(
      'ck_pending_security_profile_upgrade',
      sql`${table.pendingSecurityProfile} IS NULL OR ${table.pendingSecurityProfile} > ${table.securityProfile}`,
    ),
  ],
);

// A physical charger box under one OCPP station: the master's own box or an
// extender. A CSMS grouping only; OCPP, sessions and commands stay at the
// station. Written only by lib/station-units.ts.
export const stationUnits = pgTable(
  'station_units',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('unit')),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    // Operator-chosen name, 1 to 50 characters (the display label rule).
    name: varchar('name', { length: 50 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    // Admin metadata, never shown to drivers or partners: the box's serial
    // number (1 to 64 characters, the display label rule) and its IP address
    // (IPv4 or IPv6, stored in canonical form).
    serialNumber: text('serial_number'),
    ipAddress: text('ip_address'),
    // Admin metadata too: the box model (at most 20 characters, the OCPP 1.6
    // chargePointModel length).
    model: varchar('model', { length: 20 }),
    // Where the box stands (decimal degrees, the station's storage form), both
    // or neither. Drivers and partners see it: it replaces the station
    // position for the unit's EVSEs.
    latitude: varchar('latitude', { length: 20 }),
    longitude: varchar('longitude', { length: 20 }),
    // When the position last changed (the OCPI EVSE last_updated moves with it).
    positionUpdatedAt: timestamp('position_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    // When the name, the one field partners see, last changed.
    nameUpdatedAt: timestamp('name_updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_station_units_station_id').on(table.stationId),
    uniqueIndex('uq_station_units_station_name').on(table.stationId, sql`lower(${table.name})`),
    unique('uq_station_units_id_station').on(table.id, table.stationId),
    check(
      'station_units_position_check',
      sql`(${table.latitude} IS NULL) = (${table.longitude} IS NULL)`,
    ),
  ],
);

export const evses = pgTable(
  'evses',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('evse')),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    evseId: integer('evse_id').notNull(),
    autoCreated: boolean('auto_created').default(false).notNull(),
    // Retired by an operator: hidden from drivers, roaming partners, new
    // sessions and reservations, the derived status and uptime, with its
    // history kept (station-evse-retire.ts). Null while in service.
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    // The unit this EVSE belongs to; null means none. The composite key below
    // keeps a unit on the EVSE's own station. Written only by station-units.ts.
    unitId: text('unit_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_evses_station_id').on(table.stationId),
    uniqueIndex('uq_evses_station_evse').on(table.stationId, table.evseId),
    index('idx_evses_unit_id')
      .on(table.unitId)
      .where(sql`${table.unitId} IS NOT NULL`),
    foreignKey({
      columns: [table.unitId, table.stationId],
      foreignColumns: [stationUnits.id, stationUnits.stationId],
      name: 'fk_evses_unit_same_station',
    }),
  ],
);

export const connectors = pgTable(
  'connectors',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId('connector')),
    evseId: text('evse_id')
      .notNull()
      .references(() => evses.id, { onDelete: 'cascade' }),
    connectorId: integer('connector_id').notNull(),
    status: connectorStatusEnum('status').notNull().default('unavailable'),
    // The station's own timestamp of status. An older report does not
    // overwrite it (station-status.ts).
    statusReportedAt: timestamp('status_reported_at', { withTimezone: true }),
    connectorType: varchar('connector_type', { length: 50 }),
    maxPowerKw: numeric('max_power_kw'),
    // Decimal amps (31.5 A); read as a JS number.
    maxCurrentAmps: numeric('max_current_amps', { mode: 'number' }),
    autoCreated: boolean('auto_created').default(false).notNull(),
    // Retired by an operator, like evses.retired_at; a connector of a retired
    // EVSE is out of service too. Null while in service.
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_connectors_evse_id').on(table.evseId),
    index('idx_connectors_evse_status').on(table.evseId, table.status),
    uniqueIndex('uq_connectors_evse_connector').on(table.evseId, table.connectorId),
  ],
);

export const stationLayoutPositions = pgTable(
  'station_layout_positions',
  {
    id: serial('id').primaryKey(),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' })
      .unique(),
    positionX: numeric('position_x').notNull().default('0'),
    positionY: numeric('position_y').notNull().default('0'),
    // Custom site: the charger point in meters and its turn in degrees
    // (@evtivity/lib/site-layout FreePlacement); all three or none.
    freeXM: numeric('free_x_m', { precision: 7, scale: 2 }),
    freeZM: numeric('free_z_m', { precision: 7, scale: 2 }),
    freeRotationDeg: numeric('free_rotation_deg', { precision: 4, scale: 1 }),
    // The station's card on the 2D board, in board px (both or none; none
    // shows the computed default slot). Independent of its 3D spot.
    boardX: integer('board_x'),
    boardY: integer('board_y'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_station_layout_site').on(table.siteId),
    check(
      'station_layout_positions_board_check',
      sql`(${table.boardX} IS NULL) = (${table.boardY} IS NULL)`,
    ),
    check(
      'station_layout_positions_free_check',
      sql`(${table.freeXM} IS NULL AND ${table.freeZM} IS NULL AND ${table.freeRotationDeg} IS NULL)
        OR (${table.freeXM} IS NOT NULL AND ${table.freeZM} IS NOT NULL AND ${table.freeRotationDeg} IS NOT NULL
          AND ${table.freeXM} BETWEEN -400 AND 400 AND ${table.freeZM} BETWEEN -400 AND 400
          AND ${table.freeRotationDeg} >= 0 AND ${table.freeRotationDeg} < 360)`,
    ),
  ],
);

// The 2D board card of one unit of a station with units, in board px (a
// station without units keeps its card on station_layout_positions). Written
// only by lib/station-layout.ts; none shows the computed default slot.
export const stationUnitBoardPositions = pgTable(
  'station_unit_board_positions',
  {
    unitId: text('unit_id')
      .primaryKey()
      .references(() => stationUnits.id, { onDelete: 'cascade' }),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    boardX: integer('board_x').notNull(),
    boardY: integer('board_y').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_station_unit_board_positions_site').on(table.siteId)],
);

export const loadAllocationStrategyEnum = pgEnum(
  'load_allocation_strategy',
  LOAD_ALLOCATION_STRATEGIES,
);

export const sitePowerLimits = pgTable('site_power_limits', {
  id: serial('id').primaryKey(),
  siteId: text('site_id')
    .notNull()
    .references(() => sites.id, { onDelete: 'cascade' })
    .unique(),
  maxPowerKw: numeric('max_power_kw').notNull(),
  safetyMarginKw: numeric('safety_margin_kw').notNull().default('0'),
  strategy: loadAllocationStrategyEnum('strategy').notNull().default('equal_share'),
  isEnabled: boolean('is_enabled').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const siteElectricityRatePeriods = pgTable(
  'site_electricity_rate_periods',
  {
    id: serial('id').primaryKey(),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 100 }).notNull(),
    ratePerKwh: numeric('rate_per_kwh', { precision: 10, scale: 6 }).notNull(),
    restrictions: jsonb('restrictions'),
    priority: integer('priority').notNull().default(0),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_electricity_rate_periods_site_id').on(table.siteId)],
);

export const stationImages = pgTable(
  'station_images',
  {
    id: serial('id').primaryKey(),
    stationId: text('station_id')
      .notNull()
      .references(() => chargingStations.id, { onDelete: 'cascade' }),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    fileSize: integer('file_size').notNull(),
    contentType: varchar('content_type', { length: 100 }).notNull(),
    s3Key: text('s3_key').notNull(),
    s3Bucket: text('s3_bucket').notNull(),
    caption: text('caption'),
    tags: text('tags').array().notNull().default([]),
    isDriverVisible: boolean('is_driver_visible').notNull().default(false),
    isMainImage: boolean('is_main_image').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    uploadedBy: text('uploaded_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_station_images_station_id').on(table.stationId)],
);
