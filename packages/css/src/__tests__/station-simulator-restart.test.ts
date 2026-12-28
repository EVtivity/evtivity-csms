// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { makeHarness, silenceConsole, stubSql } from './sim-harness.js';

beforeEach(() => {
  silenceConsole();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

// A process that ended during a charge left its transaction open, and the port refused every
// remote start as TxInProgress from then on.
it('ends the transactions of an earlier process before it connects', async () => {
  const order: string[] = [];
  const h = await makeHarness({
    sql: stubSql((q) => {
      if (q.includes('UPDATE css_transactions') && q.includes("status = 'completed'")) {
        order.push(q.replace(/\s+/g, ' '));
      }
      // The memory of the station is built from the open transactions, so they are closed first.
      if (q.includes('token_type, seq_no')) order.push('memory');
      return undefined;
    }),
  });
  vi.spyOn(h.sim.client, 'connect').mockImplementation(() => {
    order.push('connect');
    return Promise.resolve();
  });
  // The harness loads the station once itself.
  order.length = 0;
  await h.sim.start();
  expect(order.at(-1)).toBe('connect');
  expect(order.slice(1)).toEqual(['memory', 'connect']);
  // One kept for a resumption after a power loss goes on.
  expect(order[0]).toContain("status = 'active' AND preserved_at IS NULL");
});
