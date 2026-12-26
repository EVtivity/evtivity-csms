// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkGate, WorkGateTimeoutError } from '../lib/work-gate.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** Tasks that run until they are ended, and the order they started in. */
function tasks(gate: WorkGate) {
  const started: number[] = [];
  const end = new Map<number, (error?: Error) => void>();
  const run = (n: number): Promise<number> =>
    gate.run(() => {
      started.push(n);
      return new Promise<number>((resolve, reject) => {
        end.set(n, (error) => {
          if (error != null) reject(error);
          else resolve(n);
        });
      });
    });
  return { started, end: (n: number, error?: Error) => end.get(n)?.(error), run };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('WorkGate', () => {
  it('runs two of five at once, the others in the order they came', async () => {
    const { started, end, run } = tasks(new WorkGate(2, 1000));
    const all = Promise.all([1, 2, 3, 4, 5].map(run));
    await settle();
    expect(started).toEqual([1, 2]);
    end(2);
    await settle();
    expect(started).toEqual([1, 2, 3]);
    end(1);
    end(3);
    await settle();
    expect(started).toEqual([1, 2, 3, 4, 5]);
    end(4);
    end(5);
    expect(await all).toEqual([1, 2, 3, 4, 5]);
  });

  it('refuses one that waited too long, and never starts it', async () => {
    const { started, end, run } = tasks(new WorkGate(1, 1000));
    const first = run(1);
    const late = expect(run(2)).rejects.toBeInstanceOf(WorkGateTimeoutError);
    await vi.advanceTimersByTimeAsync(1000);
    await late;
    const third = run(3);
    end(1);
    await first;
    await settle();
    expect(started).toEqual([1, 3]);
    end(3);
    await third;
    // The place is free again.
    const fourth = run(4);
    await settle();
    end(4);
    expect(await fourth).toBe(4);
  });

  it('passes the place on when a task fails', async () => {
    const { started, end, run } = tasks(new WorkGate(1, 1000));
    const first = expect(run(1)).rejects.toThrow('broken');
    const second = run(2);
    await settle();
    end(1, new Error('broken'));
    await first;
    await settle();
    expect(started).toEqual([1, 2]);
    end(2);
    await second;
  });
});
