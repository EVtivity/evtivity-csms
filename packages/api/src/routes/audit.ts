// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { and, sql, inArray } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import {
  db,
  AUDIT_TABLES,
  chargingStations,
  users,
  drivers,
  refreshTokens,
  supportCases,
  toIsoOrNull,
} from '@evtivity/database';
import type { AuditEntityType } from '@evtivity/database';
import { AI_VIA_CHANNELS, readAiAuditVia } from '@evtivity/lib/ai-proposals';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { auditSearchCondition, readAuditSearch } from '../lib/audit-search.js';
import { hideSiteRowFields, readableAuditTypes } from '../lib/audit-read-permissions.js';
import { shortenHistoryRecipients } from '../lib/recipient-view.js';
import { zodSchema } from '../lib/zod-schema.js';
import { paginationQuery } from '../lib/pagination.js';
import type { PaginatedResponse } from '../lib/pagination.js';
import { paginatedResponse } from '../lib/response-schemas.js';
import { reportHistoryAccess, type ReportHistoryAccess } from '../lib/report-access.js';
import { getUserSiteIds } from '../lib/site-access.js';
import { resolveAuditEntityNames, resolveAuditValueNames } from '../lib/audit-entity-names.js';
import { supportCaseSiteCondition } from '../lib/support-case-scope.js';
import { visibleUserIds } from '../lib/user-management-scope.js';
import { inSimSiteWindowsSql, simVisibleSql } from '../lib/sim-site-scope.js';
import {
  redactSupportCaseAuditRows,
  supportCaseAuditSessionCondition,
} from '../lib/support-case-redaction.js';
import type { JwtPayload } from '../plugins/auth.js';
import {
  auditListSort,
  compareEntityAuditRows,
  entityAuditListSort,
} from '../lib/sorts/audit-list-sort.js';

const auditEntityTypes = Object.keys(AUDIT_TABLES) as AuditEntityType[];

const auditEntityTypeEnum = z.enum(auditEntityTypes as unknown as [string, ...string[]]);

// Comma-separated list of audit entity types (keys are [a-z_], safe in a pattern).
const entityTypeAlternatives = `(?:${auditEntityTypes.join('|')})`;
const entityTypeListPattern = new RegExp(
  `^${entityTypeAlternatives}(?:,${entityTypeAlternatives})*$`,
);

const auditQuerystring = paginationQuery.extend({
  entityType: auditEntityTypeEnum.optional().describe('Filter by entity type'),
  entityTypes: z
    .string()
    // A pattern, not a refine: Ajv validates the request and drops refines.
    .regex(entityTypeListPattern, 'Unknown entity type')
    .optional()
    .describe(
      'Comma-separated entity types, listed as one merged list (with entityType, their union)',
    ),
  entityId: z.string().optional().describe('Filter by entity id (or snapshot id)'),
  action: z.string().optional().describe('Filter by action verb'),
  actor: z
    .enum(['operator', 'driver', 'api_key', 'system', 'ocpp'])
    .optional()
    .describe('Filter by actor type'),
  actorUserId: z.string().optional().describe('Filter by acting operator user id'),
  actorDriverId: z.string().optional().describe('Filter by acting driver id'),
  search: z
    .string()
    .max(200)
    .optional()
    .describe(
      'Name of a person or record: entries made by a matching user, driver or API key, or about a matching user, driver, station, site or fleet',
    ),
  from: z.iso.datetime().optional().describe('ISO datetime, inclusive lower bound'),
  to: z.iso.datetime().optional().describe('ISO datetime, inclusive upper bound'),
  ...auditListSort.query,
});

const entityAuditQuerystring = paginationQuery.extend({
  ...entityAuditListSort.query,
});

const auditItem = z
  .object({
    id: z.number().describe('Audit row id (per-table serial)'),
    entityType: z.string().describe('Audit table key (site, station, driver, ...)'),
    entityId: z.string().nullable().describe('Live entity id; null when row was deleted'),
    entityIdSnapshot: z.string().describe('Entity id at audit time, preserved across deletes'),
    action: z.string().describe('Per-entity action verb'),
    actor: z.string().describe('Actor type'),
    actorUserId: z.string().nullable(),
    actorDriverId: z.string().nullable(),
    actorApiKeyId: z.string().nullable(),
    actorLabel: z.string().nullable().describe('Free-text label for system / ocpp actors'),
    actorName: z
      .string()
      .nullable()
      .describe(
        'Resolved display name for the operator / driver / api key actor; an API key as "Key name (owner)"',
      ),
    entityName: z
      .string()
      .nullable()
      .optional()
      .describe(
        'Readable name of the entity (station OCPP id, site name, driver name, and so on); null when it has none',
      ),
    valueNames: z
      .record(z.string(), z.string())
      .optional()
      .describe(
        'Readable names of the ids in before and after (site, station, EVSE number, driver, RFID card, fleet), for the records the caller may read',
      ),
    before: z.unknown().nullable().optional(),
    after: z.unknown().nullable().optional(),
    notes: z.string().nullable(),
    viaAi: z
      .object({
        channel: z
          .enum(AI_VIA_CHANNELS)
          .describe(
            'chat: an assistant tool call; mcp: an MCP call; proposal: a confirmed AI insight action',
          ),
        conversationId: z.string().optional().describe('AI conversation the change came from'),
        toolCallId: z
          .string()
          .optional()
          .describe('Tool call (ai_tool_calls id) that made the change'),
        mcpCallId: z.string().optional().describe('MCP call log id'),
        proposalId: z.string().optional().describe('AI insight action the change ran for'),
        confirmedBy: z.string().optional().describe('User who confirmed the action'),
      })
      .loose()
      .nullable()
      .describe(
        'Set when an AI tool call, MCP call or confirmed AI insight action made the change. Rows written before the channel existed read as chat.',
      ),
    createdAt: z.string().describe('ISO datetime'),
  })
  .loose();

interface NormalizedAuditRow {
  id: number;
  entityType: string;
  entityId: string | null;
  entityIdSnapshot: string;
  action: string;
  actor: string;
  actorUserId: string | null;
  actorDriverId: string | null;
  actorApiKeyId: string | null;
  actorLabel: string | null;
  /** Resolved display name for the actor (operator name, driver name, api
   * key name). Null when the actor is system / ocpp or the referenced row
   * was deleted. */
  actorName: string | null;
  /** Readable name of the entity, set by resolveAuditEntityNames. */
  entityName?: string | null;
  /** Readable names of the ids in before and after, set by resolveAuditValueNames. */
  valueNames?: Record<string, string>;
  before: unknown;
  after: unknown;
  notes: string | null;
  viaAi: unknown;
  createdAt: string;
}

// Looks up display names for every operator user, driver, and api key
// referenced in the row set, in three batched queries. Returns a row -> name
// resolver that can be used to enrich the rows for the response.
async function resolveActorNames(
  rows: Array<{
    actorUserId: string | null;
    actorDriverId: string | null;
    actorApiKeyId: string | null;
  }>,
): Promise<{
  byUserId: Map<string, string>;
  byDriverId: Map<string, string>;
  byApiKeyId: Map<string, string>;
}> {
  const userIds = new Set<string>();
  const driverIds = new Set<string>();
  const apiKeyIds = new Set<string>();
  for (const r of rows) {
    if (r.actorUserId != null) userIds.add(r.actorUserId);
    if (r.actorDriverId != null) driverIds.add(r.actorDriverId);
    if (r.actorApiKeyId != null) apiKeyIds.add(r.actorApiKeyId);
  }
  const [userRows, driverRows, apiKeyRows] = await Promise.all([
    userIds.size > 0
      ? db
          .select({
            id: users.id,
            firstName: users.firstName,
            lastName: users.lastName,
            email: users.email,
          })
          .from(users)
          .where(inArray(users.id, [...userIds]))
      : Promise.resolve([]),
    driverIds.size > 0
      ? db
          .select({
            id: drivers.id,
            firstName: drivers.firstName,
            lastName: drivers.lastName,
            email: drivers.email,
          })
          .from(drivers)
          .where(inArray(drivers.id, [...driverIds]))
      : Promise.resolve([]),
    apiKeyIds.size > 0
      ? db
          .select({ id: refreshTokens.id, name: refreshTokens.name })
          .from(refreshTokens)
          .where(
            inArray(
              refreshTokens.id,
              [...apiKeyIds].map((s) => Number(s)).filter((n) => Number.isFinite(n)),
            ),
          )
      : Promise.resolve([]),
  ]);

  const byUserId = new Map<string, string>();
  for (const u of userRows as Array<{
    id: string;
    firstName: string | null;
    lastName: string | null;
    email: string;
  }>) {
    const name = [u.firstName ?? '', u.lastName ?? ''].join(' ').trim();
    byUserId.set(u.id, name || u.email);
  }
  const byDriverId = new Map<string, string>();
  for (const d of driverRows as Array<{
    id: string;
    firstName: string | null;
    lastName: string | null;
    email: string;
  }>) {
    const name = [d.firstName ?? '', d.lastName ?? ''].join(' ').trim();
    byDriverId.set(d.id, name || d.email);
  }
  const byApiKeyId = new Map<string, string>();
  for (const k of apiKeyRows as Array<{ id: number; name: string | null }>) {
    if (k.name != null) byApiKeyId.set(String(k.id), k.name);
  }
  return { byUserId, byDriverId, byApiKeyId };
}

/**
 * The name of who did it. An API key is named with its owner, "Nightly Export (Ana Silva)": the
 * owner alone reads like something the person did by hand.
 */
function actorNameFor(
  row: { actorUserId: string | null; actorDriverId: string | null; actorApiKeyId: string | null },
  resolver: {
    byUserId: Map<string, string>;
    byDriverId: Map<string, string>;
    byApiKeyId: Map<string, string>;
  },
): string | null {
  const user = row.actorUserId != null ? resolver.byUserId.get(row.actorUserId) : undefined;
  const key = row.actorApiKeyId != null ? resolver.byApiKeyId.get(row.actorApiKeyId) : undefined;
  if (key != null) return user != null ? `${key} (${user})` : key;
  if (row.actorUserId != null) return user ?? null;
  if (row.actorDriverId != null) return resolver.byDriverId.get(row.actorDriverId) ?? null;
  return null;
}

function viaAiConfirmedBy(viaAi: unknown): string | null {
  if (viaAi == null || typeof viaAi !== 'object') return null;
  const confirmedBy = (viaAi as { confirmedBy?: unknown }).confirmedBy;
  return typeof confirmedBy === 'string' ? confirmedBy : null;
}

/**
 * The fields of a snapshot that name a user (`createdBy`, `lastActorUserId`): who made,
 * changed or entered something. Who handles a support case (`assignedTo`) is shown with
 * the case.
 */
const USER_FIELD = /(By|ById|ByUserId|ActorUserId)$/;

function isUserId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('usr_');
}

/** The users a snapshot names in its `USER_FIELD` fields. */
function snapshotUsers(snapshot: unknown): string[] {
  if (snapshot == null || typeof snapshot !== 'object') return [];
  return Object.entries(snapshot).flatMap(([key, value]) =>
    USER_FIELD.test(key) && isUserId(value) ? [value] : [],
  );
}

/**
 * The snapshot without the users the viewer cannot see, and without what it says about
 * the one who entered a station's ICCID.
 */
function withoutInvisibleUsers(snapshot: unknown, visible: ReadonlySet<string>): unknown {
  if (snapshotUsers(snapshot).every((id) => visible.has(id))) return snapshot;
  const out = { ...(snapshot as Record<string, unknown>) };
  for (const [key, value] of Object.entries(out)) {
    if (!USER_FIELD.test(key) || !isUserId(value) || visible.has(value)) continue;
    out[key] = null;
    if (key === 'iccidEnteredBy') out['iccidEnteredWithAllSites'] = null;
  }
  return out;
}

/**
 * Removes from audit rows the identity of every operator a site-restricted
 * viewer cannot see (the acting user and its API key, the user who confirmed
 * an AI action, the users a snapshot names). The row and its
 * actor type stay: a change to an entity of the viewer's sites is shown,
 * without naming an all-site user or a user of other sites. Runs before the
 * actor names are resolved, so no name is resolved.
 */
async function hideInvisibleActors(
  rows: Array<{
    entityType: string;
    actorUserId: string | null;
    actorApiKeyId: string | null;
    viaAi: unknown;
    before: unknown;
    after: unknown;
  }>,
  viewerId: string,
  siteIds: string[] | null,
): Promise<void> {
  const referenced: string[] = [];
  for (const row of rows) {
    if (row.actorUserId != null) referenced.push(row.actorUserId);
    const confirmedBy = viaAiConfirmedBy(row.viaAi);
    if (confirmedBy != null) referenced.push(confirmedBy);
    referenced.push(...snapshotUsers(row.before), ...snapshotUsers(row.after));
  }
  const visible = await visibleUserIds(referenced, viewerId, siteIds);
  if (visible == null) return;
  for (const row of rows) {
    // An API key is named only with an owner the viewer sees: a row without one says nothing.
    if (row.actorUserId == null || !visible.has(row.actorUserId)) {
      row.actorUserId = null;
      row.actorApiKeyId = null;
    }
    const confirmedBy = viaAiConfirmedBy(row.viaAi);
    if (confirmedBy != null && !visible.has(confirmedBy)) {
      const rest = { ...(row.viaAi as Record<string, unknown>) };
      delete rest['confirmedBy'];
      row.viaAi = rest;
    }
    row.before = withoutInvisibleUsers(row.before, visible);
    row.after = withoutInvisibleUsers(row.after, visible);
  }
}

/** The stations a maintenance event snapshot names. */
function snapshotStations(snapshot: unknown): string[] {
  const ids = (snapshot as { affectedStationIds?: unknown } | null)?.affectedStationIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

/**
 * Cuts the stations of a maintenance event's snapshots to the ones at the sites of a
 * site-restricted viewer now, as the maintenance routes do (`withSiteStations`): a station
 * that moved to another site after the event stays in the stored list.
 */
async function hideForeignStations(
  rows: Array<{ entityType: string; before: unknown; after: unknown }>,
  siteIds: string[] | null,
): Promise<void> {
  if (siteIds == null) return;
  const events = rows.filter((row) => row.entityType === 'maintenance_event');
  const named = [
    ...new Set(
      events.flatMap((r) => [...snapshotStations(r.before), ...snapshotStations(r.after)]),
    ),
  ];
  if (named.length === 0) return;
  const found = await db
    .select({ id: chargingStations.id })
    .from(chargingStations)
    .where(and(inArray(chargingStations.id, named), inArray(chargingStations.siteId, siteIds)));
  const own = new Set(found.map((r) => r.id));
  const cut = (snapshot: unknown): unknown =>
    snapshotStations(snapshot).length === 0
      ? snapshot
      : {
          ...(snapshot as Record<string, unknown>),
          affectedStationIds: snapshotStations(snapshot).filter((id) => own.has(id)),
        };
  for (const row of events) {
    row.before = cut(row.before);
    row.after = cut(row.after);
  }
}

// id-column name varies per table. Most tables follow `<entity>_id`, with
// these exceptions:
//   - setting: keyed by `setting_key` (no surrogate id on the settings table)
//   - local_auth_list: changes are tracked at the station level (`station_id`),
//     not per-entry, because pushes/pulls/adds/removes are station-scoped
//   - station_image: full column name not abbreviated (`station_image_id`)
function idColumnFor(entityType: AuditEntityType): string {
  if (entityType === 'setting') return 'setting_key';
  if (entityType === 'local_auth_list') return 'station_id';
  if (entityType === 'station_image') return 'station_image_id';
  // Audit-table columns for these entities use shorter names than the entity
  // type itself would imply. The schema picked these because the full names
  // (e.g. smart_charging_template_id_snapshot) collided with Postgres'
  // 63-char identifier limit on the corresponding index name.
  if (entityType === 'smart_charging_template') return 'template_id';
  if (entityType === 'config_template') return 'template_id';
  if (entityType === 'firmware_campaign') return 'campaign_id';
  // The ledger audit table names its id column after the payment, not the entity type.
  if (entityType === 'received_payment') return 'payment_id';
  return `${entityType}_id`;
}

// The site an audit row's entity belongs to, as a scalar SQL subquery over the
// row's live id column. Entity types with no site (company-wide settings,
// drivers, pricing, users, ...) return null: their history is visible to
// all-site users only. Deleted entities have a null live id and so no site.
// Support cases are scoped by auditSiteCondition instead, so their history
// follows the case's own visibility.
/**
 * A reservation's site: the site of the session that used it, else its
 * station's current site (a reservation stores no site).
 */
function reservationSiteSql(r: SQL): SQL {
  return sql`COALESCE(
    (SELECT rs.site_id FROM charging_sessions rs WHERE rs.reservation_id = ${r}.id ORDER BY rs.started_at LIMIT 1),
    (SELECT rcs.site_id FROM charging_stations rcs WHERE rcs.id = ${r}.station_id)
  )`;
}

/**
 * A station or local auth list row follows the site stamped when it was written
 * (`audit_site_id`), never the station's current one: a moved station's earlier
 * history stays with its old site (security case 707). A row without a stamp
 * (written before v0.1.53, or while the station had no site) follows the
 * current site only when no site move of the station came after it.
 */
function stationAuditSiteSql(entityType: 'station' | 'local_auth_list', id: SQL): SQL {
  const table = sql.identifier(`${entityType}_audit_log`);
  return sql`COALESCE(${table}.audit_site_id, (
    SELECT cs.site_id FROM charging_stations cs WHERE cs.id = ${id}
      AND NOT EXISTS (
        SELECT 1 FROM station_audit_log mv
        WHERE mv.station_id = cs.id AND mv.created_at > ${table}.created_at
          AND mv.before ? 'siteId' AND mv.after ? 'siteId'
          AND (mv.before->>'siteId') IS DISTINCT FROM (mv.after->>'siteId')
      )
  ))`;
}

function entitySiteSql(entityType: AuditEntityType, idCol: string): SQL | null {
  const id = auditIdSql(entityType, idCol);
  switch (entityType) {
    case 'site':
      return sql`${id}`;
    case 'station':
    case 'local_auth_list':
      return stationAuditSiteSql(entityType, id);
    case 'station_image':
      return sql`(SELECT cs.site_id FROM station_images si JOIN charging_stations cs ON cs.id = si.station_id WHERE si.id::text = ${id})`;
    // Sessions, reservations and payments follow the session's own site
    // (charging_sessions.site_id, stamped at the start), not the station's
    // current one, so a station move leaves their history at the old site.
    // A reservation no session used keeps its station's site: it stores none.
    case 'reservation':
      return sql`(SELECT ${reservationSiteSql(sql`r`)} FROM reservations r WHERE r.id = ${id})`;
    case 'session':
      return sql`(SELECT s.site_id FROM charging_sessions s WHERE s.id = ${id})`;
    case 'maintenance_event':
      return sql`(SELECT m.site_id FROM maintenance_events m WHERE m.id = ${id})`;
    case 'ai_proposal':
      // An insight action follows its site (unsited: all-site users only).
      return sql`(SELECT p.site_id FROM ai_proposals p WHERE p.id = ${id})`;
    case 'ai_insight':
      return sql`(SELECT i.site_id FROM ai_insights i WHERE i.id = ${id})`;
    case 'payment_terminal': {
      // A terminal row follows the site it was written at (`auditSiteId`,
      // the site stamped on the payment for payment_started and
      // payment_voided), never the terminal's current site: a terminal that
      // moves leaves its history at the old site (security case 268, the
      // session-own-site rule of case 88). A row without one (unsited) is for
      // all-site users only.
      const table = sql.identifier('payment_terminal_audit_log');
      return sql`COALESCE(${table}.after->>'auditSiteId', ${table}.before->>'auditSiteId')`;
    }
    case 'vehicle_departure': {
      // A departure or schedule row follows the site it was written at
      // (`auditSiteId`), never the live row: a schedule moved to another depot
      // leaves its history at the old one. An unstamped row is for all-site
      // users only.
      const table = sql.identifier('vehicle_departure_audit_log');
      return sql`COALESCE(${table}.after->>'auditSiteId', ${table}.before->>'auditSiteId')`;
    }
    case 'payment':
      // The site of the session, else of the reserved station, else of the
      // site payment config (ad hoc payments).
      return sql`(SELECT COALESCE(
        (SELECT s.site_id FROM charging_sessions s WHERE s.id = p.session_id),
        (SELECT ${reservationSiteSql(sql`r`)} FROM reservations r WHERE r.id = p.reservation_id),
        (SELECT c.site_id FROM site_payment_configs c WHERE c.id = p.site_payment_config_id)
      ) FROM payment_records p WHERE p.id::text = ${id})`;
    default:
      return null;
  }
}

/**
 * A SIM audit row names a station in its attachment (`before.attachment`,
 * `after.attachment`) or, for `network_reset`, the station the SIM was
 * attached to (`after.stationId`). The row shows to a site-restricted viewer
 * only when every station it names is a station of their sites; a station
 * that no longer exists hides it (fail closed).
 */
function simAuditStationCondition(siteIds: string[]): SQL {
  const table = sql.identifier('sim_audit_log');
  const siteList = sql.join(
    siteIds.map((siteId) => sql`${siteId}`),
    sql`, `,
  );
  const named = [
    sql`${table}.before->'attachment'->>'stationId'`,
    sql`${table}.after->'attachment'->>'stationId'`,
    sql`${table}.after->>'stationId'`,
  ];
  // A row that names no station (created, updated, deactivated, reactivated,
  // a reset while unattached) shows when it was written while the SIM sat
  // confirmed at a station of the user's sites, or before the SIM was first
  // attached anywhere (it belonged to no site then), never from its time at
  // another site. A station delete cascades its attachment rows away, so "no
  // attachment before the row" is trusted only after the SIM's history floor
  // (raised before every such delete); a row older than the floor fails closed.
  const namesStation = sql.join(
    named.map((stationId) => sql`${stationId} IS NOT NULL`),
    sql` OR `,
  );
  const writtenAt = sql`${table}.created_at`;
  const simId = sql`${table}.sim_id`;
  const inTheirTime = sql`(${namesStation} OR ${inSimSiteWindowsSql(simId, writtenAt, siteIds)} OR (NOT EXISTS (SELECT 1 FROM sim_attachments pre_a WHERE pre_a.sim_id = ${simId} AND pre_a.attached_at <= ${writtenAt}) AND NOT EXISTS (SELECT 1 FROM sims floor_s WHERE floor_s.id = ${simId} AND floor_s.history_floor_at IS NOT NULL AND floor_s.history_floor_at >= ${writtenAt})))`;
  // A network reset whose station could not be read names none, and shows to
  // users of every site only.
  return sql`${sql.join(
    named.map(
      (stationId) =>
        sql`(${stationId} IS NULL OR EXISTS (SELECT 1 FROM charging_stations aud_cs WHERE aud_cs.id = ${stationId} AND aud_cs.site_id IN (${siteList})))`,
    ),
    sql` AND `,
  )} AND ${table}.after->>'stationUnknown' IS NULL AND ${inTheirTime}`;
}

/**
 * A payment terminal or departure audit row names sites besides the one it was
 * written at: a pairing from site B back to site A holds B's site and station
 * in `before`, a schedule moved between depots names both. The row shows to a
 * site-restricted viewer only when every site it names is theirs: the
 * `auditSiteIds` stamped on both views, and the `siteId` of each view (rows
 * written before the stamp, fail closed). Security case 277, the SIM case 48
 * pattern.
 */
function auditNamedSitesCondition(tableName: string, siteList: SQL): SQL {
  const table = sql.identifier(tableName);
  const stamped = (view: SQL): SQL =>
    sql`(CASE WHEN jsonb_typeof(${view}->'auditSiteIds') = 'array' THEN ${view}->'auditSiteIds' ELSE '[]'::jsonb END)`;
  const before = sql`${table}.before`;
  const after = sql`${table}.after`;
  return sql`NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(${stamped(before)} || ${stamped(after)}) AS named_site(id)
    WHERE named_site.id NOT IN (${siteList})
  ) AND (${before}->>'siteId' IS NULL OR ${before}->>'siteId' IN (${siteList}))
    AND (${after}->>'siteId' IS NULL OR ${after}->>'siteId' IN (${siteList}))`;
}

/**
 * A row about a report or a report schedule shows to a site-restricted viewer only when each of its
 * views names the sites it covers (`withReportAccess`) and all of them are theirs. A view without the
 * stamp (every site, or written before the stamp) hides the row (fail closed).
 */
function reportSitesCondition(siteIds: string[]): SQL {
  const table = sql.identifier('report_schedule_audit_log');
  const theirs = sql`ARRAY[${sql.join(
    siteIds.map((siteId) => sql`${siteId}`),
    sql`, `,
  )}]::text[]`;
  const within = (view: SQL): SQL => sql`(CASE
    WHEN jsonb_typeof(${view}->'auditSiteIds') = 'array' AND jsonb_array_length(${view}->'auditSiteIds') > 0
      THEN ARRAY(SELECT jsonb_array_elements_text(${view}->'auditSiteIds')) <@ ${theirs}
    ELSE false END)`;
  const before = sql`${table}.before`;
  const after = sql`${table}.after`;
  return sql`(${before} IS NOT NULL OR ${after} IS NOT NULL)
    AND (${before} IS NULL OR ${within(before)}) AND (${after} IS NULL OR ${within(after)})`;
}

// The audit row's live entity id, qualified with the audit table: the joined
// tables have columns of the same name (charging_stations.station_id is the
// OCPP identity).
function auditIdSql(entityType: AuditEntityType, idCol: string): SQL {
  return sql`${sql.identifier(`${entityType}_audit_log`)}.${sql.identifier(idCol)}`;
}

/**
 * Site scope condition for one audit table. Returns undefined for an all-site
 * user (no filter), null when the table is invisible to the user (no site can
 * be derived, or the user has no sites), else the WHERE fragment.
 */
function auditSiteCondition(
  entityType: AuditEntityType,
  idCol: string,
  siteIds: string[] | null,
): SQL | null | undefined {
  if (siteIds == null) return undefined;
  if (siteIds.length === 0) return null;
  // A support case's history is visible exactly when the case is, without
  // the rows about sessions of other sites (redactSupportCaseAuditRows trims
  // the rest).
  if (entityType === 'support_case') {
    return sql`EXISTS (SELECT 1 FROM ${supportCases} WHERE ${supportCases.id} = ${auditIdSql(
      entityType,
      idCol,
    )} AND ${supportCaseSiteCondition(siteIds)}) AND ${supportCaseAuditSessionCondition(siteIds)}`;
  }
  // A SIM's history is visible while the SIM is (an open confirmed attachment
  // to a station of the viewer's sites), without the rows naming a station of
  // another site or a deleted one.
  if (entityType === 'sim') {
    return sql`${simVisibleSql(auditIdSql(entityType, idCol), siteIds)} AND ${simAuditStationCondition(siteIds)}`;
  }
  if (entityType === 'report_schedule') return reportSitesCondition(siteIds);
  const siteExpr = entitySiteSql(entityType, idCol);
  if (siteExpr == null) return null;
  const siteList = sql.join(
    siteIds.map((siteId) => sql`${siteId}`),
    sql`, `,
  );
  if (entityType === 'payment_terminal' || entityType === 'vehicle_departure') {
    return sql`${siteExpr} IN (${siteList}) AND ${auditNamedSitesCondition(`${entityType}_audit_log`, siteList)}`;
  }
  return sql`${siteExpr} IN (${siteList})`;
}

/** Who reads the history, as far as single rows of a type depend on it. */
interface AuditReader {
  userId: string;
  /** The request came with an API key, not from a signed-in session. */
  apiKey: boolean;
  readsPayments: boolean;
}

async function auditReader(request: FastifyRequest): Promise<AuditReader> {
  const user = request.user as JwtPayload;
  return {
    userId: user.userId,
    apiKey: user.isApiKey === true,
    readsPayments: await requestHasPermission(request, 'payments:read'),
  };
}

/**
 * The rows of one audit table the reader may see beyond the site scope, null when it is all:
 * - An AI conversation's history (titles, tool calls and their arguments) shows only to the
 *   user who owns the conversation, as the conversation routes do.
 * - An API key does not see the history of its own user's account: it tells how the user signs
 *   in, which the user routes keep from it (`userForCaller`).
 * - The re-bill of a session tells how it was paid, so it needs `payments:read`.
 */
function auditReaderCondition(
  entityType: AuditEntityType,
  idCol: string,
  { userId, apiKey, readsPayments }: AuditReader,
): SQL | null {
  if (entityType === 'user' && apiKey) {
    return sql`${auditIdSql(entityType, `${idCol}_snapshot`)} <> ${userId}`;
  }
  if (entityType === 'session' && !readsPayments) {
    return sql`${auditIdSql(entityType, 'action')} NOT IN ('rebilled', 'manual_billing')`;
  }
  if (entityType !== 'ai_conversation') return null;
  return sql`EXISTS (SELECT 1 FROM ai_conversations oc WHERE oc.id = ${auditIdSql(
    entityType,
    idCol,
  )} AND oc.user_id = ${userId})`;
}

/** `reportHistoryAccess`, read only when the History holds rows of reports. */
async function reportAccessFor(
  request: FastifyRequest,
  types: readonly AuditEntityType[],
): Promise<ReportHistoryAccess | undefined> {
  return types.includes('report_schedule') ? reportHistoryAccess(request) : undefined;
}

function asString(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString();
  return JSON.stringify(v);
}

function normalizeRow(entityType: string, raw: Record<string, unknown>): NormalizedAuditRow {
  const idCol = idColumnFor(entityType as AuditEntityType);
  const snapshotCol = `${idCol}_snapshot`;
  const createdAt = raw['created_at'];
  return {
    id: Number(raw['id']),
    entityType,
    entityId: (raw[idCol] as string | null) ?? null,
    entityIdSnapshot: asString(raw[snapshotCol]),
    action: asString(raw['action']),
    actor: asString(raw['actor']),
    actorUserId: (raw['actor_user_id'] as string | null) ?? null,
    actorDriverId: (raw['actor_driver_id'] as string | null) ?? null,
    actorApiKeyId: (raw['actor_api_key_id'] as string | null) ?? null,
    actorLabel: (raw['actor_label'] as string | null) ?? null,
    actorName: null,
    before: raw['before'] ?? null,
    after: raw['after'] ?? null,
    notes: (raw['notes'] as string | null) ?? null,
    viaAi: readAiAuditVia(raw['via_ai']),
    // The shared client returns created_at as postgres text: map it to ISO.
    createdAt: toIsoOrNull(createdAt as Date | string | null) ?? new Date().toISOString(),
  };
}

export function auditRoutes(app: FastifyInstance): void {
  // Both endpoints are gated by `audit:read`. Settings, users, roles, API
  // keys, payments, invoices, drivers, tokens, fleets, vehicles and report
  // schedules also need the read permission of their resource
  // (AUDIT_READ_PERMISSION, checked with requestHasPermission so an API key's
  // scope applies): their history holds what the resource's own routes show
  // only with it. Without it the per-entity route answers an empty page and
  // /audit leaves the type out. AI conversation rows show to the
  // conversation's owner only, and an API key does not see the history of its
  // own user (auditReaderCondition).
  app.get(
    '/audit/:entityType/:entityId',
    {
      onRequest: [authorize('audit:read')],
      schema: {
        tags: ['Audit'],
        summary: 'List audit entries for one entity',
        description:
          'Newest first unless sorted. One list per entity: an AI insight also lists the rows of its suggested action, a session and a reservation the rows of their payments.',
        operationId: 'listEntityAudit',
        security: [{ bearerAuth: [] }],
        params: zodSchema(
          z.object({
            entityType: auditEntityTypeEnum.describe('Entity type'),
            entityId: z.string().describe('Entity id (live id or snapshot for deleted rows)'),
          }),
        ),
        querystring: zodSchema(entityAuditQuerystring),
        response: { 200: paginatedResponse(auditItem) },
      },
    },
    async (request) => {
      const { entityType, entityId } = request.params as {
        entityType: string;
        entityId: string;
      };
      const query = request.query as z.infer<typeof entityAuditQuerystring>;
      const { page, limit } = query;
      const offset = (page - 1) * limit;

      // A site-restricted user sees the history of entities in its sites only
      // (an empty page otherwise, so the entity's existence does not leak).
      const { userId } = request.user as JwtPayload;
      const entitySiteIds = await getUserSiteIds(userId);
      const primaryIdCol = idColumnFor(entityType as AuditEntityType);
      const sources: Array<{ type: AuditEntityType; match: SQL }> = [
        {
          type: entityType as AuditEntityType,
          match: sql`(${sql.identifier(primaryIdCol)} = ${entityId}
             OR ${sql.identifier(`${primaryIdCol}_snapshot`)} = ${entityId})`,
        },
      ];
      // An insight's History also lists its suggested action, one list for both.
      if (entityType === 'ai_insight') {
        sources.push({
          type: 'ai_proposal',
          match: sql`ai_proposal_id IN (SELECT id FROM ai_proposals WHERE insight_id = ${entityId})`,
        });
      }
      // A session's and a reservation's History also list their payments.
      if (entityType === 'session' || entityType === 'reservation') {
        const column = sql.identifier(entityType === 'session' ? 'session_id' : 'reservation_id');
        sources.push({
          type: 'payment',
          match: sql`payment_id IN (SELECT id::text FROM payment_records WHERE ${column} = ${entityId})`,
        });
      }

      // Each source needs the read permission of its resource (an empty page,
      // like an entity outside the caller's sites).
      const readable = new Set(
        await readableAuditTypes(
          request,
          sources.map((source) => source.type),
        ),
      );
      const reportAccess = await reportAccessFor(request, [...readable]);
      const reader = await auditReader(request);
      const parts = await Promise.all(
        sources
          .filter((source) => readable.has(source.type))
          .map(async ({ type, match }) => {
            const siteCond = auditSiteCondition(type, idColumnFor(type), entitySiteIds);
            if (siteCond === null) return { rows: [], total: 0 };
            const readerCond = auditReaderCondition(type, idColumnFor(type), reader);
            const scope = sql`${siteCond != null ? sql` AND ${siteCond}` : sql``}${
              readerCond != null ? sql` AND ${readerCond}` : sql``
            }${
              type === 'report_schedule' && reportAccess != null
                ? sql` AND ${reportAccess.rows}`
                : sql``
            }`;
            const table = sql.identifier(`${type}_audit_log`);
            const [rowsRes, countRes] = await Promise.all([
              db.execute(sql`
              SELECT * FROM ${table} WHERE ${match}${scope}
              ORDER BY ${sql.join(entityAuditListSort.orderBy(query), sql`, `)}
              LIMIT ${offset + limit}
            `),
              db.execute(sql`SELECT COUNT(*)::int AS total FROM ${table} WHERE ${match}${scope}`),
            ]);
            return {
              rows: (rowsRes as unknown as Array<Record<string, unknown>>).map((r) =>
                normalizeRow(type, r),
              ),
              total: (countRes as unknown as Array<{ total: number }>)[0]?.total ?? 0,
            };
          }),
      );
      const merged = parts
        .flatMap((p) => p.rows)
        // The order of each table's query (newest first by default): ties
        // break on id, then on the entity type, so the order is stable across
        // pages.
        .sort((a, b) => compareEntityAuditRows(a, b, query))
        .slice(offset, offset + limit);
      const rows = await hideSiteRowFields(
        request,
        await redactSupportCaseAuditRows(merged, entitySiteIds),
      );
      await hideInvisibleActors(rows, userId, entitySiteIds);
      await hideForeignStations(rows, entitySiteIds);
      shortenHistoryRecipients(rows);
      const total = parts.reduce((sum, p) => sum + p.total, 0);

      const resolver = await resolveActorNames(rows);
      for (const row of rows) row.actorName = actorNameFor(row, resolver);
      await resolveAuditEntityNames(rows, entitySiteIds, request.log, {
        report_schedule: reportAccess?.names,
      });
      await resolveAuditValueNames(
        rows,
        entitySiteIds,
        (types) => readableAuditTypes(request, types),
        request.log,
      );
      return { data: rows, total } satisfies PaginatedResponse<unknown>;
    },
  );

  // Global cross-entity audit endpoint. UNION ALL across selected entity
  // tables, filtered server-side, sorted newest-first. Falls back to
  // querying each table when filters apply -- still cheap because each
  // table has indexes on (entity_id, created_at).
  app.get(
    '/audit',
    {
      onRequest: [authorize('audit:read')],
      schema: {
        tags: ['Audit'],
        summary: 'List audit entries across all entities',
        operationId: 'listAudit',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(auditQuerystring),
        response: { 200: paginatedResponse(auditItem) },
      },
    },
    async (request) => {
      const q = request.query as z.infer<typeof auditQuerystring>;
      const offset = (q.page - 1) * q.limit;
      const { userId } = request.user as JwtPayload;
      const siteIds = await getUserSiteIds(userId);
      // A site-restricted user gets only the tables whose entities belong to
      // a site, each filtered to the user's sites.
      const requested = [
        ...(q.entityType != null ? [q.entityType] : []),
        ...(q.entityTypes != null ? q.entityTypes.split(',') : []),
      ] as AuditEntityType[];
      // ...and only the types whose resource the caller may read.
      const types: AuditEntityType[] = await readableAuditTypes(
        request,
        (requested.length > 0 ? [...new Set(requested)] : auditEntityTypes).filter(
          (t) => auditSiteCondition(t, idColumnFor(t), siteIds) !== null,
        ),
      );
      if (types.length === 0) return { data: [], total: 0 } satisfies PaginatedResponse<unknown>;
      const reportAccess = await reportAccessFor(request, types);
      const reader = await auditReader(request);
      // A restricted viewer filters only on an operator it can see: the rows of
      // any other operator are not attributed to it, so the filter matches none.
      if (q.actorUserId != null) {
        const visible = await visibleUserIds([q.actorUserId], userId, siteIds);
        if (visible != null && !visible.has(q.actorUserId)) {
          return { data: [], total: 0 } satisfies PaginatedResponse<unknown>;
        }
      }

      const search =
        q.search != null && q.search.trim() !== ''
          ? await readAuditSearch(q.search.trim(), {
              userId,
              siteIds,
              readsUsers: await requestHasPermission(request, 'users:read'),
              readsDrivers: await requestHasPermission(request, 'drivers:read'),
            })
          : null;

      // Build per-table SELECT branches with shared filters. We project a
      // common shape: id, entity_type literal, idCol AS entity_id, snapshot
      // AS entity_id_snapshot, action::text, actor::text, actor_*, before,
      // after, notes, created_at.
      // Build the branch list twice -- once for the data query (with full
      // SELECT projection) and once for the count query (SELECT 1) -- so
      // each call to db.execute holds independent sql template state.
      function buildBranches(projection: 'data' | 'count'): ReturnType<typeof sql>[] {
        return types.map((t) => {
          const tableName = `${t}_audit_log`;
          const idCol = idColumnFor(t);
          const snapshotCol = `${idCol}_snapshot`;
          const conds: ReturnType<typeof sql>[] = [];
          const siteCond = auditSiteCondition(t, idCol, siteIds);
          if (siteCond != null) conds.push(siteCond);
          const readerCond = auditReaderCondition(t, idCol, reader);
          if (readerCond != null) conds.push(readerCond);
          if (t === 'report_schedule' && reportAccess != null) conds.push(reportAccess.rows);
          if (q.action != null) conds.push(sql`action::text = ${q.action}`);
          if (q.actor != null) conds.push(sql`actor::text = ${q.actor}`);
          if (q.actorUserId != null) conds.push(sql`actor_user_id = ${q.actorUserId}`);
          if (q.actorDriverId != null) conds.push(sql`actor_driver_id = ${q.actorDriverId}`);
          if (search != null) conds.push(auditSearchCondition(t, idCol, search));
          if (q.from != null) conds.push(sql`created_at >= ${q.from}::timestamptz`);
          if (q.to != null) conds.push(sql`created_at <= ${q.to}::timestamptz`);
          if (q.entityId != null) {
            conds.push(
              sql`(${sql.identifier(idCol)} = ${q.entityId} OR ${sql.identifier(snapshotCol)} = ${q.entityId})`,
            );
          }
          const whereClause = conds.length > 0 ? sql`WHERE ${sql.join(conds, sql` AND `)}` : sql``;
          if (projection === 'count') {
            return sql`SELECT 1 AS one FROM ${sql.identifier(tableName)} ${whereClause}`;
          }
          return sql`
            SELECT id,
                   ${t}::text AS entity_type,
                   ${sql.identifier(idCol)} AS entity_id,
                   ${sql.identifier(snapshotCol)} AS entity_id_snapshot,
                   action::text AS action,
                   actor::text AS actor,
                   actor_user_id,
                   actor_driver_id,
                   actor_api_key_id,
                   actor_label,
                   before,
                   after,
                   notes,
                   via_ai,
                   created_at
            FROM ${sql.identifier(tableName)}
            ${whereClause}
          `;
        });
      }

      // A subquery: the ORDER BY of a bare UNION takes column names only, no expression.
      const dataSql = sql`
        SELECT * FROM (${sql.join(buildBranches('data'), sql` UNION ALL `)}) entries
        ORDER BY ${sql.join(auditListSort.orderBy(q), sql`, `)}
        LIMIT ${q.limit} OFFSET ${offset}
      `;
      const countSql = sql`SELECT COUNT(*)::int AS total FROM (${sql.join(buildBranches('count'), sql` UNION ALL `)}) sub`;

      const [rowsRes, countRes] = await Promise.all([db.execute(dataSql), db.execute(countSql)]);
      const mapped = (rowsRes as unknown as Array<Record<string, unknown>>).map((r) => ({
        id: Number(r['id']),
        entityType: asString(r['entity_type']),
        entityId: (r['entity_id'] as string | null) ?? null,
        entityIdSnapshot: asString(r['entity_id_snapshot']),
        action: asString(r['action']),
        actor: asString(r['actor']),
        actorUserId: (r['actor_user_id'] as string | null) ?? null,
        actorDriverId: (r['actor_driver_id'] as string | null) ?? null,
        actorApiKeyId: (r['actor_api_key_id'] as string | null) ?? null,
        actorLabel: (r['actor_label'] as string | null) ?? null,
        actorName: null as string | null,
        before: r['before'] ?? null,
        after: r['after'] ?? null,
        notes: (r['notes'] as string | null) ?? null,
        viaAi: readAiAuditVia(r['via_ai']),
        createdAt: toIsoOrNull(r['created_at'] as Date | string | null) ?? '',
      }));
      const out = await hideSiteRowFields(
        request,
        await redactSupportCaseAuditRows(mapped, siteIds),
      );
      await hideInvisibleActors(out, userId, siteIds);
      await hideForeignStations(out, siteIds);
      shortenHistoryRecipients(out);
      const resolver = await resolveActorNames(out);
      for (const row of out) row.actorName = actorNameFor(row, resolver);
      await resolveAuditEntityNames(out, siteIds, request.log, {
        report_schedule: reportAccess?.names,
      });
      await resolveAuditValueNames(
        out,
        siteIds,
        (types) => readableAuditTypes(request, types),
        request.log,
      );
      const total = (countRes as unknown as Array<{ total: number }>)[0]?.total ?? 0;
      return { data: out, total } satisfies PaginatedResponse<unknown>;
    },
  );
}
