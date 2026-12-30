// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * `reservation.enabled` blocks new reservations only. What honours an existing one
 * (activation, expiry, cancellation with its fees, notices) never reads the switch.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const SERVICES = '../../../services/src';
const FILES = [
  '../reservation-worker.ts',
  '../handlers/reservation-activate.ts',
  '../handlers/reservation-expiry-check.ts',
  `${SERVICES}/reservation-cancel.ts`,
  `${SERVICES}/reservation-expiry.ts`,
  `${SERVICES}/reservation-notify.ts`,
];

describe('existing reservations while new ones are off', () => {
  it.each(FILES)('%s does not read the switch', (file) => {
    const source = readFileSync(resolve(import.meta.dirname, file), 'utf8');
    expect(source).not.toMatch(
      /isReservationEnabled|assertNewReservationsAllowed|reservation\.enabled|[sS]ettings\.enabled/,
    );
  });
});
