// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import crypto from 'node:crypto';
import { db, drivers, driverPushTokens, refreshTokens, users } from '@evtivity/database';
import { eq, and, isNull, sql } from 'drizzle-orm';
import { revokeSignInDevices } from '../lib/device-cookie.js';
import { hashToken } from '../lib/token-hash.js';
import { announceDriverSessionChange } from '../lib/driver-active.js';

const REFRESH_TOKEN_BYTES = 32;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CreateRefreshTokenResult {
  id: number;
  rawToken: string;
  expiresAt: Date;
}

/**
 * Stores a new session refresh token that expires `lifetimeDays` from now: the operator or
 * driver refresh days of the session settings. A renewal stores a new one, so the window slides.
 */
export async function createRefreshToken(
  opts: {
    userId?: string;
    driverId?: string;
    deviceId?: string | undefined;
    /** 'mobile' for a driver refresh token issued to the app: its renewals keep the claim. */
    client?: 'mobile' | null;
    lifetimeDays: number;
    /** The sign-in a renewal goes on with (`renewSession`); without it a new one starts. */
    familyId?: string;
  },
  executor: SessionExecutor = db,
): Promise<CreateRefreshTokenResult> {
  const raw = crypto.randomBytes(REFRESH_TOKEN_BYTES).toString('hex');
  const tokenHash = hashToken(raw);
  const expiresAt = new Date(Date.now() + opts.lifetimeDays * DAY_MS);

  const [row] = await executor
    .insert(refreshTokens)
    .values({
      userId: opts.userId,
      driverId: opts.driverId,
      tokenHash,
      type: 'session',
      deviceId: opts.deviceId,
      client: opts.client ?? null,
      familyId: opts.familyId ?? crypto.randomUUID(),
      expiresAt,
    })
    .returning({ id: refreshTokens.id });
  if (row == null) throw new Error('The refresh token was not stored');

  return { id: row.id, rawToken: raw, expiresAt };
}

/** Who a session refresh token belongs to: an operator (CSMS) or a driver (portal and app). */
export type RefreshRealm = 'operator' | 'driver';

/** The database or the caller's transaction. */
export type SessionExecutor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The owner of session tokens: an operator or a driver. */
export type SessionOwner = { userId: string } | { driverId: string };

/** The time a token ends: from the database, whose clock the renewal compares it with. */
const ENDED_NOW = { revokedAt: sql`now()` };

/** Runs in the caller's transaction, else in one of its own. */
function inTransaction<T>(
  tx: SessionExecutor | undefined,
  run: (tx: SessionExecutor) => Promise<T>,
): Promise<T> {
  return tx != null ? run(tx) : db.transaction(run);
}

/** The owner's refresh tokens, live ones only. */
function liveTokensOf(owner: SessionOwner) {
  return and(
    'userId' in owner
      ? eq(refreshTokens.userId, owner.userId)
      : eq(refreshTokens.driverId, owner.driverId),
    isNull(refreshTokens.revokedAt),
  );
}

/**
 * Locks the account row until the caller's transaction ends. A renewal holds it
 * too (`renewSession`), so the sessions of an account never end while a renewal
 * is about to add one: either its new token is ended as well, or it finds its
 * token ended.
 */
async function lockAccount(owner: SessionOwner, tx: SessionExecutor): Promise<void> {
  if ('userId' in owner) {
    await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, owner.userId))
      .for('no key update');
  } else {
    await tx
      .select({ id: drivers.id })
      .from(drivers)
      .where(eq(drivers.id, owner.driverId))
      .for('no key update');
  }
}

/**
 * Ends every live token of one sign-in: the token itself, and every token its
 * renewals made. The caller holds the account row (`lockAccount`, or the lock of
 * a renewal), so no renewal adds one meanwhile.
 */
export async function endSignIn(
  token: { id: number; familyId: string | null },
  owner: SessionOwner,
  tx: SessionExecutor,
): Promise<void> {
  await tx
    .update(refreshTokens)
    .set(ENDED_NOW)
    .where(
      and(
        liveTokensOf(owner),
        // A token without a sign-in was never renewed since v0.1.57: it is the only one.
        token.familyId != null
          ? eq(refreshTokens.familyId, token.familyId)
          : eq(refreshTokens.id, token.id),
      ),
    );
}

/**
 * Ends the sign-in of a session refresh token of this owner (sign-out, a refused
 * renewal). The client may hold an older token than the live one, when answers
 * of renewals were lost, so every token of the sign-in ends; other devices stay
 * signed in. A token of another account, an API key or a token of the other
 * realm is left alone.
 */
export async function revokeRefreshToken(rawToken: string, owner: SessionOwner): Promise<void> {
  await db.transaction(async (tx) => {
    await lockAccount(owner, tx);
    const [row] = await tx
      .select({ id: refreshTokens.id, familyId: refreshTokens.familyId })
      .from(refreshTokens)
      .where(
        and(
          eq(refreshTokens.tokenHash, hashToken(rawToken)),
          eq(refreshTokens.type, 'session'),
          'userId' in owner
            ? eq(refreshTokens.userId, owner.userId)
            : eq(refreshTokens.driverId, owner.driverId),
        ),
      );
    if (row != null) await endSignIn(row, owner, tx);
  });
}

/**
 * Revoke ONLY session refresh tokens for a user, leaving API keys intact.
 * Use this on security events that invalidate sessions (password change,
 * role change, MFA enable/disable) but should not affect long-lived API
 * keys -- those are separately-managed credentials with their own
 * lifecycle and re-derive permissions from the user on every request.
 */
export async function revokeAllUserSessions(
  userId: string,
  executor?: SessionExecutor,
): Promise<void> {
  await inTransaction(executor, async (tx) => {
    await lockAccount({ userId }, tx);
    // The sign-in devices end with the sessions: no lockout-exempt browser outlives them.
    await revokeSignInDevices({ userId }, tx);
    await tx
      .update(refreshTokens)
      .set(ENDED_NOW)
      .where(and(liveTokensOf({ userId }), eq(refreshTokens.type, 'session')));
  });
}

/**
 * Revoke ALL refresh tokens for a user, including API keys. Use only when
 * the user account itself is being invalidated (deactivation or delete).
 */
export async function revokeAllUserRefreshTokens(
  userId: string,
  executor?: SessionExecutor,
): Promise<void> {
  await inTransaction(executor, async (tx) => {
    await lockAccount({ userId }, tx);
    await revokeSignInDevices({ userId }, tx);
    await tx.update(refreshTokens).set(ENDED_NOW).where(liveTokensOf({ userId }));
  });
}

async function revokeAllDriverRefreshTokens(driverId: string, tx: SessionExecutor): Promise<void> {
  await lockAccount({ driverId }, tx);
  await revokeSignInDevices({ driverId }, tx);
  await tx.update(refreshTokens).set(ENDED_NOW).where(liveTokensOf({ driverId }));
}

/**
 * Ends the driver's access tokens: raises the session version, so every
 * driver access token issued before is refused at its next request, and ends
 * the driver's open portal streams on every pod. Refresh tokens stay, so
 * another device renews with its own (portal sign-out, like the operator one).
 * With `tx` the change joins the caller's transaction, and the caller calls
 * `announceDriverSessionChange` after the commit (an announcement before it
 * would let a stream reconnect under the old version).
 */
export async function bumpDriverSessionVersion(
  driverId: string,
  tx?: SessionExecutor,
): Promise<number | null> {
  try {
    const [row] = await (tx ?? db)
      .update(drivers)
      .set({ sessionVersion: sql`${drivers.sessionVersion} + 1` })
      .where(eq(drivers.id, driverId))
      .returning({ sessionVersion: drivers.sessionVersion });
    return row?.sessionVersion ?? null;
  } finally {
    if (tx == null) announceDriverSessionChange(driverId);
  }
}

/**
 * Ends every session of the driver: the access tokens
 * (`bumpDriverSessionVersion`), every refresh token and every push token.
 * Password reset and change, MFA on or off, a passkey added or removed, portal
 * activation, deactivation, erasure and a replayed refresh token call it;
 * never revoke driver refresh tokens without it. With `tx` every write joins
 * the caller's transaction (a password reset ends the sessions in the
 * transaction that changes what they may do) and the caller calls
 * `announceDriverSessionChange` after the commit.
 */
export async function endDriverSessions(driverId: string, tx?: SessionExecutor): Promise<void> {
  if (tx == null) {
    try {
      await db.transaction((own) => endDriverSessions(driverId, own));
    } finally {
      announceDriverSessionChange(driverId);
    }
    return;
  }
  await bumpDriverSessionVersion(driverId, tx);
  await revokeAllDriverRefreshTokens(driverId, tx);
  // The devices of the ended sessions stop getting the driver's pushes: a
  // lost or sold phone kept receiving them after a reset, a sign-out
  // everywhere or a deactivation. The calling device's token goes too: a
  // client header cannot prove which device registered a token, so a stolen
  // session could otherwise keep its own token past the owner's recovery. The
  // app registers its token again after the change.
  await tx.delete(driverPushTokens).where(eq(driverPushTokens.driverId, driverId));
}
