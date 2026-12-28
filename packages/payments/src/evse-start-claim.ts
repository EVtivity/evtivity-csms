// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { sql } from 'drizzle-orm';
import { db } from '@evtivity/database';
import {
  reservationAccess,
  type OwnReservation,
  type ReservationRefusal,
} from './reservation-access.js';

/**
 * One start per EVSE, the same rule for guests and drivers with an account:
 * the first start that is recorded has the EVSE. A later one would replace it
 * at the station and leave its card held for nothing. A guest who only began
 * to pay (an open 3D Secure page) blocks nobody.
 *
 * A guest start is open from `guest_sessions.start_requested_at` until its
 * session is linked. A driver start records its active charging session before
 * the hold and the station command, so that session is its open start. Starts
 * by an operator, an RFID card, Plug and Charge, a payment terminal or a
 * roaming partner record neither and are not part of the rule.
 */

type Executor = Pick<typeof db, 'execute'>;
type RecordingTx = Pick<typeof db, 'execute' | 'select'>;

export interface EvseStartPlace {
  stationOcppId: string;
  /** The EVSE number at the station. */
  evseId: number;
  /** The guest's own token, which never counts against it. */
  sessionToken?: string;
  /** The driver's own reservation: a guest start recorded after it was made does not count. */
  reservationId?: string;
  /** The driver who starts; absent for a guest, whom every reservation refuses. */
  driverId?: string;
  /** The cable-first session this driver start takes over, which does not count. */
  takeOverSessionId?: string;
}

/** The guest starts that wait for their session at the EVSE and count against the caller. */
export function openGuestStart(place: EvseStartPlace) {
  return sql`
    SELECT gs.id FROM guest_sessions gs
    WHERE gs.station_ocpp_id = ${place.stationOcppId}
      AND gs.evse_id = ${place.evseId}
      AND gs.status = 'payment_authorized'
      AND gs.start_requested_at IS NOT NULL
      AND gs.charging_session_id IS NULL
      AND gs.expires_at > now()
      AND gs.session_token <> ${place.sessionToken ?? ''}
      AND NOT EXISTS (
        SELECT 1 FROM reservations r
        WHERE r.id = ${place.reservationId ?? ''} AND r.created_at < gs.start_requested_at
      )`;
}

function activeSession(place: EvseStartPlace) {
  return sql`
    SELECT 1 FROM charging_sessions cs
    JOIN evses e ON e.id = cs.evse_id
    JOIN charging_stations st ON st.id = e.station_id
    WHERE st.station_id = ${place.stationOcppId}
      AND e.evse_id = ${place.evseId}
      AND cs.status = 'active'
      AND cs.id <> ${place.takeOverSessionId ?? ''}`;
}

/** Whether the start of another guest waits for its session at this EVSE. */
export async function otherGuestStartOpen(
  place: EvseStartPlace,
  executor: Executor = db,
): Promise<boolean> {
  return (await executor.execute(openGuestStart(place))).length > 0;
}

/** Whether a guest or driver start waits at this EVSE for its transaction. */
export async function startOpen(place: EvseStartPlace, executor: Executor = db): Promise<boolean> {
  const rows = await executor.execute(sql`
    (SELECT 1 FROM (${openGuestStart(place)}) guest)
    UNION ALL
    (${activeSession(place)}
      AND cs.remote_start_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM transaction_events te WHERE te.session_id = cs.id))
    LIMIT 1`);
  return rows.length > 0;
}

/** Makes the caller's transaction the only one that decides about starts at this EVSE. */
export async function lockEvseStarts(tx: Executor, place: EvseStartPlace): Promise<void> {
  const key = `evtivity:evse-start:${place.stationOcppId}:${String(place.evseId)}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/**
 * Whether the EVSE is taken: a guest start is open, or a session is active
 * (it runs, or it is the open start of a driver). Call it after
 * `lockEvseStarts` in the transaction that records the start.
 */
export async function evseTaken(tx: Executor, place: EvseStartPlace): Promise<boolean> {
  const rows = await tx.execute(sql`
    (SELECT 1 FROM (${openGuestStart(place)}) guest)
    UNION ALL
    (${activeSession(place)})
    LIMIT 1`);
  return rows.length > 0;
}

/** Rolls the recording transaction back when another start took the EVSE first. */
export class EvseTakenError extends Error {
  /** The reservation of someone else that took it; null for a start or a session. */
  constructor(readonly reservation: ReservationRefusal | null = null) {
    super('Another start, session or reservation has this EVSE');
    this.name = 'EvseTakenError';
  }
}

/**
 * Locks the EVSE for the caller's transaction and throws `EvseTakenError` when
 * it is taken, or when a reservation of someone else keeps it: one made, or
 * whose Buffer Time began, since the start was let in. Returns the reservation
 * this start uses, as it is now: the one read before the lock may have been
 * activated, cancelled or moved.
 */
export async function takeEvse(
  tx: RecordingTx,
  place: EvseStartPlace,
): Promise<OwnReservation | null> {
  await lockEvseStarts(tx, place);
  if (await evseTaken(tx, place)) throw new EvseTakenError();
  const { refusal, own } = await reservationAccess(place, place.driverId ?? null, tx);
  if (refusal != null) throw new EvseTakenError(refusal);
  return own;
}
