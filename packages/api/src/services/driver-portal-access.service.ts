// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import argon2 from 'argon2';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { AppError, dispatchSystemNotification } from '@evtivity/lib';
import { db, client, drivers, userTokens, driverAuditLog, writeAudit } from '@evtivity/database';
import {
  endDriverEmailLinksOfType,
  lockDriverEmail,
  storeDriverEmailLink,
  useDriverEmailLink,
  writeDriverEmail,
} from './driver-email.service.js';
import { assertPassword } from '../lib/password-validation.js';
import { ALL_TEMPLATES_DIRS } from '@evtivity/services/template-dirs';
import { config } from '../lib/config.js';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import { endDriverSessions } from './refresh-token.service.js';

// The only writer of `portal_invite` tokens and of the first password on a
// driver that has none. Operators grant portal access to operator-created
// drivers through an emailed, single-use invite. Public registration and
// password recovery never attach a password to a driver without one, so
// knowing a driver's email address is not enough to take over the record.

const PORTAL_INVITE = 'portal_invite';
const INVITE_TTL_DAYS = 7;
const AUDIT_TABLE = { table: driverAuditLog, idColumn: 'driver_id' };

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

export interface PortalAccessContext {
  actor: AuditActorInfo;
  log: Logger;
}

export type PortalAccessStatus = 'active' | 'invited' | 'none';

const invalidToken = (): AppError =>
  new AppError('Invalid or expired invitation link', 400, 'INVALID_TOKEN');

export async function inviteDriverToPortal(
  driverId: string,
  ctx: PortalAccessContext,
): Promise<{ expiresAt: Date }> {
  const [driver] = await db
    .select({
      id: drivers.id,
      firstName: drivers.firstName,
      lastName: drivers.lastName,
      email: drivers.email,
      phone: drivers.phone,
      language: drivers.language,
      isActive: drivers.isActive,
      passwordHash: drivers.passwordHash,
    })
    .from(drivers)
    .where(eq(drivers.id, driverId));

  if (driver == null) throw new AppError('Driver not found', 404, 'DRIVER_NOT_FOUND');
  if (!driver.isActive) throw new AppError('Driver is inactive', 409, 'DRIVER_INACTIVE');
  if (driver.email == null || driver.email === '') {
    throw new AppError('Driver has no email address', 400, 'DRIVER_EMAIL_REQUIRED');
  }
  if (driver.passwordHash != null) {
    throw new AppError('Driver already has portal access', 409, 'PORTAL_ALREADY_ACTIVE');
  }

  const ttlMs = INVITE_TTL_DAYS * 24 * 60 * 60 * 1000;
  const expiresAt = new Date(Date.now() + ttlMs);

  // A resend replaces the earlier link, so only the newest invite works. It goes to the
  // address the driver has now, also when that changed since the read above.
  const { raw, email } = await db.transaction(async (tx) => {
    const current = await lockDriverEmail(tx, driver.id);
    if (current?.email == null || current.email === '') {
      throw new AppError('Driver has no email address', 400, 'DRIVER_EMAIL_REQUIRED');
    }
    const token = await storeDriverEmailLink(tx, {
      driverId: driver.id,
      type: PORTAL_INVITE,
      email: current.email,
      ttlMs,
    });
    return { raw: token, email: current.email };
  });

  try {
    await dispatchSystemNotification(
      client,
      'driver.PortalInvite',
      {
        email,
        phone: driver.phone ?? undefined,
        firstName: driver.firstName,
        lastName: driver.lastName,
        language: driver.language,
        driverId: driver.id,
      },
      {
        firstName: driver.firstName,
        lastName: driver.lastName,
        email,
        // Links that carry a one-time token stay on PORTAL_URL.
        activateUrl: `${config.PORTAL_URL}/activate?token=${raw}`,
        expiresInDays: INVITE_TTL_DAYS,
      },
      ALL_TEMPLATES_DIRS,
    );
  } catch (err) {
    ctx.log.warn({ err, driverId: driver.id }, 'Portal invite notification failed');
  }

  await writeAudit(
    AUDIT_TABLE,
    {
      entityId: driver.id,
      entityIdSnapshot: driver.id,
      action: 'portal_invited',
      ...ctx.actor,
      after: { inviteExpiresAt: expiresAt },
    },
    db,
    ctx.log,
  );

  return { expiresAt };
}

export async function activateDriverPortal(
  rawToken: string,
  password: string,
  log: Logger,
): Promise<void> {
  await assertPassword(password);

  // Hashed before the token lookup so a valid and an invalid token take the
  // same time.
  const passwordHash = await argon2.hash(password);
  const now = new Date();

  const driverId = await db.transaction(async (tx) => {
    const link = await useDriverEmailLink(tx, rawToken, PORTAL_INVITE);
    if (link == null) throw invalidToken();

    // Same error as a bad token, so the response does not reveal account state.
    const [driver] = await tx
      .update(drivers)
      .set({ passwordHash, updatedAt: now })
      .where(
        and(
          eq(drivers.id, link.driver.id),
          isNull(drivers.passwordHash),
          eq(drivers.isActive, true),
        ),
      )
      .returning({ id: drivers.id });
    if (driver == null) throw invalidToken();
    // The invitation proved the mailbox.
    await writeDriverEmail(tx, driver.id, {
      email: link.email,
      verified: true,
      setByOperator: false,
    });
    return driver.id;
  });

  // After the commit: a failed audit insert inside the transaction would abort it.
  await writeAudit(
    AUDIT_TABLE,
    {
      entityId: driverId,
      entityIdSnapshot: driverId,
      action: 'portal_activated',
      actor: 'driver',
      actorDriverId: driverId,
    },
    db,
    log,
  );
  await endDriverSessions(driverId);
}

/**
 * The first password of a driver without portal access, set through a fleet
 * invitation registration (the emailed token proves the mailbox, like the
 * portal invite). Runs in the caller's transaction; false when the driver has
 * a password already or is inactive. Also revokes the driver's open portal
 * invites. Call `finishInvitationActivation` after the commit.
 */
export async function setFirstPasswordFromInvitation(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  driverId: string,
  passwordHash: string,
  now: Date,
): Promise<boolean> {
  const [driver] = await tx
    .update(drivers)
    .set({ passwordHash, updatedAt: now })
    .where(and(eq(drivers.id, driverId), isNull(drivers.passwordHash), eq(drivers.isActive, true)))
    .returning({ id: drivers.id, email: drivers.email });
  if (driver == null) return false;
  await writeDriverEmail(tx, driverId, {
    email: driver.email,
    verified: true,
    setByOperator: false,
  });
  await endDriverEmailLinksOfType(tx, driverId, PORTAL_INVITE);
  return true;
}

/** After the commit of `setFirstPasswordFromInvitation`: audit and end every session. */
export async function finishInvitationActivation(driverId: string, log: Logger): Promise<void> {
  await writeAudit(
    AUDIT_TABLE,
    {
      entityId: driverId,
      entityIdSnapshot: driverId,
      action: 'portal_activated',
      actor: 'driver',
      actorDriverId: driverId,
      notes: 'Registered through a fleet invitation',
    },
    db,
    log,
  );
  await endDriverSessions(driverId);
}

export async function getPortalAccess(
  driverId: string,
): Promise<{ status: PortalAccessStatus; inviteExpiresAt: Date | null }> {
  const [driver] = await db
    .select({ passwordHash: drivers.passwordHash })
    .from(drivers)
    .where(eq(drivers.id, driverId));
  if (driver?.passwordHash != null) return { status: 'active', inviteExpiresAt: null };

  const [invite] = await db
    .select({ expiresAt: userTokens.expiresAt })
    .from(userTokens)
    .where(
      and(
        eq(userTokens.driverId, driverId),
        eq(userTokens.type, PORTAL_INVITE),
        isNull(userTokens.revokedAt),
        gt(userTokens.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(userTokens.expiresAt))
    .limit(1);
  return invite == null
    ? { status: 'none', inviteExpiresAt: null }
    : { status: 'invited', inviteExpiresAt: invite.expiresAt };
}
