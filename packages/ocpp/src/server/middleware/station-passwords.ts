// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The passwords of a station at its sign-in: the one it uses and the ones it may hold.
// The other writer is
// @evtivity/services/station-security-state.

import type postgres from 'postgres';

/** Why an OCPP 2.x station boots, when it did restart. Triggered and Unknown say nothing. */
const RESTARTS = new Set([
  'ApplicationReset',
  'FirmwareUpdate',
  'LocalReset',
  'PowerUp',
  'RemoteReset',
  'ScheduledReset',
  'Watchdog',
]);

/**
 * A station that restarted and signed in with the old password again has not taken a new one: from
 * here on the 24 hours of `dropStalePasswords` count. The sign-in comes before the BootNotification
 * of the same start. The restart is known by the reason of a 2.x station, or by a Reset of the CSMS
 * that the station accepted after the last offer and before this connection. Else it proves nothing:
 * a 1.6 station gives no reason, and many send a BootNotification at every reconnect. The same while
 * a change runs.
 */
export async function noteStationRestart(
  sql: postgres.Sql,
  stationDbId: string,
  reason: string | null,
): Promise<void> {
  const reported = reason != null && RESTARTS.has(reason);
  await sql`
    UPDATE station_security_changes ssc SET old_password_restart_at = now()
    WHERE ssc.station_id = ${stationDbId} AND ssc.old_password_used_at IS NOT NULL
      AND (ssc.old_password_restart_at IS NULL
        OR ssc.old_password_restart_at < ssc.old_password_used_at)
      AND (ssc.claimed_until IS NULL OR ssc.claimed_until <= now())
      AND (${reported} OR EXISTS (
        SELECT 1 FROM ocpp_message_logs reset
        JOIN charging_stations cs ON cs.id = reset.station_id
        WHERE reset.station_id = ssc.station_id AND reset.action = 'Reset'
          AND reset.direction = 'inbound' AND reset.message_type = 3
          AND reset.payload ->> 'status' = 'Accepted'
          AND reset.created_at > ssc.last_offered_at AND reset.created_at < cs.connected_at
      ))
  `;
}

export type PasswordConfirmation =
  | { confirmed: true }
  /** Replaced since this sign-in read the passwords: these count now. */
  | { confirmed: false; accepted: string[] };

/**
 * Whether the password that a sign-in has proven still counts, asked under the lock of the station
 * row: a setup code may have replaced every password since the sign-in read them. The station has
 * signed in with it then, so it is the one in use, and the ones offered before it go. One offered
 * after it stays: its answer or the restart it needs may still come.
 */
export async function confirmStationPassword(
  sql: postgres.Sql,
  stationDbId: string,
  usedHash: string,
  mayBeOffered: boolean,
): Promise<PasswordConfirmation> {
  if (!mayBeOffered) {
    const [station] = await sql<{ basic_auth_password_hash: string | null }[]>`
      SELECT basic_auth_password_hash FROM charging_stations
      WHERE id = ${stationDbId} FOR NO KEY UPDATE
    `;
    if (station?.basic_auth_password_hash === usedHash) return { confirmed: true };
  }
  return sql.begin(async (tx) => {
    const [station] = await tx<{ basic_auth_password_hash: string | null }[]>`
      SELECT basic_auth_password_hash FROM charging_stations
      WHERE id = ${stationDbId} FOR NO KEY UPDATE
    `;
    const [change] = await tx<{ offered: string[]; running: boolean }[]>`
      SELECT offered_password_hashes AS offered, COALESCE(claimed_until > now(), false) AS running
      FROM station_security_changes WHERE station_id = ${stationDbId} FOR UPDATE
    `;
    const inUse = station?.basic_auth_password_hash ?? null;
    const offered = change?.offered ?? [];
    const position = offered.indexOf(usedHash);
    if (inUse !== usedHash && position === -1) {
      return { confirmed: false, accepted: [...(inUse == null ? [] : [inUse]), ...offered] };
    }
    if (inUse !== usedHash) {
      await tx`
        UPDATE charging_stations SET basic_auth_password_hash = ${usedHash}, updated_at = now()
        WHERE id = ${stationDbId}
      `;
    }
    const left = inUse === usedHash ? offered : offered.slice(position + 1);
    if (offered.length === 0) return { confirmed: true };
    // While a change runs, a password may still be on its way to the station: this sign-in does not
    // show that the station stays with this one.
    await tx`
      UPDATE station_security_changes
      SET offered_password_hashes = ${left}::text[],
        offered_since = CASE WHEN ${left.length > 0} THEN offered_since END,
        old_password_used_at = CASE WHEN ${left.length > 0 && change?.running === false}
          THEN COALESCE(CASE WHEN ${inUse === usedHash} THEN old_password_used_at END, now()) END,
        password_after_restart = password_after_restart AND ${left.length > 0},
        updated_at = now()
      WHERE station_id = ${stationDbId}
    `;
    return { confirmed: true };
  });
}
