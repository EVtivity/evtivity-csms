// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Whether an OCPI partner may register now: the one rule of the credentials
// handshake, for both directions and for the API route that starts one. A
// handshake takes several requests to the partner, up to minutes, so it is
// asked at the start and again under the partner's row lock at the end.

import { sql, type SQL } from 'drizzle-orm';
import { ocpiPartners } from '../schema/ocpi.js';

/**
 * not_found: the partner is gone. changed: an operator acted on it since the
 * handshake began. suspended: only an operator lifts a suspension. connected:
 * it is registered already.
 */
export type RegistrationRefusal = 'not_found' | 'changed' | 'suspended' | 'connected';

/**
 * Why the partner may not register, or null. `startedAt` is the
 * `registrationEpoch` read when the handshake began (null at the start).
 */
export function registrationRefusal(
  partner: { status: string; registrationEpoch: number } | null | undefined,
  startedAt: number | null,
): RegistrationRefusal | null {
  if (partner == null) return 'not_found';
  if (startedAt != null && partner.registrationEpoch !== startedAt) return 'changed';
  if (partner.status === 'suspended') return 'suspended';
  if (partner.status === 'connected') return 'connected';
  return null;
}

/**
 * Columns every operator action on a partner writes with it (disconnect,
 * suspend, resume, a new registration token, delete), and a partner that
 * unregisters: a handshake that is running ends refused, whatever the status
 * was before and is after.
 */
export function endsRunningRegistration(): { registrationEpoch: SQL } {
  return { registrationEpoch: sql`${ocpiPartners.registrationEpoch} + 1` };
}
