// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The one writer of a driver's email address (`drivers.email`, `pending_email`,
 * `email_verified`, `email_set_by_operator`) and of the emailed single-use links that
 * depend on it (guard: driver-email-writer-guard.test.ts).
 *
 * Invariant: an open link belongs to an address the driver has now (or waits for, a
 * verification link). Every function here locks the driver's row first and the links after
 * it, so an address change and a link of the old address, stored, opened or ended at the
 * same moment, always run one after the other.
 */

import { createHash } from 'node:crypto';
import { and, eq, gt, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import { db, drivers, userTokens } from '@evtivity/database';
import { generateUserToken, hashUserToken } from '../lib/user-token.js';

/**
 * The emailed single-use links of a driver: portal invitation, password
 * reset and email verification.
 */
export const DRIVER_EMAIL_LINK_TYPES = [
  'portal_invite',
  'password_reset',
  'email_verification',
] as const;

export type DriverEmailLinkType = (typeof DRIVER_EMAIL_LINK_TYPES)[number];

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What a link is bound to: it is good only for the address it was sent to. */
function emailHashOf(email: string): string {
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

const lockedColumns = {
  id: drivers.id,
  email: drivers.email,
  pendingEmail: drivers.pendingEmail,
  emailVerified: drivers.emailVerified,
  emailSetByOperator: drivers.emailSetByOperator,
  registrationSource: drivers.registrationSource,
  isActive: drivers.isActive,
};

/**
 * The driver's address state with the row locked until the transaction ends. Null for an
 * unknown or an erased driver: nothing may write an address to an erased one again.
 */
export async function lockDriverEmail(tx: Tx, driverId: string) {
  const [driver] = await tx
    .select(lockedColumns)
    .from(drivers)
    .where(and(eq(drivers.id, driverId), isNull(drivers.erasedAt)))
    .for('update');
  return driver ?? null;
}

export type LockedDriverEmail = NonNullable<Awaited<ReturnType<typeof lockDriverEmail>>>;

/** Whether two addresses are the same mailbox to us (case does not matter). */
export function sameEmail(a: string | null, b: string | null): boolean {
  return (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
}

/**
 * Ends the open emailed links of a driver: all of them, or all but those sent to
 * `keepEmail`. A link of an older release names no address and ends as well.
 */
export async function revokeDriverEmailLinks(
  driverId: string,
  executor: Pick<typeof db, 'update'> = db,
  keepEmail: string | null = null,
): Promise<void> {
  await executor
    .update(userTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(userTokens.driverId, driverId),
        inArray(userTokens.type, [...DRIVER_EMAIL_LINK_TYPES]),
        isNull(userTokens.revokedAt),
        ...(keepEmail != null
          ? [or(isNull(userTokens.emailHash), ne(userTokens.emailHash, emailHashOf(keepEmail)))]
          : []),
      ),
    );
}

/**
 * Writes the driver's email address: the new one with its verified state, no pending one
 * any more, and every open link sent to another address ended. Returns the address before,
 * or null for an unknown or erased driver. A unique violation (another account has the address) is
 * the caller's.
 */
export async function writeDriverEmail(
  tx: Tx,
  driverId: string,
  next: { email: string | null; verified: boolean; setByOperator: boolean },
): Promise<{ emailBefore: string | null } | null> {
  const before = await lockDriverEmail(tx, driverId);
  if (before == null) return null;
  await tx
    .update(drivers)
    .set({
      email: next.email,
      pendingEmail: null,
      emailVerified: next.verified,
      emailSetByOperator: next.setByOperator,
      updatedAt: new Date(),
    })
    .where(eq(drivers.id, driverId));
  await revokeDriverEmailLinks(driverId, tx, next.email);
  return { emailBefore: before.email };
}

/**
 * Keeps an address the driver corrected an unverified one to. It becomes the address when
 * its link is opened; every link sent to the old one ends now. The row is locked.
 */
export async function setPendingDriverEmail(
  tx: Tx,
  driverId: string,
  pendingEmail: string,
): Promise<void> {
  await tx
    .update(drivers)
    .set({ pendingEmail, updatedAt: new Date() })
    .where(eq(drivers.id, driverId));
  await revokeDriverEmailLinks(driverId, tx);
}

/** Ends the open links of one type: a newer one replaces them, or one of them did its work. */
export async function endDriverEmailLinksOfType(
  tx: Tx,
  driverId: string,
  type: DriverEmailLinkType,
): Promise<void> {
  await tx
    .update(userTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(userTokens.driverId, driverId),
        eq(userTokens.type, type),
        isNull(userTokens.revokedAt),
      ),
    );
}

/**
 * Stores a new link of a type for an address and ends the earlier ones of that type.
 * Returns the raw token. Call it with the driver's row locked (`lockDriverEmail`) and the
 * address checked against that row.
 */
export async function storeDriverEmailLink(
  tx: Tx,
  link: { driverId: string; type: DriverEmailLinkType; email: string; ttlMs: number },
): Promise<string> {
  await endDriverEmailLinksOfType(tx, link.driverId, link.type);
  const { raw, hash } = generateUserToken();
  await tx.insert(userTokens).values({
    driverId: link.driverId,
    tokenHash: hash,
    type: link.type,
    emailHash: emailHashOf(link.email),
    expiresAt: new Date(Date.now() + link.ttlMs),
  });
  return raw;
}

/**
 * Uses up an emailed link, once, ends the others of its type and returns its driver with the row locked and the address
 * the link proves. Null for a link that is unknown, used, expired or ended, or was sent to
 * an address the driver no longer has. A verification link proves the pending address when
 * there is one.
 */
export async function useDriverEmailLink(
  tx: Tx,
  rawToken: string,
  type: DriverEmailLinkType,
): Promise<{ driver: LockedDriverEmail; email: string } | null> {
  const open = and(
    eq(userTokens.tokenHash, hashUserToken(rawToken)),
    eq(userTokens.type, type),
    isNull(userTokens.revokedAt),
    gt(userTokens.expiresAt, new Date()),
    isNotNull(userTokens.driverId),
  );
  const [link] = await tx.select({ driverId: userTokens.driverId }).from(userTokens).where(open);
  if (link?.driverId == null) return null;
  // The driver before the link, the order of every writer here. Then the link again: of two
  // requests with one link, or a link and an address change, the first one wins.
  const driver = await lockDriverEmail(tx, link.driverId);
  const [used] = await tx
    .update(userTokens)
    .set({ revokedAt: new Date() })
    .where(open)
    .returning({ emailHash: userTokens.emailHash });
  if (driver == null || used == null) return null;
  await endDriverEmailLinksOfType(tx, driver.id, type);
  const pending = type === 'email_verification' ? driver.pendingEmail : null;
  const email = pending ?? driver.email;
  if (email == null) return null;
  // A link of an older release names no address: good only for the registered one.
  if (used.emailHash == null ? pending != null : used.emailHash !== emailHashOf(email)) return null;
  return { driver, email };
}
