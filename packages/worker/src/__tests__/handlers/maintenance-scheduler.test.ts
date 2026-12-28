// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Fail-open of the minute job: one step that throws never stops the others. What
// is due, in which order and at which time runs against the real database in
// maintenance-scheduler.integration.test.ts.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Logger } from 'pino';

const m = vi.hoisted(() => ({
  due: [] as { id: string }[][],
  enterMaintenance: vi.fn(),
  exitMaintenance: vi.fn(),
  closeMissedWindows: vi.fn(),
  queueLostStarts: vi.fn(),
  queueUnfinishedMaintenance: vi.fn(),
}));
vi.mock('@evtivity/database', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: { select: () => ({ from: () => ({ where: () => Promise.resolve(m.due.shift() ?? []) }) }) },
}));
vi.mock('@evtivity/services/maintenance.service', () => m);

import { maintenanceSchedulerHandler } from '../../handlers/maintenance-scheduler.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const down = new Error('down');

beforeEach(() => {
  vi.clearAllMocks();
  // The ends are read first, then the starts.
  m.due = [
    [{ id: 'mne_end_1' }, { id: 'mne_end_2' }],
    [{ id: 'mne_1' }, { id: 'mne_2' }],
  ];
  for (const fn of [m.closeMissedWindows, m.queueLostStarts, m.queueUnfinishedMaintenance]) {
    fn.mockResolvedValue(0);
  }
});

describe('maintenanceSchedulerHandler', () => {
  it('runs every step although each of them fails once', async () => {
    m.exitMaintenance.mockRejectedValueOnce(down);
    m.enterMaintenance.mockRejectedValueOnce(down);
    m.closeMissedWindows.mockRejectedValueOnce(down);
    m.queueLostStarts.mockRejectedValueOnce(down);
    m.queueUnfinishedMaintenance.mockRejectedValueOnce(down);
    await expect(maintenanceSchedulerHandler(log)).resolves.toBeUndefined();
    expect(m.exitMaintenance.mock.calls.map((c) => c[0] as string)).toEqual([
      'mne_end_1',
      'mne_end_2',
    ]);
    expect(m.enterMaintenance.mock.calls.map((c) => c[0] as string)).toEqual(['mne_1', 'mne_2']);
    expect(m.queueUnfinishedMaintenance).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledTimes(5);
  });

  it('reports what it found', async () => {
    m.closeMissedWindows.mockResolvedValueOnce(1);
    m.queueLostStarts.mockResolvedValueOnce(2);
    m.queueUnfinishedMaintenance.mockResolvedValueOnce(3);
    await maintenanceSchedulerHandler(log);
    expect(log.info).toHaveBeenCalledWith(
      { activated: 2, ended: 2, missed: 1, restarted: 2, unfinished: 3 },
      'maintenance-scheduler tick',
    );
  });
});
