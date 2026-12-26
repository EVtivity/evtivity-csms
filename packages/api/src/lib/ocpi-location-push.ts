// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyBaseLogger } from 'fastify';
import { and, eq, or, sql } from 'drizzle-orm';
import {
  db,
  chargingStations,
  evses,
  isOperatorStation,
  isRoamingEnabled,
  ocpiLocationAudience,
  ocpiLocationPublish,
  ocpiPartnerObjects,
  pricingGroupSites,
  pricingGroupStations,
  recordRemovedOcpiEvses,
  removedOcpiEvses,
} from '@evtivity/database';
import type { OcpiLocationAudience, RemovedOcpiEvse, sites } from '@evtivity/database';
import { getPubSub } from '@evtivity/lib/pubsub-instance';

/**
 * The partners that lose a location between two publish states, under the
 * OCPI location id they know: those no longer in the audience, or all of
 * them when the location id changed. Null when nobody loses it.
 */
export function lostLocationAudience(
  before: OcpiLocationAudience | null,
  after: OcpiLocationAudience | null,
): { ocpiLocationId: string; partnerIds: string[] } | null {
  if (before == null) return null;
  const kept =
    after != null && after.ocpiLocationId === before.ocpiLocationId
      ? new Set(after.partnerIds)
      : new Set<string>();
  const partnerIds = before.partnerIds.filter((id) => !kept.has(id));
  return partnerIds.length > 0 ? { ocpiLocationId: before.ocpiLocationId, partnerIds } : null;
}

async function publishOcpiPush(
  payload: Record<string, unknown>,
  logger?: FastifyBaseLogger,
): Promise<void> {
  try {
    if (!(await isRoamingEnabled())) return;
    await getPubSub().publish('ocpi_push', JSON.stringify(payload));
  } catch (err) {
    logger?.warn({ err, type: payload['type'] }, 'OCPI push publish failed');
  }
}

/**
 * Asks the OCPI server to push a site's location to its partners, and the
 * location with every EVSE REMOVED to the partners in `removed` (OCPI 8.1).
 * Fail-open: the change is stored, and pull partners see it on their next GET.
 */
export async function publishOcpiLocationPush(
  siteId: string,
  removed: { ocpiLocationId: string; partnerIds: string[] } | null,
  logger?: FastifyBaseLogger,
): Promise<void> {
  await publishOcpiPush(
    { type: 'location', siteId, ...(removed != null ? { removed } : {}) },
    logger,
  );
}

/** The published sites a pricing group prices by assignment, its own or a station's. */
export async function publishedSitesOfPricingGroup(pricingGroupId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ siteId: ocpiLocationPublish.siteId })
    .from(ocpiLocationPublish)
    .leftJoin(pricingGroupSites, eq(pricingGroupSites.siteId, ocpiLocationPublish.siteId))
    .leftJoin(
      chargingStations,
      and(eq(chargingStations.siteId, ocpiLocationPublish.siteId), isOperatorStation()),
    )
    .leftJoin(pricingGroupStations, eq(pricingGroupStations.stationId, chargingStations.id))
    .where(
      and(
        eq(ocpiLocationPublish.isPublished, true),
        or(
          eq(pricingGroupSites.pricingGroupId, pricingGroupId),
          eq(pricingGroupStations.pricingGroupId, pricingGroupId),
        ),
      ),
    );
  return rows.map((r) => r.siteId);
}

/**
 * A station moved from one site to another. Its EVSEs are recorded as
 * removed from the site it left (served there as REMOVED, OCPI 8.1), and
 * both locations are pushed: the old one with the EVSEs REMOVED, the new one
 * with them live. Fail-open: the move is stored, and pull partners see both
 * locations on their next GET.
 */
export async function publishOcpiStationSiteMove(
  stationId: string,
  fromSiteId: string | null,
  toSiteId: string | null,
  logger?: FastifyBaseLogger,
): Promise<void> {
  if (fromSiteId === toSiteId) return;
  if (fromSiteId != null) {
    try {
      const rows = await db
        .select({ id: evses.id })
        .from(evses)
        .where(eq(evses.stationId, stationId));
      await recordRemovedOcpiEvses(
        fromSiteId,
        rows.map((r) => r.id),
      );
    } catch (err) {
      logger?.warn({ err, stationId }, 'Recording EVSEs removed from the old site failed');
    }
    await publishOcpiLocationPush(fromSiteId, null, logger);
  }
  if (toSiteId != null) await publishOcpiLocationPush(toSiteId, null, logger);
}

/** What the OCPI server needs to render a deleted site's location as REMOVED. */
export interface DeletedSiteLocation {
  siteId: string;
  /** Who sees it now, under its OCPI location id; null: it is not published any more. */
  audience: { ocpiLocationId: string; partnerIds: string[] } | null;
  site: Pick<
    typeof sites.$inferSelect,
    | 'id'
    | 'name'
    | 'address'
    | 'city'
    | 'state'
    | 'postalCode'
    | 'country'
    | 'latitude'
    | 'longitude'
    | 'timezone'
    | 'contactName'
    | 'contactIsPublic'
    | 'hoursOfOperation'
    | 'updatedAt'
  >;
  removedEvses: RemovedOcpiEvse[];
}

/** The locations partners hold of a site, under whatever id. */
const heldLocationsOf = (siteId: string) =>
  and(eq(ocpiPartnerObjects.module, 'locations'), eq(ocpiPartnerObjects.siteId, siteId));

/**
 * Captures a site's published location before the site is deleted: the
 * delete cascades its publish row and its removed EVSEs, so the OCPI server
 * could not render it afterwards. Also for a site unpublished earlier whose
 * removal a partner has not taken yet. Null when no partner has the location
 * (or no EVSE was published there within the retention period). Fail-open: a
 * failed read only skips the push.
 */
export async function captureDeletedSiteLocation(
  site: typeof sites.$inferSelect,
  logger?: FastifyBaseLogger,
): Promise<DeletedSiteLocation | null> {
  try {
    const seen = (await isRoamingEnabled()) ? await ocpiLocationAudience(site.id) : null;
    const audience = seen != null && seen.partnerIds.length > 0 ? seen : null;
    if (audience == null) {
      const [held] = await db
        .select({ partnerId: ocpiPartnerObjects.partnerId })
        .from(ocpiPartnerObjects)
        .where(heldLocationsOf(site.id))
        .limit(1);
      if (held == null) return null;
    }
    const removed = await removedOcpiEvses([site.id]);
    if (removed.length === 0) return null;
    return {
      siteId: site.id,
      audience:
        audience == null
          ? null
          : { ocpiLocationId: audience.ocpiLocationId, partnerIds: audience.partnerIds },
      site: {
        id: site.id,
        name: site.name,
        address: site.address,
        city: site.city,
        state: site.state,
        postalCode: site.postalCode,
        country: site.country,
        latitude: site.latitude,
        longitude: site.longitude,
        timezone: site.timezone,
        contactName: site.contactName,
        contactIsPublic: site.contactIsPublic,
        hoursOfOperation: site.hoursOfOperation,
        updatedAt: site.updatedAt,
      },
      removedEvses: removed,
    };
  } catch (err) {
    logger?.warn({ err, siteId: site.id }, 'Capturing the OCPI location of a deleted site failed');
    return null;
  }
}

/**
 * Keeps the captured location with every partner that holds it, in the
 * transaction that deletes the site: the OCPI server's sweep removes it at a
 * partner that cannot be reached now, or when the message below is lost. A
 * removal that waits already keeps its age.
 */
export async function keepDeletedSiteLocation(
  executor: Pick<typeof db, 'update'>,
  { siteId, site, removedEvses }: DeletedSiteLocation,
): Promise<void> {
  await executor
    .update(ocpiPartnerObjects)
    .set({
      deletedSite: { site, removedEvses },
      removalSince: sql`COALESCE(${ocpiPartnerObjects.removalSince}, now())`,
      unsentSince: null,
    })
    .where(heldLocationsOf(siteId));
}

/**
 * Asks the OCPI server to push a deleted site's location, every EVSE
 * REMOVED, to the partners that saw it (OCPI 8.1: a Location is removed by
 * setting its EVSEs to REMOVED). Partners it was hidden from earlier get it
 * from the sweep. Fail-open.
 */
export async function publishOcpiDeletedSiteLocation(
  { siteId, audience, site, removedEvses }: DeletedSiteLocation,
  logger?: FastifyBaseLogger,
): Promise<void> {
  if (audience == null) return;
  await publishOcpiPush(
    { type: 'location', siteId, removed: audience, deletedSite: { site, removedEvses } },
    logger,
  );
}
