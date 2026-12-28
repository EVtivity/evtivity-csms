// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Free vend on OCPP 2.x: authorization off and TxStartPoint EVConnected start the transaction with
// the cable. The simulator took the settings and then waited for a driver.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { liveHarness, silenceConsole } from './sim-harness.js';

beforeEach(() => {
  silenceConsole();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

const started = (h: Awaited<ReturnType<typeof liveHarness>>) =>
  h.sent('TransactionEvent').filter((e) => e['eventType'] === 'Started');

describe.each(['ocpp2.1', 'ocpp2.0.1'] as const)('free vend on %s', (protocol) => {
  it('starts with the cable, without a driver', async () => {
    const h = await liveHarness(protocol);
    h.sim.setConfigValue('AuthCtrlr.Enabled', 'false');
    h.sim.setConfigValue('TxCtrlr.TxStartPoint', 'EVConnected');
    await h.sim.plugIn(1);
    expect(h.sent('Authorize')).toHaveLength(0);
    expect(started(h)).toHaveLength(1);
    expect(started(h)[0]).toMatchObject({
      triggerReason: 'CablePluggedIn',
      idToken: { idToken: '', type: 'NoAuthorization' },
    });

    // A driver who still presents an RFID card just charges.
    await h.sim.startCharging(1, 'CARD-1');
    expect(started(h)).toHaveLength(1);
  });

  it.each([
    ['AuthCtrlr.Enabled', 'false'],
    ['TxCtrlr.TxStartPoint', 'EVConnected'],
  ])('waits for the driver with only %s set', async (key, value) => {
    const h = await liveHarness(protocol);
    h.sim.setConfigValue(key, value);
    await h.sim.plugIn(1);
    expect(started(h)).toHaveLength(0);
  });
});
