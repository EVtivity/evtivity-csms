// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The Dashboard SIM charts: the SIMs by provider state, the SIMs nearest
// their data limit, the cellular data used per day and the SIM alerts of the
// period. One read-only reply from what the last Refreshes stored; never a
// provider call. Off while no SIM provider is switched on.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, count, gte, lt, sql, type SQL } from 'drizzle-orm';
import { db, getSystemTimezone, simAlerts, simSessions, sims } from '@evtivity/database';
import { authorize } from '../middleware/rbac.js';
import type { JwtPayload } from '../plugins/auth.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { dateRangeQuery, fillDates, resolveCalendarRange } from '../lib/date-range.js';
import { DASHBOARD_RATE_LIMIT } from '../lib/dashboard-rate-limit.js';
import { errorWith, itemResponse } from '../lib/response-schemas.js';
import { zodSchema } from '../lib/zod-schema.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { inSimSiteWindowsSql, simProviderOnRequest, simVisibleSql } from '../lib/sim-site-scope.js';

/** The most SIMs the data limit list holds; the counts cover every SIM. */
export const SIM_DASHBOARD_MAX_LIMIT_SIMS = 10;
/** The share of the data limit from which a SIM counts as near it (the Connectivity tab warning). */
export const SIM_NEAR_LIMIT_RATIO = 0.8;

/** The alert kinds a provider reports (`SimAlertKind` of the SIM providers). */
export const SIM_DASHBOARD_ALERT_KINDS = [
  'data_limit',
  'data_warning',
  'device_changed',
  'device_model_changed',
  'first_device',
] as const;

const stateCounts = z
  .object({
    total: z.number().int().describe('SIMs the user sees'),
    active: z.number().int().describe('Provider state active'),
    suspended: z.number().int().describe('Provider state suspended'),
    pending: z.number().int().describe('Provider state pending (activation not finished)'),
    inactive: z.number().int().describe('Provider state inactive or deactivated'),
    other: z.number().int().describe('Provider state test or unknown'),
    notFetched: z
      .number()
      .int()
      .describe('No provider status stored yet (or none fetched inside the user periods)'),
    deactivated: z.number().int().describe('Deactivated in the CSMS, whatever the provider state'),
  })
  .describe('SIMs by the provider state of their last Refresh; CSMS-deactivated SIMs apart');

const limitSim = z
  .object({
    id: z.string().describe('SIM ID'),
    iccid: z.string().describe('ICCID'),
    label: z.string().nullable().describe('SIM label'),
    stationOcppId: z
      .string()
      .nullable()
      .describe('OCPP identity of the station of its open attachment'),
    provider: z.string().nullable().describe('The SIM provider'),
    usedBytes: z.number().describe('Data used in the provider period, bytes'),
    limitBytes: z.number().describe('Data limit of the provider period, bytes'),
    usedPercent: z.number().describe('Used share of the limit, percent (2 decimals)'),
  })
  .loose();

const dataLimitPart = z
  .object({
    withLimit: z.number().int().describe('Active SIMs whose last status reports a data limit'),
    overLimit: z.number().int().describe('Of those, SIMs at or over their limit'),
    nearLimit: z
      .number()
      .int()
      .describe('Of those, SIMs at 80 percent of their limit or more, below it'),
    sims: z
      .array(limitSim)
      .describe(
        `The SIMs with the highest used share, highest first; at most ${String(SIM_DASHBOARD_MAX_LIMIT_SIMS)}`,
      ),
  })
  .describe('Data used against the limit, from the last Refresh of each SIM');

const usagePart = z
  .object({
    totalBytes: z.number().describe('Data of the stored sessions that ended in the period'),
    sessions: z.number().int().describe('Stored sessions that ended in the period'),
    days: z
      .array(
        z
          .object({
            date: z.string().describe('Calendar date (YYYY-MM-DD) in the system timezone'),
            bytes: z.number().describe('Data of the sessions that ended that day, bytes'),
            sessions: z.number().int().describe('Sessions that ended that day'),
          })
          .loose(),
      )
      .describe('One entry per day of the period, a day without sessions at 0'),
  })
  .describe('Cellular data of the stored sessions, by session end');

const alertsPart = z
  .object({
    total: z.number().int().describe('Stored SIM alerts received in the period'),
    byKind: z
      .object({
        data_limit: z.number().int().describe('Data limit reached'),
        data_warning: z.number().int().describe('Data limit warning'),
        device_changed: z.number().int().describe('Device changed'),
        device_model_changed: z.number().int().describe('Device model changed'),
        first_device: z.number().int().describe('First device'),
      })
      .describe('Alerts by kind'),
  })
  .describe('SIM alerts a Refresh stored, by the time the provider received them');

const dashboardResponse = z
  .object({
    states: stateCounts.optional(),
    dataLimit: dataLimitPart.optional(),
    usage: usagePart.optional(),
    alerts: alertsPart.optional(),
    since: z.string().describe('Start of the period'),
    until: z.string().describe('End of the period (exclusive)'),
  })
  .loose();

/** The parts of the reply a request may ask for; each is computed only when asked. */
export const SIM_DASHBOARD_PARTS = ['states', 'limit', 'usage', 'alerts'] as const;
export type SimDashboardPart = (typeof SIM_DASHBOARD_PARTS)[number];

const PART = `(?:${SIM_DASHBOARD_PARTS.join('|')})`;
const simDashboardQuery = dateRangeQuery.extend({
  parts: z
    .string()
    .regex(new RegExp(`^${PART}(?:,${PART})*$`))
    .optional()
    .describe(
      'Comma-separated parts to compute: states, limit (the data limit list), usage, alerts. Default all. A part left out is absent from the reply.',
    ),
});

/** The asked parts: every part without `parts`, else the listed ones (the schema checked the names). */
export function simDashboardParts(parts: string | undefined): ReadonlySet<SimDashboardPart> {
  if (parts == null) return new Set(SIM_DASHBOARD_PARTS);
  return new Set(parts.split(',') as SimDashboardPart[]);
}

type StateCounts = z.infer<typeof stateCounts>;
interface DashboardReply {
  states?: StateCounts;
  dataLimit?: z.infer<typeof dataLimitPart>;
  usage?: z.infer<typeof usagePart>;
  alerts?: z.infer<typeof alertsPart>;
}
type AlertKind = (typeof SIM_DASHBOARD_ALERT_KINDS)[number];

/** One group of the state count: the CSMS status and the provider state shown (null: none). */
export interface SimStateRow {
  status: string;
  state: string | null;
  count: number;
}

/** The state counts of the grouped rows. */
export function simStateCounts(rows: readonly SimStateRow[]): StateCounts {
  const out: StateCounts = {
    total: 0,
    active: 0,
    suspended: 0,
    pending: 0,
    inactive: 0,
    other: 0,
    notFetched: 0,
    deactivated: 0,
  };
  for (const row of rows) {
    const n = row.count;
    out.total += n;
    if (row.status === 'inactive') out.deactivated += n;
    else if (row.state == null) out.notFetched += n;
    else if (row.state === 'active') out.active += n;
    else if (row.state === 'suspended') out.suspended += n;
    else if (row.state === 'pending') out.pending += n;
    else if (row.state === 'inactive' || row.state === 'deactivated') out.inactive += n;
    else out.other += n;
  }
  return out;
}

/** One SIM of the data limit list as the query reads it. */
export interface SimLimitRow {
  id: string;
  iccid: string;
  label: string | null;
  stationOcppId: string | null;
  provider: string | null;
  usedBytes: number | string;
  limitBytes: number | string;
}

export function simLimitItem(row: SimLimitRow): z.infer<typeof limitSim> {
  const used = Number(row.usedBytes);
  const limit = Number(row.limitBytes);
  return {
    id: row.id,
    iccid: row.iccid,
    label: row.label,
    stationOcppId: row.stationOcppId,
    provider: row.provider,
    usedBytes: used,
    limitBytes: limit,
    usedPercent: limit > 0 ? Math.round((used / limit) * 10000) / 100 : 0,
  };
}

/** The alert counts of the grouped rows; a kind no provider reports is left out. */
export function simAlertCounts(
  rows: ReadonlyArray<{ kind: string; count: number }>,
): z.infer<typeof alertsPart> {
  const byKind = Object.fromEntries(SIM_DASHBOARD_ALERT_KINDS.map((k) => [k, 0])) as Record<
    AlertKind,
    number
  >;
  let total = 0;
  for (const row of rows) {
    if (!(SIM_DASHBOARD_ALERT_KINDS as readonly string[]).includes(row.kind)) continue;
    byKind[row.kind as AlertKind] += row.count;
    total += row.count;
  }
  return { total, byKind };
}

/** The reply of a user without a site: nothing to count, the asked parts only. */
export function emptySimDashboard(
  dates: readonly string[],
  parts: ReadonlySet<SimDashboardPart> = new Set(SIM_DASHBOARD_PARTS),
): DashboardReply {
  return {
    ...(parts.has('states') ? { states: simStateCounts([]) } : {}),
    ...(parts.has('limit')
      ? { dataLimit: { withLimit: 0, overLimit: 0, nearLimit: 0, sims: [] } }
      : {}),
    ...(parts.has('usage')
      ? {
          usage: {
            totalBytes: 0,
            sessions: 0,
            days: dates.map((date) => ({ date, bytes: 0, sessions: 0 })),
          },
        }
      : {}),
    ...(parts.has('alerts') ? { alerts: simAlertCounts([]) } : {}),
  };
}

// Each query reads one table, so Drizzle writes its columns unqualified in the
// select list, where a correlated subquery binds such a name to its own tables
// ("id" was ambiguous). The scope subqueries name the outer columns explicitly.
const SIM_ID = sql.raw('"sims"."id"');
const SIM_STATUS_FETCHED_AT = sql.raw('"sims"."status_fetched_at"');
const SESSION_SIM_ID = sql.raw('"sim_sessions"."sim_id"');
const SESSION_ENDED_AT = sql.raw('"sim_sessions"."ended_at"');
const ALERT_SIM_ID = sql.raw('"sim_alerts"."sim_id"');
const ALERT_RECEIVED_AT = sql.raw('"sim_alerts"."received_at"');

/** A number inside the stored status, null when it is missing or not a number. */
function statusNumber(path: 'bytes' | 'limitBytes'): SQL {
  // A fixed key, never user input; a bound parameter would leave `->` ambiguous (text or int).
  const key = sql.raw(`'${path}'`);
  return sql`CASE WHEN jsonb_typeof(${sims.lastStatus} -> 'usage' -> ${key}) = 'number'
    THEN (${sims.lastStatus} -> 'usage' ->> ${key})::float8 END`;
}

export function simDashboardRoutes(app: FastifyInstance): void {
  app.get(
    '/sims/dashboard',
    {
      onRequest: [authorize('sims:read'), simProviderOnRequest],
      schema: {
        tags: ['SIMs'],
        summary: 'SIM figures for the Dashboard',
        description:
          'The SIMs the user sees by provider state, the SIMs nearest their data limit, the data of the stored sessions per day and the stored SIM alerts of the period (days, or from and to); `parts` limits the reply to the parts asked. Reads stored data only, never a provider. A site-restricted user counts the SIMs with an open confirmed attachment to a station of their sites, and their status, sessions and alerts only inside the periods a SIM was confirmed-attached there. Needs sims:read. 400 SIM_PROVIDER_NOT_CONFIGURED while no SIM provider is turned on.',
        operationId: 'getSimDashboard',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(simDashboardQuery),
        response: {
          200: itemResponse(dashboardResponse),
          400: errorWith('Validation error or no SIM provider turned on', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.SIM_PROVIDER_NOT_CONFIGURED,
          ]),
        },
      },
      config: DASHBOARD_RATE_LIMIT,
    },
    async (request) => {
      const query = request.query as { days?: string; from?: string; to?: string; parts?: string };
      const parts = simDashboardParts(query.parts);
      const tz = await getSystemTimezone();
      const range = resolveCalendarRange(query, tz);
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      const period = { since: range.since.toISOString(), until: range.until.toISOString() };
      if (siteIds != null && siteIds.length === 0) {
        return { ...emptySimDashboard(range.dates, parts), ...period };
      }

      const simScope = siteIds == null ? undefined : simVisibleSql(SIM_ID, siteIds);
      // A site-restricted user sees a status only when it was fetched inside their periods.
      const statusShown =
        siteIds == null
          ? sql`${sims.lastStatus} IS NOT NULL`
          : sql`(${sims.lastStatus} IS NOT NULL AND ${inSimSiteWindowsSql(
              SIM_ID,
              SIM_STATUS_FETCHED_AT,
              siteIds,
            )})`;
      const used = statusNumber('bytes');
      const limit = statusNumber('limitBytes');
      const withLimit = and(
        simScope,
        statusShown,
        sql`${sims.status} = 'active'`,
        sql`${used} IS NOT NULL AND ${limit} > 0`,
      );
      const sessionScope =
        siteIds == null
          ? undefined
          : inSimSiteWindowsSql(SESSION_SIM_ID, SESSION_ENDED_AT, siteIds);
      const alertScope =
        siteIds == null ? undefined : inSimSiteWindowsSql(ALERT_SIM_ID, ALERT_RECEIVED_AT, siteIds);

      const readStates = async (): Promise<StateCounts> =>
        simStateCounts(
          await db
            .select({
              status: sims.status,
              state: sql<string | null>`CASE WHEN ${statusShown}
                THEN ${sims.lastStatus} ->> 'state' END`,
              count: count(),
            })
            .from(sims)
            .where(simScope)
            .groupBy(sql`1`, sql`2`),
        );
      const readLimit = async (): Promise<z.infer<typeof dataLimitPart>> => {
        const [[totals], rows] = await Promise.all([
          db
            .select({
              withLimit: count(),
              overLimit: sql<number>`count(*) FILTER (WHERE ${used} >= ${limit})::int`,
              nearLimit: sql<number>`count(*) FILTER (WHERE ${used} < ${limit}
                AND ${used} >= ${limit} * ${SIM_NEAR_LIMIT_RATIO})::int`,
            })
            .from(sims)
            .where(withLimit),
          db
            .select({
              id: sims.id,
              iccid: sims.iccid,
              label: sims.label,
              provider: sims.provider,
              stationOcppId: sql<string | null>`(SELECT cs.station_id FROM sim_attachments oa
                JOIN charging_stations cs ON cs.id = oa.station_id
                WHERE oa.sim_id = ${SIM_ID} AND oa.detached_at IS NULL)`,
              usedBytes: sql<number>`${used}`,
              limitBytes: sql<number>`${limit}`,
            })
            .from(sims)
            .where(withLimit)
            .orderBy(sql`${used} / ${limit} DESC`, sql`${SIM_ID}`)
            .limit(SIM_DASHBOARD_MAX_LIMIT_SIMS),
        ]);
        return {
          withLimit: totals?.withLimit ?? 0,
          overLimit: totals?.overLimit ?? 0,
          nearLimit: totals?.nearLimit ?? 0,
          sims: rows.map(simLimitItem),
        };
      };
      const readUsage = async (): Promise<z.infer<typeof usagePart>> => {
        const rows = await db
          .select({
            date: sql<string>`(${simSessions.endedAt} AT TIME ZONE ${tz})::date::text`,
            bytes: sql<number | string>`COALESCE(sum(${simSessions.bytes}), 0)::float8`,
            sessions: count(),
          })
          .from(simSessions)
          .where(
            and(
              gte(simSessions.endedAt, range.since),
              lt(simSessions.endedAt, range.until),
              sessionScope,
            ),
          )
          .groupBy(sql`1`);
        const days = fillDates(
          range.dates,
          rows.map((r) => ({ date: r.date, bytes: Number(r.bytes), sessions: r.sessions })),
          (date) => ({ date, bytes: 0, sessions: 0 }),
        );
        return {
          totalBytes: days.reduce((sum, d) => sum + d.bytes, 0),
          sessions: days.reduce((sum, d) => sum + d.sessions, 0),
          days,
        };
      };
      const readAlerts = async (): Promise<z.infer<typeof alertsPart>> =>
        simAlertCounts(
          await db
            .select({ kind: simAlerts.kind, count: count() })
            .from(simAlerts)
            .where(
              and(
                gte(simAlerts.receivedAt, range.since),
                lt(simAlerts.receivedAt, range.until),
                alertScope,
              ),
            )
            .groupBy(simAlerts.kind),
        );

      const [states, dataLimit, usage, alerts] = await Promise.all([
        parts.has('states') ? readStates() : undefined,
        parts.has('limit') ? readLimit() : undefined,
        parts.has('usage') ? readUsage() : undefined,
        parts.has('alerts') ? readAlerts() : undefined,
      ]);
      return {
        ...(states == null ? {} : { states }),
        ...(dataLimit == null ? {} : { dataLimit }),
        ...(usage == null ? {} : { usage }),
        ...(alerts == null ? {} : { alerts }),
        ...period,
      };
    },
  );
}
