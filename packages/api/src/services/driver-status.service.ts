// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, eq } from 'drizzle-orm';
import { db, driverTokens } from '@evtivity/database';
import type { AuditActorInfo } from '../lib/audit-actor.js';
import * as tokenService from './token.service.js';
import { revokeDriverEmailLinks } from './driver-email.service.js';
import { endDriverSessions } from './refresh-token.service.js';
import { deleteWebauthnCredentials } from './mfa-factor.service.js';

interface Logger {
  warn: (obj: unknown, msg?: string) => void;
}

export interface DriverStatusContext {
  actor: AuditActorInfo;
  log: Logger;
}

/** The token service actor of a request actor (it records operators and drivers by id). */
function tokenActor(actor: AuditActorInfo): tokenService.TokenActor {
  if (actor.actorUserId != null) return { type: 'operator', userId: actor.actorUserId };
  if (actor.actorDriverId != null) return { type: 'driver', driverId: actor.actorDriverId };
  return { type: 'system' };
}

/**
 * Applies a driver deactivation after `drivers.is_active` was set to false,
 * by PATCH /v1/drivers/:id or DELETE /v1/drivers/:id. Idempotent: a repeated
 * call finds nothing left to change.
 *
 * - Ends every session (`endDriverSessions`): raises the session version so
 *   no access token issued before works after a reactivation, revokes every
 *   refresh token, and ends the driver's open portal streams on every pod.
 * - Revokes the open emailed links (invitation, reset, verification).
 * - Deactivates every active token of the driver through the token service
 *   (audit, local auth list bump, driver notification). OCPP authorization
 *   reads the token status, so this is what stops RFID and app starts.
 *   They carry `DRIVER_DEACTIVATION_REASON`, so a reactivation can offer them
 *   back (`reactivateDriverTokens`); one turned off on purpose before (a lost
 *   RFID card) never comes back with the driver.
 *
 * Returns the number of tokens it deactivated.
 */
export async function applyDriverDeactivation(
  driverId: string,
  ctx: DriverStatusContext,
): Promise<{ tokensDeactivated: number }> {
  try {
    await endDriverSessions(driverId);
    await revokeDriverEmailLinks(driverId);
  } catch (err) {
    // fail-open: the driver is already inactive, so every portal request,
    // refresh and emailed link is refused by its own status check (P9).
    ctx.log.warn({ err, driverId }, 'Revoking the sessions of a deactivated driver failed');
  }

  try {
    await deleteWebauthnCredentials({ driverId });
  } catch (err) {
    // fail-open: an inactive driver cannot sign in, so a passkey left behind signs nobody in.
    ctx.log.warn({ err, driverId }, 'Removing the passkeys of a deactivated driver failed');
  }

  // The fleet cards go back to their fleets first (suspended, no revocation),
  // so the fleet can hand them out again; the bulk step below would block them.
  await tokenService.releaseMemberFleetCards({ driverId }, tokenActor(ctx.actor));

  const activeTokens = await db
    .select({ id: driverTokens.id })
    .from(driverTokens)
    .where(and(eq(driverTokens.driverId, driverId), eq(driverTokens.isActive, true)));
  if (activeTokens.length === 0) return { tokensDeactivated: 0 };
  const { updated } = await tokenService.bulkSetActive(
    activeTokens.map((t) => t.id),
    false,
    tokenActor(ctx.actor),
    { revokedReason: tokenService.DRIVER_DEACTIVATION_REASON },
  );
  return { tokensDeactivated: updated };
}

/**
 * Turns on the chosen ones of the tokens the deactivation of the driver turned
 * off, and no others. The rest stay off for good (`forgetTokensRevokedWithDriver`).
 * Runs on every write that makes the driver active, idempotent.
 */
export async function reactivateDriverTokens(
  driverId: string,
  tokenIds: readonly string[],
  ctx: DriverStatusContext,
): Promise<{ tokensReactivated: number }> {
  const { updated } = await tokenService.bulkSetActive([...tokenIds], true, tokenActor(ctx.actor), {
    revokedWithDriver: driverId,
  });
  await tokenService.forgetTokensRevokedWithDriver(driverId);
  return { tokensReactivated: updated };
}
