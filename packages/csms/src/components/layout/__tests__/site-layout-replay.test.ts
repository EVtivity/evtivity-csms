// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  normalizeConnectorStatus,
  powerAt,
  replayFrame,
  replayLastMinute,
  replayMoment,
  sessionAt,
  withoutLiveSupply,
  withoutTerminalState,
  type ReplayDay,
} from '../site-layout-replay';
import type { LayoutStation } from '../StationCard';
import type { HierarchyLinkNode } from '../site-layout-links';
import { stationDisplayState } from '@evtivity/lib/charger-status';

const FROM = '2026-10-30T04:00:00.000Z';
const TO = '2026-10-31T03:59:59.999Z';
const at = (h: number, m = 0): number => Date.parse(FROM) + (h * 60 + m) * 60_000;
const iso = (h: number, m = 0): string => new Date(at(h, m)).toISOString();

const station = (id: string): LayoutStation => ({
  id,
  stationId: id.toUpperCase(),
  model: 'DC150',
  status: 'available',
  isOnline: true,
  securityProfile: 1,
  positionX: 0,
  positionY: 0,
  placed: true,
  chargingKind: 'dc',
  cellular: false,
  inMaintenance: true,
  displayMessage: 'Live message',
  evses: [
    {
      evseId: 1,
      status: 'available',
      connectors: [
        {
          connectorId: 1,
          connectorType: 'CCS2',
          maxPowerKw: 150,
          status: 'available',
          isPluggedIn: false,
          energyDeliveredWh: null,
        },
      ],
    },
  ],
  session: {
    id: 'ses_live',
    startedAt: iso(20),
    energyDeliveredWh: 1000,
    currentCostCents: 100,
    currency: 'USD',
    driver: null,
  },
});

const day: ReplayDay = {
  date: '2026-10-30',
  timezone: 'America/New_York',
  from: FROM,
  to: TO,
  stations: [
    {
      id: 'a',
      initialOnline: true,
      onlineChanges: [
        { at: iso(15), online: false },
        { at: iso(16), online: true },
      ],
      connectors: [
        {
          evseId: 1,
          connectorId: 1,
          initialStatus: 'Available',
          changes: [
            { at: iso(9), status: 'Occupied' },
            { at: iso(10), status: 'Available' },
            { at: iso(12), status: 'Faulted' },
            { at: iso(13), status: 'Available' },
          ],
        },
      ],
      sessions: [{ startedAt: iso(9), endedAt: iso(10), energyWh: 30_000 }],
      power: [
        { at: iso(9), kw: 120 },
        { at: iso(9, 30), kw: 90 },
      ],
    },
  ],
};

describe('day replay', () => {
  it('maps OCPP connector statuses to the layout spelling', () => {
    expect(normalizeConnectorStatus('Charging')).toBe('occupied');
    expect(normalizeConnectorStatus('SuspendedEV')).toBe('occupied');
    // The stored spelling: a car whose charging paused stays on its charger in the replay.
    for (const stored of [
      'suspended_ev',
      'suspended_evse',
      'idle',
      'ev_connected',
      'discharging',
    ]) {
      expect(normalizeConnectorStatus(stored), stored).toBe('occupied');
    }
    expect(normalizeConnectorStatus('Faulted')).toBe('faulted');
    expect(normalizeConnectorStatus(null)).toBe('unknown');
  });

  it('shows a session charging with its energy so far, spread over the session', () => {
    const frame = replayFrame(day, [station('a')], at(9, 30), at(23));
    const s = frame.stations[0];
    expect(s?.status).toBe('charging');
    expect(s?.evses[0]?.connectors[0]?.energyDeliveredWh).toBe(15_000);
    expect(s != null && stationDisplayState(s)).toBe('charging');
    expect(frame.power.get('a')?.currentDrawKw).toBe(90);
  });

  it('shows a fault, the station going offline and back, and idle power as 0', () => {
    expect(replayFrame(day, [station('a')], at(12, 30), at(23)).stations[0]?.status).toBe(
      'faulted',
    );
    const offline = replayFrame(day, [station('a')], at(15, 30), at(23));
    expect(offline.stations[0]?.isOnline).toBe(false);
    expect(offline.power.get('a')?.currentDrawKw).toBe(0);
    const back = replayFrame(day, [station('a')], at(16, 30), at(23));
    expect(back.stations[0] != null && stationDisplayState(back.stations[0])).toBe('available');
    expect(back.power.get('a')?.currentDrawKw).toBe(0);
  });

  it('leaves out live-only data and shows a station the replay does not cover as offline', () => {
    const frame = replayFrame(day, [station('a'), station('b')], at(8), at(23));
    expect(frame.stations[0]?.session).toBeNull();
    expect(frame.stations[0]?.displayMessage).toBeNull();
    expect(frame.stations[0]?.inMaintenance).toBe(false);
    expect(frame.stations[1]?.isOnline).toBe(false);
  });

  it('shows nothing of now: screen, price, signal, reservation, supply or terminal state', () => {
    const live = (id: string): LayoutStation => ({
      ...station(id),
      screenMessage: { text: 'Hello', source: 'display_message' },
      priceDisplay: { currency: 'EUR', pricePerKwh: 0.5, pricePerMinute: null },
      signal: { bars: 3, dbm: -80 },
      reservation: { startsAt: null, endsAt: iso(20) },
      maintenanceWindow: { startsAt: null, endsAt: iso(20) },
    });
    for (const s of replayFrame(day, [live('a'), live('b')], at(8), at(23)).stations) {
      expect(s).toMatchObject({
        displayMessage: null,
        screenMessage: null,
        priceDisplay: null,
        signal: null,
        reservation: null,
        maintenanceWindow: null,
      });
    }
    const node = (id: string, childPanels: HierarchyLinkNode[] = []): HierarchyLinkNode => ({
      id,
      name: id,
      breakerRatingAmps: 100,
      maxContinuousKw: 50,
      circuits: [],
      childPanels,
      energyAssets: [{ id: `${id}_bat`, type: 'battery', supply: { state: 'fresh', creditKw: 9 } }],
    });
    const [root] = withoutLiveSupply([node('p1', [node('p2')])]);
    const none = { state: 'none', creditKw: 0 };
    expect(root?.energyAssets?.[0]?.supply).toEqual(none);
    expect(root?.ownFixedKw).toBe(0);
    expect(root?.childPanels[0]?.energyAssets?.[0]?.supply).toEqual(none);
    const terminal = { id: 't', name: 'T', stationId: 'a', evseNumber: 1, hasDisplay: true };
    expect(
      withoutTerminalState(new Map([['a', [{ ...terminal, online: true }]]])).get('a'),
    ).toEqual([{ ...terminal, online: null }]);
  });

  it('draws the replayed session with the car, driver and port it had, as live', () => {
    const pedestal = (id: string): LayoutStation => ({
      ...station(id),
      chargingKind: 'ac',
      evses: [1, 2].map((evseId) => ({
        evseId,
        status: 'available',
        connectors: [
          {
            connectorId: 1,
            connectorType: 'Type1',
            maxPowerKw: 7,
            status: 'available',
            isPluggedIn: false,
            energyDeliveredWh: null,
          },
        ],
      })),
    });
    const driver = {
      id: 'drv_1',
      name: 'Ana Ruiz',
      avatar: { kind: 'generated' as const, style: 'avataaars' as const, seed: 's', options: {} },
    };
    const replay: ReplayDay = {
      ...day,
      stations: [
        {
          id: 'p',
          initialOnline: true,
          onlineChanges: [],
          connectors: [],
          sessions: [
            {
              startedAt: iso(9),
              endedAt: iso(11),
              energyWh: 8000,
              evseId: 2,
              id: 'ses_9',
              currency: 'USD',
              vehicle: { color: 'red', bodyType: 'suv' },
              driver,
            },
          ],
          power: [],
        },
      ],
    };
    const frame = replayFrame(replay, [pedestal('p')], at(10), at(23));
    const s = frame.stations[0]!;
    expect(s.session).toEqual({
      id: 'ses_9',
      startedAt: iso(9),
      energyDeliveredWh: 4000,
      currentCostCents: null,
      currency: 'USD',
      evseId: 2,
      driver,
      vehicle: { color: 'red', bodyType: 'suv' },
    });
    // The car plugs in at the EVSE the session ran on (a dual-port pedestal's second port),
    // and that EVSE carries the session, as the live layout's `evses[].session`.
    expect(s.evses[0]?.connectors[0]?.isPluggedIn).toBe(false);
    expect(s.evses[1]?.connectors[0]?.isPluggedIn).toBe(true);
    expect(s.evses[1]?.connectors[0]?.energyDeliveredWh).toBe(4000);
    expect(s.evses[0]?.session).toBeNull();
    expect(s.evses[1]?.session?.id).toBe('ses_9');
  });

  it('shows no session data the replay did not return (no sessions:read)', () => {
    // Older replies and replies without sessions:read name no session id: no session, no car, no driver.
    const frame = replayFrame(day, [station('a')], at(9, 30), at(23));
    expect(frame.stations[0]?.session).toBeNull();
    expect(frame.stations[0]?.evses[0]?.connectors[0]?.isPluggedIn).toBe(true);
  });

  it('runs an open session until now on today, until the end of a past day', () => {
    const open = [{ startedAt: iso(9), endedAt: null, energyWh: 10_000 }];
    expect(sessionAt(open, at(11), at(13))).not.toBeNull();
    expect(sessionAt(open, at(14), at(13))).toBeNull();
  });

  it('counts a power sample only within its 5-minute bucket', () => {
    const power = [{ at: iso(9), kw: 50 }];
    expect(powerAt(power, at(9, 4))).toBe(50);
    expect(powerAt(power, at(9, 6))).toBe(0);
    expect(powerAt(power, at(8, 59))).toBe(0);
  });

  it('turns slider minutes into moments of the day and stops at now on today', () => {
    expect(replayMoment(day, 90)).toBe(at(1, 30));
    expect(replayMoment(day, 5000)).toBe(Date.parse(TO));
    expect(replayLastMinute(day, at(6, 15))).toBe(375);
    expect(replayLastMinute(day, at(48))).toBe(1439);
  });
});
