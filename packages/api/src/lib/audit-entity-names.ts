// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { db } from '@evtivity/database';
import type { AuditEntityType } from '@evtivity/database';
import { simVisibleSql } from './sim-site-scope.js';
import { siteScopeVisibleTo } from '@evtivity/services/report-scope';
import { supportCaseSiteCondition } from './support-case-scope.js';

/** An EVSE has no history of its own, but the history of a reservation names it. */
type NamedType = AuditEntityType | 'evse';

/**
 * The readable name of each audited entity type: one query per type present in
 * a page of audit rows, never one per row. Each query selects `id` (text) and
 * `name` (text, null when the entity has no readable name). Types missing here
 * have no readable name, and the audit list shows a dash for them (the entry
 * dialog keeps the copyable id).
 */
const NAME_QUERIES: Partial<Record<NamedType, (ids: SQL) => SQL>> = {
  evse: (ids) => sql`
    SELECT evses.id::text AS id, evses.evse_id::text AS name
    FROM evses JOIN charging_stations ON charging_stations.id = evses.station_id
    WHERE evses.id::text IN (${ids})`,
  site: (ids) => sql`SELECT id::text AS id, name FROM sites WHERE id::text IN (${ids})`,
  station: (ids) =>
    sql`SELECT id::text AS id, station_id AS name FROM charging_stations WHERE id::text IN (${ids})`,
  local_auth_list: (ids) =>
    sql`SELECT id::text AS id, station_id AS name FROM charging_stations WHERE id::text IN (${ids})`,
  driver: (ids) => sql`
    SELECT id::text AS id, COALESCE(NULLIF(TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), ''), email) AS name
    FROM drivers WHERE id::text IN (${ids})`,
  user: (ids) => sql`
    SELECT id::text AS id, COALESCE(NULLIF(TRIM(COALESCE(first_name, '') || ' ' || COALESCE(last_name, '')), ''), email) AS name
    FROM users WHERE id::text IN (${ids})`,
  fleet: (ids) => sql`SELECT id::text AS id, name FROM fleets WHERE id::text IN (${ids})`,
  vehicle: (ids) => sql`
    SELECT id::text AS id, COALESCE(NULLIF(TRIM(COALESCE(make, '') || ' ' || COALESCE(model, '')), ''), license_plate) AS name
    FROM vehicles WHERE id::text IN (${ids})`,
  support_case: (ids) =>
    sql`SELECT id::text AS id, case_number AS name FROM support_cases WHERE id::text IN (${ids})`,
  ocpi_partner: (ids) =>
    sql`SELECT id::text AS id, name FROM ocpi_partners WHERE id::text IN (${ids})`,
  role: (ids) => sql`SELECT id::text AS id, name FROM roles WHERE id::text IN (${ids})`,
  api_key: (ids) => sql`SELECT id::text AS id, name FROM refresh_tokens WHERE id::text IN (${ids})`,
  config_template: (ids) =>
    sql`SELECT id::text AS id, name FROM config_templates WHERE id::text IN (${ids})`,
  firmware_campaign: (ids) =>
    sql`SELECT id::text AS id, name FROM firmware_campaigns WHERE id::text IN (${ids})`,
  pricing_group: (ids) =>
    sql`SELECT id::text AS id, name FROM pricing_groups WHERE id::text IN (${ids})`,
  tariff: (ids) => sql`SELECT id::text AS id, name FROM tariffs WHERE id::text IN (${ids})`,
  holiday: (ids) =>
    sql`SELECT id::text AS id, name FROM pricing_holidays WHERE id::text IN (${ids})`,
  invoice: (ids) =>
    sql`SELECT id::text AS id, invoice_number AS name FROM invoices WHERE id::text IN (${ids})`,
  ai_conversation: (ids) =>
    sql`SELECT id::text AS id, NULLIF(title, '') AS name FROM ai_conversations WHERE id::text IN (${ids})`,
  report_schedule: (ids) =>
    sql`SELECT id::text AS id, name FROM report_schedules WHERE id::text IN (${ids})`,
  sim: (ids) =>
    sql`SELECT id::text AS id, COALESCE(label, iccid) AS name FROM sims WHERE id::text IN (${ids})`,
  payment_terminal: (ids) => sql`
    SELECT id::text AS id, COALESCE(label, serial_number, provider_device_id) AS name
    FROM payment_terminals WHERE id::text IN (${ids})`,
  depot_system: (ids) =>
    sql`SELECT id::text AS id, name FROM depot_systems WHERE id::text IN (${ids})`,
  invoice_template: (ids) =>
    sql`SELECT id::text AS id, name FROM invoice_templates WHERE id::text IN (${ids})`,
  // legalNameFor for an English reader in SQL: English, else the first name in
  // language order, else the key.
  legal_document: (ids) => sql`
    SELECT id, COALESCE(NULLIF(btrim(names->>'en'), ''), NULLIF(btrim(names->>'de'), ''),
      NULLIF(btrim(names->>'es'), ''), NULLIF(btrim(names->>'zh'), ''),
      NULLIF(btrim(names->>'zh-TW'), ''), key) AS name
    FROM legal_documents WHERE id IN (${ids})`,
  token: (ids) =>
    sql`SELECT id::text AS id, id_token AS name FROM driver_tokens WHERE id::text IN (${ids})`,
  reservation: (ids) =>
    sql`SELECT id::text AS id, '#' || reservation_id::text AS name FROM reservations WHERE id::text IN (${ids})`,
  session: (ids) => sql`
    SELECT s.id::text AS id, cs.station_id || ' #' || s.transaction_id AS name
    FROM charging_sessions s JOIN charging_stations cs ON cs.id = s.station_id
    WHERE s.id::text IN (${ids})`,
  // The site and the planned times on its clock, as the site page lists the window.
  maintenance_event: (ids) => sql`
    SELECT m.id::text AS id, ms.name || ', ' ||
      to_char(m.planned_start_at AT TIME ZONE ms.timezone, 'YYYY-MM-DD HH24:MI') || ' - ' ||
      to_char(m.planned_end_at AT TIME ZONE ms.timezone, 'YYYY-MM-DD HH24:MI') AS name
    FROM maintenance_events m JOIN sites ms ON ms.id = m.site_id
    WHERE m.id::text IN (${ids})`,
  event_alert_rule: (ids) => sql`
    SELECT id::text AS id, component || '.' || variable AS name
    FROM event_alert_rules WHERE id::text IN (${ids})`,
};

/**
 * The current-scope condition of each type, for a site-restricted viewer: a
 * current name is read only while the entity is inside the viewer's sites now.
 * Audit rows of several types show by the site at write time (a session by its
 * own site, a payment terminal and a departure by `auditSiteId`, a SIM by its
 * attachment windows), so after a move the entity's current name (terminal
 * label, station OCPP id, SIM label) could belong to another site (security
 * case 390). Each condition refers to the table of its query in
 * NAME_QUERIES. A type without one gets no current name for a site-restricted
 * viewer, only the row's own snapshot name.
 */
const SCOPE_CONDITIONS: Partial<Record<NamedType, (siteList: SQL, siteIds: string[]) => SQL>> = {
  evse: (siteList) => sql`charging_stations.site_id IN (${siteList})`,
  site: (siteList) => sql`sites.id::text IN (${siteList})`,
  station: (siteList) => sql`charging_stations.site_id IN (${siteList})`,
  maintenance_event: (siteList) => sql`m.site_id IN (${siteList})`,
  local_auth_list: (siteList) => sql`charging_stations.site_id IN (${siteList})`,
  session: (siteList) => sql`s.site_id IN (${siteList}) AND cs.site_id IN (${siteList})`,
  reservation: (siteList) =>
    sql`EXISTS (SELECT 1 FROM charging_stations rcs WHERE rcs.id = reservations.station_id AND rcs.site_id IN (${siteList}))`,
  payment_terminal: (siteList) => sql`payment_terminals.site_id IN (${siteList})`,
  sim: (_siteList, siteIds) => simVisibleSql(sql`sims.id`, siteIds),
  support_case: (_siteList, siteIds) => supportCaseSiteCondition(siteIds),
  report_schedule: (_siteList, siteIds) =>
    siteScopeVisibleTo(sql`report_schedules.site_scope`, siteIds) ?? sql`false`,
};

/** A name the row's own snapshot holds, for an entity that no longer exists. */
function snapshotName(row: { entityType: string; before: unknown; after: unknown }): string | null {
  // In the history of a station `stationId` is its OCPP identity, in any other it is an id.
  const keys = row.entityType === 'station' ? ['name', 'label', 'stationId'] : ['name', 'label'];
  for (const snap of [row.after, row.before]) {
    if (snap == null || typeof snap !== 'object') continue;
    for (const key of keys) {
      const value = (snap as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim() !== '') return value;
    }
  }
  return null;
}

interface NamedAuditRow {
  entityType: string;
  entityId: string | null;
  entityIdSnapshot: string;
  before: unknown;
  after: unknown;
  entityName?: string | null;
  valueNames?: Record<string, string>;
}

type NameConditions = Partial<Record<NamedType, SQL | undefined>>;

interface NameLog {
  warn: (obj: unknown, msg: string) => void;
}

/**
 * Sets `entityName` on each audit row: the entity's readable name (station OCPP
 * id, site name, driver name, and so on), else a name its snapshot holds, else
 * null. A setting is named by its key. `siteIds` is the viewer's site scope
 * (`getUserSiteIds`, null for an all-site viewer): a site-restricted viewer
 * gets a current name only while the entity is inside its sites now
 * (SCOPE_CONDITIONS), else the row's snapshot name. Fail-open: a failed lookup leaves the
 * name null and the list still answers. `visible` narrows the lookup of a type to the
 * entities the viewer may read now.
 */
export async function resolveAuditEntityNames(
  rows: NamedAuditRow[],
  siteIds: string[] | null,
  log?: NameLog,
  visible: NameConditions = {},
): Promise<void> {
  const wanted = rows.map((row): [NamedType, string] => [
    row.entityType as AuditEntityType,
    row.entityId ?? row.entityIdSnapshot,
  ]);
  const names = await currentNames(wanted, siteIds, log, visible);
  for (const row of rows) {
    if (row.entityType === 'setting') {
      row.entityName = row.entityId ?? row.entityIdSnapshot;
      continue;
    }
    // A report shares the audit of its schedule, whose name is not the name of the report.
    const isReport = row.entityIdSnapshot.startsWith('report:');
    const id = isReport ? row.entityIdSnapshot : (row.entityId ?? row.entityIdSnapshot);
    const name = names.get(`${row.entityType}:${id}`) ?? null;
    row.entityName = name != null && name.trim() !== '' ? name : snapshotName(row);
  }
}

/** The records a snapshot names by id, by the prefix of the id. */
const VALUE_TYPES: Readonly<Record<string, NamedType>> = {
  sit: 'site',
  sta: 'station',
  evs: 'evse',
  drv: 'driver',
  dtk: 'token',
  flt: 'fleet',
};

function valueIds(row: NamedAuditRow): Array<[NamedType, string]> {
  return [row.before, row.after].flatMap((snapshot) =>
    snapshot == null || typeof snapshot !== 'object'
      ? []
      : Object.values(snapshot).flatMap((value): Array<[NamedType, string]> => {
          const type =
            typeof value === 'string' && /^[a-z]{3}_[0-9a-z]{12}$/.test(value)
              ? VALUE_TYPES[value.slice(0, 3)]
              : undefined;
          return type == null ? [] : [[type, value as string]];
        }),
  );
}

/**
 * Sets `valueNames` on each audit row whose before or after holds ids: the readable name of
 * each site, station, EVSE (its number), driver, RFID card and fleet, so a person never reads
 * the id. `readable` answers which types the caller may read (`readableAuditTypes`); the site
 * scope is the one of `resolveAuditEntityNames`. An id without a name stays as it is.
 */
export async function resolveAuditValueNames(
  rows: NamedAuditRow[],
  siteIds: string[] | null,
  readable: (types: AuditEntityType[]) => Promise<AuditEntityType[]>,
  log?: NameLog,
): Promise<void> {
  const found = rows.map((row) => valueIds(row));
  // An EVSE is data of its station.
  const rightOf = (type: NamedType): AuditEntityType => (type === 'evse' ? 'station' : type);
  const types = [...new Set(found.flat().map(([type]) => rightOf(type)))];
  if (types.length === 0) return;
  const allowed = new Set(await readable(types));
  const wanted = found.flat().filter(([type]) => allowed.has(rightOf(type)));
  const names = await currentNames(wanted, siteIds, log);
  rows.forEach((row, index) => {
    const own = (found[index] ?? []).flatMap(([type, id]): Array<[string, string]> => {
      const name = names.get(`${type}:${id}`);
      return name != null && name.trim() !== '' ? [[id, name]] : [];
    });
    if (own.length > 0) row.valueNames = Object.fromEntries(own);
  });
}

/** The current names of the records as `<type>:<id>`, one query per type, inside the viewer's sites. */
async function currentNames(
  wanted: ReadonlyArray<[NamedType, string]>,
  siteIds: string[] | null,
  log?: NameLog,
  visible: NameConditions = {},
): Promise<Map<string, string | null>> {
  const siteList =
    siteIds != null && siteIds.length > 0
      ? sql.join(
          siteIds.map((siteId) => sql`${siteId}`),
          sql`, `,
        )
      : null;
  const idsByType = new Map<NamedType, Set<string>>();
  for (const [type, id] of wanted) {
    if (NAME_QUERIES[type] == null) continue;
    // A site-restricted viewer gets a current name only for a type whose
    // current site can be checked, and only with sites of its own.
    if (siteIds != null && (siteList == null || SCOPE_CONDITIONS[type] == null)) continue;
    if (id === '') continue;
    let set = idsByType.get(type);
    if (set == null) {
      set = new Set();
      idsByType.set(type, set);
    }
    set.add(id);
  }
  const names = new Map<string, string | null>();
  await Promise.all(
    [...idsByType].map(async ([type, ids]) => {
      const query = NAME_QUERIES[type];
      if (query == null) return;
      const scope = siteList != null && siteIds != null ? SCOPE_CONDITIONS[type] : undefined;
      if (siteIds != null && scope == null) return;
      const idList = sql.join(
        [...ids].map((id) => sql`${id}`),
        sql`, `,
      );
      const own = visible[type];
      const base = own == null ? query(idList) : sql`${query(idList)} AND ${own}`;
      const statement =
        scope != null && siteList != null && siteIds != null
          ? sql`${base} AND ${scope(siteList, siteIds)}`
          : base;
      try {
        const res = await db.execute(statement);
        for (const r of res as unknown as Array<{ id: string; name: string | null }>) {
          names.set(`${type}:${r.id}`, r.name);
        }
      } catch (err) {
        log?.warn({ err, entityType: type }, 'Audit entity name lookup failed, showing no name');
      }
    }),
  );
  return names;
}
