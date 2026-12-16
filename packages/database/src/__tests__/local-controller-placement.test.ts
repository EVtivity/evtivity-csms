// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ client: null }));

import {
  assertTreeDeleteKeepsDelegation,
  stationPlacementProblem,
} from '../lib/local-controller-placement.js';

/** A tagged template that answers by the query text. */
function fakeSql(delegatedPanel: boolean, stations: Record<string, unknown>[]) {
  return ((strings: TemplateStringsArray) => {
    const text = strings.join('?');
    if (text.includes('FROM charging_stations')) return Promise.resolve(stations);
    return Promise.resolve(delegatedPanel ? [{ id: 'pnl_1' }] : []);
  }) as never;
}

// While a panel is delegated to a Local Controller, every station under it is
// a member of that controller and every member of a delegating controller is
// under its panel.

const plain = { stationId: 'CS-1', localControllerId: null, controllerDelegated: false };
const memberOfA = { stationId: 'CS-2', localControllerId: 'lc_a', controllerDelegated: true };
const memberOfB = { stationId: 'CS-3', localControllerId: 'lc_b', controllerDelegated: false };

describe('stationPlacementProblem', () => {
  it('lets a station that is no member go anywhere outside a delegated panel', () => {
    expect(stationPlacementProblem(plain, null)).toBeNull();
  });

  it('refuses a station that is no member under a delegated panel', () => {
    expect(stationPlacementProblem(plain, 'lc_a')).toMatch(/not a member/);
  });

  it('refuses a member of another controller under a delegated panel', () => {
    expect(stationPlacementProblem(memberOfB, 'lc_a')).toMatch(/not a member/);
  });

  it('lets a member sit under its own controller panel', () => {
    expect(stationPlacementProblem(memberOfA, 'lc_a')).toBeNull();
  });

  it('refuses a member of a delegating controller outside its panel or unassigned', () => {
    expect(stationPlacementProblem(memberOfA, null)).toMatch(/must stay under/);
  });

  it('lets a member of a controller without a delegated panel go outside any', () => {
    expect(stationPlacementProblem(memberOfB, null)).toBeNull();
  });
});

describe('assertTreeDeleteKeepsDelegation', () => {
  it('refuses deleting a delegated panel even with no station on it', async () => {
    await expect(
      assertTreeDeleteKeepsDelegation('sit_1', [], ['pnl_1'], fakeSql(true, [])),
    ).rejects.toMatchObject({ statusCode: 409, code: 'LOCAL_CONTROLLER_CIRCUIT_INVALID' });
  });

  it('refuses unassigning a member of a delegating controller', async () => {
    const member = { station_id: 'CS-2', local_controller_id: 'lc_a', controller_delegated: true };
    await expect(
      assertTreeDeleteKeepsDelegation('sit_1', ['cir_1'], [], fakeSql(false, [member])),
    ).rejects.toMatchObject({ code: 'LOCAL_CONTROLLER_CIRCUIT_INVALID' });
  });

  it('lets a delete go when no delegation is touched', async () => {
    const plainStation = {
      station_id: 'CS-1',
      local_controller_id: null,
      controller_delegated: false,
    };
    await expect(
      assertTreeDeleteKeepsDelegation(
        'sit_1',
        ['cir_1'],
        ['pnl_1'],
        fakeSql(false, [plainStation]),
      ),
    ).resolves.toBeUndefined();
  });
});
