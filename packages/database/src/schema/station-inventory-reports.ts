// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { pgTable, integer, text, timestamp, varchar } from 'drizzle-orm/pg-core';
import { chargingStations } from './assets.js';

/**
 * The device model report (GetBaseReport FullInventory) the CSMS asks an OCPP
 * 2.x station for when it learns a connector by auto-discovery, one row per
 * station. Written only by `packages/ocpp/src/server/inventory-report.ts`.
 */
export const stationInventoryReports = pgTable('station_inventory_reports', {
  stationId: text('station_id')
    .primaryKey()
    .references(() => chargingStations.id, { onDelete: 'cascade' }),
  // The requestId of the last FullInventory request, stored before it is sent,
  // or of an operator's request the station accepted.
  requestId: integer('request_id'),
  requestedAt: timestamp('requested_at', { withTimezone: true }),
  // The last part (tbc false) of that report arrived, or the station answered
  // EmptyResultSet.
  completedAt: timestamp('completed_at', { withTimezone: true }),
  // The station answered NotSupported, with the firmware it ran then. It is
  // asked again only after a firmware change or an operator's request it accepts.
  notSupportedAt: timestamp('not_supported_at', { withTimezone: true }),
  notSupportedFirmware: varchar('not_supported_firmware', { length: 255 }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
