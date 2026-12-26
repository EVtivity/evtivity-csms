// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const publish = vi.hoisted(() => vi.fn());
vi.mock('@evtivity/lib/pubsub-instance', () => ({ getPubSub: () => ({ publish }) }));

import { pushSessionLimits } from '../lib/session-limit-push.js';

const log = { warn: vi.fn() };
const push = (n: number, evseId: number | null = 1) => ({
  sessionId: `ses_${String(n)}`,
  stationId: `CS-${String(n)}`,
  evseId,
});

beforeEach(() => {
  vi.clearAllMocks();
  publish.mockResolvedValue(undefined);
});

describe('pushSessionLimits', () => {
  it('asks each station for an event, whose answer carries the limit (E16.FR.02)', async () => {
    await pushSessionLimits([push(1), push(2, null)], log);
    const sent = publish.mock.calls.map((c) => JSON.parse(c[1] as string) as object);
    expect(sent).toMatchObject([
      {
        stationId: 'CS-1',
        action: 'TriggerMessage',
        payload: { requestedMessage: 'TransactionEvent', evse: { id: 1 } },
        noQueue: true,
      },
      { stationId: 'CS-2', payload: { requestedMessage: 'TransactionEvent' } },
    ]);
  });

  it('ends at the first connection error, with one log line for all', async () => {
    publish.mockRejectedValueOnce(new Error('redis down'));
    await expect(pushSessionLimits([push(1), push(2), push(3)], log)).resolves.toBeUndefined();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });
});
