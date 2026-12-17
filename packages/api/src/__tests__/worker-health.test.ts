// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import {
  CRON_OVERDUE_GRACE_MINUTES,
  cronExpectedRunAt,
  isCronOverdue,
  isCronOverdueRecently,
  unfinishedGaugeWindow,
} from '../lib/worker-health.js';

// Schedules every 5 minutes read the same in every process time zone.
const NOW = new Date('2026-12-17T12:02:00.000Z');
const minutesAgo = (m: number): Date => new Date(NOW.getTime() - m * 60_000);

describe('cronExpectedRunAt', () => {
  it('is the last due time at or before now minus the grace', () => {
    // Now minus 10 minutes is 11:52, the last 5-minute mark 11:50.
    expect(cronExpectedRunAt('*/5 * * * *', NOW)?.toISOString()).toBe('2026-12-17T11:50:00.000Z');
    expect(CRON_OVERDUE_GRACE_MINUTES).toBe(10);
  });

  it('is null for a schedule that does not parse', () => {
    expect(cronExpectedRunAt('not a cron', NOW)).toBeNull();
  });
});

describe('isCronOverdue', () => {
  const cron = (times: { lastRunAt?: Date; updatedAt?: Date; createdAt?: Date }) => ({
    schedule: '*/5 * * * *',
    lastRunAt: times.lastRunAt ?? null,
    updatedAt: times.updatedAt ?? null,
    createdAt: times.createdAt ?? null,
  });

  it('is overdue when nothing happened since the due time', () => {
    // Due 11:50; the last activity at 11:49.
    expect(isCronOverdue(cron({ lastRunAt: minutesAgo(13), updatedAt: minutesAgo(13) }), NOW)).toBe(
      true,
    );
  });

  it('is on time when a run started or ended after the due time', () => {
    expect(isCronOverdue(cron({ lastRunAt: minutesAgo(30), updatedAt: minutesAgo(11) }), NOW)).toBe(
      false,
    );
    expect(isCronOverdue(cron({ lastRunAt: minutesAgo(1) }), NOW)).toBe(false);
  });

  it('counts a cron added after its due time as on time', () => {
    expect(isCronOverdue(cron({ createdAt: minutesAgo(5) }), NOW)).toBe(false);
  });

  it('counts a cron without any time as overdue', () => {
    expect(isCronOverdue(cron({}), NOW)).toBe(true);
  });

  it('never flags a schedule that does not parse', () => {
    expect(isCronOverdue({ ...cron({}), schedule: 'every day' }, NOW)).toBe(false);
  });
});

describe('isCronOverdue for a run still going', () => {
  it('flags a run that started before its due time and still runs past the grace', () => {
    // A 5-minute cron whose run started at 11:40 and is still running at 12:02 (due 11:50).
    const running = {
      schedule: '*/5 * * * *',
      lastRunAt: minutesAgo(30),
      updatedAt: minutesAgo(22),
      createdAt: minutesAgo(10_000),
    };
    expect(isCronOverdue(running, NOW)).toBe(true);
  });
});

describe('isCronOverdueRecently (the gauge)', () => {
  const HOUR = 3_600_000;
  // A daily cron, read in the process time zone: the dates are built from its own due time.
  const due = cronExpectedRunAt('0 3 * * *', NOW);
  if (due == null) throw new Error('daily schedule did not parse');
  const daily = {
    schedule: '0 3 * * *',
    // It last ran the day before its missed due time.
    lastRunAt: new Date(due.getTime() - 24 * HOUR + 60_000),
    updatedAt: new Date(due.getTime() - 24 * HOUR + 60_000),
    createdAt: new Date(due.getTime() - 30 * 24 * HOUR),
  };

  it('counts a missed daily run while the outage is recent', () => {
    const at = new Date(due.getTime() + 30 * 60_000);
    expect(isCronOverdue(daily, at)).toBe(true);
    expect(isCronOverdueRecently(daily, at)).toBe(true);
  });

  it('stops counting the missed run once the outage spanning it has ended, the Dashboard flag stays', () => {
    // The stack was down over the due time and is back four hours later.
    const at = new Date(due.getTime() + 4 * HOUR);
    expect(isCronOverdue(daily, at)).toBe(true);
    expect(isCronOverdueRecently(daily, at)).toBe(false);
  });

  it('keeps a frequent cron counted while its scheduler stays down', () => {
    const stopped = {
      schedule: '*/5 * * * *',
      lastRunAt: minutesAgo(300),
      updatedAt: minutesAgo(300),
      createdAt: minutesAgo(10_000),
    };
    expect(isCronOverdueRecently(stopped, NOW)).toBe(true);
  });

  it('never counts a cron that is on time', () => {
    const onTime = { ...daily, lastRunAt: new Date(due.getTime() + 60_000) };
    expect(isCronOverdueRecently(onTime, new Date(due.getTime() + 30 * 60_000))).toBe(false);
  });
});

describe('unfinishedGaugeWindow', () => {
  it('reads rows started 30 to 90 minutes ago', () => {
    const { since, before } = unfinishedGaugeWindow(NOW);
    expect(since.toISOString()).toBe('2026-12-17T10:32:00.000Z');
    expect(before.toISOString()).toBe('2026-12-17T11:32:00.000Z');
  });
});
