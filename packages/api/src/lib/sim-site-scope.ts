// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { FastifyReply, FastifyRequest } from 'fastify';
import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { sims } from '@evtivity/database';
import { anySimProviderEnabled, isSimFeatureOn, readSimSettings } from './sim.js';

/**
 * The site an attachment belongs to: a final site as stored, also when it is
 * null (the station had no site then, or the site was deleted since: only
 * people with access to every site see that time), else the current site of
 * its station (security case 1032). A stored site counts without the mark too:
 * a process of the previous release writes none. The only reading of
 * `sim_attachments.site_id` for what a reply shows and for who sees it.
 */
export function attachmentSiteSql(columns: {
  siteFixed: SQL | AnyColumn;
  siteId: SQL | AnyColumn;
  /** The current site of the attachment's station; null for a terminal's. */
  stationSiteId: SQL | AnyColumn;
}): SQL<string | null> {
  const { siteFixed, siteId, stationSiteId } = columns;
  return sql<string | null>`CASE WHEN ${siteFixed} THEN ${siteId}
    ELSE COALESCE(${siteId}, ${stationSiteId}) END`;
}

function attachmentSiteOf(attachment: string, station: string): SQL<string | null> {
  return attachmentSiteSql({
    siteFixed: sql.raw(`${attachment}.site_fixed`),
    siteId: sql.raw(`${attachment}.site_id`),
    stationSiteId: sql.raw(`${station}.site_id`),
  });
}

/** The 404 body of every SIM route: unknown SIMs and SIMs out of scope look the same. */
export const SIM_NOT_FOUND = { error: 'SIM not found', code: 'SIM_NOT_FOUND' } as const;

/**
 * The SIMs a site-restricted user sees: only a SIM with an open
 * confirmed attachment to a station or a payment terminal of one of their
 * sites (features/payment-terminals.md). A terminal attachment counts by the
 * site stored on it at attach time (a site change of the terminal closes it,
 * security case 276), never the terminal's current site. Unattached SIMs,
 * SIMs with an unconfirmed attachment (a station may report another site's
 * SIM) and SIMs at unsited stations are for all-site users only. A
 * correlated condition on `sims`, for the list, the detail routes and the
 * neighbors.
 */
export function simVisibleWhere(siteIds: readonly string[]): SQL {
  return simVisibleSql(sql`${sims.id}`, siteIds);
}

/**
 * Whether a fetch time of the SIM (`sims.status_fetched_at`,
 * `sims.sessions_synced_at`) falls inside a period the SIM was
 * confirmed-attached to a station of one of the sites (attached to closed,
 * open without an end): what a site-restricted reader may see of its fetch
 * state. False for a null time. A correlated condition on `sims`. An
 * attachment counts by its own site (`attachmentSiteSql`): a station site
 * change fixes the old site, or none, on the station's rows and opens the
 * attachment again, and a payment terminal attachment stores its site at
 * attach time (security case 276).
 */
export function fetchedInSiteWindowsSql(at: SQL, siteIds: readonly string[]): SQL {
  return inSimSiteWindowsSql(sql`${sims.id}`, at, siteIds);
}

/**
 * `fetchedInSiteWindowsSql` for any SQL expression holding a SIM id (the SIM
 * audit rows' `sim_id`): whether `at` falls inside a period that SIM was
 * confirmed-attached to a station of one of the sites.
 */
export function inSimSiteWindowsSql(simIdExpr: SQL, at: SQL, siteIds: readonly string[]): SQL {
  if (siteIds.length === 0) return sql`false`;
  return sql`(${at} IS NOT NULL AND EXISTS (SELECT 1 FROM sim_attachments win_a
    LEFT JOIN charging_stations win_cs ON win_cs.id = win_a.station_id
    WHERE win_a.sim_id = ${simIdExpr} AND win_a.confirmed_at IS NOT NULL
      AND win_a.attached_at <= ${at}
      AND (win_a.detached_at IS NULL OR win_a.detached_at >= ${at})
      AND ${attachmentSiteOf('win_a', 'win_cs')} IN (${sql.join(
        siteIds.map((siteId) => sql`${siteId}`),
        sql`, `,
      )})))`;
}

/**
 * `simVisibleWhere` for any SQL expression holding a SIM id (the SIM audit
 * rows' `sim_id`): true while that SIM has an open confirmed attachment to a
 * station of one of the sites.
 */
export function simVisibleSql(simIdExpr: SQL, siteIds: readonly string[]): SQL {
  if (siteIds.length === 0) return sql`false`;
  return sql`EXISTS (SELECT 1 FROM sim_attachments vis_a
    LEFT JOIN charging_stations vis_cs ON vis_cs.id = vis_a.station_id
    WHERE vis_a.sim_id = ${simIdExpr} AND vis_a.detached_at IS NULL
      AND vis_a.confirmed_at IS NOT NULL
      AND ${attachmentSiteOf('vis_a', 'vis_cs')} IN (${sql.join(
        siteIds.map((siteId) => sql`${siteId}`),
        sql`, `,
      )}))`;
}

/**
 * The SIM pages follow the feature switches: every `/v1/sims` route answers
 * 400 SIM_FEATURE_DISABLED while the provider and the station signal reads
 * are both off, before it reads anything else. Returns false after the reply
 * was sent.
 */
export async function requireSimFeature(reply: FastifyReply): Promise<boolean> {
  if (isSimFeatureOn(await readSimSettings())) return true;
  await reply.status(400).send({
    error: 'SIM providers and station signal reads are turned off',
    code: 'SIM_FEATURE_DISABLED',
  });
  return false;
}

/**
 * `requireSimFeature` as an onRequest hook, placed after `authorize`: a
 * request without the permission is refused first, and a malformed one gets
 * the feature-off answer before its params, query and body are validated.
 */
export async function simFeatureOnRequest(
  _request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  return (await requireSimFeature(reply)) ? undefined : reply;
}

/**
 * The Dashboard SIM charts follow the provider switches only: their data
 * comes from the providers. An onRequest hook after `authorize` that answers
 * 400 SIM_PROVIDER_NOT_CONFIGURED while no SIM provider is switched on (station
 * signal reads alone count as off), before anything else is read.
 */
export async function simProviderOnRequest(
  _request: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  if (anySimProviderEnabled(await readSimSettings())) return undefined;
  await reply
    .status(400)
    .send({ error: 'No SIM provider is turned on', code: 'SIM_PROVIDER_NOT_CONFIGURED' });
  return reply;
}
