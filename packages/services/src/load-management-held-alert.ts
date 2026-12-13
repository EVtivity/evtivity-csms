// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client, recordUnboundBreach } from '@evtivity/database';
import { dispatchSystemNotification, type ServiceLogger } from '@evtivity/lib';
import type {
  UnboundBreachNode,
  UnboundBreachReason,
} from '@evtivity/load-rules/load-management-rules';

/** System event sent when stations load management cannot bound put a node over its limit. */
export const LOAD_MANAGEMENT_HELD_EVENT = 'loadManagement.StationHeldCharging';

async function notifyUnboundStation(
  siteId: string,
  stationDbId: string,
  stationId: string,
  breachNode: string,
  log: ServiceLogger,
  templatesDirs: string[],
  breachReason: UnboundBreachReason | null,
): Promise<void> {
  try {
    const [site] = await client`SELECT name FROM sites WHERE id = ${siteId}`;
    const recipients = await client`
      SELECT u.id, u.email, u.phone, u.first_name, u.last_name, u.language, u.timezone
      FROM users u
      WHERE u.is_active
        AND EXISTS (SELECT 1 FROM user_permissions p
          WHERE p.user_id = u.id AND p.permission = 'loadManagement:write')
        AND (u.has_all_site_access
          OR EXISTS (SELECT 1 FROM user_site_assignments a
            WHERE a.user_id = u.id AND a.site_id = ${siteId}))
      ORDER BY u.id
    `;
    const variables = {
      stationId,
      siteName: (site?.['name'] as string | null) ?? '',
      breachNode,
      // The alert names why load management cannot bound the station.
      ...(breachReason === 'foreign_profile' ? { breachForeignProfile: true } : {}),
    };
    for (const user of recipients) {
      await dispatchSystemNotification(
        client,
        LOAD_MANAGEMENT_HELD_EVENT,
        {
          email: user['email'] as string,
          phone: (user['phone'] as string | null) ?? undefined,
          firstName: (user['first_name'] as string | null) ?? undefined,
          lastName: (user['last_name'] as string | null) ?? undefined,
          language: user['language'] as string,
          timezone: user['timezone'] as string,
          userId: user['id'] as string,
        },
        variables,
        templatesDirs,
      );
    }
  } catch (err: unknown) {
    log.warn({ err, siteId, stationDbId }, 'Unbound station alert not sent');
  }
}

/**
 * Records the site's unavoidable breach (I1) and tells the operators at once
 * about every station that joined it, naming the node and why the station is
 * unbound. Fail-open: a failure is logged and the cycle goes on.
 */
export async function recordAndAlertUnboundBreach(
  siteId: string,
  nodes: readonly UnboundBreachNode[],
  log: ServiceLogger,
  templatesDirs: readonly string[] | undefined,
  now: Date,
): Promise<void> {
  let joined: string[];
  try {
    joined = await recordUnboundBreach(client, siteId, nodes, now);
  } catch (err: unknown) {
    log.warn({ err, siteId }, 'Unavoidable load breach not recorded');
    return;
  }
  if (joined.length === 0) return;
  log.error({ siteId, nodes }, 'Stations load management cannot bound put a node over its limit');
  if (templatesDirs == null) return;
  let rows: Array<{ id: string; station_id: string }> = [];
  try {
    rows = await client<typeof rows>`
      SELECT id, station_id FROM charging_stations WHERE id = ANY(${joined})
    `;
  } catch (err: unknown) {
    log.warn({ err, siteId }, 'Unavoidable load breach stations not read, no alert sent');
    return;
  }
  for (const row of rows) {
    const node = nodes.find((n) => n.stationDbIds.includes(row.id));
    await notifyUnboundStation(
      siteId,
      row.id,
      row.station_id,
      node?.nodeName ?? '',
      log,
      [...templatesDirs],
      node?.reasons?.[row.id] ?? null,
    );
  }
}
