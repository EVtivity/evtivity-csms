// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { seedSimulatorTestDriver } from '../seed-simulator-test-driver.js';
import type { db as Db } from '../config.js';

/** A database whose driver lookup answers `rows`; any write fails the test. */
function fakeDb(rows: Array<Record<string, unknown>>) {
  const where = vi.fn((_condition: SQL) => ({ limit: () => Promise.resolve(rows) }));
  const db = {
    select: () => ({ from: () => ({ where }) }),
    insert: () => {
      throw new Error('unexpected insert');
    },
    update: () => {
      throw new Error('unexpected update');
    },
  };
  return { db: db as unknown as typeof Db, where };
}

// Security review AU-L1: the seed must never put prepaid test cards on someone's account.
describe('seedSimulatorTestDriver adoption', () => {
  it('refuses a driver with the email that is not simulator only', async () => {
    const { db } = fakeDb([{ id: 'drv_x', simulatorOnly: false, passwordHash: null }]);
    await expect(seedSimulatorTestDriver(db)).rejects.toThrow('not simulator only');
  });

  it('refuses a simulator-only driver that has a password', async () => {
    const { db } = fakeDb([{ id: 'drv_x', simulatorOnly: true, passwordHash: '$argon2id$x' }]);
    await expect(seedSimulatorTestDriver(db)).rejects.toThrow('has a password');
  });

  it('finds the driver in any letter case', async () => {
    const { db, where } = fakeDb([{ id: 'drv_x', simulatorOnly: false, passwordHash: null }]);
    await expect(seedSimulatorTestDriver(db)).rejects.toThrow();
    const condition = where.mock.calls[0]?.[0];
    const query = new PgDialect().sqlToQuery(condition as SQL);
    expect(query.sql).toContain('lower(');
    expect(query.params).toContain('simulator-test@evtivity.local');
  });
});
