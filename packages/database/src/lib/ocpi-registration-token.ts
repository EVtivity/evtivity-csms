// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// OCPI registration tokens (CREDENTIALS_TOKEN_A, OCPI 2.3.0 7.1). The one
// writer for the API (partner create, a new token for a partner that has not
// registered yet) and the seed. Each token is bound to its partner: the OCPI
// server accepts it only on versions, version details and credentials, and
// only for a registration whose roles carry that partner's country code and
// party id.

import { randomBytes } from 'node:crypto';
import * as argon2 from 'argon2';
import { and, eq } from 'drizzle-orm';
import type { db as defaultDb } from '../config.js';
import { ocpiCredentialsTokens, ocpiPartners } from '../schema/ocpi.js';
import { endsRunningRegistration } from './ocpi-registration-guard.js';

type TokenDb = Pick<typeof defaultDb, 'insert' | 'update'>;

/**
 * A registration token is accepted for this long after it was issued:
 * a leaked token A of a partner that never registered stops working. The
 * operator issues a new one for a partner still pending.
 */
export const OCPI_REGISTRATION_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** True when a registration token issued at `createdAt` is past its lifetime. */
export function isOcpiRegistrationTokenExpired(createdAt: Date, now: number = Date.now()): boolean {
  return now - createdAt.getTime() > OCPI_REGISTRATION_TOKEN_TTL_MS;
}

/**
 * Retires the partner's open registration tokens and stores a new one, bound
 * to the partner. A registration that is running ends refused. Returns the plaintext token: shown once, never stored.
 */
export async function issueOcpiRegistrationToken(
  partnerId: string,
  database: TokenDb,
): Promise<string> {
  const token = randomBytes(32).toString('hex');
  const tokenHash = await argon2.hash(token);

  // The partner row first: every change of a partner and its tokens locks it.
  await database
    .update(ocpiPartners)
    .set(endsRunningRegistration())
    .where(eq(ocpiPartners.id, partnerId));
  await database
    .update(ocpiCredentialsTokens)
    .set({ isActive: false })
    .where(
      and(
        eq(ocpiCredentialsTokens.partnerId, partnerId),
        eq(ocpiCredentialsTokens.direction, 'issued'),
        eq(ocpiCredentialsTokens.kind, 'registration'),
        eq(ocpiCredentialsTokens.isActive, true),
      ),
    );
  await database.insert(ocpiCredentialsTokens).values({
    partnerId,
    tokenHash,
    tokenPrefix: token.slice(0, 8),
    direction: 'issued',
    kind: 'registration',
    isActive: true,
  });
  return token;
}
