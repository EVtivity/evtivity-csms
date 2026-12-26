// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { eq, inArray, sql } from 'drizzle-orm';
import { db, client, getSystemTimezone, reports, users } from '@evtivity/database';
import type { Logger } from 'pino';
import { operatorReportLanguage, renderReport } from '@evtivity/services/report.service';
import { recipientsStillAllowed, type ScheduleEmail } from '@evtivity/services/report-schedule-run';
import type { ReportSiteScope } from '@evtivity/services/report-scope';
import { reportPeriodText } from '@evtivity/services/report-period';
import { getNotificationSettings, sendEmail, renderTemplate, wrapEmailHtml } from '@evtivity/lib';
import type { EmailAttachment, RenderedTemplate } from '@evtivity/lib';
import type { ReportPeriod } from '@evtivity/lib/report-period';
import { formatDateTime } from '@evtivity/lib/timezone';
import { isUiLanguage } from '@evtivity/lib/languages';
import { announceCsmsEvent } from '@evtivity/lib/csms-event-announcer';
import { API_TEMPLATES_DIR } from '@evtivity/services/template-dirs';

/** The email of a scheduled report as it was allowed when the report was queued. */
export interface ScheduledReportEmail extends ScheduleEmail {
  reportName: string;
  /** The period the schedule had, named in the email. */
  reportPeriod: ReportPeriod;
}

/**
 * Emails the report of a schedule to its recipients: after a run at its due time, and after
 * Run Now (`report-worker.ts`). Waits for the report, which another job may still generate.
 */
export async function emailScheduledReport(
  email: ScheduledReportEmail,
  reportId: string,
  log: Logger,
): Promise<void> {
  if (email.recipients.length === 0) return;

  const completedReport = await waitForReport(reportId, log);
  // Asked again after the report was made: rights and recipients can change meanwhile.
  const recipientEmails = await recipientsStillAllowed(email, reportId);
  if (recipientEmails.length < email.recipients.length) {
    log.warn(
      {
        scheduleId: email.scheduleId,
        reportId,
        dropped: email.recipients.length - recipientEmails.length,
      },
      'A scheduled report is not emailed to recipients who may no longer get it',
    );
  }
  if (recipientEmails.length === 0) return;
  const notificationSettings = await getNotificationSettings(client);
  if (notificationSettings.smtp == null) return;

  const attachmentsFor = await reportAttachments(email.scheduleId, completedReport, log);
  const filters = completedReport?.filters ?? {};
  const companyRows = await client`SELECT value FROM settings WHERE key = 'company.name'`;
  const companyName = (companyRows[0]?.value as string | undefined) ?? 'EVtivity CSMS';
  const generatedAt = new Date();
  const timeZone = await getSystemTimezone();
  const varsByLanguage = new Map<string, Record<string, string>>();
  const templateVarsFor = (language: string): Record<string, string> => {
    let vars = varsByLanguage.get(language);
    if (vars == null) {
      vars = {
        companyName,
        reportName: email.reportName,
        reportPeriod: reportPeriodText(language, email.reportPeriod, filters),
        generatedAt: formatDateTime(
          generatedAt,
          timeZone,
          { dateStyle: 'medium', timeStyle: 'short' },
          language,
        ),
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
      VALUES ('email', ${recipientEmail}, ${rendered.subject}, ${storedBody}, ${ok ? 'sent' : 'failed'}, 'report.Scheduled', NOW(), ${client.json({ scheduleId: email.scheduleId })})
    `;
    // The Email Log tab refresh (as recordNotificationAttempt does).
    announceCsmsEvent('notification.logged:email', {
      eventType: 'notification.logged',
      channel: 'email',
    });
  }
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
 * The stored report (in the language of the user it ran for) is reused for that
 * language; other languages are generated in memory with the same site scope. A file that fails to
 * generate is logged and the email goes without it, as when the stored report
 * fails. No attachment at all when the stored report did not complete.
 */
async function reportAttachments(
  scheduleId: number,
  storedReport: StoredReport | null,
  log: Logger,
): Promise<(language: string) => Promise<EmailAttachment[] | undefined>> {
  if (storedReport == null) return () => Promise.resolve(undefined);
  const contentType = CONTENT_TYPES[storedReport.format] ?? 'application/octet-stream';
  const storedLanguage = await operatorReportLanguage(storedReport.generatedById);
  // The other-language files cover the sites and show the columns of the stored one.
  const { filters, siteScope, access } = storedReport;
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
        storedReport.reportType,
        filters,
        storedReport.format,
        key,
        siteScope,
        access,
      );
      attachments = [{ filename: file.fileName, content: file.data, contentType }];
    } catch (err: unknown) {
      log.warn(
        { scheduleId, language: key, err },
        'Scheduled report attachment failed in this language, sending without it',
      );
    }
    byLanguage.set(key, attachments);
    return attachments;
  };
}

interface StoredReport {
  reportType: string;
  format: string;
  fileData: Buffer;
  fileName: string;
  generatedById: string | null;
  filters: Record<string, unknown>;
  siteScope: ReportSiteScope;
  access: { driverData: boolean; money: boolean };
}

async function waitForReport(reportId: string, log: Logger): Promise<StoredReport | null> {
  const maxAttempts = 60;
  const intervalMs = 5000;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const [report] = await db
      .select({
        status: reports.status,
        reportType: reports.reportType,
        format: reports.format,
        fileData: reports.fileData,
        fileName: reports.fileName,
        generatedById: reports.generatedById,
        filters: reports.filters,
        siteScope: reports.siteScope,
        includesDriverData: reports.includesDriverData,
        includesMoney: reports.includesMoney,
      })
      .from(reports)
      .where(eq(reports.id, reportId));

    if (report == null) return null;
    if (report.status === 'completed') {
      if (report.fileData == null || report.fileName == null) return null;
      return {
        reportType: report.reportType,
        format: report.format,
        fileData: report.fileData,
        fileName: report.fileName,
        generatedById: report.generatedById,
        filters: (report.filters ?? {}) as Record<string, unknown>,
        siteScope: report.siteScope,
        access: { driverData: report.includesDriverData, money: report.includesMoney },
      };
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
