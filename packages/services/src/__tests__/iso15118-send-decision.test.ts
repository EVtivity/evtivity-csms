// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  loadManagedStation,
  iso15118SendDecision,
  scheduleLimitW,
  type Iso15118SendInput,
  type TxProfileStation,
} from '../iso15118-send-decision.js';

const NOW_MS = Date.parse('2026-10-13T10:00:00.000Z');

const station = (overrides: Partial<TxProfileStation> = {}): TxProfileStation => ({
  managed: true,
  loadManagementEnabled: true,
  loadLimitMethod: 'station_max',
  ...overrides,
});

const input = (overrides: Partial<Iso15118SendInput> = {}): Iso15118SendInput => ({
  iso15118Enabled: true,
  transactionId: 'tx-1',
  station: station(),
  ...overrides,
});

describe('scheduleLimitW', () => {
  it('takes the lowest of EV, connector and session cap', () => {
    const base = { evMaxW: 22000, connectorMaxW: 11000, energyWh: null, departureTime: null };
    expect(scheduleLimitW({ ...base, sessionCapW: 7000, nowMs: NOW_MS })).toBe(7000);
    expect(scheduleLimitW({ ...base, nowMs: NOW_MS })).toBe(11000);
  });

  it('lowers the limit to the rate that delivers the energy by departure', () => {
    expect(
      scheduleLimitW({
        evMaxW: 22000,
        connectorMaxW: null,
        energyWh: 10000,
        departureTime: '2026-10-13T14:00:00.000Z',
        nowMs: NOW_MS,
      }),
    ).toBe(2500);
  });
});

describe('loadManagedStation', () => {
  it('holds every managed station while load management is on, whatever its method', () => {
    for (const loadLimitMethod of ['station_max', 'evse_defaults_l1', 'evse_defaults_l0', null]) {
      expect(loadManagedStation(station({ loadLimitMethod }))).toBe(true);
    }
  });

  it('holds no station off its circuit, with load management off, or unknown', () => {
    expect(loadManagedStation(station({ managed: false }))).toBe(false);
    expect(loadManagedStation(station({ loadManagementEnabled: false }))).toBe(false);
    expect(loadManagedStation(null)).toBe(false);
  });
});

describe('iso15118SendDecision', () => {
  it('sends a TxProfile for the transaction with the schedule limit at the session cap', () => {
    expect(
      iso15118SendDecision(
        input({
          station: station({ managed: false }),
          cap: { capKw: 4.1404 },
          schedule: {
            evMaxW: 22000,
            connectorMaxW: 11000,
            energyWh: null,
            departureTime: null,
            nowMs: NOW_MS,
          },
        }),
      ),
    ).toEqual({ send: true, transactionId: 'tx-1', limitW: 4140 });
  });

  it('answers whether to send without a limit before the cap and needs are read', () => {
    expect(iso15118SendDecision(input({ station: null }))).toEqual({
      send: true,
      transactionId: 'tx-1',
      limitW: null,
    });
  });

  it('sends nothing while the setting is off or without a transaction', () => {
    expect(iso15118SendDecision(input({ iso15118Enabled: false }))).toEqual({
      send: false,
      reason: 'disabled',
    });
    expect(iso15118SendDecision(input({ transactionId: null }))).toEqual({
      send: false,
      reason: 'no_transaction',
    });
  });

  it('sends nothing to a load-managed station on any method, whatever its caps', () => {
    for (const loadLimitMethod of ['station_max', 'evse_defaults_l1', 'evse_defaults_l0']) {
      expect(
        iso15118SendDecision(
          input({
            station: station({ loadLimitMethod }),
            cap: { capKw: 22 },
            schedule: {
              evMaxW: 22000,
              connectorMaxW: null,
              energyWh: null,
              departureTime: null,
              nowMs: NOW_MS,
            },
          }),
        ),
      ).toEqual({ send: false, reason: 'load_managed' });
    }
  });

  it('leaves a session the depot plan owns to the plan, before the load management gate', () => {
    expect(iso15118SendDecision(input({ depotPlanned: true }))).toEqual({
      send: false,
      reason: 'depot_plan',
    });
    expect(
      iso15118SendDecision(
        input({
          depotPlanned: true,
          station: station({ loadLimitMethod: 'evse_defaults_l1' }),
        }),
      ),
    ).toEqual({ send: false, reason: 'depot_plan' });
  });
});

describe('Local Controller zone members (CSMS review L6)', () => {
  it('sends no TxProfile to a zone member, also without CSMS load management', () => {
    const member = station({ managed: false, loadManagementEnabled: false, zoneMember: true });
    expect(loadManagedStation(member)).toBe(true);
    expect(iso15118SendDecision(input({ station: member }))).toEqual({
      send: false,
      reason: 'load_managed',
    });
  });

  it('still sends to an unmanaged station outside a zone', () => {
    const plain = station({ managed: false, loadManagementEnabled: false });
    expect(iso15118SendDecision(input({ station: plain })).send).toBe(true);
  });
});
