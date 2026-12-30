// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { LC_CERTIFICATE_CUSTOM_DATA } from '../services/pki/lc-certificate.js';
import type postgres from 'postgres';
import { clearControllerRateUnits, isLocalControllerEnabled } from '@evtivity/database';
import type { Logger } from '@evtivity/lib';
import {
  parseHeldMessages,
  parseQueuedMessages,
  parseZoneStatus,
} from '@evtivity/lib/local-controller';
import { zoneWithinBudget } from '@evtivity/load-rules/load-management-zone';
import {
  localControllerFunctionsValue,
  parseLocalControllerFunctions,
} from '@evtivity/lib/local-controller-functions';
import {
  refreshLocalControllerReport,
  sendConfiguredFunctions,
  sendMemberList,
  sendStationCertificateOrganization,
  stationCertificateOrganizationToSend,
  type SendCommand,
} from '@evtivity/services/local-controller-sync';

/**
 * OCPP server side of Local Controllers (plan 2026-12-12, section 8). A
 * controller is a charging_stations row of kind 'local_controller'; its own
 * connection is an OCPP 2.1 connection like a station's.
 */

/** Whether NotifyReport data names the LocalController component ([P2A] 3.2.39). */
export function reportsLocalController(reportData: readonly Record<string, unknown>[]): boolean {
  return reportData.some((entry) => {
    const component = entry['component'] as { name?: unknown } | undefined;
    return component?.name === 'LocalController';
  });
}

/**
 * Flags a station row that is not a registered Local Controller and reported
 * the LocalController component, once. Its next BootNotification is Rejected
 * (boot-status.ts) and the station page tells the operator. A station whose
 * flag an operator cleared is never flagged again. True when this call set
 * the flag.
 */
export async function flagUnregisteredLocalController(
  sql: postgres.Sql,
  stationUuid: string,
): Promise<boolean> {
  // With Local Controllers off, such a station stays an ordinary station.
  if (!(await isLocalControllerEnabled())) return false;
  const rows = await sql`
    UPDATE charging_stations
    SET local_controller_reported_at = now(), updated_at = now()
    WHERE id = ${stationUuid} AND kind = 'station' AND local_controller_reported_at IS NULL
      AND local_controller_flag_cleared_at IS NULL
    RETURNING id
  `;
  if (rows.length === 0) return false;
  await sql`
    INSERT INTO connection_logs (station_id, event, metadata)
    VALUES (${stationUuid}, 'local_controller_unregistered',
      ${sql.json({ reason: 'Reported a LocalController component without being registered as one' })})
  `;
  return true;
}

/**
 * After an Accepted BootNotification on a controller's own connection: read
 * its own variables (URL, ports, functions, the LCCertificate customization),
 * set its functions when they differ from the configured ones (F69), set its
 * station certificate organization when it differs from the configured one
 * (A00.FR.404; an older build without the variable gets none), and send its
 * member list. Fail-open (P9): a controller that does not answer
 * keeps its stored list, admits only that list, and gets both again at its
 * next boot or membership change.
 */
export async function syncLocalControllerAfterBoot(
  sql: postgres.Sql,
  send: SendCommand,
  stationUuid: string,
  stationOcppId: string,
  logger: Logger,
): Promise<void> {
  if (!(await isLocalControllerEnabled())) return;
  const [row] = await sql`
    SELECT cs.onboarding_status, lc.configured_functions, lc.configured_cso_name,
           lc.other_certificate_enabled,
           -- Set up with a code, and it has asked for no certificate since: its host may be a new one.
           lc.setup_redeemed_at IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM station_certificates sc
             WHERE sc.station_id = cs.id AND sc.certificate_type = 'LCCertificate'
               AND sc.status = 'active' AND sc.created_at > lc.setup_redeemed_at
           ) AS new_host
    FROM charging_stations cs
    JOIN local_controllers lc ON lc.station_id = cs.id
    WHERE cs.id = ${stationUuid} AND cs.kind = 'local_controller'
  `;
  if (row == null || row['onboarding_status'] !== 'accepted') return;
  // First, so that it holds when the rest breaks off: the worker sends the list of authorities again
  // (services controller-trust.ts). A controller that was at another CSMS lets no charger in by its
  // certificate before that. Without its lease a list on its way counts for nothing.
  await sql`
    UPDATE local_controllers
    SET station_trust_hash = NULL, station_trust_refused = false,
        station_trust_lease_until = NULL, updated_at = now()
    WHERE station_id = ${stationUuid}
  `;
  const report = await refreshLocalControllerReport(send, stationUuid, stationOcppId, logger);
  const configured = row['configured_functions'] as string;
  // Compared as sets: the controller may list them in another order.
  const reported = localControllerFunctionsValue(
    parseLocalControllerFunctions(report?.functions ?? null),
  );
  if (report != null && reported !== configured) {
    await sendConfiguredFunctions(send, stationUuid, stationOcppId, configured, logger);
  }
  const csoName = stationCertificateOrganizationToSend(
    row['configured_cso_name'] as string | null,
    report,
  );
  if (csoName != null) {
    await sendStationCertificateOrganization(send, stationUuid, stationOcppId, csoName, logger);
  }
  await sendMemberList(send, stationUuid, logger);
  // It asked for its server certificate right after its boot, before this report said that it can,
  // so the request was refused (sign-certificate.handler.ts). It would ask again a day later.
  const refused = row['other_certificate_enabled'] !== true;
  if (report?.otherCertificateEnabled === true && (refused || row['new_host'] === true)) {
    await askForServerCertificate(send, stationOcppId, logger);
  }
  // A restarted controller may run no zone configuration: the next load management
  // cycle sends it again (plan 7.6).
  await sql`
    UPDATE local_controllers
    SET zone_config_hash = NULL, updated_at = now()
    WHERE station_id = ${stationUuid}
  `;
  // Its zone budget goes out in A only: a unit stored from an earlier refusal is dropped.
  await clearControllerRateUnits(sql, stationUuid);
}

/** Fail-open (P9): the controller asks by itself later, and the operator can on its page. */
async function askForServerCertificate(
  send: SendCommand,
  stationOcppId: string,
  logger: Logger,
): Promise<void> {
  try {
    const { error, response } = await send(stationOcppId, 'TriggerMessage', {
      requestedMessage: 'SignChargingStationCertificate',
      customData: { ...LC_CERTIFICATE_CUSTOM_DATA },
    });
    logger.info({ stationId: stationOcppId, error, response }, 'LCCertificate request triggered');
  } catch (err) {
    logger.warn({ err, stationId: stationOcppId }, 'LCCertificate request not triggered');
  }
}

/**
 * A ZoneStatus report on a controller's own connection (plan 7.6, safety spec
 * 10.6): stored as the latest status the load management cycle counts the
 * zone by. A report that does not parse is Rejected and clears the stored
 * status, so the zone counts at its panel capacity (fail closed).
 */
export async function recordZoneStatus(
  sql: postgres.Sql,
  stationUuid: string | null,
  data: unknown,
  logger: Logger,
): Promise<'Accepted' | 'Rejected'> {
  if (stationUuid == null) return 'Rejected';
  const status = parseZoneStatus(data);
  const rows = await sql`
    UPDATE local_controllers lc
    SET zone_status = ${status == null ? null : sql.json(status)},
        zone_status_at = ${status == null ? null : sql`now()`}, updated_at = now()
    FROM charging_stations cs
    WHERE lc.station_id = ${stationUuid} AND cs.id = lc.station_id
      AND cs.kind = 'local_controller'
    RETURNING lc.station_id
  `;
  if (rows.length === 0 || status == null) {
    if (status == null) logger.warn({ localControllerId: stationUuid }, 'Zone status not valid');
    return 'Rejected';
  }
  const { budgetKw, counted } = status;
  if (!zoneWithinBudget(status)) {
    logger.warn(
      { localControllerId: stationUuid, budgetKw, countedKw: counted?.most ?? null },
      counted == null
        ? 'Local controller zone not bound, counted at its panel capacity'
        : 'Local controller zone not bound, counted above its budget',
    );
  }
  return 'Accepted';
}

/**
 * A HeldMessages report on a controller's own connection (controller E13):
 * the TransactionEvents it keeps after repeated CSMS refusals, per member.
 * Stored as the latest snapshot (the report's own shape) for the controller page. Accepted only from a
 * registered controller while Local Controllers are on; a report that is not
 * valid is Rejected and changes nothing.
 */
export async function recordHeldMessages(
  sql: postgres.Sql,
  stationUuid: string | null,
  data: unknown,
  logger: Logger,
): Promise<'Accepted' | 'Rejected'> {
  if (stationUuid == null || !(await isLocalControllerEnabled())) return 'Rejected';
  const held = parseHeldMessages(data);
  const queued = parseQueuedMessages(data);
  if (held == null || queued == null) return 'Rejected';
  const rows = await sql`
    UPDATE local_controllers lc
    SET held_messages = ${sql.json({ schemaVersion: 1, held, queued })},
        held_messages_at = now(), updated_at = now()
    FROM charging_stations cs
    WHERE lc.station_id = ${stationUuid} AND cs.id = lc.station_id
      AND cs.kind = 'local_controller'
    RETURNING lc.station_id
  `;
  if (rows.length === 0) return 'Rejected';
  const total = held.reduce((sum, entry) => sum + entry.count, 0);
  if (total > 0) {
    logger.warn(
      { localControllerId: stationUuid, held: total, members: held.length },
      'Local controller holds TransactionEvents the CSMS refused; retry them from the controller page',
    );
  }
  return 'Accepted';
}
