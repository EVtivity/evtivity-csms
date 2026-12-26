// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { reservationHoldingMinutes } from '../reservation-holding.js';

describe('reservationHoldingMinutes', () => {
  it('counts from the start to the expiry, to the nearest minute', () => {
    expect(
      reservationHoldingMinutes({
        startsAt: '2026-10-09T10:00:00Z',
        createdAt: '2026-10-09T08:00:00Z',
        expiresAt: '2026-10-09T10:30:40Z',
      }),
    ).toBe(31);
  });

  it('counts an instant reservation from its creation', () => {
    expect(
      reservationHoldingMinutes({
        startsAt: null,
        createdAt: new Date('2026-10-09T08:00:00Z'),
        expiresAt: new Date('2026-10-09T08:30:00Z'),
      }),
    ).toBe(30);
  });

  it('counts 60 minutes as 60 whatever the phone and the server clock differ', () => {
    const createdAt = new Date('2026-10-09T08:00:00Z');
    const minutes = (offMs: number) =>
      reservationHoldingMinutes({
        startsAt: null,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + 60 * 60_000 + offMs),
      });
    expect([-20_000, -250, 0, 250, 20_000].map(minutes)).toEqual([60, 60, 60, 60, 60]);
  });

  it('counts a hold of a few seconds as one minute', () => {
    expect(
      reservationHoldingMinutes({
        startsAt: null,
        createdAt: '2026-10-09T08:00:00Z',
        expiresAt: '2026-10-09T08:00:10Z',
      }),
    ).toBe(1);
  });

  it('is 0 for an expiry before the start or an invalid date', () => {
    expect(
      reservationHoldingMinutes({
        startsAt: '2026-10-09T10:00:00Z',
        createdAt: '2026-10-09T08:00:00Z',
        expiresAt: '2026-10-09T09:00:00Z',
      }),
    ).toBe(0);
    expect(
      reservationHoldingMinutes({ startsAt: 'x', createdAt: 'y', expiresAt: '2026-10-09' }),
    ).toBe(0);
  });
});
