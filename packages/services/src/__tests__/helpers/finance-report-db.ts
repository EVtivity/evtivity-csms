// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// A database stand-in for the finance report generators: every query builder chain and
// `db.execute` answers the next queued result. The schema and SQL helpers stay real.

export const queuedResults: unknown[][] = [];

/** Queues the rows of the next queries, in the order the generator runs them. */
export function queueResults(...results: unknown[][]): void {
  queuedResults.length = 0;
  queuedResults.push(...results);
}

function next(): unknown[] {
  return queuedResults.shift() ?? [];
}

function chain(): unknown {
  const proxy: unknown = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === 'then') {
          return (resolve: (rows: unknown[]) => unknown) => resolve(next());
        }
        return () => proxy;
      },
    },
  );
  return proxy;
}

/** The parts of `@evtivity/database` the generators read, over the queue. */
export const financeReportDb = {
  db: { select: () => chain(), execute: () => Promise.resolve(next()) },
  getSystemTimezone: () => Promise.resolve('UTC'),
  getCompanyCurrency: () => Promise.resolve('EUR'),
};

/** The cells of a CSV report file: header row first (no quoted commas in the fixtures). */
export function csvCells(data: Buffer): string[][] {
  return data
    .toString('utf-8')
    .replace(/^\uFEFF/, '')
    .split('\r\n')
    .map((line) => line.split(',').map((cell) => cell.replace(/^"|"$/g, '')));
}
