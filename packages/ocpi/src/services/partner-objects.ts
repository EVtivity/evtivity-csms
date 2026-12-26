// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// What a partner may hold of ours (`ocpi_partner_objects`). OCPI cannot take a
// location or tariff back by leaving it out of a list, so an object that is no
// longer published to a partner must be removed there by a request, and one
// that changed must reach it: the partner may be unreachable, suspended or
// without its role for days when that happens, and its drivers see the old
// price until then. A row is written before each send (an unanswered one may
// have arrived) and goes when the partner took the removal. The sweep compares
// the rows with what is published now, whatever changed it.

import { and, asc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { db, ocpiLocationPublish, ocpiPartnerObjects, ocpiPartners } from '@evtivity/database';
import { createLogger } from '@evtivity/lib';
import { resolvePartnerVersion } from '../lib/ocpi-version.js';
import { partnerMayUse } from '../lib/partner-roles.js';
import { renderPartnerTariffs } from './published-tariffs.js';
import type { DeletedSiteSnapshot } from './location-render.js';

const logger = createLogger('ocpi-partner-objects');

export interface PartnerObjectKey {
  partnerId: string;
  module: 'locations' | 'tariffs';
  objectId: string;
}
export interface PartnerObject extends PartnerObjectKey {
  /** Locations: the site. */
  siteId: string | null;
}

/** A row younger than this has its own push job; the sweep leaves it alone. */
const SETTLE_MS = 10 * 60_000;
/** Objects one sweep sends, in total and to one partner, so a resume is spread out. */
const SWEEP_BATCH = 200;
const SWEEP_BATCH_PER_PARTNER = 50;
/** A removal a partner never takes is given up after this, as REMOVED EVSEs are. */
const GIVE_UP_DAYS = 90;

const isObject = (o: PartnerObjectKey) =>
  and(
    eq(ocpiPartnerObjects.partnerId, o.partnerId),
    eq(ocpiPartnerObjects.module, o.module),
    eq(ocpiPartnerObjects.objectId, o.objectId),
  );
const KEY = [ocpiPartnerObjects.partnerId, ocpiPartnerObjects.module, ocpiPartnerObjects.objectId];

/**
 * Whether the publish row `ocpi_location_publish` is visible to a partner. The
 * id is named in full: Drizzle leaves the table out where a query has only one.
 */
const visibleTo = (partnerId: string) =>
  and(
    eq(ocpiLocationPublish.isPublished, true),
    sql`(${ocpiLocationPublish.publishToAll} OR EXISTS (
      SELECT 1 FROM ocpi_location_publish_partners lp
      WHERE lp.location_publish_id = "ocpi_location_publish"."id" AND lp.partner_id = ${partnerId}))`,
  );

/**
 * The site published to the partner under a location id, or null. An id can
 * move from one site to another: it is only removed when no site has it.
 */
export async function publishedLocationSite(
  partnerId: string,
  ocpiLocationId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ siteId: ocpiLocationPublish.siteId })
    .from(ocpiLocationPublish)
    .where(
      and(
        visibleTo(partnerId),
        sql`COALESCE(${ocpiLocationPublish.ocpiLocationId}, ${ocpiLocationPublish.siteId}) = ${ocpiLocationId}`,
      ),
    )
    .limit(1);
  return row?.siteId ?? null;
}

/** The partner is about to be sent the object: it may hold it from now on. */
export async function rememberPartnerObject(object: PartnerObject): Promise<void> {
  await db
    .insert(ocpiPartnerObjects)
    .values(object)
    .onConflictDoUpdate({
      target: KEY,
      set: { siteId: object.siteId, removalSince: null, attempts: 0, triedAt: null },
      // Published again, or by another site: only then the row changes.
      setWhere: sql`(${ocpiPartnerObjects.removalSince} IS NOT NULL
        OR ${ocpiPartnerObjects.siteId} IS DISTINCT FROM ${object.siteId})`,
    });
}

/** The partner took the object as it is now. */
export async function partnerHasObject(object: PartnerObjectKey): Promise<void> {
  await db
    .update(ocpiPartnerObjects)
    .set({ unsentSince: null, attempts: 0, triedAt: null })
    .where(and(isObject(object), isNotNull(ocpiPartnerObjects.unsentSince)));
}

/** The object did not reach the partner: the sweep sends it again. */
export async function partnerMissesObject(object: PartnerObjectKey): Promise<void> {
  await db
    .update(ocpiPartnerObjects)
    .set({ unsentSince: sql`COALESCE(${ocpiPartnerObjects.unsentSince}, now())` })
    .where(and(isObject(object), isNull(ocpiPartnerObjects.removalSince)));
}

/**
 * The partner has to lose the object. Null when it never held it: there is
 * nothing to remove. `deletedSite`: the location kept for a deleted site.
 */
export async function startPartnerObjectRemoval(
  object: PartnerObjectKey,
  deletedSite: DeletedSiteSnapshot | null = null,
): Promise<{ deletedSite: DeletedSiteSnapshot | null } | null> {
  const [row] = await db
    .update(ocpiPartnerObjects)
    .set({
      removalSince: sql`COALESCE(${ocpiPartnerObjects.removalSince}, now())`,
      unsentSince: null,
      ...(deletedSite != null ? { deletedSite } : {}),
    })
    .where(isObject(object))
    .returning({ deletedSite: ocpiPartnerObjects.deletedSite });
  if (row == null) return null;
  return { deletedSite: (row.deletedSite as DeletedSiteSnapshot | null) ?? null };
}

/** The partner took the removal. A row published again meanwhile stays. */
export async function forgetPartnerObject(object: PartnerObjectKey): Promise<void> {
  await db
    .delete(ocpiPartnerObjects)
    .where(and(isObject(object), isNotNull(ocpiPartnerObjects.removalSince)));
}

/** Which of these tariff ids each partner (or the one given) may hold. */
export async function heldTariffs(
  ocpiTariffIds: readonly string[],
  partnerId: string | null,
): Promise<Array<{ partnerId: string; ocpiTariffId: string }>> {
  if (ocpiTariffIds.length === 0) return [];
  return db
    .select({
      partnerId: ocpiPartnerObjects.partnerId,
      ocpiTariffId: ocpiPartnerObjects.objectId,
    })
    .from(ocpiPartnerObjects)
    .where(
      and(
        eq(ocpiPartnerObjects.module, 'tariffs'),
        inArray(ocpiPartnerObjects.objectId, [...ocpiTariffIds]),
        partnerId != null ? eq(ocpiPartnerObjects.partnerId, partnerId) : undefined,
      ),
    );
}

const hasReceiver = (partnerId: string, module: string) => sql`EXISTS (
  SELECT 1 FROM ocpi_partner_endpoints e
  WHERE e.partner_id = ${partnerId} AND e.module = ${module} AND e.interface_role = 'RECEIVER')`;

/**
 * Marks everything published to a partner as unsent, once, after it was
 * resumed or connected or got a role (`ocpi_partners.objects_unsent_at`).
 */
async function markPublishedUnsent(now: Date): Promise<void> {
  const partners = await db
    .select()
    .from(ocpiPartners)
    .where(and(eq(ocpiPartners.status, 'connected'), isNotNull(ocpiPartners.objectsUnsentAt)));
  for (const partner of partners) {
    const { id: partnerId } = partner;
    const objects: PartnerObject[] = [];
    if (partnerMayUse(partner, 'cpo/locations')) {
      const rows = await db
        .select({
          siteId: ocpiLocationPublish.siteId,
          ocpiLocationId: ocpiLocationPublish.ocpiLocationId,
        })
        .from(ocpiLocationPublish)
        .where(and(visibleTo(partnerId), hasReceiver(partnerId, 'locations')));
      for (const { siteId, ocpiLocationId } of rows) {
        objects.push({
          partnerId,
          module: 'locations',
          objectId: ocpiLocationId ?? siteId,
          siteId,
        });
      }
    }
    if (partnerMayUse(partner, 'cpo/tariffs')) {
      const [receiver] = await db
        .select({ id: ocpiPartners.id })
        .from(ocpiPartners)
        .where(and(eq(ocpiPartners.id, partnerId), hasReceiver(partnerId, 'tariffs')));
      const version = resolvePartnerVersion(partner.version);
      const tariffs = receiver != null ? await renderPartnerTariffs(partnerId, version, now) : [];
      for (const { id } of tariffs) {
        objects.push({ partnerId, module: 'tariffs', objectId: id, siteId: null });
      }
    }
    for (let i = 0; i < objects.length; i += 500) {
      await db
        .insert(ocpiPartnerObjects)
        .values(objects.slice(i, i + 500).map((o) => ({ ...o, unsentSince: now })))
        .onConflictDoUpdate({
          target: KEY,
          set: { unsentSince: now, removalSince: null, attempts: 0, triedAt: null },
        });
    }
    // Marked again meanwhile: the next sweep takes it.
    await db
      .update(ocpiPartners)
      .set({ objectsUnsentAt: null })
      .where(
        and(
          eq(ocpiPartners.id, partnerId),
          // A Date holds milliseconds, the column microseconds.
          sql`date_trunc('milliseconds', ${ocpiPartners.objectsUnsentAt}) = ${partner.objectsUnsentAt}`,
        ),
      );
    logger.info({ partnerId, objects: objects.length }, 'Everything published goes out again');
  }
}

/** An object to send or to remove at a partner now. */
export interface DueObject extends PartnerObject {
  removed: boolean;
}

/**
 * The objects partners miss now: changed but not taken, or held although no
 * longer published to them. Only for a connected partner with a role for the
 * module, and when due: an hour after the last try, then twice as long each
 * time, at most a day. Marks them tried and gives up old removals.
 */
export async function claimDueObjects(now: Date): Promise<DueObject[]> {
  await markPublishedUnsent(now);
  const givenUp = await db
    .delete(ocpiPartnerObjects)
    .where(
      lt(
        ocpiPartnerObjects.removalSince,
        new Date(now.getTime() - GIVE_UP_DAYS * 24 * 60 * 60_000),
      ),
    )
    .returning({ partnerId: ocpiPartnerObjects.partnerId, objectId: ocpiPartnerObjects.objectId });
  if (givenUp.length > 0) {
    logger.warn(
      { objects: givenUp },
      'Partners never took the removal of these objects; giving up',
    );
  }

  // The site that publishes a location's id to the partner now.
  const publishedBy = sql<string | null>`(
    SELECT l.site_id FROM ocpi_location_publish l
    WHERE ${ocpiPartnerObjects.module} = 'locations' AND l.is_published
      AND COALESCE(l.ocpi_location_id, l.site_id) = ${ocpiPartnerObjects.objectId}
      AND (l.publish_to_all OR EXISTS (
        SELECT 1 FROM ocpi_location_publish_partners lp
        WHERE lp.location_publish_id = l.id AND lp.partner_id = ${ocpiPartnerObjects.partnerId}))
    LIMIT 1)`;
  const rows = await db
    .select({
      partnerId: ocpiPartnerObjects.partnerId,
      module: ocpiPartnerObjects.module,
      objectId: ocpiPartnerObjects.objectId,
      siteId: ocpiPartnerObjects.siteId,
      unsentSince: ocpiPartnerObjects.unsentSince,
      publishedBy,
      version: ocpiPartners.version,
      status: ocpiPartners.status,
      approvedRoles: ocpiPartners.approvedRoles,
    })
    .from(ocpiPartnerObjects)
    .innerJoin(ocpiPartners, eq(ocpiPartners.id, ocpiPartnerObjects.partnerId))
    .where(
      and(
        eq(ocpiPartners.status, 'connected'),
        lt(ocpiPartnerObjects.createdAt, new Date(now.getTime() - SETTLE_MS)),
        sql`(${ocpiPartnerObjects.triedAt} IS NULL OR ${ocpiPartnerObjects.triedAt}
          < ${now}::timestamptz - LEAST(interval '1 hour' * power(2, LEAST(${ocpiPartnerObjects.attempts}, 10) - 1), interval '1 day'))`,
        sql`(${ocpiPartnerObjects.module} = 'tariffs' OR ${ocpiPartnerObjects.unsentSince} IS NOT NULL
          OR ${publishedBy} IS NULL)`,
      ),
    )
    .orderBy(
      sql`${ocpiPartnerObjects.triedAt} ASC NULLS FIRST`,
      asc(ocpiPartnerObjects.createdAt),
      ...KEY,
    );

  const publishedTariffs = new Map<string, Set<string>>();
  const taken = new Map<string, number>();
  const due: DueObject[] = [];
  for (const row of rows) {
    if (due.length >= SWEEP_BATCH) break;
    const { partnerId, objectId } = row;
    const module = row.module as PartnerObject['module'];
    const already = taken.get(partnerId) ?? 0;
    if (already >= SWEEP_BATCH_PER_PARTNER || !partnerMayUse(row, `cpo/${module}`)) continue;
    let published = row.publishedBy != null;
    if (module === 'tariffs') {
      // What a partner sees is decided in code (own and global mappings, an id
      // per charging kind, inactive tariffs).
      let ids = publishedTariffs.get(partnerId);
      if (ids == null) {
        const version = resolvePartnerVersion(row.version);
        ids = new Set((await renderPartnerTariffs(partnerId, version, now)).map((t) => t.id));
        publishedTariffs.set(partnerId, ids);
      }
      published = ids.has(objectId);
    }
    if (published && row.unsentSince == null) continue;
    taken.set(partnerId, already + 1);
    due.push({
      partnerId,
      module,
      objectId,
      siteId: row.publishedBy ?? row.siteId,
      removed: !published,
    });
  }
  for (const removed of [true, false]) {
    const claimed = due.filter((d) => d.removed === removed);
    if (claimed.length === 0) continue;
    await db
      .update(ocpiPartnerObjects)
      .set({
        triedAt: now,
        attempts: sql`${ocpiPartnerObjects.attempts} + 1`,
        ...(removed
          ? {
              removalSince: sql`COALESCE(${ocpiPartnerObjects.removalSince}, ${now}::timestamptz)`,
              unsentSince: null,
            }
          : { removalSince: null }),
      })
      .where(or(...claimed.map(isObject)));
  }
  return due;
}
