// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq, ne } from 'drizzle-orm';
import { db, client, drivers, PG_UNIQUE_VIOLATION, pgErrorCode } from '@evtivity/database';
import { dispatchSystemNotification } from '@evtivity/lib';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import {
  lockDriverEmail,
  sameEmail,
  setPendingDriverEmail,
  storeDriverEmailLink,
  useDriverEmailLink,
  writeDriverEmail,
} from '../services/driver-email.service.js';
import { emailEquals } from './email-match.js';
import { verificationResendRetryAfter } from './signup-limits.js';
import { config } from './config.js';

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Log = { warn: (obj: unknown, msg?: string) => void };

export interface VerificationRecipient {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  language: string;
}

function storeVerificationLink(tx: Tx, driverId: string, email: string): Promise<string> {
  return storeDriverEmailLink(tx, {
    driverId,
    type: 'email_verification',
    email,
    ttlMs: VERIFICATION_TTL_MS,
  });
}

/** Not awaited and fail-open with a log (P9). Email only: the phone is unverified. */
function dispatchLink(driver: VerificationRecipient, raw: string, log: Log): void {
  void dispatchSystemNotification(
    client,
    'driver.AccountVerification',
    {
      email: driver.email,
      firstName: driver.firstName,
      language: driver.language,
      driverId: driver.id,
    },
    {
      firstName: driver.firstName,
      lastName: driver.lastName,
      email: driver.email,
      // Links that carry a one-time token stay on PORTAL_URL.
      verifyUrl: `${config.PORTAL_URL}/verify-email?token=${raw}`,
    },
    ALL_TEMPLATES_DIRS,
  ).catch((err: unknown) => {
    log.warn({ err, driverId: driver.id }, 'Email verification dispatch failed');
  });
}

/**
 * Emails a verification link to the address just stored on the driver (portal
 * registration, operator email change). Sends nothing when the address changed again since.
 */
export async function sendDriverEmailVerification(
  driver: VerificationRecipient,
  log: Log,
): Promise<void> {
  const raw = await db.transaction(async (tx) => {
    const current = await lockDriverEmail(tx, driver.id);
    if (current == null || !sameEmail(current.email, driver.email)) return null;
    return storeVerificationLink(tx, driver.id, driver.email);
  });
  if (raw != null) dispatchLink(driver, raw, log);
}

export type VerificationRequestOutcome =
  /** A link is on its way, or the owner of the address is told; the driver cannot tell which. */
  | { outcome: 'sent'; ownerToTell: AddressOwner | null; pendingBefore: string | null }
  | { outcome: 'not_found' }
  | { outcome: 'already_verified' }
  | { outcome: 'set_by_operator' }
  | { outcome: 'limited'; retryAfterSeconds: number };

export interface AddressOwner {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  language: string;
}

/**
 * Sends another link to a signed-in driver whose address is not verified: again
 * (`correctTo` null), or to another address the driver mistyped at registration. The
 * corrected address waits as `pending_email` and replaces the old one only when its link
 * is opened, and every link sent to the old address (password reset and invitation
 * included) ends in the same transaction.
 *
 * The driver's row is locked, so parallel requests count one after another: every
 * attempt stores a link and counts, also when the address belongs to another account.
 * That account's owner is then told instead (`ownerToTell`) and the stored link goes
 * nowhere, so neither the answer nor `/auth/me` shows the difference.
 */
export async function requestDriverEmailVerification(
  driverId: string,
  correctTo: string | null,
  log: Log,
): Promise<VerificationRequestOutcome> {
  const issued = await db.transaction(async (tx) => {
    const driver = await lockDriverEmail(tx, driverId);
    if (driver == null) return { outcome: 'not_found' as const };
    if (driver.emailVerified) return { outcome: 'already_verified' as const };
    if (
      correctTo != null &&
      (driver.emailSetByOperator || driver.registrationSource !== 'portal')
    ) {
      return { outcome: 'set_by_operator' as const };
    }
    const retryAfterSeconds = await verificationResendRetryAfter(driverId, new Date(), tx);
    if (retryAfterSeconds != null) return { outcome: 'limited' as const, retryAfterSeconds };

    const target = correctTo ?? driver.pendingEmail ?? driver.email;
    if (target == null) return { outcome: 'not_found' as const };
    if (correctTo != null) {
      await setPendingDriverEmail(tx, driverId, correctTo);
    }
    const raw = await storeVerificationLink(tx, driverId, target);
    const [recipient] = await tx
      .select({
        firstName: drivers.firstName,
        lastName: drivers.lastName,
        language: drivers.language,
      })
      .from(drivers)
      .where(eq(drivers.id, driverId));
    if (recipient == null) return { outcome: 'not_found' as const };
    const [owner] = await tx
      .select({
        id: drivers.id,
        firstName: drivers.firstName,
        lastName: drivers.lastName,
        email: drivers.email,
        language: drivers.language,
      })
      .from(drivers)
      .where(and(emailEquals(drivers.email, target), ne(drivers.id, driverId)));
    return {
      outcome: 'sent' as const,
      raw,
      owner: owner ?? null,
      pendingBefore: driver.pendingEmail,
      recipient: { ...recipient, id: driverId, email: target },
    };
  });
  if (issued.outcome !== 'sent') return issued;
  if (issued.owner == null) dispatchLink(issued.recipient, issued.raw, log);
  return {
    outcome: 'sent',
    ownerToTell: issued.owner,
    pendingBefore: issued.pendingBefore,
  };
}

/**
 * Confirms the address a link was sent to, once: a corrected address replaces the old one,
 * and every link sent to the old one ends with it. Null for a link that is not good any more
 * (`useDriverEmailLink`), or whose address another account took meanwhile.
 */
export async function confirmDriverEmail(
  rawToken: string,
): Promise<{ driverId: string; emailBefore: string | null; email: string } | null> {
  try {
    return await db.transaction(async (tx) => {
      const link = await useDriverEmailLink(tx, rawToken, 'email_verification');
      if (link == null) return null;
      await writeDriverEmail(tx, link.driver.id, {
        email: link.email,
        verified: true,
        setByOperator: false,
      });
      return { driverId: link.driver.id, emailBefore: link.driver.email, email: link.email };
    });
  } catch (err) {
    if (pgErrorCode(err) === PG_UNIQUE_VIOLATION) return null;
    throw err;
  }
}
