// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Worker health from what the worker stores: the worker_job_logs rows every
// queue job and cron run writes, and the cronjobs table. Shared by the
// Dashboard worker charts (GET /v1/worker-logs/dashboard) and the Prometheus
// gauges of the feature metrics collector, so both read the same rules.

import { CronExpressionParser } from 'cron-parser';

/**
 * A job row still `started` this many minutes after its start counts as
 * unfinished: the worker stopped in the middle of it (a crash, a kill, a lost
 * database write), or the job runs longer than any job should.
 */
export const WORKER_JOB_UNFINISHED_MINUTES = 30;

/** The window the Dashboard worker charts read. */
export const WORKER_DASHBOARD_WINDOW_HOURS = 24;

/**
 * The unfinished-jobs gauge counts only rows started up to this many minutes
 * ago (and at least `WORKER_JOB_UNFINISHED_MINUTES` ago), so one job a killed
 * worker left behind raises its alert once and clears about an hour later.
 * The Dashboard keeps the 24-hour count.
 */
export const WORKER_UNFINISHED_GAUGE_WINDOW_MINUTES = 90;

/** The start times the unfinished-jobs gauge counts: `since <= started_at < before`. */
export function unfinishedGaugeWindow(now: Date): { since: Date; before: Date } {
  return {
    since: new Date(now.getTime() - WORKER_UNFINISHED_GAUGE_WINDOW_MINUTES * 60_000),
    before: new Date(now.getTime() - WORKER_JOB_UNFINISHED_MINUTES * 60_000),
  };
}

/**
 * How long after its due time a cron run may start before the cron counts as
 * overdue: the cron queue runs one job at a time per worker, so a busy queue
 * delays a run by minutes, never by this much.
 */
export const CRON_OVERDUE_GRACE_MINUTES = 10;

/**
 * The overdue gauge counts a cron only while its missed due time is at most
 * this many minutes past the grace, so its alert reports a scheduler that is
 * down now: a run missed in an outage that has ended stops counting, while a
 * frequent cron keeps a stopped scheduler visible. The Dashboard flag keeps
 * every missed run until the next one.
 */
export const CRON_OVERDUE_ALERT_WINDOW_MINUTES = 60;

/** The cronjobs fields the overdue rule reads. */
export interface CronTimes {
  schedule: string;
  lastRunAt: Date | null;
  updatedAt: Date | null;
  createdAt: Date | null;
}

/**
 * The due time the cron should have started by: its last scheduled time at
 * or before now minus the grace. The schedule is read in the process time
 * zone, as the worker's BullMQ job scheduler reads it (no `tz` option), so
 * API and worker share the zone of the image. Null for a schedule that does
 * not parse.
 */
export function cronExpectedRunAt(schedule: string, now: Date): Date | null {
  try {
    const expression = CronExpressionParser.parse(schedule, {
      currentDate: new Date(now.getTime() - CRON_OVERDUE_GRACE_MINUTES * 60_000),
    });
    return expression.prev().toDate();
  } catch {
    // fail-open: a stored schedule that does not parse never counts as overdue; the worker cannot schedule it either.
    return null;
  }
}

/**
 * Whether the cron missed its schedule: nothing happened to its row (a run
 * start, end or failure, which each write `updated_at`, or a completed run's
 * `last_run_at`) since its due time. A cron added after its due time is not
 * overdue. A run stuck as `running` since before the due time is overdue too.
 */
export function isCronOverdue(cron: CronTimes, now: Date): boolean {
  const expected = cronExpectedRunAt(cron.schedule, now);
  if (expected == null) return false;
  const times = [cron.lastRunAt, cron.updatedAt, cron.createdAt]
    .filter((d): d is Date => d != null)
    .map((d) => d.getTime());
  if (times.length === 0) return true;
  return Math.max(...times) < expected.getTime();
}

/** Whether the cron is overdue and its missed due time is recent (the Prometheus gauge). */
export function isCronOverdueRecently(cron: CronTimes, now: Date): boolean {
  if (!isCronOverdue(cron, now)) return false;
  const expected = cronExpectedRunAt(cron.schedule, now);
  if (expected == null) return false;
  const windowMs = (CRON_OVERDUE_GRACE_MINUTES + CRON_OVERDUE_ALERT_WINDOW_MINUTES) * 60_000;
  return now.getTime() - expected.getTime() <= windowMs;
}
