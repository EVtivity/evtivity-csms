// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';
import {
  dispatchSystemNotification,
  roleCeilings,
  withinRoleCeilings,
  type ServiceLogger,
} from '@evtivity/lib';
import { FINANCE_ROLE_NAME } from '@evtivity/lib/user-access-scope';

/** System event: a Local Controller's server certificate expires in 30, 14 or 7 days. */
export const LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT = 'localController.CertificateExpiring';

/** System event: a station that is not a registered Local Controller reported itself as one. */
export const LOCAL_CONTROLLER_UNREGISTERED_EVENT = 'localController.Unregistered';

/** System event: a Local Controller's own connection dropped; its members' offline notices are grouped into it. */
export const LOCAL_CONTROLLER_OFFLINE_EVENT = 'localController.Offline';

/** System event: a Local Controller whose offline alert went out is connected again, once per recovery. */
export const LOCAL_CONTROLLER_ONLINE_EVENT = 'localController.Online';

export type LocalControllerAlertEvent =
  | typeof LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT
  | typeof LOCAL_CONTROLLER_UNREGISTERED_EVENT
  | typeof LOCAL_CONTROLLER_OFFLINE_EVENT
  | typeof LOCAL_CONTROLLER_ONLINE_EVENT;

/**
 * Emails (and texts, per template) every active user with `stations:write`
 * within their role ceilings who may see the station's site (all-site users for a station without a
 * site). Fail-open: a failure is logged and the caller goes on.
 */
export async function notifyLocalControllerOperators(
  event: LocalControllerAlertEvent,
  stationDbId: string,
  variables: Record<string, string | number>,
  log: ServiceLogger,
  templatesDirs: readonly string[],
): Promise<number> {
  try {
    const [place] = await client<
      { station_id: string; site_id: string | null; site_name: string | null }[]
    >`
      SELECT cs.station_id, cs.site_id, si.name AS site_name
      FROM charging_stations cs LEFT JOIN sites si ON si.id = cs.site_id
      WHERE cs.id = ${stationDbId}
    `;
    if (place == null) return 0;
    const rows = await client<
      {
        id: string;
        email: string;
        phone: string | null;
        first_name: string | null;
        last_name: string | null;
        language: string;
        timezone: string;
        access_scope: string | null;
        role_name: string | null;
      }[]
    >`
      SELECT u.id, u.email, u.phone, u.first_name, u.last_name, u.language, u.timezone,
        u.access_scope, r.name AS role_name
      FROM users u
      LEFT JOIN roles r ON r.id = u.role_id
      WHERE u.is_active
        AND EXISTS (SELECT 1 FROM user_permissions p
          WHERE p.user_id = u.id AND p.permission = 'stations:write')
        AND (u.has_all_site_access
          OR EXISTS (SELECT 1 FROM user_site_assignments a
            WHERE a.user_id = u.id AND a.site_id = ${place.site_id}))
      ORDER BY u.id
    `;
    // A stored row outside the user's role ceiling (fleet user list, Finance
    // Manager list) counts for nothing, as in the API (security review AZ-I2).
    const recipients = rows.filter(
      (user) =>
        withinRoleCeilings(
          ['stations:write'],
          roleCeilings({
            fleetUser: user.access_scope === 'fleets',
            financeRole: user.role_name === FINANCE_ROLE_NAME,
          }),
        ).length > 0,
    );
    for (const user of recipients) {
      await dispatchSystemNotification(
        client,
        event,
        {
          email: user.email,
          phone: user.phone ?? undefined,
          firstName: user.first_name ?? undefined,
          lastName: user.last_name ?? undefined,
          language: user.language,
          timezone: user.timezone,
          userId: user.id,
        },
        { stationId: place.station_id, siteName: place.site_name ?? '', ...variables },
        [...templatesDirs],
      );
    }
    return recipients.length;
  } catch (err: unknown) {
    log.warn({ err, stationDbId, event }, 'Local controller alert not sent');
    return 0;
  }
}
