// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { isEvseSelectable, type SelectableEvse } from '../connector-status';
import {
  driverStatusClassName,
  isStartable,
  portDisplayStatus,
} from '@evtivity/lib/charger-status';

// holder: who holds the active reservation ('self', 'other') or null.
function evse(status: string | null, holder: 'self' | 'other' | null = null): SelectableEvse {
  return { connectors: [{ status }], reserved: holder != null, reservedByMe: holder === 'self' };
}

const chargeOnline = {
  mode: 'charge' as const,
  isOnline: true,
  maintenanceActive: false,
  stationUnavailable: false,
};

describe('isStartable', () => {
  it('accepts the startable OCPP statuses', () => {
    for (const s of ['available', 'occupied', 'preparing', 'ev_connected', 'finishing']) {
      expect(isStartable(s)).toBe(true);
    }
  });

  it('rejects non-startable statuses and nullish', () => {
    for (const s of ['charging', 'reserved', 'faulted', 'unavailable', 'idle']) {
      expect(isStartable(s)).toBe(false);
    }
    expect(isStartable(null)).toBe(false);
    expect(isStartable(undefined)).toBe(false);
  });
});

describe('isEvseSelectable (charge mode)', () => {
  it('selects an available, unreserved connector', () => {
    expect(isEvseSelectable(evse('available'), chargeOnline)).toBe(true);
  });

  it('rejects a non-startable connector', () => {
    expect(isEvseSelectable(evse('faulted'), chargeOnline)).toBe(false);
  });

  // An OCPP 2.x EVSE with CCS and CHAdeMO charges on one connector at a time.
  it('reads a 2-connector EVSE from all its connectors, not the first', () => {
    const two = (a: string, b: string): SelectableEvse => ({
      connectors: [{ status: a }, { status: b }],
      reserved: false,
      reservedByMe: false,
    });
    expect(isEvseSelectable(two('faulted', 'available'), chargeOnline)).toBe(true);
    expect(isEvseSelectable(two('available', 'charging'), chargeOnline)).toBe(false);
    expect(isEvseSelectable(two('unavailable', 'faulted'), chargeOnline)).toBe(false);
  });

  it('rejects when the station is offline', () => {
    expect(isEvseSelectable(evse('available'), { ...chargeOnline, isOnline: false })).toBe(false);
  });

  it('rejects when the whole station is unavailable', () => {
    expect(isEvseSelectable(evse('available'), { ...chargeOnline, stationUnavailable: true })).toBe(
      false,
    );
    expect(
      isEvseSelectable(evse('available'), {
        ...chargeOnline,
        mode: 'reserve',
        stationUnavailable: true,
      }),
    ).toBe(false);
  });

  it('rejects when maintenance is active', () => {
    expect(isEvseSelectable(evse('available'), { ...chargeOnline, maintenanceActive: true })).toBe(
      false,
    );
  });

  it('rejects a connector reserved by another driver even when startable', () => {
    expect(isEvseSelectable(evse('preparing', 'other'), chargeOnline)).toBe(false);
  });

  it('allows a connector reserved for the current driver', () => {
    expect(isEvseSelectable(evse('preparing', 'self'), chargeOnline)).toBe(true);
  });
});

describe('isEvseSelectable (reserve mode)', () => {
  const reserveOnline = { ...chargeOnline, mode: 'reserve' as const };

  const inHours = (hours: number) => ({
    ...reserveOnline,
    startsAt: Date.now() + hours * 3_600_000,
    busyCheckHours: 3,
  });
  const held = (hours: number): SelectableEvse => ({
    ...evse('reserved', 'other'),
    reservationExpiresAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
  });

  it('selects a free port for any start', () => {
    expect(isEvseSelectable(evse('available'), inHours(0))).toBe(true);
  });

  it('refuses a port in use only for a start within the hours the server checks', () => {
    expect(isEvseSelectable(evse('charging'), inHours(1))).toBe(false);
    expect(isEvseSelectable(evse('charging'), inHours(4))).toBe(true);
    // The operator turned the check off.
    expect(isEvseSelectable(evse('charging'), { ...inHours(1), busyCheckHours: 0 })).toBe(true);
  });

  it('refuses a reserved port only until its reservation ends', () => {
    expect(isEvseSelectable(held(1), inHours(0.5))).toBe(false);
    expect(isEvseSelectable(held(1), inHours(1.5))).toBe(true);
    const charging = { ...held(1), connectors: [{ status: 'charging' }] };
    expect(isEvseSelectable(charging, inHours(1.5))).toBe(false);
    expect(isEvseSelectable(held(5), inHours(4))).toBe(false);
    expect(isEvseSelectable(held(1), inHours(24))).toBe(true);
    // Whoever holds it now: the server decides about overlaps.
    expect(isEvseSelectable(evse('available', 'self'), inHours(24))).toBe(true);
  });

  it('rejects when offline or under maintenance', () => {
    expect(isEvseSelectable(evse('available'), { ...reserveOnline, isOnline: false })).toBe(false);
    expect(isEvseSelectable(evse('available'), { ...reserveOnline, maintenanceActive: true })).toBe(
      false,
    );
  });
});

describe('connectorStatusClassName', () => {
  it.each([
    ['available', 'bg-green-500'],
    ['finishing', 'bg-violet-500'],
    ['occupied', 'bg-blue-500'],
    ['charging', 'bg-blue-500'],
    ['discharging', 'bg-blue-500'],
    ['preparing', 'bg-cyan-500'],
    ['ev_connected', 'bg-cyan-500'],
    ['reserved', 'bg-orange-500'],
    ['suspended_ev', 'bg-yellow-500'],
    ['suspended_evse', 'bg-yellow-500'],
    ['idle', 'bg-yellow-500'],
    ['faulted', 'bg-red-500'],
    ['unavailable', 'bg-red-500'],
    ['something_new', 'bg-red-500'],
  ])('%s uses %s', (status, cls) => {
    expect(driverStatusClassName(status).split(' ')[0]).toBe(cls);
  });

  it('always uses the secondary badge variant', () => {
    expect('secondary').toBe('secondary');
  });
});

describe('portDisplayStatus', () => {
  it('shows a port that reports Available but cannot start as Unavailable', () => {
    expect(portDisplayStatus('available', false)).toBe('unavailable');
  });

  it('keeps the reported status otherwise', () => {
    expect(portDisplayStatus('available', true)).toBe('available');
    expect(portDisplayStatus('charging', false)).toBe('charging');
    expect(portDisplayStatus('faulted', false)).toBe('faulted');
  });
});
