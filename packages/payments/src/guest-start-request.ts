// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db, guestSessions, guestStartRequests } from '@evtivity/database';

/**
 * What became of a guest start, asked with the key the page made before it sent
 * the start, so a guest whose reply was lost never pays twice.
 * This module is the only reader and writer of `guest_start_requests`, and
 * `guestStartResult` the only place that decides from it.
 *
 * The key opens the guest's session, so only its hash is stored.
 */

/** Longer than a hold, the station's answer (35 s) and the release of the hold take (provider-timeouts.ts). */
export const GUEST_START_SETTLE_SECONDS = 180;

/** The refusal of a key the server had not received when the page asked about it. */
export const GUEST_START_CLOSED = 'GUEST_START_CLOSED';

export interface GuestStartPlace {
  startKey: string;
  stationOcppId: string;
  /** The EVSE number at the station. */
  evseId: number;
}

export type GuestSessionStatus = (typeof guestSessions.$inferSelect)['status'];

export type GuestStartResult =
  /** The start was recorded: the session page shows the rest. */
  | { result: 'session'; sessionToken: string; sessionStatus: GuestSessionStatus }
  /** The hold or the station command still runs. */
  | { result: 'processing' }
  /** The bank's 3D Secure step was not finished: nothing was held or started. */
  | { result: 'payment_open' }
  /** Nothing was started. `holdReleased` false: a hold may still show on the card. */
  | { result: 'refused'; code: string; holdReleased: boolean }
  /** The process stopped in the middle of the start: nobody knows. */
  | { result: 'unknown' };

export function hashStartKey(startKey: string): string {
  return createHash('sha256').update(startKey).digest('hex');
}

/**
 * Records the key before a card is held. False when the key is known: another
 * request with it runs or ran, or the page asked about it and it is closed.
 */
export async function receiveGuestStart(
  place: GuestStartPlace & { sessionToken: string },
): Promise<boolean> {
  const inserted = await db
    .insert(guestStartRequests)
    .values({
      keyHash: hashStartKey(place.startKey),
      stationOcppId: place.stationOcppId,
      evseId: place.evseId,
      sessionToken: place.sessionToken,
    })
    .onConflictDoNothing()
    .returning({ keyHash: guestStartRequests.keyHash });
  return inserted.length > 0;
}

/** Ends the start of this session token: accepted, or refused with its code. A refusal is final (P5). */
export async function settleGuestStart(
  sessionToken: string,
  refusal: { code: string; holdReleased: boolean } | null,
): Promise<void> {
  await db
    .update(guestStartRequests)
    .set({
      settledAt: new Date(),
      refusalCode: refusal?.code ?? null,
      holdReleased: refusal?.holdReleased ?? null,
    })
    .where(
      and(
        eq(guestStartRequests.sessionToken, sessionToken),
        isNull(guestStartRequests.refusalCode),
      ),
    );
}

/** The 3D Secure return goes on with the start: it runs again until it settles. Nothing for a repeat. */
export async function resumeGuestStart(sessionToken: string): Promise<void> {
  await db
    .update(guestStartRequests)
    .set({ settledAt: null, receivedAt: new Date() })
    .where(
      and(
        eq(guestStartRequests.sessionToken, sessionToken),
        isNull(guestStartRequests.refusalCode),
        sql`EXISTS (
          SELECT 1 FROM guest_sessions gs
          WHERE gs.session_token = ${sessionToken}
            AND gs.status = 'pending_payment' AND gs.expires_at > now()
        )`,
      ),
    );
}

/** The result of a known key, null for one the server never saw at this EVSE. */
export async function findGuestStart(place: GuestStartPlace): Promise<GuestStartResult | null> {
  const [row] = await db
    .select({
      sessionToken: guestStartRequests.sessionToken,
      settledAt: guestStartRequests.settledAt,
      refusalCode: guestStartRequests.refusalCode,
      holdReleased: guestStartRequests.holdReleased,
      running: sql<boolean>`${guestStartRequests.settledAt} IS NULL
        AND ${guestStartRequests.receivedAt}
          > now() - make_interval(secs => ${GUEST_START_SETTLE_SECONDS})`,
      sessionStatus: guestSessions.status,
    })
    .from(guestStartRequests)
    .leftJoin(guestSessions, eq(guestSessions.sessionToken, guestStartRequests.sessionToken))
    .where(
      and(
        eq(guestStartRequests.keyHash, hashStartKey(place.startKey)),
        eq(guestStartRequests.stationOcppId, place.stationOcppId),
        eq(guestStartRequests.evseId, place.evseId),
      ),
    );
  if (row == null) return null;
  if (row.refusalCode != null) {
    return { result: 'refused', code: row.refusalCode, holdReleased: row.holdReleased === true };
  }
  if (row.running) return { result: 'processing' };
  if (row.sessionToken == null || row.sessionStatus == null) return { result: 'unknown' };
  if (row.sessionStatus === 'pending_payment') return { result: 'payment_open' };
  return {
    result: 'session',
    sessionToken: row.sessionToken,
    sessionStatus: row.sessionStatus,
  };
}

/**
 * The result of a key as the page may tell it. A key the server never received
 * is closed first, so a start that is still on its way cannot take money after
 * the page said that none was taken.
 */
export async function guestStartResult(place: GuestStartPlace): Promise<GuestStartResult> {
  const known = await findGuestStart(place);
  if (known != null) return known;
  await db
    .insert(guestStartRequests)
    .values({
      keyHash: hashStartKey(place.startKey),
      stationOcppId: place.stationOcppId,
      evseId: place.evseId,
      settledAt: new Date(),
      refusalCode: GUEST_START_CLOSED,
      holdReleased: true,
    })
    .onConflictDoNothing();
  // The start may have been recorded between the two statements. A key of another
  // EVSE is not named here.
  return (
    (await findGuestStart(place)) ?? {
      result: 'refused',
      code: GUEST_START_CLOSED,
      holdReleased: true,
    }
  );
}

/** Whether this key started this session: only the device that started it holds the key. */
export async function isKeyOfGuestSession(
  startKey: string,
  sessionToken: string,
): Promise<boolean> {
  const rows = await db
    .select({ keyHash: guestStartRequests.keyHash })
    .from(guestStartRequests)
    .where(
      and(
        eq(guestStartRequests.keyHash, hashStartKey(startKey)),
        eq(guestStartRequests.sessionToken, sessionToken),
      ),
    );
  return rows.length > 0;
}

/**
 * Whether a refused start of this session is known to have left nothing on the card; null
 * for a session without a refusal or without a key.
 */
export async function refusedStartHoldReleased(sessionToken: string): Promise<boolean | null> {
  const [row] = await db
    .select({ holdReleased: guestStartRequests.holdReleased })
    .from(guestStartRequests)
    .where(eq(guestStartRequests.sessionToken, sessionToken));
  return row?.holdReleased ?? null;
}

/**
 * Drops the keys nobody needs any more: a week old and without a running guest
 * session. A closed key goes after a day, long after its request could arrive.
 */
export async function pruneGuestStartRequests(): Promise<number> {
  const deleted = await db
    .delete(guestStartRequests)
    .where(
      sql`(${guestStartRequests.sessionToken} IS NULL
          AND ${guestStartRequests.receivedAt} < now() - interval '1 day')
        OR (${guestStartRequests.receivedAt} < now() - interval '7 days'
          AND NOT EXISTS (
            SELECT 1 FROM guest_sessions gs
            WHERE gs.session_token = ${guestStartRequests.sessionToken}
              AND gs.status IN ('pending_payment', 'payment_authorized', 'charging')
          ))`,
    )
    .returning({ keyHash: guestStartRequests.keyHash });
  return deleted.length;
}
