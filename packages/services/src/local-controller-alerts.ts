// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { client } from '@evtivity/database';
import { dispatchSystemNotification, type ServiceLogger } from '@evtivity/lib';
import { maySeeSite, readOperatorRecipients } from './operator-recipients.js';

/** System event: a Local Controller's server certificate expires in 30, 14 or 7 days. */
export const LOCAL_CONTROLLER_CERTIFICATE_EXPIRING_EVENT = 'localController.CertificateExpiring';

/** System event: a station that is not a registered Local Controller reported itself as one. */
export const LOCAL_CONTROLLER_UNREGISTERED_EVENT = 'localController.Unregistered';

/** System event: a Local Controller's own connection dropped; its members' offline notices are grouped into it. */
export const LOCAL_CONTROLLER_OFFLINE_EVENT = 'localController.Offline';

/** System event: a Local Controller whose offline alert went out is connected again, once per recovery. */
export const LOCAL_CONTROLLER_ONLINE_EVENT = 'localController.Online';

/** System event: a setup code was used on a controller that signed in with a certificate. */
export const LOCAL_CONTROLLER_SETUP_CODE_USED_EVENT = 'localController.SetupCodeUsed';

export type LocalControllerAlertEvent =
  | typeof LOCAL_CONTROLLER_SETUP_CODE_USED_EVENT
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
    const recipients = (await readOperatorRecipients(client, 'stations:write')).filter((user) =>
      maySeeSite(user, place.site_id),
    );
    for (const recipient of recipients) {
      await dispatchSystemNotification(
        client,
        event,
        recipient,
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
