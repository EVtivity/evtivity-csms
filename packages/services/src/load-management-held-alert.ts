// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import {
  client,
  claimHeldStationAlerts,
  LOAD_HELD_ALERT_MINUTES,
  recordUnboundBreach,
  type UnboundBreachRecord,
} from '@evtivity/database';
import { dispatchSystemNotification, type ServiceLogger } from '@evtivity/lib';

/** System event sent when load management holds a charging station it cannot bound too long. */
export const LOAD_MANAGEMENT_HELD_EVENT = 'loadManagement.StationHeldCharging';

/**
 * Tells the operators with `loadManagement:write` and access to the site about
 * every charging station of the site load management has held for
 * LOAD_HELD_ALERT_MINUTES (safety spec I10), once per held period (claimed on
 * the station row). Fail-open: a failure is logged and the cycle goes on.
 */
export async function alertHeldStations(
  siteId: string,
  log: ServiceLogger,
  templatesDirs: string[],
  now: Date,
): Promise<number> {
  let claimed: Awaited<ReturnType<typeof claimHeldStationAlerts>> = [];
  try {
    claimed = await claimHeldStationAlerts(
      client,
      siteId,
      new Date(now.getTime() - LOAD_HELD_ALERT_MINUTES * 60_000),
      now,
    );
  } catch (err: unknown) {
    log.warn({ err, siteId }, 'Held charging station alerts not claimed');
    return 0;
  }
  for (const station of claimed) {
    await notifyHeldStation(
      siteId,
      station.id,
      station.stationId,
      station.heldSince,
      null,
      log,
      templatesDirs,
    );
  }
  return claimed.length;
}

async function notifyHeldStation(
  siteId: string,
  stationDbId: string,
  stationId: string,
  heldSince: Date | string,
  breachNode: string | null,
  log: ServiceLogger,
  templatesDirs: string[],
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
      heldSince:
        heldSince instanceof Date ? heldSince.toISOString() : new Date(heldSince).toISOString(),
      minutes: LOAD_HELD_ALERT_MINUTES,
      ...(breachNode != null ? { breachNode } : {}),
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
    log.warn({ err, siteId, stationDbId }, 'Held charging station alert not sent');
  }
}

/**
 * Records the site's unavoidable breach (I1) and tells the operators at once
 * about every station that joined it, naming the node, with the held station
 * event. Fail-open: a failure is logged and the cycle goes on.
 */
export async function recordAndAlertUnboundBreach(
  siteId: string,
  nodes: readonly UnboundBreachRecord[],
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
  let rows: Array<{ id: string; station_id: string; load_held_since: Date | string | null }> = [];
  try {
    rows = await client<typeof rows>`
      SELECT id, station_id, load_held_since FROM charging_stations WHERE id = ANY(${joined})
    `;
  } catch (err: unknown) {
    log.warn({ err, siteId }, 'Unavoidable load breach stations not read, no alert sent');
    return;
  }
  for (const row of rows) {
    const node = nodes.find((n) => n.stationDbIds.includes(row.id));
    await notifyHeldStation(
      siteId,
      row.id,
      row.station_id,
      row.load_held_since ?? now,
      node?.nodeName ?? '',
      log,
      [...templatesDirs],
    );
  }
}
