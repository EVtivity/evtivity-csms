// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Renewing a session with its refresh token. A client whose answer was lost may
// send the old token again, so a replaced token is not at once a sign of theft.

import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { and, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm';
import {
  db,
  driverAuditLog,
  drivers,
  getSessionLifetimes,
  refreshTokens,
  userAuditLog,
  users,
  writeAudit,
} from '@evtivity/database';
import { authRequestOrigin } from '../lib/auth-audit.js';
import type { SessionLifetimes } from '@evtivity/lib/session-lifetimes';
import { hashToken } from '../lib/token-hash.js';
import { endUserSessions } from '../lib/operator-session.js';
import {
  createRefreshToken,
  endDriverSessions,
  endSignIn,
  type RefreshRealm,
  type SessionExecutor,
} from './refresh-token.service.js';

/**
 * Renewals this close together come from one client: two tabs that renew at
 * once, or one that renews while another signs out. Not proof of a stolen token.
 */
export const RENEWAL_GRACE_MS = 30 * 1000;

/**
 * How long a driver's replaced token may renew again. A phone without signal,
 * in a garage or on a trip, comes back within a day. A stolen old token is good
 * for no longer.
 */
export const DRIVER_REPEAT_MS = 24 * 60 * 60 * 1000;

/**
 * An operator's replaced token may renew again for the lifetime of the access
 * token it was answered with, plus this for the clocks and a slow answer. A
 * client that got the answer comes back after that lifetime, with the successor.
 */
export const OPERATOR_REPEAT_MARGIN_MS = 5 * 60 * 1000;

/** How long after its replacement a token of this realm may renew again. */
export function repeatWindowMs(
  realm: RefreshRealm,
  lifetimes: Pick<SessionLifetimes, 'operatorAccessMinutes'>,
): number {
  return realm === 'driver'
    ? DRIVER_REPEAT_MS
    : lifetimes.operatorAccessMinutes * 60 * 1000 + OPERATOR_REPEAT_MARGIN_MS;
}

type TokenRow = typeof refreshTokens.$inferSelect;

/** What a refresh token still allows. */
export type TokenStanding =
  /** Not used yet. */
  | 'live'
  /** Replaced a short while ago, and its successor was never used: the client did not get the answer. */
  | 'repeat'
  | 'expired'
  /** Refused, and nothing else: two tabs, or a sign-in that is over. */
  | 'ended'
  /** Its successor was never used, but the time to repeat is over: its sign-in ends. */
  | 'late'
  /** Refused, and proof that two clients hold tokens of one sign-in. */
  | 'reused';

/** A stored refresh token and what is left of its sign-in. */
export interface StoredToken {
  row: Pick<TokenRow, 'revokedAt' | 'expiresAt' | 'familyId'>;
  successor: Pick<TokenRow, 'revokedAt'> | null;
  /** Whether the sign-in has a live token; read for a token that ended. */
  signInLive: boolean;
}

/**
 * The one place that decides what a stored refresh token still allows. A missing
 * successor says nothing on its own: after the repeat of a thief it is the
 * token of the real client that has none.
 */
export function tokenStanding(
  { row, successor, signInLive }: StoredToken,
  now: number,
  repeatForMs: number,
): TokenStanding {
  // Null expiresAt = never expires.
  const expired = row.expiresAt != null && row.expiresAt.getTime() < now;
  if (row.revokedAt == null) return expired ? 'expired' : 'live';
  const endedForMs = now - row.revokedAt.getTime();
  const successorUnused = successor != null && successor.revokedAt == null;
  if (successorUnused && endedForMs <= repeatForMs) return expired ? 'expired' : 'repeat';
  if (endedForMs <= RENEWAL_GRACE_MS) return 'ended';
  // From before v0.1.57: nothing is known of its sign-in.
  if (row.familyId == null) return 'reused';
  if (!signInLive) return 'ended';
  return successorUnused ? 'late' : 'reused';
}

/** The refresh token a client sends, and where. */
export interface PresentedToken {
  rawToken: string;
  realm: RefreshRealm;
  /** The device of a mobile client, undefined for a web client. */
  deviceId?: string | undefined;
}

/**
 * The stored token and its successor. Only a session token of the route's realm:
 * an API key, or a token of the other realm, is unknown here, so it can neither
 * be renewed nor end the sessions of its owner. Unknown too from another device
 * than the one it is bound to (web tokens are bound to none).
 */
async function readToken(
  { rawToken, realm, deviceId }: PresentedToken,
  executor: SessionExecutor,
  lock: boolean,
): Promise<(StoredToken & { row: TokenRow; successor: TokenRow | null }) | null> {
  const query = executor
    .select()
    .from(refreshTokens)
    .where(
      and(
        eq(refreshTokens.tokenHash, hashToken(rawToken)),
        eq(refreshTokens.type, 'session'),
        realm === 'operator' ? isNotNull(refreshTokens.userId) : isNotNull(refreshTokens.driverId),
      ),
    );
  const [row] = await (lock ? query.for('update') : query);
  if (row == null) return null;
  if (row.deviceId != null && row.deviceId !== deviceId) return null;
  if (row.revokedAt == null) return { row, successor: null, signInLive: true };
  let successor: TokenRow | undefined;
  if (row.replacedById != null) {
    const next = executor
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.id, row.replacedById));
    [successor] = await (lock ? next.for('update') : next);
  }
  return {
    row,
    successor: successor ?? null,
    // After the locks: a renewal that ran meanwhile has committed.
    signInLive: await signInHasLiveToken(row, executor),
  };
}

async function signInHasLiveToken(row: TokenRow, executor: SessionExecutor): Promise<boolean> {
  if (row.familyId == null) return false;
  const live = await executor
    .select({ id: refreshTokens.id })
    .from(refreshTokens)
    .where(
      and(
        // The indexed column first: a sign-in is one of the few tokens of its account.
        row.userId != null
          ? eq(refreshTokens.userId, row.userId)
          : eq(refreshTokens.driverId, row.driverId ?? ''),
        eq(refreshTokens.familyId, row.familyId),
        isNull(refreshTokens.revokedAt),
        or(isNull(refreshTokens.expiresAt), gt(refreshTokens.expiresAt, sql`now()`)),
      ),
    )
    .limit(1);
  return live.length > 0;
}

/** The time of the database: every server compares the stored times with one clock. */
async function databaseNow(executor: SessionExecutor): Promise<Date> {
  const [row] = await executor.execute<{ ms: number }>(
    sql`SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`,
  );
  return new Date(Number(row?.ms));
}

/**
 * The account whose session this token would renew now, without renewing it;
 * null otherwise. For the checks that run before the renewal (required MFA).
 */
export async function renewableTokenOwner(token: PresentedToken): Promise<string | null> {
  const found = await readToken(token, db, false);
  if (found == null) return null;
  const repeatForMs = repeatWindowMs(token.realm, await getSessionLifetimes());
  const now = await databaseNow(db);
  const standing = tokenStanding(found, now.getTime(), repeatForMs);
  if (standing !== 'live' && standing !== 'repeat') return null;
  return found.row.userId ?? found.row.driverId;
}

export type RenewalResult =
  | {
      status: 'renewed';
      accountId: string;
      /** Read under the lock of the renewal: the access token is signed with it. */
      sessionVersion: number;
      /** 'mobile' when the token was issued to the mobile app. */
      client: 'mobile' | null;
      refreshToken: string;
    }
  | { status: 'account_disabled' }
  | { status: 'refused' };

/** The account of a token, locked against a change of its sessions until the commit. */
async function lockActiveAccount(
  row: Pick<TokenRow, 'userId' | 'driverId'>,
  tx: SessionExecutor,
): Promise<{ id: string; sessionVersion: number } | null> {
  const [account] =
    row.userId != null
      ? await tx
          .select({
            id: users.id,
            isActive: users.isActive,
            sessionVersion: users.sessionVersion,
          })
          .from(users)
          .where(eq(users.id, row.userId))
          .for('share')
      : await tx
          .select({
            id: drivers.id,
            isActive: drivers.isActive,
            sessionVersion: drivers.sessionVersion,
          })
          .from(drivers)
          .where(eq(drivers.id, row.driverId ?? ''))
          .for('share');
  return account?.isActive === true ? account : null;
}

/** The request of a renewal: where it came from, and its log. */
type RenewalRequest = Pick<FastifyRequest, 'ip' | 'headers' | 'log'>;

/**
 * Notes a repeated renewal or a reused token on the history of its account, after the commit: a
 * problem with the audit table never ends a session.
 */
async function auditRenewal(
  row: Pick<TokenRow, 'userId' | 'driverId'>,
  action: 'session_renewal_repeated' | 'session_token_reused',
  request: RenewalRequest,
): Promise<void> {
  const accountId = row.userId ?? row.driverId ?? '';
  await writeAudit(
    row.userId != null
      ? { table: userAuditLog, idColumn: 'user_id' }
      : { table: driverAuditLog, idColumn: 'driver_id' },
    {
      entityId: accountId,
      entityIdSnapshot: accountId,
      action,
      // Who sent the token is not proven: a stolen one looks the same.
      actor: 'system',
      actorLabel: 'session renewal',
      after: { ...authRequestOrigin(request) },
    },
    db,
    request.log,
  );
}

/**
 * Renews the session of a refresh token: ends the token and stores its
 * successor, in one transaction. A replaced token renews again as long as its
 * successor was never used and it was replaced within `repeatWindowMs`
 * (`tokenStanding`), and then ends that successor, so one sign-in never has two
 * live tokens. After that time it ends its sign-in, and a reused token every
 * session of the account.
 */
export async function renewSession(
  token: PresentedToken,
  request: RenewalRequest,
): Promise<RenewalResult> {
  const lifetimes = await getSessionLifetimes();
  const outcome = await db.transaction(async (tx) => {
    // The account first, then its tokens: the order of every change that ends sessions.
    const seen = await readToken(token, tx, false);
    if (seen == null) return { status: 'refused' as const };
    const account = await lockActiveAccount(seen.row, tx);
    const found = await readToken(token, tx, true);
    if (found == null) return { status: 'refused' as const };
    const { row, successor } = found;

    const now = await databaseNow(tx);
    const repeatForMs = repeatWindowMs(token.realm, lifetimes);
    const standing = tokenStanding(found, now.getTime(), repeatForMs);
    if (standing === 'reused') return { status: 'reused' as const, row };
    if (standing === 'ended') return { status: 'refused' as const };
    const owner = row.userId != null ? { userId: row.userId } : { driverId: row.driverId ?? '' };
    if (standing === 'late') {
      await endSignIn(row, owner, tx);
      request.log.info(owner, 'A replaced refresh token came back too late, its sign-in ends');
      return { status: 'refused' as const };
    }

    const end = (id: number, replacedById: number | null) =>
      tx
        .update(refreshTokens)
        .set({ revokedAt: now, replacedById })
        .where(eq(refreshTokens.id, id));
    if (standing === 'expired') {
      if (row.revokedAt == null) await end(row.id, null);
      return { status: 'refused' as const };
    }
    if (account == null) {
      await endSignIn(row, owner, tx);
      return { status: 'account_disabled' as const };
    }

    let repeated = false;
    // A token from before v0.1.57 starts its sign-in here.
    const familyId = row.familyId ?? crypto.randomUUID();
    const client = row.client === 'mobile' ? ('mobile' as const) : null;
    const next = await createRefreshToken(
      {
        ...(row.userId != null ? { userId: account.id } : { driverId: account.id }),
        deviceId: token.deviceId,
        client,
        familyId,
        lifetimeDays:
          token.realm === 'operator' ? lifetimes.operatorRefreshDays : lifetimes.driverRefreshDays,
      },
      tx,
    );
    if (standing === 'live') {
      await tx
        .update(refreshTokens)
        .set({ revokedAt: now, replacedById: next.id, familyId })
        .where(eq(refreshTokens.id, row.id));
    } else {
      // Keeps the time the token was first replaced.
      await tx
        .update(refreshTokens)
        .set({ replacedById: next.id })
        .where(eq(refreshTokens.id, row.id));
      if (successor != null) {
        // Two tabs at once: the browser may keep either answer. Later than that, a
        // client that comes back with this token shows that another one holds the old.
        const tabs = now.getTime() - successor.createdAt.getTime() <= RENEWAL_GRACE_MS;
        await end(successor.id, tabs ? next.id : null);
      }
      // Two tabs at once are no event of the account.
      if (row.revokedAt != null && now.getTime() - row.revokedAt.getTime() > RENEWAL_GRACE_MS) {
        repeated = true;
      }
    }
    return {
      status: 'renewed' as const,
      accountId: account.id,
      sessionVersion: account.sessionVersion,
      client,
      refreshToken: next.rawToken,
      repeatedRow: repeated ? row : null,
    };
  });

  if (outcome.status === 'renewed') {
    const { repeatedRow, ...renewed } = outcome;
    if (repeatedRow != null) await auditRenewal(repeatedRow, 'session_renewal_repeated', request);
    return renewed;
  }
  if (outcome.status !== 'reused') return outcome;
  const { row } = outcome;
  request.log.warn(
    { userId: row.userId, driverId: row.driverId },
    'A replaced refresh token was used again after its successor, all sessions end',
  );
  if (row.userId != null) await endUserSessions(row.userId, { apiKeys: false });
  if (row.driverId != null) await endDriverSessions(row.driverId);
  await auditRenewal(row, 'session_token_reused', request);
  return { status: 'refused' };
}
