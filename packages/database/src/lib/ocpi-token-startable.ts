// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The session start check of `resolveOcpiTokenOwner` (ocpi-token-owner.ts), on
// the caller's connection and with no other runtime import, so the OCPP
// projection (and its tests on a mocked client) can run it.

import type postgres from 'postgres';

/**
 * How long a partner's START_SESSION binds the token it carries to the station
 * it was sent to: the station's Authorize and its transaction start arrive
 * well within it.
 */
export const OCPI_START_CONTEXT_MINUTES = 15;

/**
 * The condition every partner token lookup carries: roaming is on and the
 * number is none of ours. A number one of our own RFID cards holds (in any
 * letter case, active or not) or one of our driver ids never belongs to a
 * partner, as Authorize looks at them before it looks at partner tokens
 * (features/ocpi.md, "Whose session it is"). Read from the database, not a
 * cache, so switching roaming off ends it at once.
 */
export function ocpiTokenMayApply(sql: postgres.Sql, tokenUid: string): ReturnType<postgres.Sql> {
  return sql`
    EXISTS (SELECT 1 FROM settings WHERE key = 'roaming.enabled' AND value = 'true'::jsonb)
    AND NOT EXISTS (SELECT 1 FROM driver_tokens WHERE lower(id_token) = lower(${tokenUid}))
    AND NOT EXISTS (SELECT 1 FROM drivers WHERE id = ${tokenUid})
  `;
}

/** Whether a number is one of ours: an own RFID card (any letter case or status) or a driver id. */
export async function isOwnTokenNumber(tokenUid: string, sql: postgres.Sql): Promise<boolean> {
  const rows = await sql`
    SELECT 1 AS own
    WHERE EXISTS (SELECT 1 FROM driver_tokens WHERE lower(id_token) = lower(${tokenUid}))
       OR EXISTS (SELECT 1 FROM drivers WHERE id = ${tokenUid})
  `;
  return rows.length > 0;
}

/**
 * Whether a token presented at a station starts a roaming session: the owner
 * `resolveOcpiTokenOwner` finds may charge. One statement (it runs on the
 * session start path): the matching START_SESSION's token validity when a
 * command binds the token, else exactly one connected partner holding it as
 * a valid token. A row comes back only when startable.
 */
export async function isStartableOcpiToken(
  input: { stationOcppId: string; tokenUid: string; remoteStartId?: number | null },
  sql: postgres.Sql,
): Promise<boolean> {
  const remoteStartId = input.remoteStartId ?? null;
  // The first three conditions are ocpiTokenMayApply, inline: one statement.
  const rows = await sql`
    SELECT 1 AS startable
    WHERE EXISTS (SELECT 1 FROM settings WHERE key = 'roaming.enabled' AND value = 'true'::jsonb)
    AND NOT EXISTS (SELECT 1 FROM driver_tokens WHERE lower(id_token) = lower(${input.tokenUid}))
    AND NOT EXISTS (SELECT 1 FROM drivers WHERE id = ${input.tokenUid})
    AND COALESCE(
      (SELECT COALESCE(t.is_valid, (c.token_data->>'valid') IS DISTINCT FROM 'false')
       FROM ocpi_commands c
       JOIN ocpi_partners p ON p.id = c.partner_id AND p.status = 'connected'
         AND p.approved_roles ?| array['EMSP', 'HUB']
       LEFT JOIN ocpi_external_tokens t ON t.partner_id = c.partner_id AND t.uid = c.token_uid
       WHERE c.command_type = 'START_SESSION'
         AND c.station_id = ${input.stationOcppId}
         AND lower(c.token_uid) = lower(${input.tokenUid})
         AND c.charging_session_id IS NULL
         AND c.created_at > now() - make_interval(mins => ${OCPI_START_CONTEXT_MINUTES})
       ORDER BY (c.remote_start_id IS NOT DISTINCT FROM ${remoteStartId}::integer) DESC,
                (c.token_uid = ${input.tokenUid}) DESC, c.created_at DESC
       LIMIT 1),
      (SELECT count(*) = 1
       FROM ocpi_external_tokens t
       JOIN ocpi_partners p ON p.id = t.partner_id AND p.status = 'connected'
         AND p.approved_roles ?| array['EMSP', 'HUB']
       WHERE t.is_valid AND t.whitelist <> 'NEVER'
         AND (t.uid = ${input.tokenUid} OR (lower(t.uid) = lower(${input.tokenUid}) AND NOT EXISTS (
         SELECT 1 FROM ocpi_external_tokens e
         JOIN ocpi_partners ep ON ep.id = e.partner_id AND ep.status = 'connected'
           AND ep.approved_roles ?| array['EMSP', 'HUB']
         WHERE e.uid = ${input.tokenUid}))))
    )
  `;
  return rows.length > 0;
}
