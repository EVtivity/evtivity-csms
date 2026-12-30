// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db, siteLoadManagement, sites } from '@evtivity/database';
import {
  STATION_LIMIT_SEVERITIES,
  STATION_LIMIT_STATES,
  parseSiteLimitHealth,
  stationLimitTone,
  type StationLimitIssue,
  type StationLimitTone,
} from '@evtivity/load-rules/station-limit-status';
import { LOAD_MANAGEMENT_CYCLE_MS } from '@evtivity/load-rules/load-management-model';
import { itemResponse } from '../lib/response-schemas.js';
import { getUserSiteIds } from '../lib/site-access.js';
import type { JwtPayload } from '../plugins/auth.js';
import { authorize } from '../middleware/rbac.js';
import { DASHBOARD_RATE_LIMIT } from '../lib/dashboard-rate-limit.js';

// The Load Management health card of the Dashboard, read from the health
// snapshot each load management cycle stores after its send
// (`site_load_management.limit_health`): no allocation runs per request.

/** Stations with an issue listed per site card; the rest are counted. */
export const DASHBOARD_SITE_ISSUES = 3;
/** Station squares per site card; the rest are counted. */
export const DASHBOARD_SITE_SQUARES = 40;
/** Sites the reply lists, worst first; the rest are counted. */
export const DASHBOARD_MAX_SITES = 100;
/** Red stations the Needs Action table lists; the rest are counted. */
export const DASHBOARD_MAX_NEEDS_ACTION = 100;

/**
 * A stored health older than this no longer speaks for now: a cycle runs every ten seconds, so
 * load management stopped, and what was in force then may not be.
 */
export const DASHBOARD_HEALTH_MAX_AGE_MS = 30 * LOAD_MANAGEMENT_CYCLE_MS;

/**
 * The color of a station on the card. `unchecked` (gray): its limit held at the last check of its
 * site, and that check is too old to say so for now. A red or yellow station keeps its color.
 */
const TONES = ['in_force', 'waiting', 'wrong', 'unchecked'] as const;
type HealthTone = (typeof TONES)[number];

const issueItem = z
  .object({
    state: z.enum(STATION_LIMIT_STATES).describe('Station limit state (see the station items)'),
    severity: z.enum(STATION_LIMIT_SEVERITIES).describe('error, warning or neutral'),
    stations: z
      .array(z.string())
      .optional()
      .describe('raise_waiting: the OCPP ids of the stations whose reading it waits for'),
    evseNumbers: z
      .array(z.number().int())
      .optional()
      .describe(
        'waiting_for_reading: the EVSEs whose lowered limit no reading proves yet; above_limit: the EVSEs that draw above their own limit (absent: the station draws above the station limit)',
      ),
    cause: z
      .enum(['limit_reset'])
      .optional()
      .describe('waiting_for_reply: limit_reset when the limit was reset'),
  })
  .loose();

const stationItem = z
  .object({
    id: z.string().describe('Station database ID'),
    stationId: z.string().describe('OCPP station ID'),
    limitStatus: z.array(issueItem).describe('Every issue, the leading one first'),
  })
  .loose();

const toneCounts = z
  .object({
    in_force: z.number().int().describe('Stations whose limit is in force (green)'),
    waiting: z.number().int().describe('Stations load management waits on (yellow)'),
    wrong: z.number().int().describe('Stations that need action (red)'),
    unchecked: z
      .number()
      .int()
      .describe('Stations whose limit held at a check that is too old by now (gray)'),
  })
  .loose();

const siteItem = z
  .object({
    siteId: z.string().describe('Site ID'),
    siteName: z.string().describe('Site name'),
    at: z
      .string()
      .nullable()
      .describe(
        'When the load management cycle stored this health (ISO 8601); null before the first cycle',
      ),
    outdated: z
      .boolean()
      .describe(
        'The health is older than five minutes: load management no longer checks the site, so the figures may not hold any more',
      ),
    drawKw: z.number().describe('Measured draw of the site in kW'),
    capacityKw: z
      .number()
      .describe(
        'Usable capacity in kW: the roots of the tree after their margin plus their battery and solar credit',
      ),
    overCapacity: z.boolean().describe('The draw is above the capacity'),
    stationCount: z.number().int().describe('Stations of the site on a circuit'),
    counts: toneCounts.describe('Stations by color'),
    tones: z
      .array(z.enum(TONES))
      .describe(`The color of each station, red first, at most ${String(DASHBOARD_SITE_SQUARES)}`),
    issues: z
      .array(stationItem)
      .describe(
        `The first ${String(DASHBOARD_SITE_ISSUES)} stations with an issue, red first, then by OCPP ID`,
      ),
    issueStationCount: z.number().int().describe('Stations of the site with an issue'),
  })
  .loose();

const needsActionItem = stationItem
  .extend({
    siteId: z.string().describe('Site ID'),
    siteName: z.string().describe('Site name'),
  })
  .loose();

const loadManagementResponse = z
  .object({
    totals: z
      .object({
        in_force: z.number().int().describe('Green stations of every listed site'),
        waiting: z.number().int().describe('Yellow stations'),
        wrong: z.number().int().describe('Red stations'),
        unchecked: z
          .number()
          .int()
          .describe('Gray stations: their limit held, but the last check of their site is too old'),
        stations: z.number().int().describe('Load-managed stations'),
        sites: z.number().int().describe('Sites with load management on'),
        sitesNeedingAttention: z
          .number()
          .int()
          .describe('Sites with a red station or a draw above their capacity'),
        sitesNotChecked: z
          .number()
          .int()
          .describe('Sites without a health yet, or with an outdated one'),
        drawKw: z.number().describe('Total draw in kW'),
        capacityKw: z.number().describe('Total capacity in kW'),
      })
      .loose()
      .describe('Every site of the user with load management on'),
    sites: z
      .array(siteItem)
      .describe(
        `The sites worst first (a station over its limit or the draw above the capacity, then red, then yellow, then not checked, then green), by name within each group; at most ${String(DASHBOARD_MAX_SITES)}`,
      ),
    needsAction: z
      .array(needsActionItem)
      .describe(
        `Red stations, the most severe first, then by site and station; at most ${String(DASHBOARD_MAX_NEEDS_ACTION)}`,
      ),
    needsActionCount: z.number().int().describe('Every red station'),
  })
  .loose();

const SEVERITY_ORDER = new Map(STATION_LIMIT_SEVERITIES.map((s, i) => [s, i]));
const STATE_ORDER = new Map(STATION_LIMIT_STATES.map((s, i) => [s, i]));
const naturally = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true });

/** The worst severity of a station's issues, then its leading state: the sort key of a red station. */
function issueRank(issues: readonly StationLimitIssue[]): [number, number] {
  const worst = Math.min(...issues.map((i) => SEVERITY_ORDER.get(i.severity) ?? 9), 9);
  return [worst, STATE_ORDER.get(issues[0]?.state ?? 'held_for_limit_check') ?? 99];
}

/** Stations with an issue, red before yellow, the most severe first, then by OCPP ID. */
export function stationsWithIssues<
  T extends { stationId: string; limitStatus: StationLimitIssue[] },
>(stations: readonly T[]): T[] {
  const tone = (s: T): number => (stationLimitTone(s.limitStatus) === 'wrong' ? 0 : 1);
  return stations
    .filter((s) => s.limitStatus.length > 0)
    .sort((a, b) => {
      const [sa, ta] = issueRank(a.limitStatus);
      const [sb, tb] = issueRank(b.limitStatus);
      return tone(a) - tone(b) || sa - sb || ta - tb || naturally(a.stationId, b.stationId);
    });
}

/**
 * The group of a site, worst first: 0 a station over its limit or the draw
 * above the capacity, 1 a red station, 2 a yellow one, 3 not checked (never, or too long
 * ago), 4 all green.
 */
export function siteHealthGroup(site: {
  overCapacity: boolean;
  counts: Record<StationLimitTone, number>;
  overLimit: boolean;
  at: string | null;
  outdated: boolean;
}): number {
  if (site.overCapacity || site.overLimit) return 0;
  if (site.counts.wrong > 0) return 1;
  if (site.counts.waiting > 0) return 2;
  if (site.at == null || site.outdated) return 3;
  return 4;
}

interface SiteRow {
  siteId: string;
  siteName: string;
  limitHealth: unknown;
}

/**
 * The reply of the health card from the stored snapshots of the user's sites. `nowMs` is the time
 * on the database clock, which also stamps the snapshots (`at`): the clock of this process may differ.
 */
export function dashboardLoadManagementReply(rows: readonly SiteRow[], nowMs: number) {
  const cards = rows.map((row) => {
    const health = parseSiteLimitHealth(row.limitHealth);
    const stations = health?.stations ?? [];
    const outdated = health != null && nowMs - Date.parse(health.at) > DASHBOARD_HEALTH_MAX_AGE_MS;
    const counts: Record<HealthTone, number> = { in_force: 0, waiting: 0, wrong: 0, unchecked: 0 };
    const tones = stations.map((s): HealthTone => {
      const tone = stationLimitTone(s.limitStatus);
      return outdated && tone === 'in_force' ? 'unchecked' : tone;
    });
    for (const tone of tones) counts[tone] += 1;
    const issues = stationsWithIssues(stations);
    const overLimit = stations.some((s) =>
      s.limitStatus.some((i) => i.state === 'over_limit' || i.state === 'above_limit'),
    );
    const order: Record<HealthTone, number> = { wrong: 0, waiting: 1, unchecked: 2, in_force: 3 };
    return {
      card: {
        siteId: row.siteId,
        siteName: row.siteName,
        at: health?.at ?? null,
        outdated,
        drawKw: health?.drawKw ?? 0,
        capacityKw: health?.capacityKw ?? 0,
        overCapacity: health?.overCapacity ?? false,
        stationCount: stations.length,
        counts,
        tones: [...tones].sort((a, b) => order[a] - order[b]).slice(0, DASHBOARD_SITE_SQUARES),
        issues: issues.slice(0, DASHBOARD_SITE_ISSUES).map((s) => ({
          id: s.id,
          stationId: s.stationId,
          limitStatus: s.limitStatus,
        })),
        issueStationCount: issues.length,
      },
      overLimit,
      red: issues
        .filter((s) => stationLimitTone(s.limitStatus) === 'wrong')
        .map((s) => ({
          id: s.id,
          stationId: s.stationId,
          limitStatus: s.limitStatus,
          siteId: row.siteId,
          siteName: row.siteName,
        })),
    };
  });
  const ordered = [...cards].sort(
    (a, b) =>
      siteHealthGroup({ ...a.card, overLimit: a.overLimit }) -
        siteHealthGroup({ ...b.card, overLimit: b.overLimit }) ||
      naturally(a.card.siteName, b.card.siteName),
  );
  const red = cards
    .flatMap((c) => c.red)
    .sort((a, b) => {
      const [sa, ta] = issueRank(a.limitStatus);
      const [sb, tb] = issueRank(b.limitStatus);
      return (
        sa - sb ||
        ta - tb ||
        naturally(a.siteName, b.siteName) ||
        naturally(a.stationId, b.stationId)
      );
    });
  const sum = (f: (c: (typeof cards)[number]['card']) => number): number =>
    cards.reduce((total, c) => total + f(c.card), 0);
  return {
    totals: {
      in_force: sum((c) => c.counts.in_force),
      waiting: sum((c) => c.counts.waiting),
      wrong: sum((c) => c.counts.wrong),
      unchecked: sum((c) => c.counts.unchecked),
      stations: sum((c) => c.stationCount),
      sites: cards.length,
      sitesNeedingAttention: cards.filter(
        (c) => siteHealthGroup({ ...c.card, overLimit: c.overLimit }) <= 1,
      ).length,
      sitesNotChecked: cards.filter((c) => c.card.at == null || c.card.outdated).length,
      drawKw: sum((c) => c.drawKw),
      capacityKw: sum((c) => c.capacityKw),
    },
    sites: ordered.slice(0, DASHBOARD_MAX_SITES).map((c) => c.card),
    needsAction: red.slice(0, DASHBOARD_MAX_NEEDS_ACTION),
    needsActionCount: red.length,
  };
}

export function dashboardLoadManagementRoutes(app: FastifyInstance): void {
  app.get(
    '/dashboard/load-management',
    {
      onRequest: [authorize('loadManagement:read')],
      schema: {
        tags: ['Dashboard'],
        summary: 'Load management health of the sites of the user',
        description:
          'For each site of the user with load management on, from the health the load management cycle stores after each send: the draw against the capacity, the stations by color (green in force, yellow waiting, red needing action), the first stations with an issue, and the red stations of every site. Needs loadManagement:read; only the user sites.',
        operationId: 'getDashboardLoadManagement',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(loadManagementResponse) },
      },
      config: DASHBOARD_RATE_LIMIT,
    },
    async (request) => {
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      if (siteIds != null && siteIds.length === 0) return dashboardLoadManagementReply([], 0);
      const rows = await db
        .select({
          siteId: sites.id,
          siteName: sites.name,
          limitHealth: siteLoadManagement.limitHealth,
          nowMs: sql<number>`extract(epoch from now()) * 1000`.mapWith(Number),
        })
        .from(siteLoadManagement)
        .innerJoin(sites, eq(sites.id, siteLoadManagement.siteId))
        .where(
          and(
            eq(siteLoadManagement.isEnabled, true),
            siteIds != null ? inArray(sites.id, siteIds) : undefined,
          ),
        )
        .orderBy(asc(sites.name), asc(sites.id));
      return dashboardLoadManagementReply(rows, rows[0]?.nowMs ?? 0);
    },
  );
}
