// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a station list shows beside the station's own fields: its units, the Local Controller it
// is offline with and the badges. `GET /v1/stations` and `GET /v1/sites/:id/stations` share it,
// because the CSMS draws both with one table.

import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { chargingStations, sites, stationInsightsSuppressedSql } from '@evtivity/database';

// Unit summary columns of the station list and detail: a station without
// units reads unitCount 0 and null for the rest, so its reply is as before.
export const stationUnitSummarySelect = {
  unitCount: sql<number>`(
    SELECT count(*)::int FROM station_units su WHERE su.station_id = ${chargingStations.id}
  )`,
  units: sql<{ id: string; name: string; connectorTypes: string[] }[] | null>`(
    SELECT json_agg(
      json_build_object(
        'id', su.id,
        'name', su.name,
        'connectorTypes', (
          SELECT coalesce(array_agg(DISTINCT cu.connector_type), '{}')
          FROM evses eu JOIN connectors cu ON cu.evse_id = eu.id
          WHERE eu.unit_id = su.id AND cu.connector_type IS NOT NULL
            AND eu.retired_at IS NULL AND cu.retired_at IS NULL
        )
      ) ORDER BY su.sort_order, su.name
    )
    FROM station_units su WHERE su.station_id = ${chargingStations.id}
  )`,
  unassignedConnectorTypes: sql<string[] | null>`(
    SELECT CASE WHEN EXISTS (
      SELECT 1 FROM station_units su WHERE su.station_id = ${chargingStations.id}
    ) THEN coalesce((
      SELECT array_agg(DISTINCT cn.connector_type)
      FROM evses en JOIN connectors cn ON cn.evse_id = en.id
      WHERE en.station_id = ${chargingStations.id} AND en.unit_id IS NULL
        AND cn.connector_type IS NOT NULL
        AND en.retired_at IS NULL AND cn.retired_at IS NULL
    ), '{}') END
  )`,
};

/** Offline while its Local Controller's own connection is offline (plan 8.5); false while Local Controllers are off. */
export function offlineViaLocalControllerField(localControllersOn: boolean) {
  return localControllersOn
    ? sql<boolean>`(NOT ${chargingStations.isOnline} AND EXISTS (
        SELECT 1 FROM charging_stations lc
        WHERE lc.id = ${chargingStations.localControllerId} AND NOT lc.is_online))`
    : sql<boolean>`false`;
}

/** The badge columns; the query joins `sites`. */
export function stationBadgeSelect(localControllersOn: boolean) {
  return {
    offlineViaLocalController: offlineViaLocalControllerField(localControllersOn),
    isSimulator: chargingStations.isSimulator,
    siteFreeVendEnabled: sql<boolean>`coalesce(${sites.freeVendEnabled}, false)`,
    aiInsightsSuppressed: sql<boolean>`${sql.raw(stationInsightsSuppressedSql('charging_stations'))}`,
  };
}

export const stationListShape = {
  offlineViaLocalController: z
    .boolean()
    .describe(
      'The station is offline while its Local Controller is offline (always false while Local Controllers are off)',
    ),
  isSimulator: z.boolean().describe('Whether this station is backed by the built-in CSS simulator'),
  unitCount: z.number().int().min(0).describe('Number of units (physical boxes) of the station'),
  units: z
    .array(
      z
        .object({
          id: z.string().describe('Unit ID'),
          name: z.string().describe('Unit name'),
          connectorTypes: z
            .array(z.string())
            .describe('Distinct connector types of the EVSEs of the unit'),
        })
        .loose(),
    )
    .nullable()
    .describe('Units of the station in their order, null for a station without units'),
  unassignedConnectorTypes: z
    .array(z.string())
    .nullable()
    .describe(
      'Distinct connector types of the EVSEs without a unit, on a station with units; null for a station without units',
    ),
  siteFreeVendEnabled: z
    .boolean()
    .describe("Whether the station's site has free vend mode enabled"),
  aiInsightsSuppressed: z
    .boolean()
    .describe(
      'True while no AI insight is created for the station: an operator suppressed the station (until aiInsightsSuppressedUntil, or until resumed) or its site, or an active maintenance event covers it',
    ),
};

/**
 * What a station list shows about the stations themselves, beyond the site page: with
 * `stations:read` only. Free vend is a setting of the site.
 */
const STATION_READ_FIELDS = [
  'isSimulator',
  'offlineViaLocalController',
  'unitCount',
  'units',
  'unassignedConnectorTypes',
  'aiInsightsSuppressed',
] as const;

export function withoutStationReadFields<
  T extends Record<(typeof STATION_READ_FIELDS)[number], unknown>,
>(row: T): Omit<T, (typeof STATION_READ_FIELDS)[number]> {
  const hidden: readonly string[] = STATION_READ_FIELDS;
  return Object.fromEntries(
    Object.entries(row).filter(([field]) => !hidden.includes(field)),
  ) as Omit<T, (typeof STATION_READ_FIELDS)[number]>;
}
