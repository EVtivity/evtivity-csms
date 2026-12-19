// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as jobLoggerModule from '../job-logger.js';
import * as drizzleOrmModule from 'drizzle-orm';

let returningRows: unknown[] = [];
const insertValues: Record<string, unknown>[] = [];
const updateSets: Record<string, unknown>[] = [];
const updateWheres: unknown[] = [];

function makeInsertChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  chain['values'] = vi.fn((payload: Record<string, unknown>) => {
    insertValues.push(payload);
    return chain;
  });
  chain['returning'] = vi.fn(() => Promise.resolve(returningRows));
  return chain;
}

function makeUpdateChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  chain['set'] = vi.fn((payload: Record<string, unknown>) => {
    updateSets.push(payload);
    return chain;
  });
  chain['where'] = vi.fn((cond: unknown) => {
    updateWheres.push(cond);
    return Promise.resolve();
  });
  return chain;
}

const { announceCsmsEvent } = vi.hoisted(() => ({ announceCsmsEvent: vi.fn() }));
vi.mock('@evtivity/lib/csms-event-announcer', () => ({ announceCsmsEvent }));
const WORKER_LOG_NOTICE = ['access.log:worker', { eventType: 'access.log', category: 'worker' }];

vi.mock('@evtivity/database', () => ({
  db: {
    insert: vi.fn(() => makeInsertChain()),
    update: vi.fn(() => makeUpdateChain()),
  },
  workerJobLogs: { id: 'workerJobLogs.id' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn((col: unknown, val: unknown) => ({ col, val })),
  sql: vi.fn((strings: TemplateStringsArray) => ({ sql: strings.join('') })),
}));

describe('job-logger', () => {
  beforeEach(() => {
    returningRows = [];
    insertValues.length = 0;
    updateSets.length = 0;
    updateWheres.length = 0;
    announceCsmsEvent.mockClear();
  });

  describe('logJobStarted', () => {
    it('inserts a started row and returns the new id', async () => {
      returningRows = [{ id: 99 }];
      const { logJobStarted } = jobLoggerModule;

      const id = await logJobStarted('reservation-activate', 'reservations');

      expect(id).toBe(99);
      expect(insertValues[0]).toEqual({
        jobName: 'reservation-activate',
        queue: 'reservations',
        status: 'started',
      });
      expect(announceCsmsEvent.mock.calls).toEqual([WORKER_LOG_NOTICE]);
    });

    it('throws when the insert returns no rows', async () => {
      returningRows = [];
      const { logJobStarted } = jobLoggerModule;

      await expect(logJobStarted('job', 'queue')).rejects.toThrow(
        'Failed to insert worker job log',
      );
      expect(announceCsmsEvent).not.toHaveBeenCalled();
    });
  });

  describe('logJobCompleted', () => {
    it('updates the row to completed with duration', async () => {
      const { eq } = drizzleOrmModule;
      const { logJobCompleted } = jobLoggerModule;

      await logJobCompleted(5, 1234);

      expect(updateSets[0]).toMatchObject({ status: 'completed', durationMs: 1234 });
      expect(updateSets[0]?.['completedAt']).toBeDefined();
      expect(eq).toHaveBeenCalledWith('workerJobLogs.id', 5);
      expect(announceCsmsEvent.mock.calls).toEqual([WORKER_LOG_NOTICE]);
    });
  });

  describe('logJobFailed', () => {
    it('updates the row to failed with duration and error', async () => {
      const { eq } = drizzleOrmModule;
      const { logJobFailed } = jobLoggerModule;

      await logJobFailed(8, 500, 'boom');

      expect(updateSets[0]).toMatchObject({
        status: 'failed',
        durationMs: 500,
        error: 'boom',
      });
      expect(updateSets[0]?.['completedAt']).toBeDefined();
      expect(eq).toHaveBeenCalledWith('workerJobLogs.id', 8);
      expect(announceCsmsEvent.mock.calls).toEqual([WORKER_LOG_NOTICE]);
    });

    it('truncates the error message to 5000 characters', async () => {
      const longError = 'x'.repeat(6000);
      const { logJobFailed } = jobLoggerModule;

      await logJobFailed(9, 100, longError);

      expect((updateSets[0]?.['error'] as string).length).toBe(5000);
    });
  });
});
