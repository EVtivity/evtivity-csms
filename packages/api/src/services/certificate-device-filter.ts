// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The chargers and Local Controllers a user sees on the Certificates page, filtered: its list, its
// counts, and what a batch for "all that match the filter" takes.

import { sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { client, isLocalControllerEnabled } from '@evtivity/database';
import {
  CERTIFICATE_DEVICES_SQL,
  controllerCertificates,
} from '@evtivity/services/certificate-devices';
import { containsPattern } from '../lib/like-pattern.js';
import { getUserSiteIds } from '../lib/site-access.js';

interface Filter {
  search?: string | undefined;
  siteId?: string | undefined;
}

/** The WITH clause that gives `devices`: those the user may see, filtered; null when it sees none. */
export async function devicesFor(userId: string, filter: Filter): Promise<SQL | null> {
  const siteIds = await getUserSiteIds(userId);
  if (siteIds?.length === 0) return null;
  const withControllers = await isLocalControllerEnabled();
  const controllers = withControllers ? await controllerCertificates(client) : [];
  const conditions = [
    withControllers ? sql`true` : sql`d.type = 'charger'`,
    ...(siteIds == null
      ? []
      : [
          sql`d."siteId" IN (${sql.join(
            siteIds.map((id) => sql`${id}`),
            sql`, `,
          )})`,
        ]),
    ...(filter.siteId == null ? [] : [sql`d."siteId" = ${filter.siteId}`]),
  ];
  const text = filter.search?.trim() ?? '';
  if (text !== '') {
    const pattern = containsPattern(text);
    conditions.push(
      sql`(d.name ILIKE ${pattern} OR d.model ILIKE ${pattern} OR d."siteName" ILIKE ${pattern})`,
    );
  }
  return sql`
    WITH controller_cert AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(controllers)}::text::jsonb)
        AS c(station_id text, valid_to timestamptz, renewed_at timestamptz)
    ), devices AS (
      SELECT * FROM ${sql.raw(CERTIFICATE_DEVICES_SQL)} WHERE ${sql.join(conditions, sql` AND `)}
    )`;
}
