// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest, RouteOptions } from 'fastify';
import { eq } from 'drizzle-orm';
import { chargingStations, db, fleets } from '@evtivity/database';
import type { ErrorCode } from './error-codes.generated.js';
import { getUserSiteIds } from './site-access.js';
import { siteExists } from './site-exists.js';
import { siteInScope } from './site-scope.js';

/** The highest value of the integer columns that hold our numeric ids. */
export const MAX_NUMERIC_ID = 2_147_483_647;

/**
 * Gives every number in a route's path the range of the database column, so an id that no row can
 * have answers 400 with the parameter's name, never a database error (500). One rule for every
 * route, set where the routes are registered.
 */
export function limitNumericIds(route: Pick<RouteOptions, 'schema'>): void {
  const params = route.schema?.params as
    | { properties?: Record<string, { type?: string; maximum?: number }> }
    | undefined;
  for (const property of Object.values(params?.properties ?? {})) {
    if (property.type === 'integer') property.maximum ??= MAX_NUMERIC_ID;
  }
}

const SITE_ROUTE = /^(?:\/v1)?\/sites\/:(id|siteId)(?:\/|$)/;

/**
 * A route under a site answers 404 for a site that does not exist, and the same for a site
 * outside the caller's sites, so nobody learns that another site exists. The site scope of a
 * user with access to all sites passes for any id, so without this such a user got an empty
 * 200, or a 202 for a command that reaches nothing. The routes keep their own scope check.
 */
export async function existingSiteHook(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  const name = SITE_ROUTE.exec(request.routeOptions.url ?? '')?.[1];
  if (name == null) return undefined;
  const id = (request.params as Record<string, string>)[name];
  const { userId } = request.user as { userId?: string };
  const inScope = userId != null && siteInScope(await getUserSiteIds(userId), id);
  if (id != null && inScope && (await siteExists(id))) return undefined;
  return reply.status(404).send({ error: 'Site not found', code: 'SITE_NOT_FOUND' });
}

const RECORD_ROUTE = /^(?:\/v1)?\/(stations|fleets)\/:(id|stationId|fleetId)\//;

const RECORDS: Record<
  string,
  { error: string; code: ErrorCode; exists: (id: string) => Promise<boolean> }
> = {
  stations: {
    error: 'Station not found',
    code: 'STATION_NOT_FOUND',
    exists: async (id) =>
      (
        await db
          .select({ id: chargingStations.id })
          .from(chargingStations)
          .where(eq(chargingStations.id, id))
          .limit(1)
      ).length > 0,
  },
  fleets: {
    error: 'Fleet not found',
    code: 'FLEET_NOT_FOUND',
    exists: async (id) =>
      (await db.select({ id: fleets.id }).from(fleets).where(eq(fleets.id, id)).limit(1)).length >
      0,
  },
};

/**
 * A read under a station or a fleet answers 404 when there is no such record, like one under a
 * site. The scope of a user with access to all sites passes for any id, so the metrics of a
 * deleted station were zeros, like those of a real one without sessions.
 */
export async function existingRecordHook(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  if (request.method !== 'GET') return undefined;
  const [, kind = '', name = ''] = RECORD_ROUTE.exec(request.routeOptions.url ?? '') ?? [];
  const record = RECORDS[kind];
  if (record == null) return undefined;
  const id = (request.params as Record<string, string>)[name];
  if (id != null && (await record.exists(id))) return undefined;
  return reply.status(404).send({ error: record.error, code: record.code });
}
