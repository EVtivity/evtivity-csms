// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard Local Controller charts: per controller of the user's sites,
// its link and its members online, the zone budget it reported beside the
// power its members draw now, and the transaction messages it holds and the
// link drops of the period. One read-only reply from stored data; under
// /v1/local-controllers, so the Local Controllers switch turns it off with
// every other controller route.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, asc, count, eq, inArray, sql, type SQL } from 'drizzle-orm';
import {
  chargingStations,
  controllerMembersLiveDrawKwSql,
  db,
  getSystemTimezone,
  localControllers,
  sites,
  toIsoOrNull,
} from '@evtivity/database';
import { SERVER_SHUTDOWN_DISCONNECT_REASON } from '@evtivity/lib';
import { parseHeldMessages, parseZoneStatus, readZoneCount } from '@evtivity/lib/local-controller';
import { zoneWithinBudget } from '@evtivity/load-rules/load-management-zone';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { dateRangeQuery, resolveCalendarRange } from '../lib/date-range.js';
import { DASHBOARD_RATE_LIMIT } from '../lib/dashboard-rate-limit.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';

/** The most controllers one reply lists; the totals count every one. */
export const DASHBOARD_MAX_CONTROLLERS = 100;

const controllerItem = z
  .object({
    id: z.string().describe('Local controller ID (charging station ID)'),
    stationId: z.string().describe('OCPP identity of the controller'),
    siteName: z.string().nullable().describe('Name of the controller site'),
    isOnline: z.boolean().describe('The controller link to the CSMS is up'),
    memberCount: z.number().int().describe('Member stations of the controller'),
    membersOnline: z.number().int().describe('Member stations online'),
    membersOfflineViaController: z
      .number()
      .int()
      .describe('Member stations offline while the controller is offline (offline through it)'),
    membersOffline: z
      .number()
      .int()
      .describe('Member stations offline while the controller is online'),
    delegatedPanel: z.boolean().describe('The controller runs a delegated panel (a zone)'),
    budgetKw: z
      .number()
      .nullable()
      .describe(
        'The zone budget in kW of the last zone status the controller reported; null without one',
      ),
    budgetConfirmed: z
      .boolean()
      .describe(
        'The last zone status counts the stations within the budget, is fresh while the controller is online, and names the current zone configuration',
      ),
    budgetAt: z.string().nullable().describe('When the controller reported that zone status'),
    drawKw: z
      .number()
      .describe('What the members draw now in kW (power readings of the last 60 s)'),
    heldMessages: z
      .number()
      .int()
      .describe('Transaction messages the controller holds after repeated CSMS refusals'),
    heldOldestAt: z.string().nullable().describe('The oldest held message; null without any'),
    heldMessagesAt: z.string().nullable().describe('When the controller last reported them'),
    linkDrops: z
      .number()
      .int()
      .describe(
        'Times the controller link dropped in the period (disconnects, not counting CSMS restarts)',
      ),
  })
  .loose();

const dashboardResponse = z
  .object({
    totals: z
      .object({
        controllers: z.number().int().describe('Controllers of the user sites'),
        controllersOnline: z.number().int().describe('Controllers online'),
        members: z.number().int().describe('Member stations of the listed controllers'),
        membersOnline: z.number().int().describe('Member stations online'),
        membersOfflineViaController: z
          .number()
          .int()
          .describe('Member stations offline through an offline controller'),
        membersOffline: z
          .number()
          .int()
          .describe('Member stations offline while their controller is online'),
        heldMessages: z.number().int().describe('Held transaction messages'),
        linkDrops: z.number().int().describe('Controller link drops in the period'),
      })
      .describe('Sums over the listed controllers, the controller counts over every one'),
    controllers: z
      .array(controllerItem)
      .describe(`The controllers by OCPP identity; at most ${String(DASHBOARD_MAX_CONTROLLERS)}`),
    truncated: z.boolean().describe('More controllers exist than the reply lists'),
    since: z.string().describe('Start of the period of the link drops'),
    until: z.string().describe('End of the period of the link drops (exclusive)'),
  })
  .loose();

/** One controller row as the query reads it. */
export interface DashboardControllerRow {
  id: string;
  stationId: string;
  siteName: string | null;
  isOnline: boolean;
  memberCount: number;
  membersOnline: number;
  delegatedPanel: boolean;
  zoneStatus: unknown;
  zoneStatusAt: Date | string | null;
  zoneConfigHash: string | null;
  heldMessages: unknown;
  heldMessagesAt: Date | string | null;
  drawKw: number | string | null;
  linkDrops: number;
}

export type DashboardController = z.infer<typeof controllerItem>;

/** The reply item of one controller row, at `nowMs`. */
export function dashboardController(
  row: DashboardControllerRow,
  nowMs: number,
): DashboardController {
  const status = row.delegatedPanel ? parseZoneStatus(row.zoneStatus) : null;
  const statusAt = row.zoneStatusAt == null ? null : new Date(row.zoneStatusAt);
  const counted = readZoneCount(status, statusAt, row.isOnline, nowMs);
  const held = parseHeldMessages(row.heldMessages) ?? [];
  const offline = Math.max(0, row.memberCount - row.membersOnline);
  const oldest = held.reduce<string | null>(
    (min, h) => (min == null || h.oldestAt < min ? h.oldestAt : min),
    null,
  );
  return {
    id: row.id,
    stationId: row.stationId,
    siteName: row.siteName,
    isOnline: row.isOnline,
    memberCount: row.memberCount,
    membersOnline: row.membersOnline,
    membersOfflineViaController: row.isOnline ? 0 : offline,
    membersOffline: row.isOnline ? offline : 0,
    delegatedPanel: row.delegatedPanel,
    budgetKw: status?.budgetKw ?? null,
    budgetConfirmed:
      status != null &&
      status.configHash != null &&
      status.configHash === row.zoneConfigHash &&
      zoneWithinBudget({ counted, budgetKw: status.budgetKw }),
    budgetAt: status == null ? null : toIsoOrNull(row.zoneStatusAt),
    drawKw: Math.round(Number(row.drawKw ?? 0) * 100) / 100,
    heldMessages: held.reduce((sum, h) => sum + h.count, 0),
    heldOldestAt: oldest,
    heldMessagesAt: toIsoOrNull(row.heldMessagesAt),
    linkDrops: row.linkDrops,
  };
}

/** The reply: the listed controllers and their totals. */
export function localControllerDashboardReply(
  rows: readonly DashboardControllerRow[],
  total: { controllers: number; controllersOnline: number },
  nowMs: number,
): {
  totals: z.infer<typeof dashboardResponse>['totals'];
  controllers: DashboardController[];
  truncated: boolean;
} {
  const controllers = rows.map((r) => dashboardController(r, nowMs));
  const sum = (pick: (c: DashboardController) => number): number =>
    controllers.reduce((acc, c) => acc + pick(c), 0);
  return {
    totals: {
      controllers: total.controllers,
      controllersOnline: total.controllersOnline,
      members: sum((c) => c.memberCount),
      membersOnline: sum((c) => c.membersOnline),
      membersOfflineViaController: sum((c) => c.membersOfflineViaController),
      membersOffline: sum((c) => c.membersOffline),
      heldMessages: sum((c) => c.heldMessages),
      linkDrops: sum((c) => c.linkDrops),
    },
    controllers,
    truncated: total.controllers > controllers.length,
  };
}

export function localControllerDashboardRoutes(app: FastifyInstance): void {
  app.get(
    '/local-controllers/dashboard',
    {
      onRequest: [authorize('stations:read')],
      schema: {
        tags: ['Stations'],
        summary: 'Local controller figures for the Dashboard',
        description:
          'For each local controller of the user sites: the controller and its members online, the zone budget it last reported beside what its members draw now, the transaction messages it holds and its link drops in the period (days, or from and to). Needs stations:read; only the user sites. 400 LOCAL_CONTROLLER_DISABLED while Local Controllers are turned off.',
        operationId: 'getLocalControllerDashboard',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(dateRangeQuery),
        response: {
          200: itemResponse(dashboardResponse),
          400: errorWith('Validation error or Local Controllers turned off', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.LOCAL_CONTROLLER_DISABLED,
          ]),
        },
      },
      config: DASHBOARD_RATE_LIMIT,
    },
    async (request) => {
      const query = request.query as { days?: string; from?: string; to?: string };
      const range = resolveCalendarRange(query, await getSystemTimezone());
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      const period = { since: range.since.toISOString(), until: range.until.toISOString() };
      if (siteIds != null && siteIds.length === 0) {
        return {
          ...localControllerDashboardReply(
            [],
            { controllers: 0, controllersOnline: 0 },
            Date.now(),
          ),
          ...period,
        };
      }
      const conditions: SQL[] = [eq(chargingStations.kind, 'local_controller')];
      if (siteIds != null) conditions.push(inArray(chargingStations.siteId, siteIds));
      const where = and(...conditions);
      const [rows, [total]] = await Promise.all([
        db
          .select({
            id: chargingStations.id,
            stationId: chargingStations.stationId,
            siteName: sites.name,
            isOnline: chargingStations.isOnline,
            memberCount: sql<number>`(SELECT count(*)::int FROM charging_stations m
              WHERE m.local_controller_id = ${chargingStations.id})`,
            membersOnline: sql<number>`(SELECT count(*)::int FROM charging_stations m
              WHERE m.local_controller_id = ${chargingStations.id} AND m.is_online)`,
            delegatedPanel: sql<boolean>`EXISTS (SELECT 1 FROM panels p
              WHERE p.local_controller_id = ${chargingStations.id})`,
            zoneStatus: localControllers.zoneStatus,
            zoneStatusAt: localControllers.zoneStatusAt,
            zoneConfigHash: localControllers.zoneConfigHash,
            heldMessages: localControllers.heldMessages,
            heldMessagesAt: localControllers.heldMessagesAt,
            drawKw: sql<number>`${sql.raw(controllerMembersLiveDrawKwSql('charging_stations.id'))}`,
            linkDrops: sql<number>`(SELECT count(*)::int FROM connection_logs l
              WHERE l.station_id = ${chargingStations.id} AND l.event = 'disconnected'
                AND l.created_at >= ${range.since} AND l.created_at < ${range.until}
                AND (l.metadata ->> 'reason') IS DISTINCT FROM ${SERVER_SHUTDOWN_DISCONNECT_REASON})`,
          })
          .from(chargingStations)
          .innerJoin(localControllers, eq(localControllers.stationId, chargingStations.id))
          .leftJoin(sites, eq(sites.id, chargingStations.siteId))
          .where(where)
          .orderBy(asc(chargingStations.stationId))
          .limit(DASHBOARD_MAX_CONTROLLERS),
        db
          .select({
            controllers: count(),
            controllersOnline: sql<number>`count(*) FILTER (WHERE ${chargingStations.isOnline})::int`,
          })
          .from(chargingStations)
          .innerJoin(localControllers, eq(localControllers.stationId, chargingStations.id))
          .where(where),
      ]);
      return {
        ...localControllerDashboardReply(
          rows,
          {
            controllers: total?.controllers ?? 0,
            controllersOnline: total?.controllersOnline ?? 0,
          },
          Date.now(),
        ),
        ...period,
      };
    },
  );
}
