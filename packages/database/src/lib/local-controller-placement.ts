// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Where a station may sit in the load management tree while a panel is
// delegated to a Local Controller: every station under a delegated panel is a
// member of that panel's controller, and every member of a controller with a
// delegated panel is under that panel. The tree writer checks it before each
// change that moves a station (a circuit assignment, a circuit or panel
// delete that unassigns stations).

import type postgres from 'postgres';
import { AppError } from '@evtivity/lib';
import { LOCAL_CONTROLLER_ERROR_CODES } from '@evtivity/lib/local-controller';
import { client } from '../config.js';

type RawSql = postgres.Sql | postgres.TransactionSql;

/** A station's Local Controller membership, as the placement rule reads it. */
export interface StationMembership {
  /** The OCPP identity, for the message. */
  stationId: string;
  /** The controller the station is a member of, or null. */
  localControllerId: string | null;
  /** Whether that controller has a delegated panel. */
  controllerDelegated: boolean;
}

/** A tree change that would break a Local Controller delegation (409). */
export class LocalControllerPlacementError extends AppError {
  constructor(message: string) {
    super(message, 409, LOCAL_CONTROLLER_ERROR_CODES.circuitInvalid);
    this.name = 'LocalControllerPlacementError';
  }
}

/**
 * Why `station` cannot sit where the nearest delegated panel above it belongs
 * to `targetController` (null: no delegated panel above, or no circuit), or
 * null when it can.
 */
export function stationPlacementProblem(
  station: StationMembership,
  targetController: string | null,
): string | null {
  if (targetController != null && station.localControllerId !== targetController) {
    return `Station ${station.stationId} is not a member of the local controller this panel is delegated to; join it to that controller first`;
  }
  if (
    station.localControllerId != null &&
    station.controllerDelegated &&
    targetController !== station.localControllerId
  ) {
    return `Station ${station.stationId} is a member of a local controller and must stay under the panel delegated to it; end the delegation or the membership first`;
  }
  return null;
}

/** The controller of the nearest delegated panel at or above `circuitId`'s panel, or null. */
export async function delegatingControllerOfCircuit(
  sql: RawSql,
  circuitId: string | null,
): Promise<string | null> {
  if (circuitId == null) return null;
  const [row] = await sql<{ local_controller_id: string }[]>`
    WITH RECURSIVE up AS (
      SELECT p.id, p.parent_panel_id, p.local_controller_id, 0 AS depth
      FROM circuits c JOIN panels p ON p.id = c.panel_id
      WHERE c.id = ${circuitId}
      UNION ALL
      SELECT p.id, p.parent_panel_id, p.local_controller_id, up.depth + 1
      FROM panels p JOIN up ON p.id = up.parent_panel_id
    ) CYCLE id SET is_cycle USING path
    SELECT local_controller_id FROM up
    WHERE local_controller_id IS NOT NULL
    ORDER BY depth LIMIT 1
  `;
  return row?.local_controller_id ?? null;
}

/** The memberships of the stations of the site on the given circuits. */
async function membershipsOnCircuits(
  sql: RawSql,
  siteId: string,
  circuitIds: readonly string[],
): Promise<StationMembership[]> {
  if (circuitIds.length === 0) return [];
  const rows = await sql<
    { station_id: string; local_controller_id: string | null; controller_delegated: boolean }[]
  >`
    SELECT cs.station_id, cs.local_controller_id,
      EXISTS (SELECT 1 FROM panels p
        WHERE p.local_controller_id = cs.local_controller_id) AS controller_delegated
    FROM charging_stations cs
    WHERE cs.site_id = ${siteId} AND cs.circuit_id = ANY(${circuitIds as string[]})
  `;
  return rows.map((r) => ({
    stationId: r.station_id,
    localControllerId: r.local_controller_id,
    controllerDelegated: r.controller_delegated,
  }));
}

/**
 * Refuses a circuit assignment of `stationDbId` to `circuitId` (null:
 * unassign) that breaks a delegation. Run it in the transaction that writes,
 * after the site row lock the delegation save also takes.
 */
export async function assertStationPlacement(
  sql: RawSql,
  stationDbId: string,
  circuitId: string | null,
): Promise<void> {
  const [row] = await sql<
    { station_id: string; local_controller_id: string | null; controller_delegated: boolean }[]
  >`
    SELECT cs.station_id, cs.local_controller_id,
      EXISTS (SELECT 1 FROM panels p
        WHERE p.local_controller_id = cs.local_controller_id) AS controller_delegated
    FROM charging_stations cs WHERE cs.id = ${stationDbId}
  `;
  if (row == null) return;
  const problem = stationPlacementProblem(
    {
      stationId: row.station_id,
      localControllerId: row.local_controller_id,
      controllerDelegated: row.controller_delegated,
    },
    await delegatingControllerOfCircuit(sql, circuitId),
  );
  if (problem != null) throw new LocalControllerPlacementError(problem);
}

/**
 * Refuses a delete that unassigns the site's stations from `circuitIds`
 * when one of them is a member of a controller with a delegated panel, and a
 * panel delete that removes a delegated panel (`panelIds`, the panel and
 * every panel below it).
 */
export async function assertTreeDeleteKeepsDelegation(
  siteId: string,
  circuitIds: readonly string[],
  panelIds: readonly string[] = [],
  sql: RawSql = client,
): Promise<void> {
  if (panelIds.length > 0) {
    const [delegated] = await sql<{ id: string }[]>`
      SELECT id FROM panels
      WHERE id = ANY(${panelIds as string[]}) AND local_controller_id IS NOT NULL
      LIMIT 1
    `;
    if (delegated != null) {
      throw new LocalControllerPlacementError(
        'This panel or a panel below it is delegated to a local controller; end the delegation first',
      );
    }
  }
  for (const station of await membershipsOnCircuits(sql, siteId, circuitIds)) {
    const problem = stationPlacementProblem(station, null);
    if (problem != null) throw new LocalControllerPlacementError(problem);
  }
}
