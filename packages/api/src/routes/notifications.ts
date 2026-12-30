// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { OPERATOR_EVENT_TYPES } from '@evtivity/lib/operator-event-groups';
import { UI_LANGUAGES } from '@evtivity/lib/languages';
import { mergeEdits } from '@evtivity/lib/merge-edits';
import { hasEmailShape } from '@evtivity/lib/email-address';
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { eq, count, and, getTableColumns, ilike, inArray, like, or, sql } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import { resolve, dirname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  client,
  db,
  getCompanyCurrency,
  getDriverEventSettingRow,
  getSystemTimezone,
  listDriverEventSettings,
  setDriverEventMandatory,
  setDriverEventSwitch,
} from '@evtivity/database';
import {
  notifications,
  notificationTemplates,
  ocppEventSettings,
  settings,
  notificationTemplateAuditLog,
  writeAudit,
} from '@evtivity/database';
import {
  settingText,
  assertTemplateAllowed,
  compileAllowedTemplate,
  decryptString,
  EMAIL_FAILURE_REASONS,
  emailFailureReason,
  smtpTransportOptions,
  DEFAULT_SMTP_PORT,
  EMAIL_BODY_TEMPLATE,
  EMAIL_LAYOUT_TEMPLATE,
  formatDateVariables,
  formatLocalizedVariables,
  namesSiteTimezone,
  loadSubjectTemplate,
  notificationMoney,
  notificationTaxRate,
  notificationUnitPrice,
  securityTemplateSaveProblems,
  wrapEmailHtml,
  EmailLayoutContentMissingError,
  sendSmsWithReason,
  getNotificationTestSinkUrl,
  clearNotificationSettingsCache,
  driverNotificationChannels,
  getNotificationSettings,
  templateChannelsOf,
} from '@evtivity/lib';
import type { AllowedTemplateOptions } from '@evtivity/lib';
import { isMissingFileError } from '../lib/fs-errors.js';
import { getPubSub } from '@evtivity/lib/pubsub-instance';
import {
  DRIVER_EVENT_TYPES,
  isDriverEventType,
  isDriverPreferenceEventType,
  isRequiredDriverEventType,
  isSecurityTemplateEventType,
  OCPP_NOTIFICATION_EVENT_TYPES,
  REQUIRED_DRIVER_EVENT_TYPES,
  TEMPLATE_BODY_MAX,
  TEMPLATE_SUBJECT_MAX,
} from '@evtivity/lib/notification-events';

const OCPP_CACHE_INVALIDATE_CHANNEL = 'cache_invalidate';

// Driver event settings (the switch and the mandatory channels) are read through
// a 60 s cache in every process that dispatches. Clear it here and tell the
// others through the notification_settings message they already handle.
async function invalidateDriverEventSettings(log: FastifyBaseLogger): Promise<void> {
  clearNotificationSettingsCache();
  try {
    await getPubSub().publish(
      OCPP_CACHE_INVALIDATE_CHANNEL,
      JSON.stringify({ kind: 'notification_settings' }),
    );
  } catch (err) {
    log.warn(
      { err },
      'Driver event settings invalidation publish failed, peers refresh within 60s',
    );
  }
}
async function invalidateOcppEventSettingsCache(log: FastifyBaseLogger): Promise<void> {
  try {
    await getPubSub().publish(
      OCPP_CACHE_INVALIDATE_CHANNEL,
      JSON.stringify({ cache: 'ocppEventSettings' }),
    );
  } catch (err: unknown) {
    // Non-critical: the OCPP server cache refreshes within 60s anyway.
    log.warn({ err }, 'Failed to publish OCPP event settings cache invalidation');
  }
}

/**
 * Returns why an operator-edited template is rejected, or null when it is
 * allowed. Same rules as outgoing notifications (compileTemplate in
 * @evtivity/lib), so a template that saves is a template that sends. An HTML
 * email body (`EMAIL_BODY_TEMPLATE`) also refuses `{{{var}}}`.
 */
function templateError(
  source: string | null | undefined,
  options: AllowedTemplateOptions = {},
): string | null {
  if (source == null || source === '') return null;
  try {
    assertTemplateAllowed(source, options);
    return null;
  } catch (err: unknown) {
    // The reason and the line it is in, without the parser's list of what it expected.
    const reason = err instanceof Error ? err.message : String(err);
    return reason.split(/\n-+\^/)[0]?.replaceAll('\n', ' ') ?? reason;
  }
}

/** The save and preview rules of a body on `channel`: an email body is HTML. */
function bodyTemplateOptions(channel: string): AllowedTemplateOptions {
  return channel === 'email' ? EMAIL_BODY_TEMPLATE : {};
}

import { zodSchema } from '../lib/zod-schema.js';
import { paginationQuery } from '../lib/pagination.js';
import nodemailer from 'nodemailer';
import {
  successResponse,
  paginatedResponse,
  itemResponse,
  arrayResponse,
  errorWith,
} from '../lib/response-schemas.js';
import { ERROR_CODES } from '../lib/error-codes.generated.js';
import { requireAllSiteAccess } from '../lib/site-access.js';
import { readsFullRecipients, recipientRefusal } from '../lib/recipient-view.js';
import { shownRecipientOf } from '@evtivity/lib/recipient-address';
import { config as apiConfig } from '../lib/config.js';
import { portalUrls } from '../lib/portal-url.js';
import { authorize, requestHasPermission } from '../middleware/rbac.js';
import { getAuditActor } from '../lib/audit-actor.js';
import { notificationListSort, shownRecipient } from '../lib/sorts/notification-list-sort.js';
import { containsPattern } from '../lib/like-pattern.js';

type AuditFields = Record<string, unknown>;

/**
 * notification_template audit row (id the event type). With a before and an
 * after state it records only the fields that differ, and writes nothing when
 * none does. Fail-open: writeAudit logs and continues.
 */
async function auditNotificationTemplate(
  request: FastifyRequest,
  change: {
    eventType: string;
    action: 'updated' | 'deleted' | 'event_settings_changed';
    /** Identifies the row within the event type (channel, language); always recorded. */
    key: AuditFields;
    before: AuditFields | null;
    after: AuditFields | null;
    notes?: string;
  },
): Promise<void> {
  let before = change.before;
  let after = change.after;
  if (before != null && after != null) {
    const changed = Object.keys(after).filter(
      (field) => JSON.stringify(before?.[field] ?? null) !== JSON.stringify(after?.[field] ?? null),
    );
    if (changed.length === 0) return;
    before = Object.fromEntries(changed.map((field) => [field, change.before?.[field] ?? null]));
    after = Object.fromEntries(changed.map((field) => [field, change.after?.[field] ?? null]));
  }
  // The history shows the host of a web call only. When nothing but the hidden part changed, the
  // notes say so.
  const recipients = [before?.['recipient'], after?.['recipient']];
  const shown = (fields: AuditFields | null): AuditFields | null =>
    typeof fields?.['recipient'] === 'string'
      ? {
          ...fields,
          recipient: shownRecipientOf(String(change.key['channel']), fields['recipient']),
        }
      : fields;
  before = shown(before);
  after = shown(after);
  const hiddenChange =
    before != null &&
    after != null &&
    recipients[0] !== recipients[1] &&
    before['recipient'] === after['recipient'];
  await writeAudit(
    { table: notificationTemplateAuditLog, idColumn: 'notification_template_id' },
    {
      entityId: change.eventType,
      entityIdSnapshot: change.eventType,
      action: change.action,
      ...getAuditActor(request),
      before: before == null ? null : { ...change.key, ...before },
      after: after == null ? null : { ...change.key, ...after },
      notes: change.notes ?? (hiddenChange ? 'Webhook address changed' : null),
    },
    db,
    request.log,
  );
}

// Company-wide configuration: a site-restricted user gets this 404 before any
// read or write (requireAllSiteAccess, features/site-access-control.md).
const ALL_SITES_MESSAGE_NOT_FOUND = {
  error: 'Message not found',
  code: 'MESSAGE_NOT_FOUND',
} as const;
const ALL_SITES_SETTING_NOT_FOUND = {
  error: 'Setting not found',
  code: 'SETTING_NOT_FOUND',
} as const;
const ALL_SITES_TEMPLATE_NOT_FOUND = {
  error: 'Template not found',
  code: 'TEMPLATE_NOT_FOUND',
} as const;

const ocppEventSettingItem = z
  .object({
    id: z.number().int().describe('Setting ID'),
    eventType: z
      .string()
      .max(255)
      .describe('OCPP event type (e.g. station.Connected, ocpp.BootNotification)'),
    recipient: z
      .string()
      .max(500)
      .describe(
        'Recipient address (email or webhook URL). The list holds the full webhook URL only for a user with notifications:write and access to all sites, everybody else gets its host',
      ),
    channel: z
      .enum(['email', 'webhook', 'sms', 'log'])
      .describe('Delivery channel (email, webhook, sms, log)'),
    templateHtml: z
      .string()
      .max(50000)
      .nullable()
      .describe('Custom HTML template override for this event/channel'),
    language: z.string().max(10).nullable().describe('Template language code (en, es, zh, etc.)'),
    createdAt: z.coerce.date().describe('Timestamp when the setting was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the setting was last updated'),
  })
  .loose();

const ocppEventSettingSaved = ocppEventSettingItem.extend({
  template: z
    .object({ subject: z.string().nullable(), bodyHtml: z.string().nullable() })
    .optional()
    .describe('The template now stored, when the request held one'),
});

// Item shape of the driver event settings (driver_event_settings).
const eventToggleSettingItem = z
  .object({
    id: z.number().int().describe('Setting ID'),
    eventType: z.string().max(255).describe('Driver event type identifier'),
    isEnabled: z.boolean().describe('Whether the driver event type is sent'),
    emailMandatory: z
      .boolean()
      .describe(
        'Whether drivers get the event by email whatever they chose (when email is configured)',
      ),
    smsMandatory: z
      .boolean()
      .describe(
        'Whether drivers get the event by SMS whatever they chose (when SMS is configured)',
      ),
    pushMandatory: z
      .boolean()
      .describe('Whether drivers get the event by native push whatever they chose'),
    createdAt: z.coerce.date().describe('Timestamp when the setting was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the setting was last updated'),
  })
  .loose();

const notificationHistoryItem = z
  .object({
    id: z.number().int().describe('Notification ID'),
    eventType: z
      .string()
      .max(255)
      .describe('Notification event type (e.g. session.Started, ocpp.BootNotification)'),
    channel: z
      .enum(['email', 'webhook', 'sms', 'push', 'log'])
      .describe('Delivery channel (email, webhook, sms, push, log)'),
    recipient: z
      .string()
      .max(500)
      .describe(
        'Recipient: email address or phone number. For a webhook only the host, because its address can hold a secret',
      ),
    status: z
      .enum(['pending', 'sent', 'failed'])
      .describe('Delivery status (pending, sent, failed)'),
    metadata: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe('Arbitrary metadata about the notification (driverId, error details, etc.)'),
    createdAt: z.coerce.date().describe('Timestamp when the notification was dispatched'),
  })
  .loose();

const notificationTemplateItem = z
  .object({
    eventType: z.string().max(255).describe('Notification event type (e.g. session.Started)'),
    channel: z
      .enum(['email', 'webhook', 'sms', 'log'])
      .describe('Delivery channel (email, webhook, sms, log)'),
    language: z.string().max(10).describe('Template language code (en, es, zh, etc.)'),
    subject: z
      .string()
      .max(500)
      .nullable()
      .describe('Email subject line, null for non-email channels'),
    bodyHtml: z
      .string()
      .max(50000)
      .nullable()
      .describe('Custom email HTML body or SMS text content'),
    isCustomized: z
      .boolean()
      .describe('True if this template is customized in the database, false if from default file'),
  })
  .loose();

const notificationTemplateDbItem = z
  .object({
    id: z.string().describe('Template ID'),
    eventType: z.string().max(255).describe('Notification event type (e.g. session.Started)'),
    channel: z
      .enum(['email', 'webhook', 'sms', 'log'])
      .describe('Delivery channel (email, webhook, sms, log)'),
    language: z.string().max(10).describe('Template language code (en, es, zh, etc.)'),
    subject: z
      .string()
      .max(500)
      .nullable()
      .describe('Email subject line, null for non-email channels'),
    bodyHtml: z
      .string()
      .max(50000)
      .nullable()
      .describe('Custom email HTML body or SMS text content'),
    createdAt: z.coerce.date().describe('Timestamp when the template was created'),
    updatedAt: z.coerce.date().describe('Timestamp when the template was last updated'),
  })
  .loose();

const emailWrapperPreviewBody = z.object({
  wrapperTemplate: z
    .string()
    .max(100_000)
    .describe(
      'Draft email layout (Handlebars HTML). It needs {{{content}}}, the text of the email, outside of every if and unless block.',
    ),
});

const emailWrapperPreviewResponse = z
  .object({
    html: z
      .string()
      .describe('The draft layout rendered around a sample email with company details'),
  })
  .loose();

// Sample body the Email Layout preview wraps, so operators see a realistic email.
const EMAIL_WRAPPER_SAMPLE_BODY = `<p style="color:#4b5563;line-height:1.6;margin:0 0 16px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">Hi John,</p>
<p style="color:#4b5563;line-height:1.6;margin:0 0 16px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">Your charging session at <strong>Main Street Charger</strong> has been completed.</p>
<table cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;border-spacing:0;margin-bottom:24px;mso-table-lspace:0pt;mso-table-rspace:0pt;">
  <tr><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">Energy</td><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">15.0 kWh</td></tr>
  <tr><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">Duration</td><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">45 minutes</td></tr>
  <tr><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">Cost</td><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">$12.50</td></tr>
</table>
<p style="color:#4b5563;line-height:1.6;margin:0 0 16px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">Thank you for charging with us.</p>`;

const templatePreviewResponse = z
  .object({
    subject: z
      .string()
      .nullable()
      .describe('Rendered email subject with sample variables, null for non-email channels'),
    bodyHtml: z
      .string()
      .nullable()
      .describe('Rendered template body with sample variables (HTML for email, text for SMS)'),
  })
  .loose();

const ocppEventTemplateResponse = z
  .object({
    template: z.string().describe('Default Handlebars template content from the .hbs file'),
  })
  .loose();

// The account variables every security notice has; `isDriver` picks the advice line.
const SECURITY_NOTICE_VARIABLES = ['firstName', 'lastName', 'email', 'isDriver'];

// Notifications sent to operators and site hosts: the System Events tab of the CSMS.
export const SYSTEM_EVENT_TYPES: string[] = [...OPERATOR_EVENT_TYPES];

const OCPP_EVENT_TYPE_SET = new Set<string>(OCPP_NOTIFICATION_EVENT_TYPES);

const ALL_EVENT_TYPES = [
  ...OCPP_NOTIFICATION_EVENT_TYPES,
  ...DRIVER_EVENT_TYPES,
  ...SYSTEM_EVENT_TYPES,
];

const TEMPLATE_LANGUAGES: ReadonlySet<string> = new Set(UI_LANGUAGES);
const TEMPLATE_CHANNELS = new Set(['email', 'sms', 'webhook', 'log']);
const SAFE_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;

// eventType, channel and language are operator-supplied query params that become
// path segments (session.Started -> session/Started) when locating a .hbs file.
// Validate each against an allowlist and assert the resolved path stays inside
// baseDir, so a crafted value cannot traverse out and read arbitrary files.
// Returns null when the inputs are unsafe or would escape the base directory.
function safeTemplatePath(
  baseDir: string,
  language: string,
  eventType: string,
  channel: string,
): string | null {
  if (!TEMPLATE_CHANNELS.has(channel)) return null;
  if (eventType.length === 0 || eventType.length > 255) return null;
  if (!eventType.split('.').every((seg) => SAFE_SEGMENT_RE.test(seg))) return null;
  const lang = TEMPLATE_LANGUAGES.has(language) ? language : 'en';
  const baseResolved = resolve(baseDir);
  const filePath = resolve(baseResolved, lang, eventType.replace(/\./g, '/'), `${channel}.hbs`);
  // The file always lies below the base (it ends in `<channel>.hbs`).
  if (!filePath.startsWith(baseResolved + sep)) return null;
  return filePath;
}

function shippedTemplateDirs(): string[] {
  const currentDir = dirname(fileURLToPath(import.meta.url));
  return [
    process.env['OCPP_TEMPLATES_DIR'] ??
      resolve(currentDir, '..', '..', '..', 'ocpp', 'src', 'templates'),
    process.env['API_TEMPLATES_DIR'] ?? resolve(currentDir, '..', 'templates'),
  ];
}

/** The shipped `.hbs` body of an event, channel and language (English when none), or null. */
async function loadShippedTemplate(
  eventType: string,
  channel: string,
  language: string,
  log: FastifyBaseLogger,
): Promise<string | null> {
  const dirs = shippedTemplateDirs();
  const candidates = [language, 'en'].flatMap((lang) =>
    dirs.map((dir) => safeTemplatePath(dir, lang, eventType, channel)),
  );
  for (const filePath of candidates) {
    if (filePath == null) continue;
    try {
      return await readFile(filePath, 'utf-8');
    } catch (err) {
      if (!isMissingFileError(err)) {
        log.warn({ err, filePath }, 'Reading the default template failed, trying the next one');
      }
    }
  }
  return null;
}

// Security templates (password reset, invitations, verification, sign-in codes,
// payout onboarding and the security notices, `isSecurityTemplateEventType`)
// are security configuration: a change needs settings.system:write on top of
// notifications:write.
const SECURITY_TEMPLATE_PERMISSION = 'settings.system:write';

/** True when the caller may change this template; else answers 403. */
async function mayChangeTemplate(
  request: FastifyRequest,
  reply: FastifyReply,
  eventType: string,
): Promise<boolean> {
  if (!isSecurityTemplateEventType(eventType)) return true;
  if (await requestHasPermission(request, SECURITY_TEMPLATE_PERMISSION)) return true;
  await reply.status(403).send({
    error: `Security templates need the ${SECURITY_TEMPLATE_PERMISSION} permission`,
    code: 'INSUFFICIENT_PERMISSIONS',
  });
  return false;
}

/** What the save rules of a security template compare a draft with, or null for another event. */
type StoredTemplate = typeof notificationTemplates.$inferSelect;
type StoreTemplateResult =
  | { problems: Record<string, string> }
  | {
      problems?: undefined;
      existing: Pick<StoredTemplate, 'subject' | 'bodyHtml'> | undefined;
      saved: StoredTemplate | undefined;
    };

/**
 * Checks and writes one template in the caller's transaction. One save of a
 * template at a time, also of one that has no row yet: the checks and the write
 * see the subject and body that are stored now.
 */
async function storeTemplate(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  sent: Omit<z.infer<typeof templateUpsertBody>, 'base'>,
  base: z.infer<typeof templateBase>,
  rules: Awaited<ReturnType<typeof securityTemplateRules>>,
): Promise<StoreTemplateResult> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`evtivity:notification-template:${sent.eventType}:${sent.channel}:${sent.language}`}))`,
  );
  const [existing] = await tx
    .select({
      subject: notificationTemplates.subject,
      bodyHtml: notificationTemplates.bodyHtml,
    })
    .from(notificationTemplates)
    .where(
      and(
        eq(notificationTemplates.eventType, sent.eventType),
        eq(notificationTemplates.channel, sent.channel),
        eq(notificationTemplates.language, sent.language),
      ),
    );
  // Left out beside `base` is unchanged.
  const edited = {
    subject: sent.subject === undefined ? (base?.subject ?? null) : sent.subject,
    bodyHtml: sent.bodyHtml === undefined ? (base?.bodyHtml ?? null) : sent.bodyHtml,
  };
  const template = base == null || existing == null ? edited : mergeEdits(edited, base, existing);
  const details: Record<string, string> = {};
  const subjectError = templateError(template.subject);
  const bodyError = templateError(template.bodyHtml, bodyTemplateOptions(sent.channel));
  if (subjectError != null) details['subject'] = subjectError;
  if (bodyError != null) details['bodyHtml'] = bodyError;
  if (Object.keys(details).length > 0) return { problems: details };
  const problems =
    rules == null
      ? null
      : securityTemplateSaveProblems({
          eventType: sent.eventType,
          channel: sent.channel,
          ...template,
          ...rules,
        });
  if (problems != null) return { problems };
  const [saved] = await tx
    .insert(notificationTemplates)
    .values({
      eventType: sent.eventType,
      channel: sent.channel,
      language: sent.language,
      ...template,
    })
    .onConflictDoUpdate({
      target: [
        notificationTemplates.eventType,
        notificationTemplates.channel,
        notificationTemplates.language,
      ],
      set: { ...template, updatedAt: new Date() },
    })
    .returning();
  return { existing, saved };
}

async function securityTemplateRules(
  draft: { eventType: string; channel: string; language: string },
  log: FastifyBaseLogger,
): Promise<{ shippedBody: string | null; trustedUrls: string[] } | null> {
  if (!isSecurityTemplateEventType(draft.eventType)) return null;
  return {
    shippedBody: await loadShippedTemplate(draft.eventType, draft.channel, draft.language, log),
    trustedUrls: [apiConfig.CSMS_URL, ...(await portalUrls())],
  };
}

/** The save rules of a security template, or null for another event or a valid draft. */
async function securityTemplateProblems(
  draft: {
    eventType: string;
    channel: string;
    language: string;
    subject?: string | null | undefined;
    bodyHtml?: string | null | undefined;
  },
  log: FastifyBaseLogger,
): Promise<Record<string, string> | null> {
  const rules = await securityTemplateRules(draft, log);
  return rules == null
    ? null
    : securityTemplateSaveProblems({
        eventType: draft.eventType,
        channel: draft.channel,
        subject: draft.subject,
        bodyHtml: draft.bodyHtml,
        ...rules,
      });
}

const REQUIRED_DRIVER_EVENT_LIST = REQUIRED_DRIVER_EVENT_TYPES.join(', ');

const driverEventMandatoryBody = z.object({
  eventType: z
    .string()
    .max(255)
    .describe(
      'A driver event drivers may choose. Account and security notices are always sent: any other type returns 400 VALIDATION_ERROR.',
    ),
  email: z.boolean().optional().describe('Mandatory by email (true) or optional (false)'),
  sms: z.boolean().optional().describe('Mandatory by SMS (true) or optional (false)'),
  push: z.boolean().optional().describe('Mandatory by native push (true) or optional (false)'),
});

const driverNotificationChannelsItem = z
  .object({
    email: z.boolean().describe('Email is configured (SMTP)'),
    sms: z.boolean().describe('SMS is configured (Twilio)'),
    push: z.boolean().describe('Native push is available (Expo, needs no configuration)'),
  })
  .loose();

const driverEventSettingBody = z.object({
  eventType: z
    .string()
    .max(255)
    .describe(
      'Driver event type identifier. Only driver notification types have a switch: any other type returns 400 VALIDATION_ERROR.',
    ),
  isEnabled: z
    .boolean()
    .describe(
      `Whether the driver event type is sent. The required types (${REQUIRED_DRIVER_EVENT_LIST}) cannot be turned off.`,
    ),
});

const templateSubjectInput = z
  .string()
  .max(TEMPLATE_SUBJECT_MAX)
  .nullable()
  .optional()
  .describe(`Subject, at most ${String(TEMPLATE_SUBJECT_MAX)} characters`);
const templateBodyInput = z
  .string()
  .max(TEMPLATE_BODY_MAX)
  .nullable()
  .optional()
  .describe(`Body, at most ${String(TEMPLATE_BODY_MAX)} characters`);
const templateBase = z
  .object({
    subject: z.string().nullable().describe('The subject the caller loaded'),
    bodyHtml: z.string().nullable().describe('The body the caller loaded'),
  })
  .optional()
  .describe(
    'What the caller loaded. With it a subject or body that equals it or is left out is not changed, so one somebody else saved meanwhile stays, and the reply holds the template now stored. Left out, both replace the stored template',
  );

const ocppEventSettingsBody = z.object({
  eventType: z
    .string()
    .max(255)
    .describe('OCPP event type identifier. Any other event type returns 400 VALIDATION_ERROR.'),
  recipient: z
    .string()
    .max(500)
    .optional()
    .describe('Recipient address: an email address (email channel) or an http(s) URL (webhook)'),
  channel: z.enum(['email', 'webhook']).optional().describe('Notification delivery channel'),
  templateHtml: z.string().nullable().optional(),
  language: z.string().max(10).nullable().optional().describe('ISO language code'),
  template: z
    .object({
      language: z.string().max(10).describe('ISO language code'),
      subject: templateSubjectInput,
      bodyHtml: templateBodyInput,
      base: templateBase,
    })
    .optional()
    .describe(
      'The notification template of this event and channel, saved in one step with the setting: a refused template saves neither. The same rules as PUT /v1/notification-templates',
    ),
});

const testBody = z.object({
  channel: z.enum(['email', 'sms']).describe('Notification delivery channel'),
  recipient: z.string().max(500).describe('Email address or phone number'),
});

// Recipient validators applied inside handlers because the JSON Schema conversion (`z.toJSONSchema`)
// strips `.refine()` from the published OpenAPI doc, leaving a 400 that
// looks unmotivated. Validating in the handler lets us return a proper
// VALIDATION_ERROR with a useful message.
const PHONE_RE = /^[+]?[0-9\s().-]{7,}$/;

function isValidPhone(value: string): boolean {
  return PHONE_RE.test(value);
}

const notificationChannelValues = ['email', 'sms', 'webhook', 'push', 'log'] as const;

const NOTIFICATION_CATEGORIES = ['driver', 'system', 'ocpp'] as const;
const CATEGORY_EVENT_TYPES: Readonly<
  Record<(typeof NOTIFICATION_CATEGORIES)[number], readonly string[]>
> = {
  driver: DRIVER_EVENT_TYPES,
  system: OPERATOR_EVENT_TYPES,
  ocpp: OCPP_NOTIFICATION_EVENT_TYPES,
};

const notificationListQuery = paginationQuery.extend(
  z.object({
    channel: z.enum(notificationChannelValues).optional(),
    status: z.enum(['pending', 'sent', 'failed']).optional(),
    eventType: z.string().optional().describe('Filter by event type'),
    category: z
      .enum(NOTIFICATION_CATEGORIES)
      .optional()
      .describe('Filter by kind of event: driver, system (operators) or ocpp'),
    ...notificationListSort.query,
  }).shape,
);

const templateCrudQuery = z.object({
  eventType: z.string().describe('Event type identifier'),
  channel: z.enum(notificationChannelValues).describe('Notification delivery channel'),
  language: z.string().describe('ISO language code'),
});

const templateUpsertBody = z.object({
  eventType: z.string().describe('Event type identifier'),
  channel: z.enum(notificationChannelValues).describe('Notification delivery channel'),
  language: z.string().describe('ISO language code'),
  subject: templateSubjectInput,
  bodyHtml: templateBodyInput,
  base: templateBase,
});

const templatePreviewBody = z.object({
  eventType: z.string().max(255).describe('Event type identifier'),
  channel: z.string().max(20).describe('Notification delivery channel'),
  language: z.string().max(10).describe('ISO language code'),
  subject: templateSubjectInput,
  bodyHtml: templateBodyInput,
});

function getEncryptionKey(): string | null {
  const key = apiConfig.SETTINGS_ENCRYPTION_KEY;
  if (key === '') return null;
  return key;
}

const templateQuery = z.object({
  eventType: z.string().describe('Event type identifier'),
  channel: z.string().describe('Notification delivery channel'),
  language: z.string().default('en').describe('ISO language code'),
});

const TEMPLATE_VARIABLES: Record<string, string[]> = {
  'station.Connected': ['stationId', 'occurredAt'],
  'station.Disconnected': ['stationId', 'occurredAt'],
  'ocpp.BootNotification': ['stationId', 'occurredAt', 'firmwareVersion', 'model', 'serialNumber'],
  'ocpp.StatusNotification': [
    'stationId',
    'occurredAt',
    'connectorStatus',
    'evseId',
    'connectorId',
    'isFaulted',
  ],
  'ocpp.TransactionEvent': ['stationId', 'occurredAt', 'transactionId', 'evseId'],
  'ocpp.MeterValues': ['stationId', 'occurredAt', 'evseId'],
  'ocpp.FirmwareStatusNotification': ['stationId', 'occurredAt', 'status'],
  'ocpp.PublishFirmwareStatusNotification': ['stationId', 'occurredAt', 'status'],
  'ocpp.SecurityEventNotification': ['stationId', 'occurredAt', 'type'],
  'session.Started': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'transactionId',
    'startedAt',
    'stationName',
  ],
  'session.Updated': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'transactionId',
    'energyFormatted',
    'energyDeliveredWh',
    'currentCostCents',
    'currency',
    'durationMinutes',
  ],
  'session.Completed': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'transactionId',
    'energyFormatted',
    'energyDeliveredWh',
    'finalCostCents',
    'costIncludesTax',
    'taxFormatted',
    'taxCents',
    'netFormatted',
    'taxRatePercent',
    'taxLinesFormatted',
    'energyCostFormatted',
    'timeCostFormatted',
    'sessionFeeFormatted',
    'idleCostFormatted',
    'reservationFeeFormatted',
    'partiallyPaid',
    'chargedFormatted',
    'chargedCents',
    'unpaidFormatted',
    'unpaidCents',
    'currency',
    'durationMinutes',
    'startedAt',
    'endedAt',
    'notCharged',
    'billingMode',
    'billedTo',
    'billedToMember',
  ],
  'session.Faulted': ['firstName', 'lastName', 'email', 'stationId', 'reason'],
  'session.PaymentReceived': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'transactionId',
    'amountFormatted',
    'amountCents',
    'currency',
  ],
  'driver.Welcome': ['firstName', 'lastName', 'email'],
  'driver.ForgotPassword': ['firstName', 'lastName', 'email'],
  'driver.PortalInvite': ['firstName', 'lastName', 'email', 'activateUrl', 'expiresInDays'],
  'operator.FleetManagerInvite': [
    'firstName',
    'lastName',
    'email',
    'setPasswordUrl',
    'fleetNames',
    'fleetCount',
  ],
  'session.GuestStarted': ['siteName', 'stationId', 'evseId', 'sessionUrl'],
  'driver.AccountDeleted': ['firstName'],
  'driver.RegistrationAttempt': ['firstName', 'lastName', 'email', 'signInUrl', 'resetUrl'],
  'invoice.Sent': [
    'firstName',
    'lastName',
    'invoiceNumber',
    'status',
    'isPaid',
    'issuedAt',
    'dueAt',
    'total',
    'totalCents',
    'currency',
  ],
  'invoice.CreditNote': [
    'firstName',
    'lastName',
    'creditNoteNumber',
    'invoiceNumber',
    'creditReason',
    'issuedAt',
    'total',
    'totalCents',
    'currency',
    'wasPaid',
  ],
  'prepaid.LowCredit': [
    'firstName',
    'lastName',
    'email',
    'idToken',
    'balanceFormatted',
    'balanceCents',
    'thresholdFormatted',
    'currency',
  ],
  'prepaid.CreditExhausted': [
    'firstName',
    'lastName',
    'email',
    'idToken',
    'siteName',
    'stationId',
    'transactionId',
    'creditFormatted',
    'currency',
  ],
  'site.PayoutOnboarding': ['siteName', 'contactName', 'email', 'onboardingUrl', 'expiresInDays'],
  'session.EndRequestFailed': [
    'firstName',
    'lastName',
    'email',
    'sessionId',
    'stationId',
    'siteName',
    'transactionId',
    'endRequestReason',
    'attempts',
    'startedAt',
    'endedAt',
  ],
  'loadManagement.StationHeldCharging': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'siteName',
    'breachNode',
    'breachForeignProfile',
  ],
  'certificate.RenewalFailed': [
    'firstName',
    'lastName',
    'email',
    'chargerCount',
    'chargers',
    'moreCount',
    'expiresAt',
    'chargersUrl',
  ],
  'certificate.ChargerLost': [
    'firstName',
    'lastName',
    'email',
    'chargerCount',
    'chargers',
    'moreCount',
    'onlyControllers',
    'chargersUrl',
  ],
  'certificate.BatchStopped': [
    'firstName',
    'lastName',
    'email',
    'isStopped',
    'stationId',
    'batchUrl',
  ],
  'certificate.AuthorityExpiring': ['firstName', 'lastName', 'email', 'expiresAt', 'authorityUrl'],
  'localController.CertificateExpiring': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'siteName',
    'dnsName',
    'daysLeft',
    'expiresAt',
  ],
  'localController.Unregistered': ['firstName', 'lastName', 'email', 'stationId', 'siteName'],
  'localController.Offline': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'siteName',
    'dnsName',
    'memberCount',
    'offlineSince',
  ],
  'localController.SetupCodeUsed': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'siteName',
    'fromAddress',
    'controllerUrl',
  ],
  'localController.Online': [
    'firstName',
    'lastName',
    'email',
    'stationId',
    'siteName',
    'dnsName',
    'memberCount',
    'offlineSince',
    'onlineSince',
  ],
  'paymentTerminal.Offline': [
    'firstName',
    'lastName',
    'email',
    'terminalLabel',
    'terminalModel',
    'stationId',
    'siteName',
    'offlineSince',
    'minutes',
  ],
  'driver.PasswordChanged': ['firstName', 'lastName'],
  'driver.AccountVerification': ['firstName', 'lastName', 'email'],
  'payment.Complete': [
    'firstName',
    'lastName',
    'email',
    'amountFormatted',
    'amountCents',
    'currency',
    'transactionId',
  ],
  'session.Receipt': [
    'firstName',
    'lastName',
    'email',
    'transactionId',
    'energyFormatted',
    'energyDeliveredWh',
    'finalCostCents',
    'costIncludesTax',
    'taxFormatted',
    'taxCents',
    'netFormatted',
    'taxRatePercent',
    'taxLinesFormatted',
    'energyCostFormatted',
    'timeCostFormatted',
    'sessionFeeFormatted',
    'idleCostFormatted',
    'reservationFeeFormatted',
    'partiallyPaid',
    'chargedFormatted',
    'chargedCents',
    'unpaidFormatted',
    'unpaidCents',
    'currency',
    'durationMinutes',
    'startedAt',
    'endedAt',
    'stationName',
    'notCharged',
    'billingMode',
    'billedTo',
    'billedToMember',
  ],
  'fleet.AccountBillingChanged': [
    'firstName',
    'lastName',
    'email',
    'fleetName',
    'billedTo',
    'accountBilling',
    'invoicedTo',
    'invoicedToMember',
  ],
  'payment.AccountCreditLimit': [
    'firstName',
    'lastName',
    'email',
    'fleetName',
    'siteName',
    'stationId',
    'transactionId',
  ],
  'fleet.CreditLimitWarning': [
    'firstName',
    'lastName',
    'fleetName',
    'exposureFormatted',
    'limitFormatted',
    'exposureCents',
    'limitCents',
    'warningPercent',
    'usedPercent',
    'currency',
  ],
  'fleet.CreditLimitReached': [
    'firstName',
    'lastName',
    'fleetName',
    'exposureFormatted',
    'limitFormatted',
    'exposureCents',
    'limitCents',
    'warningPercent',
    'usedPercent',
    'currency',
  ],
  // Fleet users (Fleet Manager) with payments:read of the fleet.
  'fleet.ManagerCreditLimitWarning': [
    'firstName',
    'lastName',
    'fleetName',
    'exposureFormatted',
    'limitFormatted',
    'exposureCents',
    'limitCents',
    'warningPercent',
    'usedPercent',
    'currency',
  ],
  'fleet.ManagerCreditLimitReached': [
    'firstName',
    'lastName',
    'fleetName',
    'exposureFormatted',
    'limitFormatted',
    'exposureCents',
    'limitCents',
    'warningPercent',
    'usedPercent',
    'currency',
  ],
  // Usage limit alerts to the fleet managers and the operators who manage fleets.
  'fleet.UsageLimitWarning': [
    'firstName',
    'lastName',
    'fleetName',
    'limitKind',
    'limitLabel',
    'scope',
    'isCardLimit',
    'isMemberLimit',
    'cardLabel',
    'memberName',
    'limitFormatted',
    'usedFormatted',
    'warningPercent',
  ],
  'fleet.UsageLimitReached': [
    'firstName',
    'lastName',
    'fleetName',
    'limitKind',
    'limitLabel',
    'scope',
    'isCardLimit',
    'isMemberLimit',
    'cardLabel',
    'memberName',
    'limitFormatted',
    'usedFormatted',
    'warningPercent',
  ],
  'fleet.LimitTooLittleLeft': [
    'firstName',
    'lastName',
    'fleetName',
    'limitLabel',
    'isCardLimit',
    'isMemberLimit',
    'cardLabel',
    'memberName',
    'limitFormatted',
    'leftFormatted',
  ],
  'fleet.InvitationNewDriver': [
    'email',
    'fleetName',
    'fleetCompanyName',
    'inviterName',
    'registerUrl',
    'expiresInDays',
  ],
  'fleet.InvitationExistingDriver': [
    'firstName',
    'lastName',
    'fleetName',
    'fleetCompanyName',
    'inviterName',
    'invitationsUrl',
    'expiresInDays',
  ],
  'fleet.InvitationAccepted': ['firstName', 'lastName', 'fleetName', 'inviteeEmail', 'driverName'],
  'fleet.InvitationDeclined': ['firstName', 'lastName', 'fleetName', 'inviteeEmail'],
  'fleet.InvitationExpired': ['firstName', 'lastName', 'fleetName', 'inviteeEmail'],
  'fleet.ManagerInvoiceIssued': [
    'firstName',
    'lastName',
    'fleetName',
    'invoiceNumber',
    'periodLabel',
    'sessionCount',
    'issuedAt',
    'dueAt',
    'total',
    'totalCents',
    'currency',
    'invoiceUrl',
  ],
  'invoice.FleetInvoice': [
    'fleetName',
    'invoiceNumber',
    'periodLabel',
    'sessionCount',
    'issuedAt',
    'dueAt',
    'total',
    'totalCents',
    'currency',
  ],
  'invoice.FleetCreditNote': [
    'fleetName',
    'creditNoteNumber',
    'invoiceNumber',
    'periodLabel',
    'creditReason',
    'issuedAt',
    'total',
    'totalCents',
    'currency',
    'wasPaid',
  ],
  'invoice.MemberInvoice': [
    'firstName',
    'lastName',
    'fleetName',
    'invoiceNumber',
    'periodLabel',
    'sessionCount',
    'issuedAt',
    'dueAt',
    'total',
    'totalCents',
    'currency',
  ],
  'invoice.MemberCreditNote': [
    'firstName',
    'lastName',
    'fleetName',
    'creditNoteNumber',
    'invoiceNumber',
    'periodLabel',
    'creditReason',
    'issuedAt',
    'total',
    'totalCents',
    'currency',
    'wasPaid',
  ],
  'invoice.MemberOverdue': [
    'firstName',
    'lastName',
    'fleetName',
    'invoiceNumber',
    'periodLabel',
    'sessionCount',
    'issuedAt',
    'dueAt',
    'total',
    'totalCents',
    'outstanding',
    'outstandingCents',
    'amountPaid',
    'amountPaidCents',
    'partiallyPaid',
    'currency',
  ],
  'invoice.FleetOverdue': [
    'fleetName',
    'invoiceNumber',
    'periodLabel',
    'sessionCount',
    'issuedAt',
    'dueAt',
    'total',
    'totalCents',
    'outstanding',
    'outstandingCents',
    'amountPaid',
    'amountPaidCents',
    'partiallyPaid',
    'currency',
  ],
  // A fleet's VAT ID or tax number changed: sent to the operators who manage fleet billing.
  'fleet.BillingTaxIdChanged': [
    'firstName',
    'lastName',
    'fleetName',
    'previousTaxId',
    'newTaxId',
    'taxIdRemoved',
    'taxIdChanged',
    'previousCountry',
    'newCountry',
    'countryChanged',
    'reverseCharge',
    'changedBy',
    'fleetUrl',
  ],
  'operator.PaymentsNeedAttention': [
    'firstName',
    'lastName',
    'totalCount',
    'unknownCount',
    'unknownPayments',
    'leftCount',
    'leftPayments',
    'failedCount',
    'failedPayments',
    'foundCount',
    'foundPayments',
    'invoicedCount',
    'invoicedPayments',
    'returnedCount',
    'returnedRefunds',
    'differenceCount',
    'paymentsUrl',
  ],
  'fleet.InvoiceRunFailed': [
    'firstName',
    'lastName',
    'period',
    'fleetCount',
    'fleetNames',
    'memberCount',
    'issuedNotEmailed',
    'issuedNotEmailedCount',
    'notInvoiced',
    'notInvoicedCount',
  ],
  // Depot departures (route-aware charging): to the operators who manage fleets at the depot.
  'fleet.DepartureAtRisk': [
    'firstName',
    'lastName',
    'vehicleName',
    'licensePlate',
    'siteName',
    'departureAt',
    'cannotMeet',
    'shortfallKwh',
    'reasonSiteCapacity',
    'reasonNotPluggedIn',
    'reasonLateArrival',
    'reasonChargerNotFollowing',
    'reasonProfileRejected',
    'reasonStationOffline',
    'reasonVehiclePower',
    'reasonUnknownSoc',
    'readinessUrl',
  ],
  'fleet.DepartureMissed': [
    'firstName',
    'lastName',
    'vehicleName',
    'licensePlate',
    'siteName',
    'departureAt',
    'noVehicle',
    'deliveredKwh',
    'targetKwh',
    'targetSocPercent',
    'readinessUrl',
  ],
  // Bus depot interface (VDV 463): charging requests a depot system sent that were not applied.
  'fleet.DepotRequestsRefused': [
    'firstName',
    'lastName',
    'depotSystemName',
    'refusedCount',
    'requestIds',
    'depotSystemUrl',
  ],
  // Daily digest of pending AI insight actions: counts only, never model text.
  'ai.ProposalDigest': [
    'firstName',
    'lastName',
    'digestDate',
    'pendingCount',
    'stuckSessionsCount',
    'networkSummaryCount',
    'siteCount',
    'siteNames',
    'insightsUrl',
  ],
  // An AI provider account out of credit or quota: AI features are paused.
  'ai.ProviderQuotaExceeded': ['firstName', 'lastName', 'provider', 'providerName', 'since'],
  // A company or site monthly AI token budget at its warning level, or used up.
  'ai.BudgetWarning': [
    'firstName',
    'lastName',
    'scope',
    'siteName',
    'period',
    'percent',
    'usedTokens',
    'limitTokens',
  ],
  'ai.BudgetExhausted': [
    'firstName',
    'lastName',
    'scope',
    'siteName',
    'period',
    'percent',
    'usedTokens',
    'limitTokens',
  ],
  // Account security notices, to operators and drivers.
  'security.FactorAdded': [
    ...SECURITY_NOTICE_VARIABLES,
    'mfaTurnedOn',
    'factorPasskey',
    'factorTotp',
    'factorSms',
    'factorEmail',
  ],
  'security.FactorRemoved': [...SECURITY_NOTICE_VARIABLES, 'mfaTurnedOff', 'byAdmin'],
  'security.RecoveryCodesRegenerated': [...SECURITY_NOTICE_VARIABLES],
  'security.RecoveryCodeUsed': [...SECURITY_NOTICE_VARIABLES, 'remaining'],
  'security.PhoneChanged': [...SECURITY_NOTICE_VARIABLES, 'byAdmin', 'phoneRemoved'],
  'security.EmailChanged': [...SECURITY_NOTICE_VARIABLES],
  'security.ApiKeyCreated': ['firstName', 'lastName', 'email', 'keyName', 'expiresAt'],
  'security.SsoSettingsChanged': [
    ...SECURITY_NOTICE_VARIABLES,
    'idpChanged',
    'ssoEnabled',
    'autoProvision',
  ],
  'security.UserCreatedPrivileged': [...SECURITY_NOTICE_VARIABLES, 'newUserEmail'],
  'security.PermissionsGranted': [...SECURITY_NOTICE_VARIABLES, 'targetEmail', 'granted'],
  'security.PasswordResetByAdmin': [...SECURITY_NOTICE_VARIABLES],
  'security.SsoUnlinked': [...SECURITY_NOTICE_VARIABLES],
  'security.RetentionLowered': [...SECURITY_NOTICE_VARIABLES, 'changes'],
  'security.DataExported': [...SECURITY_NOTICE_VARIABLES, 'occurredAt'],
  'security.PaymentTerminalSettingsChanged': [
    ...SECURITY_NOTICE_VARIABLES,
    'provider',
    'accountChanged',
    'enabled',
  ],
  'security.DepotSystemChanged': [
    ...SECURITY_NOTICE_VARIABLES,
    'depotSystemName',
    'presystemId',
    'created',
    'deleted',
    'passwordRotated',
  ],
};

// The default email subject is the event's `subject.hbs` in the template
// folders (same lookup as the dispatcher), else the generic subject.
async function getDefaultSubject(
  eventType: string,
  channel: string,
  language: string,
  templatesDirs: string[],
): Promise<string | null> {
  if (channel !== 'email') return null;
  // Same checks as the body path: no path segments from the query reach the file system.
  const valid = templatesDirs.every(
    (dir) => safeTemplatePath(dir, language, eventType, channel) != null,
  );
  const lang = TEMPLATE_LANGUAGES.has(language) ? language : 'en';
  const source = valid ? await loadSubjectTemplate(eventType, lang, templatesDirs) : null;
  return source ?? `{{{companyName}}} - ${eventType} Notification`;
}

function generateDefaultTemplate(eventType: string, channel: string): string {
  const vars = TEMPLATE_VARIABLES[eventType] ?? ['stationId', 'occurredAt'];
  const varRows = vars.map((v) => `{{${v}}}`).join(', ');

  if (channel === 'email') {
    const displayVars = vars.filter((v) => v !== 'firstName' && v !== 'lastName' && v !== 'email');
    const varTableRows = displayVars
      .map(
        (v) =>
          `          <tr><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;font-weight:600;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">${v}</td><td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:14px;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;text-align:left;vertical-align:top;">{{${v}}}</td></tr>`,
      )
      .join('\n');
    const greeting = vars.includes('firstName')
      ? '<p style="color:#4b5563;line-height:1.6;margin:0 0 16px 0;font-size:16px;font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,Arial,sans-serif;">Hi {{firstName}},</p>'
      : '';
    return `${greeting}<h2 style="color:#1a1a1a;margin:0 0 8px 0;font-size:20px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">${eventType}</h2>
  <table cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;border-spacing:0;margin-bottom:24px;mso-table-lspace:0pt;mso-table-rspace:0pt;">
    <tbody>
${varTableRows}
    </tbody>
  </table>`;
  }

  return `{{companyName}} - ${eventType}: ${varRows}`;
}

export function notificationRoutes(app: FastifyInstance): void {
  // --- Event types and template loading ---

  app.get(
    '/ocpp-event-types',
    {
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'List all event types',
        operationId: 'listEventTypes',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(z.string()) },
      },
    },
    () => {
      return ALL_EVENT_TYPES;
    },
  );

  app.get(
    '/ocpp-event-template',
    {
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'Get default OCPP event template',
        operationId: 'getOcppEventTemplate',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(templateQuery),
        response: {
          200: itemResponse(ocppEventTemplateResponse),
          404: errorWith('Template not found', [ERROR_CODES.TEMPLATE_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      const { eventType, channel, language } = request.query as z.infer<typeof templateQuery>;
      const currentDir = dirname(fileURLToPath(import.meta.url));
      const templatesDir =
        process.env['OCPP_TEMPLATES_DIR'] ??
        resolve(currentDir, '..', '..', '..', 'ocpp', 'src', 'templates');

      const candidates = [
        safeTemplatePath(templatesDir, language, eventType, channel),
        safeTemplatePath(templatesDir, 'en', eventType, channel),
      ];
      for (const filePath of candidates) {
        if (filePath == null) continue;
        try {
          const content = await readFile(filePath, 'utf-8');
          return { template: content };
        } catch (err) {
          if (!isMissingFileError(err)) {
            request.log.warn(
              { err, filePath },
              'Reading the default template failed, trying the next one',
            );
          }
        }
      }
      await reply
        .status(404)
        .send({ error: 'No default template found', code: 'TEMPLATE_NOT_FOUND' });
      return;
    },
  );

  // --- OCPP Event Settings ---

  app.get(
    '/ocpp-event-settings',
    {
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'List OCPP event settings',
        operationId: 'getOcppEventSettings',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(ocppEventSettingItem) },
      },
    },
    async (request) => {
      const rows = await db.select().from(ocppEventSettings);
      // The address of a web call can hold a secret: only who may save it (the PUT below) reads it.
      return (await readsFullRecipients(request, 'notifications:write'))
        ? rows
        : rows.map((row) => ({
            ...row,
            recipient: shownRecipientOf(row.channel, row.recipient),
          }));
    },
  );

  app.put(
    '/ocpp-event-settings',
    {
      onRequest: [authorize('notifications:write')],
      schema: {
        tags: ['Notifications'],
        summary: 'Create or update an OCPP event setting',
        operationId: 'updateOcppEventSettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(ocppEventSettingsBody),
        response: {
          200: itemResponse(ocppEventSettingSaved),
          400: errorWith('Validation error', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.WEB_ADDRESS_HAS_SIGN_IN,
          ]),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof ocppEventSettingsBody>;
      // Only OCPP events have OCPP event settings: a rule template for any other
      // event (a password reset) is refused, never stored.
      if (!OCPP_EVENT_TYPE_SET.has(body.eventType)) {
        await reply.status(400).send({
          error: 'eventType must be an OCPP notification event type',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      const channel = body.channel ?? 'email';
      // Validate the recipient against the channel format so misconfigured
      // settings fail at save time with a clear error, not silently at
      // dispatch time with an SMTP/webhook rejection deep in the worker log.
      const refusal = recipientRefusal(channel, body.recipient ?? '', 'recipient');
      if (refusal != null) {
        await reply.status(400).send(refusal);
        return;
      }
      const templateHtmlError = templateError(body.templateHtml, bodyTemplateOptions(channel));
      if (templateHtmlError != null) {
        await reply.status(400).send({
          error: 'Template is invalid',
          code: 'VALIDATION_ERROR',
          details: { templateHtml: templateHtmlError },
        });
        return;
      }
      const updates: Record<string, unknown> = { updatedAt: new Date() };
      if (body.recipient !== undefined) updates['recipient'] = body.recipient;
      if (body.templateHtml !== undefined) updates['templateHtml'] = body.templateHtml;
      if (body.language !== undefined) updates['language'] = body.language;

      // The setting and its template are one save: a refused template keeps both as they were.
      const outcome = await db.transaction(async (tx) => {
        const { template } = body;
        const stored =
          template == null
            ? null
            : await storeTemplate(
                tx,
                {
                  eventType: body.eventType,
                  channel,
                  language: template.language,
                  subject: template.subject,
                  bodyHtml: template.bodyHtml,
                },
                template.base,
                null,
              );
        if (stored?.problems != null) return { problems: stored.problems };
        const [existing] = await tx
          .select({
            recipient: ocppEventSettings.recipient,
            templateHtml: ocppEventSettings.templateHtml,
            language: ocppEventSettings.language,
          })
          .from(ocppEventSettings)
          .where(
            and(
              eq(ocppEventSettings.eventType, body.eventType),
              eq(ocppEventSettings.channel, channel),
            ),
          );
        const [saved] = await tx
          .insert(ocppEventSettings)
          .values({
            eventType: body.eventType,
            recipient: body.recipient ?? '',
            channel,
            templateHtml: body.templateHtml ?? null,
            language: body.language ?? null,
          })
          .onConflictDoUpdate({
            target: [ocppEventSettings.eventType, ocppEventSettings.channel],
            set: updates,
          })
          .returning();
        return { existing, saved, stored };
      });
      if (outcome.problems != null) {
        await reply.status(400).send({
          error: 'Template is invalid',
          code: 'VALIDATION_ERROR',
          details: outcome.problems,
        });
        return;
      }
      const { existing, saved, stored } = outcome;
      if (stored?.saved != null && body.template != null) {
        await auditNotificationTemplate(request, {
          eventType: body.eventType,
          action: 'updated',
          key: { channel, language: body.template.language },
          before: stored.existing ?? { subject: null, bodyHtml: null },
          after: { subject: stored.saved.subject, bodyHtml: stored.saved.bodyHtml },
        });
      }
      if (saved != null) {
        await auditNotificationTemplate(request, {
          eventType: body.eventType,
          action: 'event_settings_changed',
          key: { setting: 'ocpp', channel },
          before: existing ?? null,
          after: {
            recipient: saved.recipient,
            templateHtml: saved.templateHtml,
            language: saved.language,
          },
        });
      }
      await invalidateOcppEventSettingsCache(request.log);
      return stored?.saved == null
        ? saved
        : {
            ...saved,
            template: { subject: stored.saved.subject, bodyHtml: stored.saved.bodyHtml },
          };
    },
  );

  app.delete(
    '/ocpp-event-settings',
    {
      onRequest: [authorize('notifications:write')],
      schema: {
        tags: ['Notifications'],
        summary: 'Delete an OCPP event setting',
        operationId: 'deleteOcppEventSetting',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(
          z.object({
            eventType: z.string().describe('OCPP event type identifier'),
            channel: z.enum(['email', 'webhook']).describe('Notification delivery channel'),
          }),
        ),
        response: {
          200: successResponse,
          404: errorWith('Setting not found', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const { eventType, channel } = request.query as { eventType: string; channel: string };
      const deleted = await db
        .delete(ocppEventSettings)
        .where(
          and(
            eq(ocppEventSettings.eventType, eventType),
            eq(ocppEventSettings.channel, channel as 'email' | 'webhook'),
          ),
        )
        .returning();
      const [removed] = deleted;
      if (removed == null) {
        await reply.status(404).send({ error: 'Setting not found', code: 'SETTING_NOT_FOUND' });
        return;
      }
      await auditNotificationTemplate(request, {
        eventType,
        action: 'event_settings_changed',
        key: { setting: 'ocpp', channel: removed.channel },
        before: {
          recipient: removed.recipient,
          templateHtml: removed.templateHtml,
          language: removed.language,
        },
        after: null,
        notes: 'Setting removed',
      });
      await invalidateOcppEventSettingsCache(request.log);
      return { success: true };
    },
  );

  // --- Notification history ---

  app.get(
    '/notifications',
    {
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'List notification history',
        operationId: 'listNotifications',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(notificationListQuery),
        response: {
          200: paginatedResponse(notificationHistoryItem),
          404: errorWith('Message not found, or the user is restricted to some sites', [
            ERROR_CODES.MESSAGE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_MESSAGE_NOT_FOUND))) return;
      const params = request.query as z.infer<typeof notificationListQuery>;
      const offset = (params.page - 1) * params.limit;

      const conditions = [];
      if (params.search) {
        const pattern = containsPattern(params.search);
        conditions.push(
          or(
            ilike(shownRecipient, pattern),
            ilike(notifications.eventType, pattern),
            ilike(sql`${notifications.channel}::text`, pattern),
            ilike(sql`${notifications.status}::text`, pattern),
          ),
        );
      }
      if (params.channel != null) {
        conditions.push(eq(notifications.channel, params.channel));
      }
      if (params.status != null) {
        conditions.push(eq(notifications.status, params.status));
      }
      if (params.eventType != null) {
        conditions.push(eq(notifications.eventType, params.eventType));
      }
      if (params.category != null) {
        conditions.push(
          inArray(notifications.eventType, [...CATEGORY_EVENT_TYPES[params.category]]),
        );
      }

      const where = conditions.length > 0 ? and(...conditions) : undefined;

      const [data, [totalRow]] = await Promise.all([
        db
          .select({ ...getTableColumns(notifications), recipient: shownRecipient })
          .from(notifications)
          .where(where)
          .orderBy(...notificationListSort.orderBy(params))
          .limit(params.limit)
          .offset(offset),
        db.select({ count: count() }).from(notifications).where(where),
      ]);
      return { data, total: totalRow?.count ?? 0 };
    },
  );

  // --- Test notification ---

  app.post(
    '/notifications/test',
    {
      onRequest: [authorize('notifications:write')],
      schema: {
        tags: ['Notifications'],
        summary: 'Send a test notification',
        operationId: 'sendTestNotification',
        security: [{ bearerAuth: [] }],
        body: zodSchema(testBody),
        response: {
          200: successResponse,
          400: errorWith('Validation or configuration error', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.EMAIL_NOT_CONFIGURED,
            ERROR_CODES.SMS_NOT_CONFIGURED,
          ]),
          500: errorWith(
            'Server error',
            [ERROR_CODES.EMAIL_SEND_FAILED, ERROR_CODES.SMS_SEND_FAILED],
            {
              reason: z
                .enum(EMAIL_FAILURE_REASONS)
                .optional()
                .describe(
                  'EMAIL_SEND_FAILED: connection (no mail server answered), login (it refused the username or password) or address (it refused the sender or recipient)',
                ),
            },
          ),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const { channel, recipient } = request.body as z.infer<typeof testBody>;

      // Fail fast on bad recipients so operators don't see a vague SMTP/Twilio
      // failure when the real issue is a typo in the test form.
      if (channel === 'email' && !hasEmailShape(recipient)) {
        await reply.status(400).send({
          error: 'recipient must be a valid email address',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      if (channel === 'sms' && !isValidPhone(recipient)) {
        await reply.status(400).send({
          error: 'recipient must be a valid phone number',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const allSettings = await db.select().from(settings);
      const settingsMap = new Map<string, unknown>();
      for (const row of allSettings) {
        settingsMap.set(row.key, row.value);
      }

      if (channel === 'email') {
        const host = settingsMap.get('smtp.host') as string | undefined;
        if (host == null || host === '') {
          await reply
            .status(400)
            .send({ error: 'SMTP not configured', code: 'EMAIL_NOT_CONFIGURED' });
          return;
        }

        const encryptionKey = getEncryptionKey();
        const rawPassword = settingsMap.get('smtp.passwordEnc') as string | undefined;
        let password = '';
        if (rawPassword != null && rawPassword !== '' && encryptionKey != null) {
          try {
            password = decryptString(rawPassword, encryptionKey);
          } catch (err) {
            // Leave password empty so SMTP returns a clear auth failure instead
            // of silently leaking ciphertext as the credential.
            request.log.error(
              { err, key: 'smtp.passwordEnc' },
              'Decrypting the SMTP password failed, testing without it',
            );
          }
        }

        const transport = nodemailer.createTransport(
          smtpTransportOptions({
            host,
            port: Number(settingsMap.get('smtp.port') || DEFAULT_SMTP_PORT),
            username: (settingsMap.get('smtp.username') as string | undefined) ?? '',
            password,
          }),
        );

        try {
          await transport.sendMail({
            from: (settingsMap.get('smtp.from') as string | undefined) ?? '',
            to: recipient,
            subject: 'EVtivity Test Notification',
            text: 'This is a test notification from EVtivity CSMS. If you received this, email notifications are working.',
          });
          return { success: true };
        } catch (err) {
          // The transport error can name internal hosts or echo a foreign
          // greeting, so it stays in the server log. The reply
          // carries one reason of a fixed list.
          request.log.warn({ err }, 'Test email failed');
          await reply.status(500).send({
            error: 'Email test failed',
            code: 'EMAIL_SEND_FAILED',
            reason: emailFailureReason(err),
          });
          return;
        }
      }

      // channel === 'sms' (only remaining option after email branch). With the
      // notification test sink on, the test goes there and needs no Twilio.
      const accountSid = (settingsMap.get('twilio.accountSid') as string | undefined) ?? '';
      if (accountSid === '' && getNotificationTestSinkUrl() == null) {
        await reply
          .status(400)
          .send({ error: 'Twilio not configured', code: 'SMS_NOT_CONFIGURED' });
        return;
      }

      const encryptionKey = getEncryptionKey();
      const rawToken = settingsMap.get('twilio.authTokenEnc') as string | undefined;
      let authToken = '';
      if (rawToken != null && rawToken !== '' && encryptionKey != null) {
        try {
          authToken = decryptString(rawToken, encryptionKey);
        } catch (err) {
          // Leave authToken empty so Twilio returns a clear auth failure
          // instead of silently leaking ciphertext as the credential.
          request.log.error(
            { err, key: 'twilio.authTokenEnc' },
            'Decrypting the Twilio auth token failed, testing without it',
          );
        }
      }

      const sent = await sendSmsWithReason(
        accountSid === ''
          ? null
          : {
              accountSid,
              authToken,
              fromNumber: (settingsMap.get('twilio.fromNumber') as string | undefined) ?? '',
            },
        recipient,
        'EVtivity test notification. If you received this, SMS notifications are working.',
      );
      if (!sent.ok) {
        // What Twilio said, for the operator who tests the settings.
        await reply.status(500).send({ error: sent.reason, code: 'SMS_SEND_FAILED' });
        return;
      }
      return { success: true };
    },
  );

  // --- Driver event settings ---

  app.get(
    '/driver-event-settings',
    {
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'List driver event settings',
        operationId: 'getDriverEventSettings',
        security: [{ bearerAuth: [] }],
        response: { 200: arrayResponse(eventToggleSettingItem) },
      },
    },
    async () => listDriverEventSettings(),
  );

  app.get(
    '/driver-event-settings/channels',
    {
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'List the configured driver notification channels',
        description:
          'Which channels reach drivers: email with SMTP configured, SMS with Twilio configured, native push always. A mandatory channel sends only when it is configured.',
        operationId: 'getDriverNotificationChannels',
        security: [{ bearerAuth: [] }],
        response: { 200: itemResponse(driverNotificationChannelsItem) },
      },
    },
    async () => driverNotificationChannels(await getNotificationSettings(client)),
  );

  app.put(
    '/driver-event-settings/mandatory',
    {
      onRequest: [authorize('notifications:write')],
      schema: {
        tags: ['Notifications'],
        summary: 'Make a driver event mandatory or optional per channel',
        description:
          'A mandatory channel sends the event to every driver whatever they chose, while the event is on and the channel is configured. An event turned off (PUT /v1/driver-event-settings) is never sent, mandatory or not. Only events drivers may choose can be mandatory; account and security notices are always sent.',
        operationId: 'updateDriverEventMandatory',
        security: [{ bearerAuth: [] }],
        body: zodSchema(driverEventMandatoryBody),
        response: {
          200: itemResponse(eventToggleSettingItem),
          400: errorWith('Not a driver choice, or no channel given', [
            ERROR_CODES.VALIDATION_ERROR,
          ]),
          404: errorWith('The user is restricted to some sites', [ERROR_CODES.SETTING_NOT_FOUND]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof driverEventMandatoryBody>;
      if (!isDriverPreferenceEventType(body.eventType)) {
        await reply.status(400).send({
          error: 'eventType must be a driver notification drivers can turn on or off',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      if (body.email == null && body.sms == null && body.push == null) {
        await reply.status(400).send({
          error: 'Send email, sms or push',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      const existing = await getDriverEventSettingRow(body.eventType);
      const saved = await setDriverEventMandatory(body.eventType, {
        ...(body.email != null ? { email: body.email } : {}),
        ...(body.sms != null ? { sms: body.sms } : {}),
        ...(body.push != null ? { push: body.push } : {}),
      });
      await invalidateDriverEventSettings(request.log);
      await auditNotificationTemplate(request, {
        eventType: body.eventType,
        action: 'event_settings_changed',
        key: { setting: 'driver_mandatory' },
        before: {
          emailMandatory: existing?.emailMandatory ?? false,
          smsMandatory: existing?.smsMandatory ?? false,
          pushMandatory: existing?.pushMandatory ?? false,
        },
        after: {
          emailMandatory: saved.emailMandatory,
          smsMandatory: saved.smsMandatory,
          pushMandatory: saved.pushMandatory,
        },
      });
      return saved;
    },
  );

  app.put(
    '/driver-event-settings',
    {
      onRequest: [authorize('notifications:write')],
      schema: {
        tags: ['Notifications'],
        summary: 'Turn a driver event type on or off',
        description: `Operators turn each driver notification type on or off. Drivers' own notification preferences apply on top when it is on. Only driver notification types have a switch: any other event type returns 400 VALIDATION_ERROR. The required types (${REQUIRED_DRIVER_EVENT_LIST}) are always on: turning one off returns 400 NOTIFICATION_EVENT_REQUIRED.`,
        operationId: 'updateDriverEventSettings',
        security: [{ bearerAuth: [] }],
        body: zodSchema(driverEventSettingBody),
        response: {
          200: itemResponse(eventToggleSettingItem),
          400: errorWith('Not a driver event type, or the event type is always on', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.NOTIFICATION_EVENT_REQUIRED,
          ]),
          404: errorWith('Setting not found, or the user is restricted to some sites', [
            ERROR_CODES.SETTING_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_SETTING_NOT_FOUND))) return;
      const body = request.body as z.infer<typeof driverEventSettingBody>;
      // Only driver notification types have a switch. A row for a system or
      // OCPP event type would let an operator silence it through dispatch.
      if (!isDriverEventType(body.eventType)) {
        await reply.status(400).send({
          error: 'eventType must be a driver notification event type',
          code: 'VALIDATION_ERROR',
        });
        return;
      }
      if (!body.isEnabled && isRequiredDriverEventType(body.eventType)) {
        await reply.status(400).send({
          error: 'This notification is required for account access and cannot be turned off',
          code: 'NOTIFICATION_EVENT_REQUIRED',
        });
        return;
      }
      const existing = await getDriverEventSettingRow(body.eventType);
      const saved = await setDriverEventSwitch(body.eventType, body.isEnabled);
      await invalidateDriverEventSettings(request.log);
      await auditNotificationTemplate(request, {
        eventType: body.eventType,
        action: 'event_settings_changed',
        key: { setting: 'driver' },
        before: { isEnabled: existing?.isEnabled ?? null },
        after: { isEnabled: saved.isEnabled },
      });
      return saved;
    },
  );

  // --- Template CRUD ---

  app.get(
    '/notification-templates',
    {
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'Get a notification template',
        operationId: 'getNotificationTemplate',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(templateCrudQuery),
        response: { 200: itemResponse(notificationTemplateItem) },
      },
    },
    async (request) => {
      const { eventType, channel, language } = request.query as z.infer<typeof templateCrudQuery>;

      // The text that goes out: a web call without one of its own sends that of the email.
      const sources = templateChannelsOf(channel);
      const rows = await db
        .select()
        .from(notificationTemplates)
        .where(
          and(
            eq(notificationTemplates.eventType, eventType),
            inArray(notificationTemplates.channel, [...sources]),
            eq(notificationTemplates.language, language),
          ),
        );
      const row = sources
        .map((source) => rows.find((stored) => stored.channel === source))
        .find((stored) => stored != null);

      if (row != null) {
        return {
          eventType: row.eventType,
          channel,
          language: row.language,
          subject: row.subject,
          bodyHtml: row.bodyHtml,
          isCustomized: row.channel === channel,
        };
      }
      const shippedChannel = sources.at(-1) ?? channel;

      // Fall back to .hbs file for any channel
      const currentDir = dirname(fileURLToPath(import.meta.url));
      const ocppTemplatesDir =
        process.env['OCPP_TEMPLATES_DIR'] ??
        resolve(currentDir, '..', '..', '..', 'ocpp', 'src', 'templates');
      const apiTemplatesDir =
        process.env['API_TEMPLATES_DIR'] ?? resolve(currentDir, '..', 'templates');

      const defaultSubject = await getDefaultSubject(eventType, shippedChannel, language, [
        ocppTemplatesDir,
        apiTemplatesDir,
      ]);

      const candidates = [
        safeTemplatePath(ocppTemplatesDir, language, eventType, shippedChannel),
        safeTemplatePath(ocppTemplatesDir, 'en', eventType, shippedChannel),
        safeTemplatePath(apiTemplatesDir, language, eventType, shippedChannel),
        safeTemplatePath(apiTemplatesDir, 'en', eventType, shippedChannel),
      ];

      for (const filePath of candidates) {
        if (filePath == null) continue;
        try {
          const content = await readFile(filePath, 'utf-8');
          return {
            eventType,
            channel,
            language,
            subject: defaultSubject,
            bodyHtml: content,
            isCustomized: false,
          };
        } catch (err) {
          if (!isMissingFileError(err)) {
            request.log.warn(
              { err, filePath },
              'Reading the default template failed, trying the next one',
            );
          }
        }
      }
      const defaultBody = generateDefaultTemplate(eventType, shippedChannel);
      return {
        eventType,
        channel,
        language,
        subject: defaultSubject,
        bodyHtml: defaultBody,
        isCustomized: false,
      };
    },
  );

  app.put(
    '/notification-templates',
    {
      onRequest: [authorize('notifications:write')],
      schema: {
        tags: ['Notifications'],
        summary: 'Create or update a notification template',
        description:
          'Security templates (password reset, operator and driver invitations, email verification, sign-in codes, payout onboarding and the security.* notices) also need settings.system:write (403 INSUFFICIENT_PERMISSIONS otherwise). Their body cannot be empty, must keep the account link or code variables the shipped template uses, may hold a link variable only as a whole link address (href) or as text, and may link only to the CSMS or driver portal origin (400 VALIDATION_ERROR with details per field).',
        operationId: 'upsertNotificationTemplate',
        security: [{ bearerAuth: [] }],
        body: zodSchema(templateUpsertBody),
        response: {
          200: itemResponse(notificationTemplateDbItem),
          400: errorWith('Template is invalid', [ERROR_CODES.VALIDATION_ERROR]),
          403: errorWith('A security template needs settings.system:write', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Template not found, or the user is restricted to some sites', [
            ERROR_CODES.TEMPLATE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_TEMPLATE_NOT_FOUND))) return;
      const { base, ...sent } = request.body as z.infer<typeof templateUpsertBody>;
      if (!(await mayChangeTemplate(request, reply, sent.eventType))) return;
      const rules = await securityTemplateRules(sent, request.log);
      const outcome = await db.transaction((tx) => storeTemplate(tx, sent, base, rules));
      if (outcome.problems != null) {
        await reply.status(400).send({
          error: 'Template is invalid',
          code: 'VALIDATION_ERROR',
          details: outcome.problems,
        });
        return;
      }
      const { existing, saved } = outcome;
      if (saved != null) {
        await auditNotificationTemplate(request, {
          eventType: sent.eventType,
          action: 'updated',
          key: { channel: sent.channel, language: sent.language },
          // No stored row: the default file template applied before.
          before: existing ?? { subject: null, bodyHtml: null },
          after: { subject: saved.subject, bodyHtml: saved.bodyHtml },
        });
      }
      return saved;
    },
  );

  app.delete(
    '/notification-templates',
    {
      onRequest: [authorize('notifications:write')],
      schema: {
        tags: ['Notifications'],
        summary: 'Delete a notification template',
        description:
          'Deleting a security template (see upsertNotificationTemplate) also needs settings.system:write.',
        operationId: 'deleteNotificationTemplate',
        security: [{ bearerAuth: [] }],
        querystring: zodSchema(templateCrudQuery),
        response: {
          200: successResponse,
          403: errorWith('A security template needs settings.system:write', [
            ERROR_CODES.INSUFFICIENT_PERMISSIONS,
          ]),
          404: errorWith('Template not found, or the user is restricted to some sites', [
            ERROR_CODES.TEMPLATE_NOT_FOUND,
          ]),
        },
      },
    },
    async (request, reply) => {
      if (!(await requireAllSiteAccess(request, reply, ALL_SITES_TEMPLATE_NOT_FOUND))) return;
      const { eventType, channel, language } = request.query as z.infer<typeof templateCrudQuery>;
      if (!(await mayChangeTemplate(request, reply, eventType))) return;
      const removed = await db
        .delete(notificationTemplates)
        .where(
          and(
            eq(notificationTemplates.eventType, eventType),
            eq(notificationTemplates.channel, channel),
            eq(notificationTemplates.language, language),
          ),
        )
        .returning({
          subject: notificationTemplates.subject,
          bodyHtml: notificationTemplates.bodyHtml,
        });

      const [deleted] = removed;
      if (deleted != null) {
        await auditNotificationTemplate(request, {
          eventType,
          action: 'deleted',
          key: { channel, language },
          before: deleted,
          after: null,
        });
      }
      return { success: true };
    },
  );

  app.post(
    '/email-wrapper/preview',
    {
      onRequest: [authorize('settings.notification:read')],
      schema: {
        tags: ['Settings'],
        summary: 'Preview a draft email layout',
        description:
          'Renders a draft email wrapper template around a sample email with the company details, as outgoing email would be rendered. Compiling happens on the server because the dashboard Content Security Policy blocks Handlebars in the browser.',
        operationId: 'previewEmailWrapper',
        security: [{ bearerAuth: [] }],
        body: zodSchema(emailWrapperPreviewBody),
        response: {
          200: itemResponse(emailWrapperPreviewResponse),
          400: errorWith('The draft layout is not valid Handlebars, or lacks {{{content}}}', [
            ERROR_CODES.VALIDATION_ERROR,
            ERROR_CODES.EMAIL_LAYOUT_CONTENT_MISSING,
          ]),
        },
      },
    },
    async (request, reply) => {
      const { wrapperTemplate } = request.body as z.infer<typeof emailWrapperPreviewBody>;

      const companyRows = await db.select().from(settings).where(like(settings.key, 'company.%'));
      const company = new Map<string, string>();
      for (const row of companyRows) {
        if (typeof row.value === 'string' || typeof row.value === 'number') {
          company.set(row.key, String(row.value));
        }
      }

      // Compiled directly, not via compileTemplate, so per-keystroke drafts are not cached.
      try {
        assertTemplateAllowed(wrapperTemplate, EMAIL_LAYOUT_TEMPLATE);
        const html = compileAllowedTemplate(
          wrapperTemplate,
          EMAIL_LAYOUT_TEMPLATE,
        )({
          content: EMAIL_WRAPPER_SAMPLE_BODY,
          companyName: company.get('company.name') ?? 'EVtivity',
          companyCurrency: await getCompanyCurrency(),
          companyContactEmail: company.get('company.contactEmail') ?? '',
          companySupportEmail: company.get('company.supportEmail') ?? '',
          companySupportPhone: company.get('company.supportPhone') ?? '',
          companyStreet: company.get('company.street') ?? '',
          companyCity: company.get('company.city') ?? '',
          companyState: company.get('company.state') ?? '',
          companyZip: company.get('company.zip') ?? '',
          companyCountry: company.get('company.country') ?? '',
        });
        return { html };
      } catch (err: unknown) {
        if (err instanceof EmailLayoutContentMissingError) {
          await reply
            .status(400)
            .send({ error: err.message, code: ERROR_CODES.EMAIL_LAYOUT_CONTENT_MISSING });
          return;
        }
        await reply.status(400).send({
          error: 'Email layout template is invalid',
          code: 'VALIDATION_ERROR',
          details: { wrapperTemplate: err instanceof Error ? err.message : String(err) },
        });
        return;
      }
    },
  );

  app.post(
    '/notification-templates/preview',
    {
      // Renders sample data only: it stores and sends nothing, so a reader may preview.
      onRequest: [authorize('notifications:read')],
      schema: {
        tags: ['Notifications'],
        summary: 'Preview a notification template with sample data',
        description:
          'Renders the subject and body with sample data. Stores and sends nothing. Needs notifications:read.',
        operationId: 'previewNotificationTemplate',
        security: [{ bearerAuth: [] }],
        body: zodSchema(templatePreviewBody),
        response: {
          200: itemResponse(templatePreviewResponse),
          400: errorWith('The template is not valid', [ERROR_CODES.VALIDATION_ERROR]),
        },
      },
    },
    async (request, reply) => {
      const body = request.body as z.infer<typeof templatePreviewBody>;

      const [[companyRow], [wrapperRow]] = await Promise.all([
        db.select().from(settings).where(eq(settings.key, 'company.name')).limit(1),
        db.select().from(settings).where(eq(settings.key, 'email.wrapperTemplate')).limit(1),
      ]);
      const companyName = (companyRow?.value as string | undefined) ?? 'EVtivity';
      const wrapperTemplate = (wrapperRow?.value as string | undefined) ?? null;

      const companyCurrency = await getCompanyCurrency();
      const timezone = await getSystemTimezone();

      const allCompanySettings = await db.select().from(settings);
      const companyMap = new Map<string, string>();
      for (const row of allCompanySettings) {
        const text = settingText(row.value);
        if (text != null) companyMap.set(row.key, text);
      }

      const sampleVariables = {
        companyName,
        companyCurrency,
        companyContactEmail: companyMap.get('company.contactEmail') ?? '',
        companySupportEmail: companyMap.get('company.supportEmail') ?? '',
        companySupportPhone: companyMap.get('company.supportPhone') ?? '',
        companyStreet: companyMap.get('company.street') ?? '',
        companyCity: companyMap.get('company.city') ?? '',
        companyState: companyMap.get('company.state') ?? '',
        companyZip: companyMap.get('company.zip') ?? '',
        companyCountry: companyMap.get('company.country') ?? '',
        siteName: 'Downtown Charging Hub',
        sessionId: 'ses_8f3k2m9x4q',
        endRequestReason: 'GhostRecovered',
        attempts: 5,
        stationId: 'STATION-001',
        transactionId: 'TXN-12345',
        occurredAt: new Date().toISOString(),
        energyDeliveredWh: 15000,
        finalCostCents: 1250,
        currentCostCents: 800,
        currency: companyCurrency,
        durationMinutes: 45,
        startedAt: new Date(Date.now() - 3600000).toISOString(),
        endedAt: new Date().toISOString(),
        amountCents: 1250,
        reservationId: 1042,
        feeType: 'cancellation',
        isNoShowFee: false,
        refundedAt: new Date().toISOString(),
        idToken: '••••0042',
        invoiceNumber: 'INV-202606-0042',
        creditNoteNumber: 'CN-202606-0001',
        creditReason: 'Wrong tariff applied',
        wasPaid: true,
        isPaid: true,
        issuedAt: new Date().toISOString(),
        dueAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        periodLabel: 'September 2026',
        sessionCount: 42,
        period: '2026-09',
        fleetCount: 2,
        memberCount: 0,
        fleetNames: 'Acme Logistics, Nordic Vans',
        issuedNotEmailedCount: 1,
        issuedNotEmailed: 'Acme Logistics (INV-202610-0012): SMTP connection timed out',
        notInvoicedCount: 1,
        notInvoiced: 'Nordic Vans: Connection terminated unexpectedly',
        digestDate: '2026-10-10',
        pendingCount: 3,
        stuckSessionsCount: 2,
        networkSummaryCount: 1,
        siteCount: 2,
        siteNames: 'Downtown Charging Hub, Airport Parking',
        insightsUrl: 'https://csms.example.com/ai/insights?status=pending',
        balanceCents: 350,
        // Money and rates as the dispatcher formats them, in the template language.
        ...formatLocalizedVariables(
          {
            costFormatted: notificationMoney(1250, companyCurrency),
            amountFormatted: notificationMoney(1250, companyCurrency),
            total: notificationMoney(1250, companyCurrency),
            outstanding: notificationMoney(1250, companyCurrency),
            amountPaid: notificationMoney(0, companyCurrency),
            cancellationFeeFormatted: notificationMoney(595, companyCurrency),
            noShowFeeFormatted: notificationMoney(1650, companyCurrency),
            noShowFeeCents: 1650,
            balanceFormatted: notificationMoney(350, companyCurrency),
            thresholdFormatted: notificationMoney(500, companyCurrency),
            creditFormatted: notificationMoney(2500, companyCurrency),
            exposureFormatted: notificationMoney(812_500, companyCurrency),
            limitFormatted: notificationMoney(1_000_000, companyCurrency),
            usedFormatted: notificationMoney(812_500, companyCurrency),
            leftFormatted: notificationMoney(40, companyCurrency),
            idleFeeFormatted: notificationUnitPrice(0.25, companyCurrency),
            taxFormatted: notificationMoney(200, companyCurrency),
            netFormatted: notificationMoney(1050, companyCurrency),
            energyCostFormatted: notificationMoney(1000, companyCurrency),
            sessionFeeFormatted: notificationMoney(250, companyCurrency),
            chargedFormatted: notificationMoney(1000, companyCurrency),
            unpaidFormatted: notificationMoney(250, companyCurrency),
            taxRatePercent: notificationTaxRate(0.19),
          },
          body.language,
        ),
        totalCents: 1250,
        outstandingCents: 1250,
        amountPaidCents: 0,
        cancellationFeeCents: 595,
        costIncludesTax: true,
        taxCents: 200,
        taxLinesFormatted: '',
        timeCostFormatted: '',
        idleCostFormatted: '',
        reservationFeeFormatted: '',
        partiallyPaid: false,
        chargedCents: 1250,
        unpaidCents: 0,
        notCharged: false,
        billingMode: 'account',
        billedTo: 'Acme Logistics',
        billedToMember: false,
        fleetName: 'Acme Logistics',
        accountBilling: true,
        invoicedTo: 'fleet',
        invoicedToMember: false,
        limitKind: 'pool_spend',
        limitLabel: 'monthly spending limit',
        scope: 'fleet',
        isCardLimit: false,
        isMemberLimit: false,
        cardLabel: 'Van 12',
        memberName: 'John Doe',
        exposureCents: 812_500,
        limitCents: 1_000_000,
        warningPercent: 80,
        usedPercent: 84,
        idleFeeIncludesTax: true,
        evseId: 1,
        connectorId: 1,
        stationName: 'Main Street Charger',
        firstName: 'John',
        lastName: 'Doe',
        email: 'john.doe@example.com',
        isDriver: false,
        mfaTurnedOn: true,
        mfaTurnedOff: false,
        byAdmin: false,
        factorPasskey: true,
        factorTotp: false,
        factorSms: false,
        factorEmail: false,
        remaining: '9',
        phoneRemoved: false,
        keyName: 'Billing export',
        expiresAt: new Date(Date.now() + 90 * 86_400_000).toISOString(),
        dnsName: 'lc01.site.example.com',
        terminalLabel: 'Bay 3 card reader',
        terminalModel: 'VP3350',
        offlineSince: new Date(Date.now() - 20 * 60_000).toISOString(),
        onlineSince: new Date().toISOString(),
        minutes: 15,
        provider: 'ID TECH',
        accountChanged: true,
        enabled: true,
        vehicleName: 'Volvo 7900',
        licensePlate: 'BUS-12',
        departureAt: new Date(Date.now() + 4 * 3_600_000).toISOString(),
        cannotMeet: false,
        shortfallKwh: '32.4',
        reasonSiteCapacity: true,
        noVehicle: false,
        deliveredKwh: '47.6',
        targetKwh: '80.0',
        targetSocPercent: '',
        readinessUrl: 'https://csms.example.com/sites/sit_example?tab=fleet-readiness',
        invoiceUrl: 'https://csms.example.com/invoices/inv_example',
      };

      // Dates as the dispatcher formats them: a time at a site names its zone.
      const variables = formatDateVariables(
        namesSiteTimezone(body.eventType)
          ? { ...sampleVariables, siteTimezone: timezone }
          : sampleVariables,
        timezone,
        body.language,
      );

      // A disallowed or unparsable template is operator input, not a server error.
      const render = (template: string, options: AllowedTemplateOptions = {}): string | Error => {
        try {
          assertTemplateAllowed(template, options);
          return compileAllowedTemplate(template, options)(variables);
        } catch (err: unknown) {
          return err instanceof Error ? err : new Error(String(err));
        }
      };
      const subjectResult = body.subject ? render(body.subject) : null;
      const bodyResult = body.bodyHtml
        ? render(body.bodyHtml, bodyTemplateOptions(body.channel))
        : null;
      const details: Record<string, string> = {};
      if (subjectResult instanceof Error) details['subject'] = subjectResult.message;
      if (bodyResult instanceof Error) details['bodyHtml'] = bodyResult.message;
      // A security template previews only when it would save.
      if (Object.keys(details).length === 0) {
        Object.assign(details, (await securityTemplateProblems(body, request.log)) ?? {});
      }
      if (Object.keys(details).length > 0) {
        await reply
          .status(400)
          .send({ error: 'Template is invalid', code: 'VALIDATION_ERROR', details });
        return;
      }
      const renderedSubject = subjectResult as string | null;
      let renderedBodyHtml = bodyResult as string | null;

      if (body.channel === 'email' && renderedBodyHtml != null) {
        renderedBodyHtml = wrapEmailHtml(
          renderedBodyHtml,
          companyName,
          wrapperTemplate,
          sampleVariables,
        );
      }

      return {
        subject: renderedSubject,
        bodyHtml: renderedBodyHtml,
      };
    },
  );
}
