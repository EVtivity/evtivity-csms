// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, and, inArray, lte, sql } from 'drizzle-orm';
import { db, client, reportSchedules, reports, users } from '@evtivity/database';
import type { Logger } from 'pino';
import {
  queueReport,
  computeNextRunAtInTz,
  operatorReportLanguage,
  renderReport,
  reportCoversAllSites,
  reportRequiredPermissions,
  reportSchedulable,
  sweepStaleReports,
} from '@evtivity/services/report.service';
import {
  reportColumnAccess,
  scheduleRunScope,
  scheduleSkipReason,
  type ReportSiteScope,
} from '@evtivity/services/report-scope';
import { writeReportGeneratedAudit } from '@evtivity/services/report-audit';
import { reportFiltersForPeriod, reportPeriodText } from '@evtivity/services/report-period';
import { getNotificationSettings, sendEmail, renderTemplate, wrapEmailHtml } from '@evtivity/lib';
import type { EmailAttachment, RenderedTemplate } from '@evtivity/lib';
import { isUiLanguage } from '@evtivity/lib/languages';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { API_TEMPLATES_DIR } from '@evtivity/services/template-dirs';
import { enqueueReport } from '../report-worker.js';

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
    // An on-demand type (the invoice PDF ZIP) never runs on a schedule, even from a row
    // written past the create and edit checks.
    if (!reportSchedulable(schedule.reportType)) {
      log.warn(
        { scheduleId: schedule.id, reportType: schedule.reportType },
        'Scheduled report skipped, its type runs on demand only',
      );
      await advanceSchedule(schedule, null);
      return;
    }
    const storedFilters =
      schedule.filters != null ? (schedule.filters as Record<string, unknown>) : {};
    // A schedule runs with its creator's access: no run (and no email) for a
    // missing or deactivated creator, or one without reports:read or the
    // report type's own permissions (payments:read for revenue, drivers:read
    // for driver activity or a driver filter), or whose role excludes the type
    // (a Finance Manager and a station data report). The next run moves on, so
    // the schedule resumes once the creator has access again.
    const skipReason = await scheduleSkipReason(
      schedule.createdById,
      reportRequiredPermissions(schedule.reportType, storedFilters),
      schedule.reportType,
    );
    if (skipReason != null || schedule.createdById == null) {
      log.warn(
        { scheduleId: schedule.id, createdById: schedule.createdById, reason: skipReason },
        'Scheduled report skipped, its creator cannot read this report',
      );
      await advanceSchedule(schedule, null);
      return;
    }

    // The run covers the period of its due occurrence, so a late or retried
    // run covers the same days as an on-time one; a to-date period ends yesterday.
    const filters = await reportFiltersForPeriod(
      schedule.reportPeriod,
      storedFilters,
      schedule.nextRunAt ?? now,
      { scheduled: true },
    );
    // The run covers the schedule's sites narrowed to its creator's current
    // sites; the report row stores that scope.
    const siteScope = await scheduleRunScope(schedule.siteScope, schedule.createdById);
    // A finance report holds company-wide money: its creator must still reach every site.
    if (reportCoversAllSites(schedule.reportType) && siteScope != null) {
      log.warn(
        { scheduleId: schedule.id, createdById: schedule.createdById },
        'Scheduled finance report skipped, its creator no longer has access to every site',
      );
      await advanceSchedule(schedule, null);
      return;
    }
    const reportId = await queueReport(
      {
        name: schedule.name,
        reportType: schedule.reportType,
        format: schedule.format,
        filters,
        userId: schedule.createdById,
        siteScope,
        // A scheduled run shows the columns its owner may see now.
        columns: await reportColumnAccess(schedule.createdById),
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
        scheduleId: schedule.id,
      },
      { actor: 'system', actorLabel: 'report-scheduler' },
      log,
    );

    await advanceSchedule(schedule, now);

    const recipientEmails = schedule.recipientEmails as string[] | null;
    if (recipientEmails == null || recipientEmails.length === 0) return;

    const completedReport = await waitForReport(reportId, log);
    const notificationSettings = await getNotificationSettings(client);
    if (notificationSettings.smtp == null) return;

    const attachmentsFor = await reportAttachments(
      schedule,
      completedReport,
      filters,
      siteScope,
      log,
    );
    const companyRows = await client`SELECT value FROM settings WHERE key = 'company.name'`;
    const companyName = (companyRows[0]?.value as string | undefined) ?? 'EVtivity CSMS';
    const generatedAt = new Date().toISOString();
    const varsByLanguage = new Map<string, Record<string, string>>();
    const templateVarsFor = (language: string): Record<string, string> => {
      let vars = varsByLanguage.get(language);
      if (vars == null) {
        vars = {
          companyName,
          reportName: schedule.name,
          reportPeriod: reportPeriodText(language, schedule.reportPeriod, filters),
          generatedAt,
        };
        varsByLanguage.set(language, vars);
      }
      return vars;
    };
    // Each recipient gets the email in their operator account language, like
    // other operator notifications. An address without a user account gets en.
    const languageByEmail = await recipientLanguages(recipientEmails);
    const renderedByLanguage = new Map<string, RenderedTemplate>();
    for (const recipientEmail of recipientEmails) {
      const language = languageByEmail.get(recipientEmail.toLowerCase()) ?? 'en';
      const templateVars = templateVarsFor(language);
      let rendered = renderedByLanguage.get(language);
      if (rendered == null) {
        rendered = await renderTemplate(
          'email',
          'report.Scheduled',
          language,
          templateVars,
          client,
          undefined,
          API_TEMPLATES_DIR,
        );
        renderedByLanguage.set(language, rendered);
      }
      const wrappedHtml =
        rendered.html != null
          ? wrapEmailHtml(
              rendered.html,
              companyName,
              notificationSettings.emailWrapperTemplate,
              templateVars,
            )
          : undefined;
      const ok = await sendEmail(
        notificationSettings.smtp,
        recipientEmail,
        rendered.subject,
        rendered.body,
        wrappedHtml,
        await attachmentsFor(language),
      );
      const storedBody = wrappedHtml ?? rendered.body;
      await client`
        INSERT INTO notifications (channel, recipient, subject, body, status, event_type, sent_at, metadata)
        VALUES ('email', ${recipientEmail}, ${rendered.subject}, ${storedBody}, ${ok ? 'sent' : 'failed'}, 'report.Scheduled', NOW(), ${client.json({ scheduleId: schedule.id })})
      `;
      // The Email Log tab refresh (as recordNotificationAttempt does).
      announceCsmsEvent('notification.logged:email', {
        eventType: 'notification.logged',
        channel: 'email',
      });
    }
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
  );
  await db
    .update(reportSchedules)
    .set({ ...(lastRunAt != null ? { lastRunAt } : {}), nextRunAt, updatedAt: sql`now()` })
    .where(eq(reportSchedules.id, schedule.id));
}

// Stored language of the operator users among the recipients, keyed by
// lowercased email.
async function recipientLanguages(emails: string[]): Promise<Map<string, string>> {
  const lowered = [...new Set(emails.map((e) => e.toLowerCase()))];
  const rows = await db
    .select({ email: users.email, language: users.language })
    .from(users)
    .where(inArray(sql`lower(${users.email})`, lowered));
  return new Map(rows.map((r) => [r.email.toLowerCase(), r.language]));
}

const CONTENT_TYPES: Record<string, string> = {
  csv: 'text/csv',
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/**
 * The report attachment in each recipient language, built once per language.
 * The stored report (in the schedule creator's language) is reused for that
 * language; other languages are generated in memory with the same site scope. A file that fails to
 * generate is logged and the email goes without it, as when the stored report
 * fails. No attachment at all when the stored report did not complete.
 */
async function reportAttachments(
  schedule: typeof reportSchedules.$inferSelect,
  storedReport: { fileData: Buffer; fileName: string } | null,
  filters: Record<string, unknown>,
  siteScope: ReportSiteScope,
  log: Logger,
): Promise<(language: string) => Promise<EmailAttachment[] | undefined>> {
  if (storedReport == null) return () => Promise.resolve(undefined);
  const contentType = CONTENT_TYPES[schedule.format] ?? 'application/octet-stream';
  const storedLanguage = await operatorReportLanguage(schedule.createdById);
  // A scheduled report runs as its owner: the other-language files show the
  // columns the owner may see, as the stored one does.
  const access = await reportColumnAccess(schedule.createdById);
  const byLanguage = new Map<string, EmailAttachment[] | undefined>([
    [
      storedLanguage,
      [{ filename: storedReport.fileName, content: storedReport.fileData, contentType }],
    ],
  ]);
  return async (language) => {
    const key = isUiLanguage(language) ? language : 'en';
    if (byLanguage.has(key)) return byLanguage.get(key);
    let attachments: EmailAttachment[] | undefined;
    try {
      const file = await renderReport(
        schedule.reportType,
        filters,
        schedule.format,
        key,
        siteScope,
        access,
      );
      attachments = [{ filename: file.fileName, content: file.data, contentType }];
    } catch (err: unknown) {
      log.warn(
        { scheduleId: schedule.id, language: key, err },
        'Scheduled report attachment failed in this language, sending without it',
      );
    }
    byLanguage.set(key, attachments);
    return attachments;
  };
}

async function waitForReport(
  reportId: string,
  log: Logger,
): Promise<{ fileData: Buffer; fileName: string } | null> {
  const maxAttempts = 60;
  const intervalMs = 5000;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const [report] = await db
      .select({ status: reports.status, fileData: reports.fileData, fileName: reports.fileName })
      .from(reports)
      .where(eq(reports.id, reportId));

    if (report == null) return null;
    if (report.status === 'completed') {
      if (report.fileData != null && report.fileName != null) {
        return { fileData: report.fileData, fileName: report.fileName };
      }
      return null;
    }
    if (report.status === 'failed') {
      log.warn({ reportId }, 'Scheduled report generation failed, skipping email attachment');
      return null;
    }

    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }

  log.warn({ reportId }, 'Scheduled report did not complete within timeout');
  return null;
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
