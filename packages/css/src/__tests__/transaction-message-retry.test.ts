// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi } from 'vitest';
import { TransactionMessageRetry, retrySetting } from '../transaction-message-retry.js';

function harness(attempts: number, intervalSeconds: number) {
  const waits: number[] = [];
  let connected = true;
  const retry = new TransactionMessageRetry({
    isConnected: () => connected,
    settings: () => ({ attempts, intervalSeconds }),
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  return {
    retry,
    waits,
    setConnected: (v: boolean) => {
      connected = v;
    },
  };
}

describe('TransactionMessageRetry', () => {
  it('sends once when the first attempt is answered', async () => {
    const h = harness(3, 60);
    const send = vi.fn().mockResolvedValue({ ok: true });
    await expect(h.retry.send('TransactionEvent', send)).resolves.toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.waits).toEqual([]);
  });

  it('waits interval x transmissions so far before each resend (E13.FR.03)', async () => {
    const h = harness(3, 60);
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('Timeout'))
      .mockRejectedValueOnce(new Error('CALLERROR InternalError'))
      .mockResolvedValue({ ok: true });
    await expect(h.retry.send('TransactionEvent', send)).resolves.toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(3);
    expect(h.waits).toEqual([60_000, 120_000]);
  });

  it('throws the last error after the final attempt (E13.FR.04)', async () => {
    const h = harness(3, 10);
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('first'))
      .mockRejectedValueOnce(new Error('second'))
      .mockRejectedValueOnce(new Error('third'));
    await expect(h.retry.send('StopTransaction', send)).rejects.toThrow('third');
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('does not resend with attempts 1 or 0', async () => {
    for (const attempts of [0, 1]) {
      const h = harness(attempts, 10);
      const send = vi.fn().mockRejectedValue(new Error('Timeout'));
      await expect(h.retry.send('MeterValues', send)).rejects.toThrow('Timeout');
      expect(send).toHaveBeenCalledTimes(1);
    }
  });

  it('throws at once for the offline queue when the socket is down', async () => {
    const h = harness(3, 10);
    h.setConnected(false);
    const send = vi.fn().mockRejectedValue(new Error('Not connected'));
    await expect(h.retry.send('TransactionEvent', send)).rejects.toThrow('Not connected');
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.waits).toEqual([]);
  });

  it('stops resending once the socket drops during the wait', async () => {
    const waits: number[] = [];
    let connected = true;
    const retry = new TransactionMessageRetry({
      isConnected: () => connected,
      settings: () => ({ attempts: 3, intervalSeconds: 10 }),
      sleep: async (ms) => {
        waits.push(ms);
        connected = false;
      },
    });
    const send = vi.fn().mockRejectedValue(new Error('Timeout'));
    await expect(retry.send('TransactionEvent', send)).rejects.toThrow('Timeout');
    expect(send).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([10_000]);
  });

  it('holds later messages until a message under retry is settled, so none overtakes it', async () => {
    let release: () => void = () => {};
    const order: string[] = [];
    const retry = new TransactionMessageRetry({
      isConnected: () => true,
      settings: () => ({ attempts: 2, intervalSeconds: 1 }),
      sleep: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    const first = vi
      .fn()
      .mockImplementationOnce(async () => {
        order.push('first-1');
        throw new Error('Timeout');
      })
      .mockImplementationOnce(async () => {
        order.push('first-2');
        return {};
      });
    const second = vi.fn(async () => {
      order.push('second');
      return {};
    });
    const firstDone = retry.send('TransactionEvent', first);
    await Promise.resolve();
    await Promise.resolve();
    const secondDone = retry.send('TransactionEvent', second);
    await Promise.resolve();
    expect(second).not.toHaveBeenCalled();
    release();
    await Promise.all([firstDone, secondDone]);
    expect(order).toEqual(['first-1', 'first-2', 'second']);
  });
});

describe('retrySetting', () => {
  it('reads a non-negative integer and falls back otherwise', () => {
    expect(retrySetting('5', 3)).toBe(5);
    expect(retrySetting('0', 3)).toBe(0);
    expect(retrySetting(undefined, 3)).toBe(3);
    expect(retrySetting('', 3)).toBe(3);
    expect(retrySetting('-1', 3)).toBe(3);
    expect(retrySetting('2.5', 3)).toBe(3);
    expect(retrySetting('abc', 3)).toBe(3);
  });
});
