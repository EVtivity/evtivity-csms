// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { poolDb, insertValues, announceCsmsEvent } = vi.hoisted(() => {
  const insertValues = vi.fn(() => Promise.resolve());
  return {
    insertValues,
    poolDb: { insert: vi.fn(() => ({ values: insertValues })) },
    announceCsmsEvent: vi.fn(),
  };
});

vi.mock('../config.js', () => ({ db: poolDb }));
vi.mock('@evtivity/lib/csms-event-announcer', () => ({ announceCsmsEvent }));

const { insertAudits, writeAudit } = await import('../lib/audit.js');

const table = { table: { _: 'siteAuditLog' } as never, idColumn: 'site_id' };
const args = {
  entityId: 'sit_1',
  entityIdSnapshot: 'sit_1',
  action: 'updated',
  actor: 'operator',
} as const;
const NOTICE = ['audit.changed', { eventType: 'audit.changed' }];

beforeEach(() => {
  announceCsmsEvent.mockClear();
  insertValues.mockClear();
});

describe('writeAudit refresh notice', () => {
  it('announces after a written row, on the pool or in a transaction', async () => {
    await writeAudit(table, args);
    expect(insertValues).toHaveBeenCalledTimes(1);
    const tx = { insert: vi.fn(() => ({ values: vi.fn(() => Promise.resolve()) })) };
    await writeAudit(table, args, tx as never);
    // In a transaction the client's begin holds it until the commit (after-commit.test.ts).
    expect(announceCsmsEvent.mock.calls).toEqual([NOTICE, NOTICE]);
  });

  it('announces once for several rows of one statement', async () => {
    await insertAudits(poolDb as never, table, [args, args]);
    expect(insertValues).toHaveBeenCalledTimes(1);
    expect(announceCsmsEvent.mock.calls).toEqual([NOTICE]);
    await insertAudits(poolDb as never, table, []);
    expect(insertValues).toHaveBeenCalledTimes(1);
  });

  it('sends no notice when the insert fails', async () => {
    insertValues.mockRejectedValueOnce(new Error('db down'));
    await writeAudit(table, args);
    expect(announceCsmsEvent).not.toHaveBeenCalled();
  });
});
