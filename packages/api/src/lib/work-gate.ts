// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** A task waited its longest for a place in a `WorkGate` and never started. */
export class WorkGateTimeoutError extends Error {
  constructor(readonly waitedMs: number) {
    super(`No place became free within ${String(waitedMs)} ms`);
    this.name = 'WorkGateTimeoutError';
  }
}

/**
 * Runs at most `maxActive` tasks at once in this process, the others in the
 * order they came, for work that takes much memory. A task that waits longer
 * than `maxWaitMs` is refused with `WorkGateTimeoutError` without having
 * started. Hold no database connection around `run`.
 */
export class WorkGate {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly maxActive: number,
    private readonly maxWaitMs: number,
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active < this.maxActive) this.active++;
    else await this.waitForPlace();
    try {
      return await task();
    } finally {
      // The place passes to the next one without being freed in between.
      const next = this.waiting.shift();
      if (next != null) next();
      else this.active--;
    }
  }

  private waitForPlace(): Promise<void> {
    return new Promise((resolve, reject) => {
      const start = (): void => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(new WorkGateTimeoutError(this.maxWaitMs));
      }, this.maxWaitMs);
      this.waiting.push(start);
    });
  }
}
