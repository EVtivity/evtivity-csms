// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';

/** How long a local list push holds its lease; a crashed push frees it after this. */
export const LOCAL_LIST_PUSH_LEASE_SECONDS = 120;

/**
 * Claims the local list push of one station: one statement on its version row
 * that sets a lease only while none holds or the last one ran out, so two
 * pushes never plan a Differential from the same stored list. No transaction
 * stays open over the station round trips. Returns the lease id, or null when
 * another push holds the lease. The version row must exist.
 */
export async function claimLocalListPush(stationDbId: string): Promise<string | null> {
  const leaseId = randomUUID();
  const rows = await db.execute<{ push_lease_id: string }>(sql`
    UPDATE station_local_auth_versions
    SET push_lease_id = ${leaseId},
        push_lease_until = now() + make_interval(secs => ${LOCAL_LIST_PUSH_LEASE_SECONDS})
    WHERE station_id = ${stationDbId}
      AND (push_lease_until IS NULL OR push_lease_until < now())
    RETURNING push_lease_id
  `);
  return rows.length > 0 ? leaseId : null;
}

/** Frees the lease when this push still holds it (finally of the push). */
export async function releaseLocalListPush(stationDbId: string, leaseId: string): Promise<void> {
  await db.execute(sql`
    UPDATE station_local_auth_versions
    SET push_lease_id = NULL, push_lease_until = NULL
    WHERE station_id = ${stationDbId} AND push_lease_id = ${leaseId}
  `);
}

/**
 * Forgets the list a station last accepted from the CSMS, so its next push
 * sends Full. Called before a SendLocalList the push did not build (the
 * generic OCPP command route) changes the station's list.
 */
export async function forgetSyncedLocalList(stationOcppId: string): Promise<void> {
  await db.execute(sql`
    UPDATE station_local_auth_versions v
    SET synced_version = NULL, synced_list = NULL, updated_at = now()
    FROM charging_stations cs
    WHERE cs.id = v.station_id AND cs.station_id = ${stationOcppId}
      AND (v.synced_version IS NOT NULL OR v.synced_list IS NOT NULL)
  `);
}

/**
 * A SendLocalList the push did not build (the generic OCPP command route):
 * takes the station's push lease and forgets the list it last accepted from
 * the CSMS, so the next push sends Full and no running push stores a list
 * built on the one this send replaces (CSMS review L4). Returns the release
 * to call once the send is answered, or `busy` while a push holds the lease.
 * A station with no row is created one, so a push that starts meanwhile
 * waits for this lease.
 */
export async function claimRawLocalListSend(
  stationOcppId: string,
): Promise<(() => Promise<void>) | 'busy'> {
  const [station] = await db.execute<{ id: string }>(sql`
    SELECT id FROM charging_stations WHERE station_id = ${stationOcppId}
  `);
  if (station == null) {
    await forgetSyncedLocalList(stationOcppId);
    return async () => {};
  }
  await db.execute(sql`
    INSERT INTO station_local_auth_versions (station_id) VALUES (${station.id})
    ON CONFLICT (station_id) DO NOTHING
  `);
  const leaseId = await claimLocalListPush(station.id);
  if (leaseId == null) return 'busy';
  await forgetSyncedLocalList(stationOcppId);
  return () => releaseLocalListPush(station.id, leaseId);
}
