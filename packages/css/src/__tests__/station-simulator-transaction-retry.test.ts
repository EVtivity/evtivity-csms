// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { makeHarness, priv, silenceConsole, type Harness } from './sim-harness.js';

// OCPP 2.x E13 and OCPP 1.6 section 4.10: a transaction message the CSMS did not
// answer, or refused, while the socket stays up is sent again after interval x
// transmissions so far, up to the configured attempts, then discarded.

function queue(h: Harness): unknown[] {
  return priv(h, 'offlineMessageQueue') as unknown[];
}

function setOnline(h: Harness, online: boolean): void {
  (h.sim.client as unknown as { isConnected: boolean }).isConnected = online;
}

/** Fails the first `failures` calls of `action` with a timeout, answers the rest. */
function failing(action: string, failures: number) {
  let left = failures;
  return (a: string): unknown => {
    if (a === action && left > 0) {
      left--;
      throw new Error(`Timeout waiting for ${a} response`);
    }
    return undefined;
  };
}

beforeEach(() => {
  silenceConsole();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('OCPP 2.1 TransactionEvent retry (E13)', () => {
  it('uses the device model defaults: 3 attempts, 60 s then 120 s', async () => {
    const h = await makeHarness({ respond: failing('TransactionEvent', 2) });
    const done = h.sim.sendTransactionEvent(1, 'Updated', {
      triggerReason: 'Trigger',
      transactionId: 'tx-1',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.sent('TransactionEvent')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(h.sent('TransactionEvent')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.sent('TransactionEvent')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(h.sent('TransactionEvent')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(h.sent('TransactionEvent')).toHaveLength(3);
    // The same message each time, never set offline.
    const [a, b, c] = h.sent('TransactionEvent');
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(a?.['offline']).toBeUndefined();
    expect(queue(h)).toHaveLength(0);
  });

  it('follows MessageAttempts and MessageAttemptInterval of TransactionEvent', async () => {
    const h = await makeHarness({ respond: failing('TransactionEvent', 5) });
    h.sim.setConfigValue('OCPPCommCtrlr.MessageAttempts#TransactionEvent', '2');
    h.sim.setConfigValue('OCPPCommCtrlr.MessageAttemptInterval#TransactionEvent', '5');
    const done = h.sim.sendTransactionEvent(1, 'Updated', {
      triggerReason: 'Trigger',
      transactionId: 'tx-2',
    });
    const outcome = expect(done).rejects.toThrow('Timeout');
    await vi.advanceTimersByTimeAsync(5_000);
    await outcome;
    expect(h.sent('TransactionEvent')).toHaveLength(2);
    expect(queue(h)).toHaveLength(0);
  });

  it('queues the message offline when the socket drops during the wait', async () => {
    const h = await makeHarness({ respond: failing('TransactionEvent', 1) });
    const done = h.sim.sendTransactionEvent(1, 'Updated', {
      triggerReason: 'Trigger',
      transactionId: 'tx-3',
    });
    await vi.advanceTimersByTimeAsync(0);
    setOnline(h, false);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(done).resolves.toEqual({});
    expect(h.sent('TransactionEvent')).toHaveLength(1);
    expect(queue(h)).toHaveLength(1);
  });
});

describe('OCPP 1.6 transaction message retry (4.10)', () => {
  it('resends StopTransaction with TransactionMessageRetryInterval 30 s, then 60 s', async () => {
    const h = await makeHarness({ protocol: 'ocpp1.6', respond: failing('StopTransaction', 2) });
    const done = h.sim.sendStopTransaction(4242, 1000);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.sent('StopTransaction')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.sent('StopTransaction')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(h.sent('StopTransaction')).toHaveLength(3);
  });

  it('resends StartTransaction and returns the answered transaction id', async () => {
    const h = await makeHarness({ protocol: 'ocpp1.6', respond: failing('StartTransaction', 1) });
    const done = h.sim.sendStartTransaction(1, 'TAG-1');
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(done).resolves.toMatchObject({ transactionId: 4242 });
    expect(h.sent('StartTransaction')).toHaveLength(2);
  });

  it('follows TransactionMessageAttempts and stops after the last attempt', async () => {
    const h = await makeHarness({ protocol: 'ocpp1.6', respond: failing('StopTransaction', 9) });
    h.sim.setConfigValue('TransactionMessageAttempts', '4');
    h.sim.setConfigValue('TransactionMessageRetryInterval', '1');
    const done = h.sim.sendStopTransaction(4242, 1000);
    const outcome = expect(done).rejects.toThrow('Timeout');
    // Waits of 1 s, 2 s and 3 s.
    await vi.advanceTimersByTimeAsync(6_000);
    await outcome;
    expect(h.sent('StopTransaction')).toHaveLength(4);
  });

  it('resends a transaction MeterValues through the transaction message path', async () => {
    const h = await makeHarness({ protocol: 'ocpp1.6', respond: failing('MeterValues', 1) });
    const send = (
      priv(h, 'sendTransactionMessage16') as (
        a: string,
        p: Record<string, unknown>,
      ) => Promise<void>
    ).bind(h.sim);
    const done = send('MeterValues', { connectorId: 1, transactionId: 4242, meterValue: [] });
    await vi.advanceTimersByTimeAsync(30_000);
    await done;
    expect(h.sent('MeterValues')).toHaveLength(2);
    expect(queue(h)).toHaveLength(0);
  });
});
