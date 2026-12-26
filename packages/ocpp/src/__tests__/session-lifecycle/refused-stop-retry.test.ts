// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const repeatSessionStop = vi.hoisted(() => vi.fn(() => Promise.resolve(true)));
vi.mock('../../server/session-lifecycle/payment-stop.js', () => ({ repeatSessionStop }));

const { createRefusedStopRetry } =
  await import('../../server/session-lifecycle/refused-stop-retry.js');

let rows: Array<{ id: string }> = [];
const deps = {
  sql: () => Promise.resolve(rows),
  pubsub: {},
  logger: {},
} as unknown as Parameters<typeof createRefusedStopRetry>[0];

beforeEach(() => {
  vi.useFakeTimers();
  repeatSessionStop.mockClear();
  rows = [{ id: 'ses_1' }];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createRefusedStopRetry', () => {
  it('asks again after 2, 5 and 10 seconds, then leaves it to the reports', async () => {
    const refused = createRefusedStopRetry(deps);
    for (const [i, seconds] of [2, 5, 10].entries()) {
      await refused('CS-1', 'tx-1');
      vi.advanceTimersByTime(seconds * 1000 - 1);
      expect(repeatSessionStop).toHaveBeenCalledTimes(i);
      vi.advanceTimersByTime(1);
      expect(repeatSessionStop).toHaveBeenCalledTimes(i + 1);
    }
    expect(repeatSessionStop).toHaveBeenLastCalledWith(deps, 'CS-1', 'ses_1', 1);
    await refused('CS-1', 'tx-1');
    vi.advanceTimersByTime(60_000);
    expect(repeatSessionStop).toHaveBeenCalledTimes(3);
  });

  it('leaves a stop alone that the CSMS did not decide itself', async () => {
    rows = [];
    await createRefusedStopRetry(deps)('CS-1', 'tx-1');
    vi.advanceTimersByTime(60_000);
    expect(repeatSessionStop).not.toHaveBeenCalled();
  });
});
