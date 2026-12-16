// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * Write tools never act on a Local Controller (security review AF-L1). Every
 * Local Controller route is `never` for the assistant, but the generic OCPP
 * command tools and the station routes would still reach the controller's
 * own row: one confirmed Reset drops every member connection. Operators keep
 * those commands on the controller page and the station Commands panel.
 */

import { eq } from 'drizzle-orm';
import { db, chargingStations } from '@evtivity/database';
import type { AiCatalogTool } from './catalog-types.js';
import { toolOcppVersion } from './ocpp-version.js';

/** A station's kind by its row id (`id`) or its OCPP identity (`stationId`), or null. */
export type StationKindLookup = (by: 'id' | 'stationId', value: string) => Promise<string | null>;

export interface LocalControllerTargetDeps {
  stationKind?: StationKindLookup;
}

const stationKind: StationKindLookup = async (by, value) => {
  const column = by === 'id' ? chargingStations.id : chargingStations.stationId;
  const [row] = await db
    .select({ kind: chargingStations.kind })
    .from(chargingStations)
    .where(eq(column, value));
  return row?.kind ?? null;
};

/** The station row id a `/v1/stations/{id}...` or `/v1/stations/{stationId}...` tool targets. */
function stationRouteId(tool: AiCatalogTool, args: Record<string, unknown>): unknown {
  if (tool.pathTemplate.startsWith('/v1/stations/{id}')) return args['id'];
  if (tool.pathTemplate.startsWith('/v1/stations/{stationId}')) return args['stationId'];
  return undefined;
}

/**
 * Whether a write tool call targets a station of kind `local_controller`. The
 * kind is read without the caller's site scope: it only refuses, and the
 * route still answers a station outside the caller's sites with 404.
 */
export async function writeTargetsLocalController(
  tool: AiCatalogTool,
  args: Record<string, unknown>,
  deps: LocalControllerTargetDeps = {},
): Promise<boolean> {
  if (tool.method === 'GET') return false;
  const lookup = deps.stationKind ?? stationKind;
  if (toolOcppVersion(tool) !== null) {
    const stationId = args['stationId'];
    if (typeof stationId !== 'string' || stationId === '') return false;
    return (await lookup('stationId', stationId)) === 'local_controller';
  }
  const id = stationRouteId(tool, args);
  if (typeof id !== 'string' || id === '') return false;
  return (await lookup('id', id)) === 'local_controller';
}

export const LOCAL_CONTROLLER_TARGET_MODEL_TEXT =
  'This station is a Local Controller. The assistant does not send commands or configuration to a Local Controller; the operator uses the Local Controller page.';
