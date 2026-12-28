// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Who may start at a reserved EVSE. Which rows count is decided by the database.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

const m = vi.hoisted(() => {
  const state = { rows: [] as unknown[], where: undefined as unknown, bufferMinutes: 15 };
  const chain = {
    from: () => chain,
    where: (condition: unknown) => {
      state.where = condition;
      return chain;
    },
    orderBy: () => Promise.resolve(state.rows),
  };
  return { state, db: { select: () => chain } };
});

vi.mock('@evtivity/database', async () => ({
  db: m.db,
  getReservationSettings: () => Promise.resolve({ bufferMinutes: m.state.bufferMinutes }),
  reservations: (
    await vi.importActual<typeof import('../../../database/src/schema/reservations.js')>(
      '../../../database/src/schema/reservations.js',
    )
  ).reservations,
}));

const { reservationAccess } = await import('../reservation-access.js');

const PLACE = { stationOcppId: 'CS-1', evseId: 2 };
const HOLDER = 'drv_holder';
const OTHER = 'drv_other';

function reservation(driverId: string | null, upcoming: boolean, id = 'rsv_1') {
  return { id, driverId, upcoming, tokenId: null, status: upcoming ? 'scheduled' : 'active' };
}

beforeEach(() => {
  m.state.rows = [];
  m.state.bufferMinutes = 15;
});

describe('reservationAccess', () => {
  it.each([
    ['its driver within the Buffer Time', HOLDER, true, null],
    ['its driver during the reservation', HOLDER, false, null],
    ['another driver within the Buffer Time', OTHER, true, 'RESERVATION_BUFFER_ACTIVE'],
    ['another driver during the reservation', OTHER, false, 'CONNECTOR_RESERVED'],
    ['a guest within the Buffer Time', null, true, 'RESERVATION_BUFFER_ACTIVE'],
    ['a guest during the reservation', null, false, 'CONNECTOR_RESERVED'],
  ])('%s', async (_case, driverId, upcoming, refusal) => {
    m.state.rows = [reservation(HOLDER, upcoming)];
    const access = await reservationAccess(PLACE, driverId);
    expect(access.refusal).toBe(refusal);
    expect(access.own?.id ?? null).toBe(refusal == null ? 'rsv_1' : null);
  });

  it('lets anyone start without a reservation', async () => {
    expect(await reservationAccess(PLACE, OTHER)).toEqual({ refusal: null, own: null });
    expect(await reservationAccess(PLACE, null)).toEqual({ refusal: null, own: null });
  });

  it('a reservation without a driver (a fleet slot, an operator hold) admits nobody', async () => {
    m.state.rows = [reservation(null, false)];
    expect((await reservationAccess(PLACE, HOLDER)).refusal).toBe('CONNECTOR_RESERVED');
    expect((await reservationAccess(PLACE, null)).refusal).toBe('CONNECTOR_RESERVED');
  });

  // Two reservations one after another, both within the Buffer Time of now.
  it.each([
    ['the first has begun', false],
    ['both are ahead', true],
  ])('of two drivers in a row the first decides: %s', async (_case, upcoming) => {
    m.state.rows = [reservation(HOLDER, upcoming), reservation(OTHER, true, 'rsv_2')];
    const access = await reservationAccess(PLACE, HOLDER);
    expect(access.refusal).toBeNull();
    expect(access.own?.id).toBe('rsv_1');

    const refusal = upcoming ? 'RESERVATION_BUFFER_ACTIVE' : 'CONNECTOR_RESERVED';
    expect(await reservationAccess(PLACE, OTHER)).toEqual({ refusal, own: null });
    expect(await reservationAccess(PLACE, null)).toEqual({ refusal, own: null });
  });

  it('a reservation of someone else that has begun refuses in any case', async () => {
    m.state.rows = [reservation(HOLDER, false), reservation(OTHER, false, 'rsv_2')];
    expect((await reservationAccess(PLACE, HOLDER)).refusal).toBe('CONNECTOR_RESERVED');
  });

  it('uses the first of two reservations of the driver', async () => {
    m.state.rows = [reservation(HOLDER, false), reservation(HOLDER, true, 'rsv_2')];
    expect((await reservationAccess(PLACE, HOLDER)).own?.id).toBe('rsv_1');
  });

  it.each([
    [15, 900],
    [0, 0],
    [-5, 0],
  ])('reads up to the Buffer Time of %s minutes ahead', async (minutes, seconds) => {
    m.state.bufferMinutes = minutes;
    await reservationAccess(PLACE, HOLDER);
    const query = new PgDialect().sqlToQuery(m.state.where as SQL);
    expect(query.sql).toMatch(/<= now\(\) \+ make_interval\(secs => \$\d+\)/);
    expect(query.params).toEqual(['CS-1', 'CS-1', 2, 'active', 'scheduled', seconds]);
  });
});
