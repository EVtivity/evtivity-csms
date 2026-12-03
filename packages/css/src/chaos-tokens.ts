// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type postgres from 'postgres';
import { OCTT_TEST_DRIVER_EMAIL } from '@evtivity/lib';

/** A vehicle AC phases value read from the database, null unless 1 or 3. */
export function evPhasesOf(value: unknown): 1 | 3 | null {
  const n = Number(value);
  return n === 1 || n === 3 ? n : null;
}

export interface PoolToken {
  idToken: string;
  tokenType: string;
  /** AC phases of the token's vehicle (the card's own, else the driver's first); null when not known. */
  evPhases?: 1 | 3 | null;
}

/**
 * The public pool of simulator start tokens: active, unexpired, unrevoked
 * tokens of active drivers that are not fleet cards, without the OCTT runner's
 * driver and without drivers whose every vehicle charges only at a depot.
 * Chaos mode and the site simulation start with these.
 */
/**
 * The usable RFID cards of the given drivers, by driver: active, not revoked or
 * expired, of an active driver that is not erased.
 */
export async function loadDriverTokens(
  sql: postgres.Sql,
  driverIds: readonly string[],
): Promise<Map<string, PoolToken[]>> {
  const byDriver = new Map<string, PoolToken[]>();
  if (driverIds.length === 0) return byDriver;
  const rows = await sql<
    Array<{ driver_id: string; id_token: string; token_type: string; ac_phases: number | null }>
  >`
    SELECT t.driver_id, t.id_token, t.token_type,
      (SELECT v.ac_phases FROM vehicles v
       WHERE v.id = t.vehicle_id OR (t.vehicle_id IS NULL AND v.driver_id = t.driver_id)
       ORDER BY v.created_at, v.id LIMIT 1) AS ac_phases
    FROM driver_tokens t
    JOIN drivers d ON d.id = t.driver_id
    WHERE t.driver_id = ANY(${[...driverIds]})
      AND t.is_active = true
      AND t.revoked_at IS NULL
      AND (t.expires_at IS NULL OR t.expires_at > now())
      AND d.is_active = true
      AND d.erased_at IS NULL
    ORDER BY t.created_at, t.id`;
  for (const r of rows) {
    const list = byDriver.get(r.driver_id) ?? [];
    list.push({ idToken: r.id_token, tokenType: r.token_type, evPhases: evPhasesOf(r.ac_phases) });
    byDriver.set(r.driver_id, list);
  }
  return byDriver;
}

export async function loadPublicPoolTokens(sql: postgres.Sql): Promise<PoolToken[]> {
  return (
    await sql<Array<{ id_token: string; token_type: string; ac_phases: number | null }>>`
      SELECT t.id_token, t.token_type,
        (SELECT v.ac_phases FROM vehicles v
         WHERE v.id = t.vehicle_id OR (t.vehicle_id IS NULL AND v.driver_id = t.driver_id)
         ORDER BY v.created_at, v.id LIMIT 1) AS ac_phases
      FROM driver_tokens t
      WHERE t.is_active = true
        AND t.revoked_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > now())
        AND t.fleet_id IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM drivers d
          WHERE d.id = t.driver_id AND (d.is_active = false OR d.erased_at IS NOT NULL)
        )
        AND NOT EXISTS (
          SELECT 1 FROM drivers d
          WHERE d.id = t.driver_id AND d.email = ${OCTT_TEST_DRIVER_EMAIL}
        )
        AND NOT (
          EXISTS (SELECT 1 FROM vehicles v WHERE v.driver_id = t.driver_id)
          AND NOT EXISTS (
            SELECT 1 FROM vehicles v
            WHERE v.driver_id = t.driver_id
              AND (v.body_type IS NULL OR v.body_type NOT IN ('box_truck', 'bus', 'semi_truck'))
          )
        )
    `
  ).map((r) => ({
    idToken: r.id_token,
    tokenType: r.token_type,
    evPhases: evPhasesOf(r.ac_phases),
  }));
}
