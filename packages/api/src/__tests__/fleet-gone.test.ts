// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('@evtivity/database', () => ({
  pgErrorCode: (err: { code?: string }) => err.code,
  pgConstraintName: (err: { constraint_name?: string }) => err.constraint_name,
  PG_FOREIGN_KEY_VIOLATION: '23503',
}));

import { fleetIsGone } from '../lib/fleet-gone.js';

const refused = (constraint: string) => ({ code: '23503', constraint_name: constraint });

describe('fleetIsGone', () => {
  it.each(['fleet_drivers', 'fleet_stations', 'fleet_reservations', 'pricing_group_fleets'])(
    'tells that the fleet of a new %s row is gone',
    (table) => {
      expect(fleetIsGone(refused(`${table}_fleet_id_fleets_id_fk`))).toBe(true);
    },
  );

  it('leaves a deleted driver, station or pricing group and every other error', () => {
    expect(fleetIsGone(refused('fleet_drivers_driver_id_drivers_id_fk'))).toBe(false);
    expect(
      fleetIsGone({ code: '23505', constraint_name: 'fleet_drivers_fleet_id_fleets_id_fk' }),
    ).toBe(false);
    expect(fleetIsGone(new Error('other'))).toBe(false);
  });
});
