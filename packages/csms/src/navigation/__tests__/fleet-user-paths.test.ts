// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { fleetUserPathAllowed } from '../fleet-user-paths';

describe('fleetUserPathAllowed', () => {
  it('allows the dashboard, the fleet pages, a fleet invoice, the profile and Settings', () => {
    for (const path of [
      '/',
      '/fleets',
      '/fleets/',
      '/fleets/flt_1',
      '/invoices/inv_1',
      '/profile',
      '/settings',
    ]) {
      expect(fleetUserPathAllowed(path), path).toBe(true);
    }
  });

  it('refuses every other page and the fleet write pages', () => {
    for (const path of [
      '/stations',
      '/sessions/ses_1',
      '/tokens',
      '/users',
      '/fleets/new',
      '/fleets/flt_1/drivers/add',
      '/invoices',
      '/settings/ocpp',
    ]) {
      expect(fleetUserPathAllowed(path), path).toBe(false);
    }
  });
});
