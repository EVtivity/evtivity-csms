// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, ilike, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import {
  db,
  chargingStations,
  drivers,
  fleets,
  isOperatorStation,
  refreshTokens,
  sites,
  users,
  type AuditEntityType,
} from '@evtivity/database';
import { containsPattern } from './like-pattern.js';
import { stationIdMatches } from './station-id-search.js';
import { visibleUserIds } from './user-management-scope.js';

/** The most matches of one kind a search follows; a longer list means a more exact name. */
const MAX_MATCHES = 200;

/** What a search text names: the people who act and the records the history is about. */
export interface AuditSearch {
  pattern: string;
  userIds: string[];
  driverIds: string[];
  apiKeyIds: string[];
  /** The matching records by entity type; the type is absent when none matches. */
  entityIds: Partial<Record<AuditEntityType, string[]>>;
}

/**
 * Finds who and what a text names, for `GET /v1/audit?search=`: a user, driver
 * or API key as the actor, and a user, driver, station, site or fleet as the
 * record that changed. A restricted viewer finds only the users it can see (the
 * rows of the others do not name them) and no API key; the email address of a
 * user is searched only with `users:read`, a driver only with `drivers:read`.
 */
export async function readAuditSearch(
  search: string,
  viewer: {
    userId: string;
    siteIds: string[] | null;
    readsUsers: boolean;
    readsDrivers: boolean;
  },
): Promise<AuditSearch> {
  const pattern = containsPattern(search);
  const person = (table: typeof users | typeof drivers, withEmail: boolean): SQL | undefined =>
    or(
      sql`concat_ws(' ', ${table.firstName}, ${table.lastName}) ILIKE ${pattern}`,
      withEmail ? ilike(table.email, pattern) : undefined,
    );
  const [userRows, driverRows, keyRows, stationRows, siteRows, fleetRows] = await Promise.all([
    db
      .select({ id: users.id })
      .from(users)
      .where(person(users, viewer.readsUsers))
      .limit(MAX_MATCHES),
    viewer.readsDrivers
      ? db.select({ id: drivers.id }).from(drivers).where(person(drivers, true)).limit(MAX_MATCHES)
      : Promise.resolve([]),
    viewer.siteIds == null
      ? db
          .select({ id: refreshTokens.id })
          .from(refreshTokens)
          .where(
            and(
              eq(refreshTokens.type, 'api_key'),
              isNotNull(refreshTokens.name),
              ilike(refreshTokens.name, pattern),
            ),
          )
          .limit(MAX_MATCHES)
      : Promise.resolve([]),
    db
      .select({ id: chargingStations.id })
      .from(chargingStations)
      .where(and(isOperatorStation(), stationIdMatches(chargingStations.stationId, search)))
      .limit(MAX_MATCHES),
    db.select({ id: sites.id }).from(sites).where(ilike(sites.name, pattern)).limit(MAX_MATCHES),
    db.select({ id: fleets.id }).from(fleets).where(ilike(fleets.name, pattern)).limit(MAX_MATCHES),
  ]);
  const matchedUsers = userRows.map((r) => r.id);
  const visible = await visibleUserIds(matchedUsers, viewer.userId, viewer.siteIds);
  const userIds = visible == null ? matchedUsers : matchedUsers.filter((id) => visible.has(id));
  const driverIds = driverRows.map((r) => r.id);
  const stationIds = stationRows.map((r) => r.id);
  return {
    pattern,
    userIds,
    driverIds,
    apiKeyIds: keyRows.map((r) => String(r.id)),
    entityIds: {
      user: userIds,
      driver: driverIds,
      station: stationIds,
      local_auth_list: stationIds,
      site: siteRows.map((r) => r.id),
      fleet: fleetRows.map((r) => r.id),
    },
  };
}

function inList(column: SQL, ids: readonly string[]): SQL | null {
  if (ids.length === 0) return null;
  return sql`${column} IN (${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )})`;
}

/** The field of an entry that holds the name of its record. */
const RECORDED_NAMES: Partial<Record<AuditEntityType, SQL>> = {
  station: sql`'stationId'`,
  site: sql`'name'`,
  fleet: sql`'name'`,
};

/** A deleted record is only in its own history: Created holds its name after, Deleted before. */
function recordedName(entityType: AuditEntityType, pattern: string): SQL[] {
  const field = RECORDED_NAMES[entityType];
  if (field == null) return [];
  return [sql`before->>${field} ILIKE ${pattern}`, sql`after->>${field} ILIKE ${pattern}`];
}

/** The rows of one audit table a search finds: by its actor, or by the record it is about. */
export function auditSearchCondition(
  entityType: AuditEntityType,
  idColumn: string,
  search: AuditSearch,
): SQL {
  const ids = search.entityIds[entityType] ?? [];
  const found = [
    inList(sql`actor_user_id`, search.userIds),
    inList(sql`actor_driver_id`, search.driverIds),
    inList(sql`actor_api_key_id`, search.apiKeyIds),
    sql`actor_label ILIKE ${search.pattern}`,
    inList(sql`${sql.identifier(`${idColumn}_snapshot`)}`, ids),
    ...recordedName(entityType, search.pattern),
  ].filter((condition): condition is SQL => condition != null);
  return sql`(${sql.join(found, sql` OR `)})`;
}
