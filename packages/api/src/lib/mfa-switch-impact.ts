// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { and, count, eq, exists, inArray, not, or, sql, type SQL } from 'drizzle-orm';
import { db, drivers, users, webauthnCredentials, type MfaConfig } from '@evtivity/database';
import { MFA_SETUP_METHODS } from './mfa-enrollment.js';
import { isMfaMethodAllowed } from './mfa-factors.js';

/** The active accounts that a change of the switches leaves with recovery codes at most. */
export interface MfaSwitchImpact {
  operators: number;
  drivers: number;
  /** The caller is one of the operators. */
  includesCaller: boolean;
}

/** `lastingFactors(...).length > 0` of `mfa-factors.ts` for every row of a table. */
function hasLastingFactor(
  table: typeof users | typeof drivers,
  passkeyOwner: SQL | undefined,
  config: MfaConfig,
): SQL {
  const methods = MFA_SETUP_METHODS.filter((method) => isMfaMethodAllowed(method, config));
  const method =
    methods.length > 0
      ? and(eq(table.mfaEnabled, true), sql`coalesce(${inArray(table.mfaMethod, methods)}, false)`)
      : sql`false`;
  const passkey = config.webauthnEnabled
    ? exists(
        db
          .select({ one: sql`1` })
          .from(webauthnCredentials)
          .where(passkeyOwner),
      )
    : sql`false`;
  return or(method, passkey) ?? sql`false`;
}

/**
 * Who loses every lasting factor when the two-factor switches change from `before` to
 * `after`. Their next sign-in needs a recovery code, and without one an administrator resets
 * their two-factor sign-in, so the save asks first and is refused to a caller it would hit.
 */
export async function mfaSwitchImpact(
  before: MfaConfig,
  after: MfaConfig,
  callerId: string,
): Promise<MfaSwitchImpact> {
  const switchedOff =
    MFA_SETUP_METHODS.some(
      (method) => isMfaMethodAllowed(method, before) && !isMfaMethodAllowed(method, after),
    ) ||
    (before.webauthnEnabled && !after.webauthnEnabled);
  if (!switchedOff) return { operators: 0, drivers: 0, includesCaller: false };

  const ofUser = eq(webauthnCredentials.userId, users.id);
  const ofDriver = eq(webauthnCredentials.driverId, drivers.id);
  const [[operatorRow], [driverRow]] = await Promise.all([
    db
      .select({
        total: count(),
        caller: sql<number>`count(*) filter (where ${users.id} = ${callerId})`.mapWith(Number),
      })
      .from(users)
      .where(
        and(
          eq(users.isActive, true),
          hasLastingFactor(users, ofUser, before),
          not(hasLastingFactor(users, ofUser, after)),
        ),
      ),
    db
      .select({ total: count() })
      .from(drivers)
      .where(
        and(
          eq(drivers.isActive, true),
          hasLastingFactor(drivers, ofDriver, before),
          not(hasLastingFactor(drivers, ofDriver, after)),
        ),
      ),
  ]);
  return {
    operators: operatorRow?.total ?? 0,
    drivers: driverRow?.total ?? 0,
    includesCaller: (operatorRow?.caller ?? 0) > 0,
  };
}
