// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, and, lte, sql } from 'drizzle-orm';
import { db, reportSchedules } from '@evtivity/database';
import type { Logger } from 'pino';
import {
  queueReport,
  computeNextRunAtInTz,
  sweepStaleReports,
} from '@evtivity/services/report.service';
import { decideScheduleRun } from '@evtivity/services/report-schedule-run';
import { writeReportGeneratedAudit } from '@evtivity/services/report-audit';
import { reportFiltersForPeriod } from '@evtivity/services/report-period';
import { enqueueReport } from '../report-worker.js';
import { emailScheduledReport } from './report-email.js';

export async function reportSchedulerHandler(log: Logger): Promise<void> {
  await sweepReports(log);

  const now = new Date();
  const dueSchedules = await db
    .select()
    .from(reportSchedules)
    .where(and(eq(reportSchedules.isEnabled, true), lte(reportSchedules.nextRunAt, now)));

  // Process schedules concurrently so a single stuck waitForReport (5-min
  // timeout) doesn't block the others. Promise.allSettled keeps one failure
  // from aborting the whole tick.
  await Promise.allSettled(dueSchedules.map((schedule) => runOneSchedule(schedule, now, log)));
}

async function runOneSchedule(
  schedule: typeof reportSchedules.$inferSelect,
  now: Date,
  log: Logger,
): Promise<void> {
  try {
    // A schedule runs with its creator's access: no run (and no email) for a type that runs
    // on demand only, a missing or deactivated creator, or one without the rights the report
    // needs. The next run moves on, so the schedule resumes once the creator has them again.
    const storedFilters =
      schedule.filters != null ? (schedule.filters as Record<string, unknown>) : {};
    const decision = await decideScheduleRun(schedule);
    if (!decision.allowed) {
      log.warn(
        { scheduleId: schedule.id, createdById: schedule.createdById, reason: decision.reason },
        'Scheduled report skipped, its creator cannot read this report',
      );
      await advanceSchedule(schedule, null);
      return;
    }
    const { siteScope } = decision;

    // The run covers the period of its due occurrence, so a late or retried
    // run covers the same days as an on-time one; a to-date period ends yesterday.
    const filters = await reportFiltersForPeriod(
      schedule.reportPeriod,
      storedFilters,
      schedule.nextRunAt ?? now,
      { scheduled: true },
    );
    const reportId = await queueReport(
      {
        name: schedule.name,
        reportType: schedule.reportType,
        format: schedule.format,
        filters,
        userId: decision.ownerId,
        siteScope,
        // A scheduled run shows the columns its owner may see now.
        columns: decision.columns,
      },
      enqueueReport,
    );

    log.info(
      { scheduleId: schedule.id, reportId, reportType: schedule.reportType },
      'Scheduled report queued',
    );

    await writeReportGeneratedAudit(
      {
        reportId,
        name: schedule.name,
        reportType: schedule.reportType,
        format: schedule.format,
        filters,
        siteScope,
        columns: decision.columns,
        scheduleId: schedule.id,
      },
      { actor: 'system', actorLabel: 'report-scheduler' },
      log,
    );

    await advanceSchedule(schedule, now);

    await emailScheduledReport(
      {
        scheduleId: schedule.id,
        recipients: (schedule.recipientEmails ?? []) as string[],
        reportName: schedule.name,
        reportPeriod: schedule.reportPeriod,
      },
      reportId,
      log,
    );
  } catch (err: unknown) {
    log.error({ scheduleId: schedule.id, error: err }, 'Failed to run scheduled report');
  }
}

/** Moves the schedule to its next run; `lastRunAt` only when this run queued a report. */
async function advanceSchedule(
  schedule: typeof reportSchedules.$inferSelect,
  lastRunAt: Date | null,
): Promise<void> {
  const nextRunAt = await computeNextRunAtInTz(
    schedule.frequency,
    schedule.dayOfWeek,
    schedule.dayOfMonth,
    { dueAt: schedule.nextRunAt },
  );
  await db
    .update(reportSchedules)
    .set({ ...(lastRunAt != null ? { lastRunAt } : {}), nextRunAt, updatedAt: sql`now()` })
    .where(eq(reportSchedules.id, schedule.id));
}

/**
 * Queues again the reports whose queue message was lost and fails the ones a
 * stopped worker left generating. Fail-open: a sweep error never stops the
 * scheduled reports.
 */
async function sweepReports(log: Logger): Promise<void> {
  try {
    const { pending, timedOut } = await sweepStaleReports();
    for (const reportId of pending) {
      await enqueueReport(reportId);
    }
    if (pending.length > 0 || timedOut > 0) {
      log.info({ requeued: pending.length, timedOut }, 'Stale reports swept');
    }
  } catch (err: unknown) {
    log.warn({ err }, 'Report sweep failed');
  }
}
