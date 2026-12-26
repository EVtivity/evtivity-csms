// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// From when a station's rows belong to the site it stands at: what a moved station did at
// its earlier site is shown to no user of the new one and counts in none of its figures.

import { sql, type SQL } from 'drizzle-orm';
import { db, operatorStationSql, toDate, type RawTimestamp } from '@evtivity/database';

export interface StationSiteHistory {
  /** When the station moved to this site (`charging_stations.site_since`); null when it was created here. */
  placedAt: Date | null;
  /** The newest audited site change of the station (`before.siteId` differs from `after.siteId`). */
  lastMove: { at: Date; siteId: string | null } | null;
  /** The end (or now, while active) of the newest session the station ran at another site. */
  foreignSessionUntil: Date | null;
}

/**
 * From when a station's rows belong to the site: the latest of its
 * arrival at the site, its newest audited move to the site and the end of
 * its newest session at another site. `closed` (no rows) when its newest
 * audited move went to another site, so where it stood since cannot be told;
 * null (no bound) when nothing shows it ever stood elsewhere.
 */
export function stationReplaySince(
  history: StationSiteHistory,
  siteId: string,
): Date | null | 'closed' {
  if (history.lastMove != null && history.lastMove.siteId !== siteId) return 'closed';
  const bounds = [history.placedAt, history.lastMove?.at ?? null, history.foreignSessionUntil]
    .filter((d): d is Date => d != null)
    .map((d) => d.getTime());
  return bounds.length === 0 ? null : new Date(Math.max(...bounds));
}

/**
 * From when each station's rows belong to the site (`stationReplaySince`),
 * read from its arrival, its newest audited site change and its
 * sessions at other sites. A station missing from the map counts as closed.
 */
export async function readStationSiteWindows(
  siteId: string,
  ids: readonly string[],
): Promise<Map<string, Date | null | 'closed'>> {
  const sinceByStation = new Map<string, Date | null | 'closed'>();
  if (ids.length === 0) return sinceByStation;
  const idList = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const historyRows = (await db.execute(sql`
    SELECT s.id,
      CASE WHEN s.site_id = ${siteId} THEN s.site_since END AS placed_at,
      mv.created_at AS move_at, mv.site_id AS move_site_id,
      (SELECT max(coalesce(c.ended_at, now())) FROM charging_sessions c
        WHERE c.station_id = s.id AND c.site_id IS NOT NULL AND c.site_id <> ${siteId})
        AS foreign_until
    FROM charging_stations s
    LEFT JOIN LATERAL (
      SELECT a.created_at, a.after->>'siteId' AS site_id FROM station_audit_log a
      WHERE a.station_id = s.id AND a.before ? 'siteId' AND a.after ? 'siteId'
        AND (a.before->>'siteId') IS DISTINCT FROM (a.after->>'siteId')
      ORDER BY a.created_at DESC, a.id DESC LIMIT 1
    ) mv ON true
    WHERE s.id IN (${idList})
  `)) as unknown as Array<{
    id: string;
    placed_at: RawTimestamp | null;
    move_at: RawTimestamp | null;
    move_site_id: string | null;
    foreign_until: RawTimestamp | null;
  }>;
  for (const h of historyRows) {
    sinceByStation.set(
      h.id,
      stationReplaySince(
        {
          placedAt: h.placed_at == null ? null : toDate(h.placed_at),
          lastMove: h.move_at == null ? null : { at: toDate(h.move_at), siteId: h.move_site_id },
          foreignSessionUntil: h.foreign_until == null ? null : toDate(h.foreign_until),
        },
        siteId,
      ),
    );
  }
  return sinceByStation;
}

export interface SiteStationWindows {
  /** From when the station counts: null for one that always stood here, infinity for never. */
  since: (stationId: SQL) => SQL;
  /** Whether the time lies in the station's time at its site. */
  contains: (stationId: SQL, at: SQL) => SQL;
}

/**
 * The time each station of these sites stands at its site (`readStationSiteWindows`), for
 * figures and charts of the sites: what a moved station did at its earlier site is not part
 * of them, for any user. Conformance test stations have no window: no figure counts them.
 */
export async function siteStationWindows(siteIds: readonly string[]): Promise<SiteStationWindows> {
  const none = { since: () => sql`NULL::timestamptz`, contains: () => sql`true` };
  if (siteIds.length === 0) return none;
  const stations = await db.execute<{ id: string; site_id: string }>(sql`
    SELECT id, site_id FROM charging_stations WHERE site_id IN (${sql.join(
      siteIds.map((id) => sql`${id}`),
      sql`, `,
    )})
      AND ${sql.raw(operatorStationSql('charging_stations'))}`);
  const bySite = new Map<string, string[]>();
  for (const { id, site_id: siteId } of stations) {
    const ids = bySite.get(siteId);
    if (ids == null) bySite.set(siteId, [id]);
    else ids.push(id);
  }
  const moved: SQL[] = [];
  for (const [siteId, ids] of bySite) {
    const windows = await readStationSiteWindows(siteId, ids);
    for (const id of ids) {
      const since = windows.has(id) ? windows.get(id) : 'closed';
      if (since == null) continue;
      moved.push(
        sql`(${id}, ${since === 'closed' ? 'infinity' : since.toISOString()}::timestamptz)`,
      );
    }
  }
  if (moved.length === 0) return none;
  const rows = sql`(VALUES ${sql.join(moved, sql`, `)}) AS moved_here(station_id, since)`;
  return {
    since: (stationId) =>
      sql`(SELECT since FROM ${rows} WHERE moved_here.station_id = ${stationId})`,
    contains: (stationId, at) =>
      sql`NOT EXISTS (SELECT 1 FROM ${rows} WHERE moved_here.station_id = ${stationId} AND ${at} < since)`,
  };
}
