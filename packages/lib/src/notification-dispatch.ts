// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { webAddressHost, webCallErrorOf } from './recipient-address.js';
import { maskTokenNumbers } from './masked-id-token.js';
import { settingText } from './setting-value-types.js';
import { createHmac } from 'node:crypto';
import postgres from 'postgres';
import nodemailer from 'nodemailer';
import { convert as htmlToText } from 'html-to-text';
import { readFile } from 'node:fs/promises';
import { createLogger } from './logger.js';
import { readBodyPrefix } from './read-capped-body.js';
import { decryptString } from './encryption.js';
import { DEFAULT_CURRENCY } from './currency.js';
import {
  isAnonymousNotificationEvent,
  isDriverEventType,
  isRequiredDriverEventType,
  isDriverPreferenceEventType,
  isSecurityTemplateEventType,
  OTHER_SENSITIVE_EVENT_TYPES,
  SECURITY_TEMPLATE_EVENTS,
  type DriverNotificationChannel,
  isFleetDriverEventType,
} from './notification-events.js';
import { securityTemplateRenderProblem } from './security-template.js';
import { resolveLocale } from './number.js';
import { formatDateTime, isValidTimezone } from './timezone.js';
import { formatLocalizedVariables } from './notification-values.js';
import { isPrivateUrl } from './url-validation.js';
import { blockedDestinationOf, safeFetch } from './safe-fetch.js';
import { sendExpoPush } from './push-send.js';
import {
  getNotificationTestSinkUrl,
  postToNotificationTestSink,
} from './notification-test-sink.js';
import {
  compileAllowedTemplate,
  EMAIL_BODY_TEMPLATE,
  EMAIL_LAYOUT_TEMPLATE,
  type AllowedTemplateOptions,
  type TemplateRenderer,
} from './template-safety.js';
import type { PubSubClient } from './pubsub.js';
import { canonicalPhone, normalizeE164 } from './phone.js';
import { announceCsmsEvent } from './csms-event-announcer.js';

export { normalizeE164 };

const logger = createLogger('notification-dispatch');

// The part of an error reply of Twilio that goes into the log.
const TWILIO_ERROR_BODY_LOG_BYTES = 2048;

// --- Types ---

export interface SmtpConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  from: string;
  /** Set when the encrypted password could not be decrypted. The dispatcher
   * still attempts to send (with an empty password) so operators see a real
   * SMTP error in the history, but stamps this reason on the failed row so
   * the actual root cause is visible without log-trawling. */
  credentialError?: 'decrypt_failed';
}

export interface TwilioConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  credentialError?: 'decrypt_failed';
}

export interface NotificationSettings {
  smtp: SmtpConfig | null;
  twilio: TwilioConfig | null;
  emailWrapperTemplate: string | null;
  /**
   * Signs every webhook (`X-EVtivity-Signature`), from
   * `notifications.webhookSigningSecretEnc`; null when unset or undecryptable.
   */
  webhookSigningSecret?: string | null;
}

/** The setting that holds the webhook signing secret (encrypted at rest). */
export const WEBHOOK_SIGNING_SECRET_KEY = 'notifications.webhookSigningSecretEnc';

export interface Recipient {
  address: string;
  language: string;
}

export interface RenderedTemplate {
  subject: string;
  body: string;
  html?: string;
}

/** One message a dispatcher handed to the email or SMS provider, which accepted it. */
export interface NotificationDelivery {
  channel: 'email' | 'sms';
  /** The email address or phone number it went to. */
  recipient: string;
}

/**
 * What a dispatch delivered: the email and SMS messages the provider accepted.
 * Empty when the event is disabled, the recipient has no address, a provider
 * is not configured, every send failed, or the dispatch threw (fail-open). The
 * in-app push row is not a delivery.
 */
export interface NotificationDispatchResult {
  delivered: NotificationDelivery[];
}

// --- Sensitive content redaction for notification history rows ---

// Notification bodies and subjects sometimes contain secrets that should
// not survive in the `notifications` table: MFA verification codes, reset
// password tokens, magic-link tokens, account verification links. The
// recipient still receives the real value via email/SMS/push -- we just
// don't keep a queryable copy in the DB after delivery.
//
// Event-type-scoped so a normal session receipt or station alert keeps its
// full body (the operator needs the rendered text for debugging). Every
// security template with an account link or a code (`SECURITY_TEMPLATE_EVENTS`)
// is redacted, so a new one cannot be forgotten here; OTHER_SENSITIVE_EVENT_TYPES (notification-events) adds the
// other events whose templates carry a link or code.
export const SENSITIVE_EVENT_TYPES: ReadonlySet<string> = new Set([
  ...Object.entries(SECURITY_TEMPLATE_EVENTS)
    .filter(([, secrets]) => secrets.links.length > 0 || secrets.codes.length > 0)
    .map(([eventType]) => eventType),
  ...OTHER_SENSITIVE_EVENT_TYPES,
]);

// Replace 6-digit codes (OTP/MFA) and known token-bearing URL parameters
// with a fixed marker. Best-effort regex pass over an arbitrary HTML/text
// body; over-redaction in a sensitive event is preferable to leaking the
// real value into the audit-visible history table. Email bodies HTML-escape
// `=` in links as `&#x3D;`, so the separators match escaped forms too. SMS
// and push bodies are plain text and keep a raw `=`.
export function redactSensitiveNotificationContent(text: string, eventType: string): string {
  if (!SENSITIVE_EVENT_TYPES.has(eventType)) return text;
  return (
    text
      .replace(
        /((?:[?&]|&amp;)(?:token|code|verifyToken|verificationToken|magicToken|resetToken|otp|invitation)(?:=|&#x3D;|&#61;|%3D))[^&\s"'<>]+/gi,
        '$1<redacted>',
      )
      // The guest session page carries its token in the path.
      .replace(/(\/guest-session\/)[0-9a-f]+/gi, '$1<redacted>')
      .replace(/\b\d{6}\b/g, '<redacted>')
  );
}

// --- Date formatting for notifications ---

export const DATE_VARIABLE_NAMES = [
  'startedAt',
  'endedAt',
  'startsAt',
  'expiresAt',
  'occurredAt',
  'issuedAt',
  'dueAt',
  'refundedAt',
  'idleStartedAt',
  'offlineSince',
  'onlineSince',
  'departureAt',
  'heldSince',
  'plannedStartAt',
  'plannedEndAt',
];

/** Times at a site: with `siteTimezone` they show in that zone and name it, whoever reads them. */
const SITE_TIME_VARIABLES = new Set([
  'startedAt',
  'endedAt',
  'startsAt',
  'expiresAt',
  'idleStartedAt',
  'departureAt',
  'plannedStartAt',
  'plannedEndAt',
]);

/** Notices about something at a site: a reservation, a session, its maintenance. */
const SITE_EVENT = /^(?:reservation|session|maintenance)\./;

/** Whether the times of a notice show in the zone of its site, with the name of the zone. */
export function namesSiteTimezone(eventType: string): boolean {
  return SITE_EVENT.test(eventType);
}

/**
 * The `siteTimezone` of a notice about a reservation or a session with a time in it: the zone of
 * the station's site, as the pages show it. Without one (no site, or a failed read) the
 * recipient's zone, which the notice then names too.
 */
async function siteTimezoneOf(
  sql: postgres.Sql,
  eventType: string,
  variables: Record<string, unknown>,
  fallback: string,
): Promise<Record<string, unknown>> {
  if (!namesSiteTimezone(eventType) || variables['siteTimezone'] != null) return {};
  const hasTime = Object.keys(variables).some(
    (key) => SITE_TIME_VARIABLES.has(key) && variables[key] != null && variables[key] !== '',
  );
  if (!hasTime) return {};
  const stationId = variables['stationId'];
  if (typeof stationId !== 'string' || stationId === '') return { siteTimezone: fallback };
  try {
    const [row] = await sql`
      SELECT s.timezone FROM charging_stations cs JOIN sites s ON s.id = cs.site_id
      WHERE cs.station_id = ${stationId} LIMIT 1`;
    return { siteTimezone: (row?.timezone as string | undefined) ?? fallback };
  } catch (err) {
    logger.warn({ err, stationId }, 'Site timezone not read, times shown in the recipient zone');
    return { siteTimezone: fallback };
  }
}

/** Date and time without seconds, e.g. "Mar 5, 2026, 9:04 AM" (en) or "05.03.2026, 09:04" (de). */
const NOTIFICATION_DATE_TIME: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'short',
};

/** The short name of a time zone at a moment, "GMT+7" or "EST" ('' when Intl gives none). */
function zoneName(at: Date, timeZone: string, language: string): string {
  const parts = new Intl.DateTimeFormat(resolveLocale(language), {
    timeZone,
    timeZoneName: 'short',
  }).formatToParts(at);
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? '';
}

/**
 * Dates in the recipient's timezone. A departure, a reservation or a session is a time at a
 * site: with `siteTimezone` it shows in that zone and names it, whoever reads it.
 */
export function formatDateVariables(
  variables: Record<string, unknown>,
  timezone: string,
  language = 'en',
): Record<string, unknown> {
  // An unknown zone makes Intl throw a RangeError, which would lose the whole
  // notification. Format in UTC instead.
  let zone = timezone;
  if (!isValidTimezone(zone)) {
    logger.warn({ timezone }, 'Invalid notification timezone, formatting dates in UTC');
    zone = 'UTC';
  }
  const result = { ...variables };
  for (const key of DATE_VARIABLE_NAMES) {
    const val = result[key];
    // A raw query row can carry a Date (postgres timestamptz), which a
    // template would otherwise render as "[object Object]".
    if (
      (typeof val === 'string' && val.length > 0) ||
      (val instanceof Date && !Number.isNaN(val.getTime()))
    ) {
      const siteZone = SITE_TIME_VARIABLES.has(key) ? variables['siteTimezone'] : undefined;
      result[key] =
        typeof siteZone === 'string' && isValidTimezone(siteZone)
          ? `${formatDateTime(val, siteZone, NOTIFICATION_DATE_TIME, language)} ${zoneName(new Date(val), siteZone, language)}`.trim()
          : formatDateTime(val, zone, NOTIFICATION_DATE_TIME, language);
    }
  }
  return result;
}

// --- Default email wrapper ---

export const DEFAULT_EMAIL_WRAPPER = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<!--[if mso]>
<style type="text/css">
  table { border-collapse: collapse; border-spacing: 0; margin: 0; }
  td, th { font-family: Arial, sans-serif; }
</style>
<![endif]-->
</head>
<body style="margin:0;padding:16px;background-color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:16px;line-height:1.6;color:#1a1a1a;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="border-collapse:collapse;border-spacing:0;mso-table-lspace:0pt;mso-table-rspace:0pt;">
    <tr>
      <td align="center" style="padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="max-width:600px;width:100%;border-collapse:collapse;border-spacing:0;background-color:#ffffff;border-radius:8px;overflow:hidden;mso-table-lspace:0pt;mso-table-rspace:0pt;">
          <tr>
            <td align="center" style="background-color:{{#if invoiceAccentColor}}{{invoiceAccentColor}}{{else}}#2563eb{{/if}};padding:24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              {{#if invoiceLogo}}<img src="cid:invoice-logo" alt="" style="display:block;max-height:48px;max-width:200px;margin:0 auto 12px auto;border:0;">{{/if}}
              <h1 style="color:#ffffff;margin:0;font-size:24px;font-weight:700;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{companyName}}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:32px 24px;color:#1a1a1a;font-size:16px;line-height:1.6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              {{{content}}}
            </td>
          </tr>
          <tr>
            <td align="center" style="background-color:#f9fafb;padding:16px 24px;border-top:1px solid #e5e7eb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
              <p style="color:#9ca3af;font-size:12px;margin:0 0 4px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{companyName}}</p>
              <p style="color:#9ca3af;font-size:11px;margin:0 0 4px 0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{companyStreet}}{{#if companyCity}}, {{companyCity}}{{/if}}{{#if companyState}}, {{companyState}}{{/if}} {{companyZip}}{{#if companyCountry}}, {{companyCountry}}{{/if}}</p>
              <p style="color:#9ca3af;font-size:11px;margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">{{#if companyContactEmail}}{{companyContactEmail}}{{/if}}{{#if companySupportPhone}} | {{companySupportPhone}}{{/if}}</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

export function wrapEmailHtml(
  bodyHtml: string,
  companyName: string,
  wrapperTemplate?: string | null,
  variables?: Record<string, unknown>,
): string {
  const customTemplate = wrapperTemplate != null && wrapperTemplate !== '' ? wrapperTemplate : null;
  if (customTemplate != null) {
    try {
      return compileTemplate(
        customTemplate,
        { ...variables, content: bodyHtml, companyName },
        EMAIL_LAYOUT_TEMPLATE,
      );
    } catch (err) {
      // A bad operator-edited wrapper template (invalid syntax, or no
      // {{{content}}}, so the email would go out without its text) would
      // otherwise throw and bail out of the whole dispatch, swallowing every outbound email
      // (the failure record is also skipped because the throw happens
      // before the INSERT). Fall back to the default wrapper so mail keeps
      // flowing while the operator notices and fixes the syntax error.
      logger.warn({ err }, 'email.wrapperTemplate cannot be used; using default wrapper');
    }
  }
  return compileTemplate(
    DEFAULT_EMAIL_WRAPPER,
    { ...variables, content: bodyHtml, companyName },
    EMAIL_LAYOUT_TEMPLATE,
  );
}

// --- Settings cache ---

// 60s matches PnC, roaming, free-vend, and the other site-level feature
// readers. The previous 5-minute window meant a multi-pod fleet served
// stale SMTP/Twilio creds for up to 5 minutes after the operator rotated
// them on another pod -- well outside what operators expect from a "save
// and test" loop.
const CACHE_TTL_MS = 60 * 1000;
let settingsCache: { settings: NotificationSettings; expiresAt: number } | null = null;

/**
 * Drop the cached SMTP/Twilio/wrapper, company, and system timezone settings
 * so the next dispatch reads fresh values from the database. Call this after
 * the API mutates any of `smtp.*`, `twilio.*`, `email.wrapperTemplate`,
 * `company.*`, or `system.timezone` so the change takes effect immediately
 * on the pod that handled the mutation instead of after the 60s TTL. Other
 * pods still wait the TTL, which is acceptable because these settings change
 * rarely.
 */
export function clearNotificationSettingsCache(): void {
  settingsCache = null;
  driverEventSettingsCache = null;
  fleetSwitchCache = null;
  companyCache = null;
  systemTimezoneCache = null;
}

let fleetSwitchCache: { value: boolean; expiresAt: number } | null = null;

/**
 * Whether Fleets (`fleet.enabled`) is on, for the fleet driver notices: a missing
 * row is on (the seeded default). A failed read keeps the cached value, else
 * counts as off, so a fleet notice is never sent on a switch we could not read.
 */
export async function isFleetOnForDriverNotices(sql: postgres.Sql): Promise<boolean> {
  if (fleetSwitchCache != null && fleetSwitchCache.expiresAt > Date.now()) {
    return fleetSwitchCache.value;
  }
  try {
    const rows = await sql`SELECT value FROM settings WHERE key = 'fleet.enabled' LIMIT 1`;
    const value = rows[0] == null || rows[0].value === true;
    fleetSwitchCache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  } catch (err) {
    logger.warn({ err }, 'Fleet switch read failed; fleet driver notices are not sent');
    return fleetSwitchCache?.value ?? false;
  }
}

interface CompanySettings {
  companyName: string;
  companyCurrency: string;
  companyContactEmail: string;
  companySupportEmail: string;
  companySupportPhone: string;
  companyStreet: string;
  companyCity: string;
  companyState: string;
  companyZip: string;
  companyCountry: string;
}

let companyCache: { settings: CompanySettings; expiresAt: number } | null = null;

let systemTimezoneCache: { value: string; expiresAt: number } | null = null;

/** The seeded default of `system.timezone`, used while the setting is missing. */
const DEFAULT_SYSTEM_TIMEZONE = 'America/New_York';

export async function getSystemTimezoneCached(sql: postgres.Sql): Promise<string> {
  if (systemTimezoneCache != null && systemTimezoneCache.expiresAt > Date.now()) {
    return systemTimezoneCache.value;
  }
  const rows = await sql`SELECT value FROM settings WHERE key = 'system.timezone' LIMIT 1`;
  const value = (rows[0]?.value as string | undefined) ?? DEFAULT_SYSTEM_TIMEZONE;
  systemTimezoneCache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
  return value;
}

/**
 * The zone a notification's dates are shown in: the recipient's own when it is a
 * valid IANA zone, else the system timezone (Settings > System), else UTC. The
 * dispatchers call it after getCompanySettings, whose read also caches the
 * system timezone, so it adds no query.
 */
export async function resolveNotificationTimezone(
  sql: postgres.Sql,
  timezone: string | null | undefined,
): Promise<string> {
  if (timezone != null && timezone !== '' && isValidTimezone(timezone)) return timezone;
  const system = await getSystemTimezoneCached(sql);
  return isValidTimezone(system) ? system : 'UTC';
}

export async function getCompanySettings(sql: postgres.Sql): Promise<CompanySettings> {
  if (companyCache != null && companyCache.expiresAt > Date.now()) {
    return companyCache.settings;
  }
  // The same read refreshes the system timezone, the fallback zone of
  // notification dates (resolveNotificationTimezone).
  const rows = await sql`
    SELECT key, value FROM settings WHERE key LIKE 'company.%' OR key = 'system.timezone'
  `;
  const map = new Map<string, string>();
  for (const row of rows) {
    const text = settingText(row.value);
    if (text != null) map.set(row.key as string, text);
  }
  systemTimezoneCache = {
    value: map.get('system.timezone') ?? DEFAULT_SYSTEM_TIMEZONE,
    expiresAt: Date.now() + CACHE_TTL_MS,
  };
  const settings: CompanySettings = {
    companyName: map.get('company.name') ?? 'EVtivity',
    companyCurrency: map.get('company.currency') ?? DEFAULT_CURRENCY,
    companyContactEmail: map.get('company.contactEmail') ?? '',
    companySupportEmail: map.get('company.supportEmail') ?? '',
    companySupportPhone: map.get('company.supportPhone') ?? '',
    companyStreet: map.get('company.street') ?? '',
    companyCity: map.get('company.city') ?? '',
    companyState: map.get('company.state') ?? '',
    companyZip: map.get('company.zip') ?? '',
    companyCountry: map.get('company.country') ?? '',
  };
  companyCache = { settings, expiresAt: Date.now() + CACHE_TTL_MS };
  return settings;
}

function getEncryptionKey(): string | null {
  const key = process.env['SETTINGS_ENCRYPTION_KEY'];
  if (key == null || key === '') return null;
  return key;
}

export async function getNotificationSettings(sql: postgres.Sql): Promise<NotificationSettings> {
  if (settingsCache != null && settingsCache.expiresAt > Date.now()) {
    return settingsCache.settings;
  }

  const rows = await sql`
    SELECT key, value FROM settings
    WHERE key LIKE 'smtp.%' OR key LIKE 'twilio.%' OR key = 'email.wrapperTemplate'
      OR key = ${WEBHOOK_SIGNING_SECRET_KEY}
  `;

  const map = new Map<string, unknown>();
  for (const row of rows) {
    map.set(row.key as string, row.value);
  }

  let smtp: SmtpConfig | null = null;
  const smtpHost = map.get('smtp.host') as string | undefined;
  const smtpUsername = map.get('smtp.username') as string | undefined;
  if (smtpHost != null && smtpHost !== '') {
    const encryptionKey = getEncryptionKey();
    const rawPassword = map.get('smtp.passwordEnc') as string | undefined;
    let password = '';
    let smtpCredentialError: 'decrypt_failed' | undefined;
    if (rawPassword != null && rawPassword !== '' && encryptionKey != null) {
      try {
        password = decryptString(rawPassword, encryptionKey);
      } catch (err) {
        logger.warn({ err, key: 'smtp.passwordEnc' }, 'Failed to decrypt SMTP password');
        smtpCredentialError = 'decrypt_failed';
      }
    }
    smtp = {
      host: smtpHost,
      // A new install stores blank placeholders, so an empty port is not set either.
      port: Number(map.get('smtp.port') || DEFAULT_SMTP_PORT),
      username: smtpUsername ?? '',
      password,
      from: (map.get('smtp.from') as string | undefined) ?? '',
      ...(smtpCredentialError != null ? { credentialError: smtpCredentialError } : {}),
    };
  }

  let twilio: TwilioConfig | null = null;
  const twilioSid = map.get('twilio.accountSid') as string | undefined;
  if (twilioSid != null && twilioSid !== '') {
    const encryptionKey = getEncryptionKey();
    const rawToken = map.get('twilio.authTokenEnc') as string | undefined;
    let authToken = '';
    let twilioCredentialError: 'decrypt_failed' | undefined;
    if (rawToken != null && rawToken !== '' && encryptionKey != null) {
      try {
        authToken = decryptString(rawToken, encryptionKey);
      } catch (err) {
        logger.warn({ err, key: 'twilio.authTokenEnc' }, 'Failed to decrypt Twilio auth token');
        twilioCredentialError = 'decrypt_failed';
      }
    }
    twilio = {
      accountSid: twilioSid,
      authToken,
      fromNumber: (map.get('twilio.fromNumber') as string | undefined) ?? '',
      ...(twilioCredentialError != null ? { credentialError: twilioCredentialError } : {}),
    };
  }

  const emailWrapperTemplate = (map.get('email.wrapperTemplate') as string | undefined) ?? null;
  let webhookSigningSecret: string | null = null;
  const rawSigningSecret = map.get(WEBHOOK_SIGNING_SECRET_KEY);
  const signingKey = getEncryptionKey();
  if (typeof rawSigningSecret === 'string' && rawSigningSecret !== '' && signingKey != null) {
    try {
      webhookSigningSecret = decryptString(rawSigningSecret, signingKey);
    } catch (err) {
      // fail-open: webhooks then go out unsigned, with this warning, rather than not at all
      logger.warn(
        { err, key: WEBHOOK_SIGNING_SECRET_KEY },
        'Failed to decrypt the webhook signing secret',
      );
    }
  }
  const settings: NotificationSettings = {
    smtp,
    twilio,
    emailWrapperTemplate,
    webhookSigningSecret,
  };
  settingsCache = { settings, expiresAt: Date.now() + CACHE_TTL_MS };
  return settings;
}

// --- Recipients ---

export function resolveRecipients(_sql: postgres.Sql, recipientSpec: string): Recipient[] {
  if (recipientSpec.trim() === '') return [];
  return [{ address: recipientSpec, language: 'en' }];
}

// --- Templates ---

const TEMPLATE_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

const compiledTemplateCache = new Map<string, { compiled: TemplateRenderer; cachedAt: number }>();

const fileContentCache = new Map<string, { content: string; cachedAt: number }>();

export async function loadTemplateFile(filePath: string): Promise<string | null> {
  const now = Date.now();
  const cached = fileContentCache.get(filePath);
  if (cached != null && now - cached.cachedAt < TEMPLATE_CACHE_TTL_MS) {
    return cached.content;
  }
  try {
    const content = await readFile(filePath, 'utf-8');
    fileContentCache.set(filePath, { content, cachedAt: now });
    return content;
  } catch (err) {
    // A missing file is the normal case: not every event has a template in every language.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn({ err, filePath }, 'Template file read failed, treating it as missing');
    }
    return null;
  }
}

export async function loadDbTemplate(
  sql: postgres.Sql,
  eventType: string,
  channel: string,
  language: string,
): Promise<{ subject: string | null; bodyHtml: string | null } | null> {
  const rows = await sql`
    SELECT subject, body_html
    FROM notification_templates
    WHERE event_type = ${eventType} AND channel = ${channel} AND language = ${language}
    LIMIT 1
  `;
  const row = rows[0];
  if (row == null) return null;
  return {
    subject: (row.subject as string | null) ?? null,
    bodyHtml: (row.body_html as string | null) ?? null,
  };
}

/**
 * Renders an operator-editable template. `{{var}}` is HTML-escaped unless
 * `options.noEscape` is set, for plain-text targets (SMS, push, subjects).
 * `options.rawVariables` (HTML email) escapes every other `{{{var}}}` too.
 * The cache key holds both modes, so one source can render every way.
 */
export function compileTemplate(
  source: string,
  variables: Record<string, unknown>,
  options: AllowedTemplateOptions = {},
): string {
  const now = Date.now();
  const noEscape = options.noEscape === true;
  const raw = options.rawVariables === undefined ? '*' : options.rawVariables.join(',');
  const cacheKey = `${noEscape ? 'text' : 'html'}:${raw}:${source}`;
  const cached = compiledTemplateCache.get(cacheKey);
  if (cached != null && now - cached.cachedAt < TEMPLATE_CACHE_TTL_MS) {
    return cached.compiled(variables);
  }
  // Templates are operator-editable (DB rows, rule overrides, the email
  // layout), so only plain variables and if/unless blocks are allowed, in
  // both escape modes.
  const compiled = compileAllowedTemplate(source, options);
  compiledTemplateCache.set(cacheKey, { compiled, cachedAt: now });
  return compiled(variables);
}

/**
 * Channels whose body is plain text: SMS (the push notification reuses the
 * SMS render). HTML escaping there would show `&#x27;` for an apostrophe and
 * break links (`=` becomes `&#x3D;`). Email bodies stay HTML-escaped.
 */
const PLAIN_TEXT_CHANNELS = new Set(['sms']);

// Subjects are plain text on every channel (an email header, an SMS log
// line, a push title), so they are never HTML-escaped.
const PLAIN_TEXT: AllowedTemplateOptions = { noEscape: true };

// Default subjects live next to the bodies as `subject.hbs` in each
// template folder ({language}/{eventDir}/subject.hbs), so they follow the
// recipient's language. This generic subject is only for an event with no
// template folder, whose body is the JSON fallback.
const GENERIC_SUBJECT = '{{{companyName}}} - {{{eventType}}} Notification';

/**
 * Finds the default subject template source for an event: the first template
 * directory that has the event, in the requested language, else `en`. Returns
 * null when no directory has a `subject.hbs` for the event.
 */
export async function loadSubjectTemplate(
  eventType: string,
  language: string,
  templatesDir?: string | string[],
): Promise<string | null> {
  if (templatesDir == null) return null;
  const { resolve } = await import('node:path');
  const dirs = Array.isArray(templatesDir) ? templatesDir : [templatesDir];
  const eventDir = eventType.replace(/\./g, '/');
  for (const dir of dirs) {
    let content = await loadTemplateFile(resolve(dir, language, eventDir, 'subject.hbs'));
    if (content == null && language !== 'en') {
      content = await loadTemplateFile(resolve(dir, 'en', eventDir, 'subject.hbs'));
    }
    if (content != null) return content.trim();
  }
  return null;
}

async function defaultSubject(
  eventType: string,
  language: string,
  variables: Record<string, unknown>,
  templatesDir?: string | string[],
): Promise<string> {
  const source = await loadSubjectTemplate(eventType, language, templatesDir);
  if (source != null) return compileTemplate(source, variables, PLAIN_TEXT).trim();
  return compileTemplate(GENERIC_SUBJECT, { ...variables, eventType }, PLAIN_TEXT);
}

/** The first template directory's `<lang>/<event>/<channel>.hbs`, or null. */
async function loadFileTemplate(
  channel: string,
  eventType: string,
  language: string,
  templatesDir?: string | string[],
): Promise<string | null> {
  if (templatesDir == null) return null;
  const { resolve } = await import('node:path');
  const dirs = Array.isArray(templatesDir) ? templatesDir : [templatesDir];
  const eventDir = eventType.replace(/\./g, '/');
  for (const dir of dirs) {
    const content = await loadTemplateFile(resolve(dir, language, eventDir, `${channel}.hbs`));
    if (content != null) return content;
  }
  return null;
}

/**
 * The channels whose text a message uses, the first that has one wins. A web call has no shipped
 * text of its own: without a text saved for it, it sends the one of the email.
 */
export function templateChannelsOf<C extends string>(channel: C): readonly (C | 'email')[] {
  return channel === 'webhook' ? [channel, 'email'] : [channel];
}

function bodyOptionsOf(channel: string): AllowedTemplateOptions {
  // An email body is HTML: a raw variable renders escaped.
  return channel === 'email' ? EMAIL_BODY_TEMPLATE : { noEscape: PLAIN_TEXT_CHANNELS.has(channel) };
}

export async function renderTemplate(
  channel: string,
  eventType: string,
  language: string,
  variables: Record<string, unknown>,
  sql?: postgres.Sql,
  templateHtmlOverride?: string | null,
  templatesDir?: string | string[],
): Promise<RenderedTemplate> {
  const channels = templateChannelsOf(channel);
  // Priority 1: Rule-level HTML override (OCPP rules only)
  if (templateHtmlOverride != null && templateHtmlOverride !== '') {
    const rendered = compileTemplate(
      templateHtmlOverride,
      variables,
      bodyOptionsOf(channel === 'webhook' ? 'email' : channel),
    );
    const result: RenderedTemplate = {
      subject: await defaultSubject(eventType, language, variables, templatesDir),
      body: rendered,
    };
    if (channel === 'email') result.html = rendered;
    return result;
  }

  // A custom DB template applies to its own language. In the requested
  // language: the DB template, then the shipped file. Only when neither
  // exists does English apply (DB, then file), so a custom English template
  // never replaces a shipped translation for a driver in another language.
  const languages = language === 'en' ? ['en'] : [language, 'en'];
  for (const lang of languages) {
    for (const source of channels) {
      // Priority 2: custom DB template in this language
      if (sql != null) {
        const dbTemplate = await loadDbTemplate(sql, eventType, source, lang);
        if (dbTemplate != null && dbTemplate.bodyHtml != null) {
          const subject =
            dbTemplate.subject != null
              ? compileTemplate(dbTemplate.subject, variables, PLAIN_TEXT)
              : await defaultSubject(eventType, language, variables, templatesDir);
          const rendered = compileTemplate(dbTemplate.bodyHtml, variables, bodyOptionsOf(source));
          // A stored security template that would send an account link or code
          // anywhere but the server-built address, or drop it, is never sent:
          // the shipped file goes out instead (defense in depth).
          const problem = isSecurityTemplateEventType(eventType)
            ? securityTemplateRenderProblem({
                eventType,
                channel: source,
                subject: dbTemplate.subject != null ? subject : null,
                body: rendered,
                shippedBody:
                  (await loadFileTemplate(source, eventType, lang, templatesDir)) ??
                  (await loadFileTemplate(source, eventType, 'en', templatesDir)),
                variables,
              })
            : null;
          if (problem == null) {
            const result: RenderedTemplate = { subject, body: rendered };
            if (channel === 'email') result.html = rendered;
            return result;
          }
          logger.warn(
            { eventType, channel: source, language: lang, problem },
            'Stored security template breaks the link rules, sending the shipped template',
          );
        }
      }

      // Priority 3: shipped .hbs template file in this language
      const content = await loadFileTemplate(source, eventType, lang, templatesDir);
      if (content != null) {
        const rendered = compileTemplate(content, variables, bodyOptionsOf(source));
        const result: RenderedTemplate = {
          subject: await defaultSubject(eventType, language, variables, templatesDir),
          body: rendered.trim(),
        };
        if (channel === 'email') result.html = rendered;
        return result;
      }
    }
  }

  // Fallback: JSON dump
  return {
    subject: await defaultSubject(eventType, language, variables, templatesDir),
    body: JSON.stringify(variables, null, 2),
  };
}

// --- Channels ---

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
  /** An inline image the HTML shows by `cid:<cid>` (the invoice logo), not a download. */
  cid?: string;
}

/**
 * The plain-text alternative of an HTML email: readable text with links as
 * "label [url]" and images left out. Mail clients that show the text/plain
 * part (text-only clients, previews, screen readers in plain mode) would
 * otherwise show the raw HTML template.
 */
export function emailTextFromHtml(html: string): string {
  return htmlToText(html, {
    wordwrap: 100,
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
    ],
  }).trim();
}

/** The port the email senders use while no `smtp.port` is set. */
export const DEFAULT_SMTP_PORT = 587;

/**
 * The nodemailer transport options of every SMTP send, the test route's
 * included. Connect, greeting and send are capped at 10 s each, so a
 * black-holed or foreign server cannot stall a send.
 */
export function smtpTransportOptions(
  config: Pick<SmtpConfig, 'host' | 'port' | 'username' | 'password'>,
): {
  host: string;
  port: number;
  secure: boolean;
  auth: { user: string; pass: string } | undefined;
  connectionTimeout: number;
  greetingTimeout: number;
  socketTimeout: number;
} {
  return {
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    auth: config.username !== '' ? { user: config.username, pass: config.password } : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 10_000,
  };
}

/** Why a mail server did not take an email, for the operator who tests the settings. */
export const EMAIL_FAILURE_REASONS = ['connection', 'login', 'address'] as const;
export type EmailFailureReason = (typeof EMAIL_FAILURE_REASONS)[number];

/**
 * The reason behind a nodemailer error. `login` and `address` come from a mail server that answered.
 * Everything before that is `connection`: telling an unknown host, a closed port and a foreign
 * server apart would let the sender of a test probe the internal network (security case 710).
 */
export function emailFailureReason(err: unknown): EmailFailureReason {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  if (code === 'EAUTH') return 'login';
  if (code === 'EENVELOPE') return 'address';
  return 'connection';
}

/**
 * Sends one email. With `html`, the text/plain part is derived from it
 * (`emailTextFromHtml`), because the rendered email `body` is the HTML
 * template; without `html`, `body` is the plain text.
 */
export async function sendEmail(
  config: SmtpConfig,
  to: string,
  subject: string,
  body: string,
  html?: string,
  attachments?: EmailAttachment[],
): Promise<boolean> {
  try {
    const transport = nodemailer.createTransport(smtpTransportOptions(config));
    await transport.sendMail({
      from: config.from,
      to,
      subject,
      text: html != null ? emailTextFromHtml(html) : body,
      html: html ?? undefined,
      attachments: attachments?.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.contentType,
        ...(a.cid != null ? { cid: a.cid, contentDisposition: 'inline' as const } : {}),
      })),
    });
    return true;
  } catch (err) {
    logger.warn({ err, to, subject }, 'Failed to send email');
    return false;
  }
}

/** What the notification test sink records next to each SMS. */
export interface SmsSendContext {
  eventType?: string | undefined;
  language?: string | undefined;
}

/** The result of one SMS, with what the provider said when it did not take it. */
export type SmsSendResult = { ok: true } | { ok: false; reason: string };

/** Twilio's own sentence from its JSON error reply, else the reply as it came. */
function twilioErrorText(body: string): string {
  try {
    const { message } = JSON.parse(body) as { message?: unknown };
    if (typeof message === 'string' && message !== '') return message;
  } catch {
    // fail-open: not JSON (a proxy page, a cut reply), so the text itself is the reason
  }
  return body;
}

/** `sendSmsWithReason` for the senders that only need to know whether the SMS went out. */
export async function sendSms(
  config: TwilioConfig | null,
  to: string,
  body: string,
  context: SmsSendContext = {},
): Promise<boolean> {
  return (await sendSmsWithReason(config, to, body, context)).ok;
}

/**
 * Sends one SMS through Twilio, or to the notification test sink when this
 * process has one (local development only; Twilio is then never called and
 * its credentials are not needed). Fails when neither is available. The only
 * place that calls Twilio.
 */
export async function sendSmsWithReason(
  config: TwilioConfig | null,
  to: string,
  body: string,
  context: SmsSendContext = {},
): Promise<SmsSendResult> {
  // The stored and compared form; a number that does not parse keeps the old cleanup.
  const normalizedTo = canonicalPhone(to) ?? normalizeE164(to);
  const sinkUrl = getNotificationTestSinkUrl();
  if (sinkUrl != null) {
    const taken = await postToNotificationTestSink(sinkUrl, {
      channel: 'sms',
      to: normalizedTo,
      eventType: context.eventType ?? null,
      language: context.language ?? null,
      title: null,
      body,
      data: null,
    });
    return taken
      ? { ok: true }
      : { ok: false, reason: 'The notification test sink did not take the message' };
  }
  if (config == null) return { ok: false, reason: 'Twilio is not configured' };
  try {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${config.accountSid}/Messages.json`;
    const auth = Buffer.from(`${config.accountSid}:${config.authToken}`).toString('base64');
    const params = new URLSearchParams({
      To: normalizedTo,
      From: config.fromNumber,
      Body: body,
    });
    // Cap each delivery at 10s so a hanging Twilio request does not stall the
    // notification dispatcher indefinitely.
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const text = await readBodyPrefix(response, TWILIO_ERROR_BODY_LOG_BYTES);
      logger.error({ status: response.status, body: text, to: normalizedTo }, 'Twilio API error');
      return { ok: false, reason: twilioErrorText(text) };
    }
    return { ok: true };
  } catch (err) {
    logger.error({ err, to: normalizedTo }, 'Failed to send SMS');
    return { ok: false, reason: err instanceof Error ? err.message : 'Unknown error' };
  }
}

function smsFailureReason(twilio: TwilioConfig | null, testSink: boolean): string {
  if (testSink) return 'test_sink_send_failed';
  return twilio?.credentialError === 'decrypt_failed'
    ? 'credentials_decrypt_failed'
    : 'twilio_send_failed';
}

function isAllowedHost(url: string, allowedPrivateHosts: readonly string[]): boolean {
  if (allowedPrivateHosts.length === 0) return false;
  const parsed = URL.parse(url);
  if (parsed == null) return false;
  const { protocol, hostname } = parsed;
  if (protocol !== 'http:' && protocol !== 'https:') return false;
  const host = hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  return allowedPrivateHosts.some((h) => h.toLowerCase() === host);
}

export type WebhookResult =
  | 'ok'
  | 'blocked_private_url'
  | 'http_error'
  | 'network_error'
  | 'timeout';

/**
 * The `X-EVtivity-Signature` value of a webhook body: `t=<unix seconds>,v1=<hex
 * HMAC-SHA256 of "<t>.<body>">` under the signing secret. A receiver
 * recomputes it over the raw body and refuses an old `t` against replays.
 */
export function webhookSignature(secret: string, body: string, unixSeconds: number): string {
  const v1 = createHmac('sha256', secret)
    .update(`${String(unixSeconds)}.${body}`)
    .digest('hex');
  return `t=${String(unixSeconds)},v1=${v1}`;
}

/**
 * POSTs the notification as JSON. A URL that is, or resolves to, a private
 * address is refused (`blocked_private_url`) unless its host is in
 * `allowedPrivateHosts` (`notifications.webhookAllowedPrivateHosts`). With a
 * signing secret the request carries `X-EVtivity-Signature`.
 */
export async function sendWebhook(
  url: string,
  subject: string,
  body: string,
  variables: Record<string, unknown>,
  allowedPrivateHosts: readonly string[] = [],
  signingSecret: string | null = null,
): Promise<WebhookResult> {
  // The rest of the address can hold a secret: a log line names the host only.
  const host = webAddressHost(url);
  if (isPrivateUrl(url) && !isAllowedHost(url, allowedPrivateHosts)) {
    logger.warn({ host }, 'Blocked webhook to private/internal URL');
    return 'blocked_private_url';
  }
  // Cap each delivery at 10s. Without an AbortController the fetch can hang
  // indefinitely on a slow or stalled webhook endpoint and starve subsequent
  // dispatches in the same dispatcher chain.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, 10_000);
  try {
    // safeFetch resolves the host and refuses any private address at connect
    // time (redirects included), which the URL check above cannot see.
    const payload = JSON.stringify({ subject, body, ...variables });
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (signingSecret != null && signingSecret !== '') {
      headers['X-EVtivity-Signature'] = webhookSignature(
        signingSecret,
        payload,
        Math.floor(Date.now() / 1000),
      );
    }
    const response = await safeFetch(url, {
      allowedPrivateHosts,
      method: 'POST',
      headers,
      body: payload,
      signal: controller.signal,
    });
    if (!response.ok) {
      // The reply is not logged: many servers repeat the path of the request in it.
      logger.error({ status: response.status, host }, 'Webhook delivery failed');
      await response.body?.cancel().catch(() => {
        // fail-open: the call has failed already; an unread reply body only waits for the timeout
      });
      return 'http_error';
    }
    await response.body?.cancel().catch(() => {
      // fail-open: the delivery succeeded; an unread reply body only waits for the timeout
    });
    return 'ok';
  } catch (err) {
    const blocked = blockedDestinationOf(err);
    if (blocked != null) {
      logger.warn(
        { host, address: blocked.address },
        'Blocked webhook to a host that resolves to a private address',
      );
      return 'blocked_private_url';
    }
    const isAbort =
      err instanceof Error && (err.name === 'AbortError' || err.message.includes('aborted'));
    logger.error(
      { ...webCallErrorOf(err), host },
      isAbort ? 'Webhook timed out' : 'Failed to send webhook',
    );
    return isAbort ? 'timeout' : 'network_error';
  } finally {
    clearTimeout(timer);
  }
}

// --- Driver event on/off switch and mandatory channels ---

/** The operator's settings of one driver event type (`driver_event_settings`). */
export interface DriverEventSetting {
  isEnabled: boolean;
  /** Channels the operator made mandatory: sent whatever the driver chose. */
  mandatory: Record<DriverNotificationChannel, boolean>;
}

let driverEventSettingsCache: {
  settings: Map<string, DriverEventSetting>;
  expiresAt: number;
} | null = null;

/** Drop the cached driver event settings (also part of `clearNotificationSettingsCache`). */
export function clearDriverEventSettingsCache(): void {
  driverEventSettingsCache = null;
}

/**
 * Every stored driver event setting, cached 60 s per process (P6). Cleared with
 * `clearNotificationSettingsCache`, which the `notification_settings` cache
 * invalidation message runs in every process after an operator change.
 */
export async function getDriverEventSettings(
  sql: postgres.Sql,
): Promise<Map<string, DriverEventSetting>> {
  if (driverEventSettingsCache != null && driverEventSettingsCache.expiresAt > Date.now()) {
    return driverEventSettingsCache.settings;
  }
  const rows = await sql`
    SELECT event_type, is_enabled, email_mandatory, sms_mandatory, push_mandatory
    FROM driver_event_settings
  `;
  const settings = new Map<string, DriverEventSetting>();
  for (const row of rows) {
    settings.set(row.event_type as string, {
      isEnabled: row.is_enabled !== false,
      mandatory: {
        email: row.email_mandatory === true,
        sms: row.sms_mandatory === true,
        push: row.push_mandatory === true,
      },
    });
  }
  driverEventSettingsCache = { settings, expiresAt: Date.now() + CACHE_TTL_MS };
  return settings;
}

const NO_MANDATORY: Record<DriverNotificationChannel, boolean> = {
  email: false,
  sms: false,
  push: false,
};

/**
 * The channels an operator made mandatory for a driver event. Only driver
 * preference events can be mandatory; any other type answers none (they are
 * always sent anyway).
 */
export function mandatoryChannelsOf(
  settings: Map<string, DriverEventSetting>,
  eventType: string,
): Record<DriverNotificationChannel, boolean> {
  if (!isDriverPreferenceEventType(eventType)) return NO_MANDATORY;
  return settings.get(eventType)?.mandatory ?? NO_MANDATORY;
}

// Operators turn a driver event type off on the Driver Events tab
// (driver_event_settings). No row means on. Some driver events (guest receipts,
// password resets, MFA codes) go through dispatchSystemNotification, so both
// dispatchers check it. System events are always on: a stored row for a type
// that is not a driver event is ignored (the API refuses to write one).
// Required driver event types are always on, whatever is stored.
export async function isDriverEventDisabled(
  sql: postgres.Sql,
  eventType: string,
): Promise<boolean> {
  if (!isDriverEventType(eventType) || isRequiredDriverEventType(eventType)) return false;
  const settings = await getDriverEventSettings(sql);
  return settings.get(eventType)?.isEnabled === false;
}

/** Which driver notification channels the operator has set up. Push (Expo) needs no setup. */
export function driverNotificationChannels(
  settings: NotificationSettings,
): Record<DriverNotificationChannel, boolean> {
  return {
    email: settings.smtp != null,
    sms: settings.twilio != null || getNotificationTestSinkUrl() != null,
    push: true,
  };
}

/** A driver's stored choices of one event, `{ channel: enabled }`, as the database returns them. */
function readEventChoices(value: unknown): Partial<Record<DriverNotificationChannel, boolean>> {
  const choices: Partial<Record<DriverNotificationChannel, boolean>> = {};
  if (value == null || typeof value !== 'object') return choices;
  for (const [channel, enabled] of Object.entries(value as Record<string, unknown>)) {
    if (
      (channel === 'email' || channel === 'sms' || channel === 'push') &&
      typeof enabled === 'boolean'
    ) {
      choices[channel] = enabled;
    }
  }
  return choices;
}

/**
 * The channels a driver event goes out on for one driver (discussion 56). An event
 * that is no driver choice (required, security template, a link or code) goes on
 * every channel. Otherwise a mandatory channel always goes; else the driver's choice
 * for this event, else the driver's channel switch, else on.
 */
export function resolveDriverChannels(
  eventType: string,
  channelSwitches: Partial<Record<DriverNotificationChannel, boolean>> | undefined,
  eventChoices: Partial<Record<DriverNotificationChannel, boolean>>,
  mandatory: Record<DriverNotificationChannel, boolean>,
): Record<DriverNotificationChannel, boolean> {
  if (!isDriverPreferenceEventType(eventType)) return { email: true, sms: true, push: true };
  const one = (channel: DriverNotificationChannel): boolean =>
    mandatory[channel] || (eventChoices[channel] ?? channelSwitches?.[channel] ?? true);
  return { email: one('email'), sms: one('sms'), push: one('push') };
}

// --- Driver notification dispatch ---

/** Template variables that name the record a notice is about, by their metadata key. */
const SUBJECT_VARIABLES: Readonly<Record<string, string>> = {
  reservationDbId: 'reservationId',
  transactionId: 'transactionId',
  caseNumber: 'caseNumber',
  invoiceNumber: 'invoiceNumber',
};

/**
 * The record a driver notice is about, kept in the notification log's metadata: a sender
 * finds its earlier notices with it (the Expiring warning dedups per reservation, v0.1.45
 * G17), and the bell of the portal opens it (`GET /v1/portal/notifications`).
 */
function subjectMetadata(variables: Record<string, unknown>): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const [variable, key] of Object.entries(SUBJECT_VARIABLES)) {
    const value = variables[variable];
    if (typeof value === 'string' && value !== '') metadata[key] = value;
  }
  // A transaction id is unique on its station only.
  if (metadata['transactionId'] != null && typeof variables['stationId'] === 'string') {
    metadata['transactionStationId'] = variables['stationId'];
  }
  return metadata;
}

/** Per-call options of dispatchDriverNotification. */
export interface DriverNotificationOptions {
  /** Sent with the email only (the SMS and push ignore them), such as the PDF of an invoice. */
  attachments?: EmailAttachment[];
  /**
   * `false` sends no SMS and records no SMS attempt; the SMS template still
   * renders the push text. For notices that carry a document (member invoices).
   */
  sms?: false;
}

export async function dispatchDriverNotification(
  sql: postgres.Sql,
  eventType: string,
  driverId: string,
  variables: Record<string, unknown>,
  // Required: without the template directories the file templates are not
  // found and the notification goes out unrendered (subject
  // "<event> Notification", body a dump of the variables).
  templatesDir: string | string[],
  pubsub?: PubSubClient,
  options?: DriverNotificationOptions,
): Promise<NotificationDispatchResult> {
  const delivered: NotificationDelivery[] = [];
  try {
    if (await isDriverEventDisabled(sql, eventType)) {
      logger.debug({ eventType }, 'Driver event type disabled, skipping');
      return { delivered };
    }
    if (isFleetDriverEventType(eventType) && !(await isFleetOnForDriverNotices(sql))) {
      logger.debug({ eventType, driverId }, 'Fleets is off, fleet driver notice not sent');
      return { delivered };
    }

    // Driver row, notification preferences, company settings, and SMTP/Twilio
    // settings are independent — fan them out so dispatch latency is bounded
    // by the slowest single query instead of the sum.
    // The channel switches and this event's choices come in one row: the
    // switches are null for a driver who never saved preferences.
    const [driverRows, prefRows, eventSettings, company, notificationSettings] = await Promise.all([
      sql`
          SELECT first_name, last_name, email, phone, language, timezone FROM drivers WHERE id = ${driverId}
        `,
      sql`
          SELECT p.email_enabled, p.sms_enabled, p.push_enabled,
            (SELECT coalesce(json_object_agg(e.channel, e.enabled), '{}'::json)
               FROM driver_notification_event_preferences e
               WHERE e.driver_id = ${driverId} AND e.event_type = ${eventType}) AS event_choices
          FROM (SELECT 1) AS one
          LEFT JOIN driver_notification_preferences p ON p.driver_id = ${driverId}
        `,
      // Only a driver choice can be mandatory; the switch check above already
      // loaded the cached settings for it.
      isDriverPreferenceEventType(eventType)
        ? getDriverEventSettings(sql)
        : Promise.resolve(new Map<string, DriverEventSetting>()),
      getCompanySettings(sql),
      getNotificationSettings(sql),
    ]);
    const driver = driverRows[0];
    if (driver == null) return { delivered };

    const firstName = (driver.first_name as string | null) ?? '';
    const lastName = (driver.last_name as string | null) ?? '';
    const email = driver.email as string | null;
    const phone = driver.phone as string | null;
    const language = (driver.language as string | undefined) ?? 'en';
    const timezone = await resolveNotificationTimezone(sql, driver.timezone as string | null);

    const companyName = company.companyName;

    // Merge driver info into variables so all driver templates can use them
    const enrichedVariables: Record<string, unknown> = {
      ...company,
      firstName,
      lastName,
      email: email ?? '',
      ...maskTokenNumbers(variables),
      ...(await siteTimezoneOf(sql, eventType, variables, timezone)),
    };

    // Dates in the recipient's timezone, times at a site in the site's; dates, money and rates in their language.
    const formattedVariables = formatLocalizedVariables(
      formatDateVariables(enrichedVariables, timezone, language),
      language,
    );

    // An event that is no driver choice (password reset, MFA code, verification,
    // portal invite, security notices) reaches the driver on every channel they
    // have. Otherwise a mandatory channel always goes, then the driver's choice
    // for this event, then their channel switch (discussion 56).
    const prefs = prefRows[0];
    const eventChoices = readEventChoices(prefs?.event_choices);
    const channelsOn = resolveDriverChannels(
      eventType,
      prefs?.email_enabled != null
        ? {
            email: prefs.email_enabled as boolean,
            sms: prefs.sms_enabled as boolean,
            push: prefs.push_enabled as boolean,
          }
        : undefined,
      eventChoices,
      mandatoryChannelsOf(eventSettings, eventType),
    );
    const emailEnabled = channelsOn.email;
    const smsEnabled = options?.sms !== false && channelsOn.sms;
    const pushEnabled = channelsOn.push;

    // Email path. Records a row for every attempt the dispatcher could have
    // made -- including the "skipped because no address on file" and
    // "skipped because SMTP not configured" cases -- so the operator can
    // always answer "did the system try to email this driver?" from the
    // notifications table alone.
    if (emailEnabled) {
      let status: 'sent' | 'failed' = 'failed';
      let failureReason: string | null = null;
      let storedSubject = `[${eventType}]`;
      let storedBody = '';

      if (email == null || email === '') {
        failureReason = 'recipient_missing';
      } else if (notificationSettings.smtp == null) {
        failureReason = 'smtp_not_configured';
      } else {
        const rendered = await renderTemplate(
          'email',
          eventType,
          language,
          formattedVariables,
          sql,
          undefined,
          templatesDir,
        );
        const wrappedHtml =
          rendered.html != null
            ? wrapEmailHtml(
                rendered.html,
                companyName,
                notificationSettings.emailWrapperTemplate,
                formattedVariables,
              )
            : undefined;

        const ok = await sendEmail(
          notificationSettings.smtp,
          email,
          rendered.subject,
          rendered.body,
          wrappedHtml,
          options?.attachments,
        );
        status = ok ? 'sent' : 'failed';
        if (ok) delivered.push({ channel: 'email', recipient: email });
        if (!ok) {
          failureReason =
            notificationSettings.smtp.credentialError === 'decrypt_failed'
              ? 'credentials_decrypt_failed'
              : 'smtp_send_failed';
        }
        storedSubject = redactSensitiveNotificationContent(rendered.subject, eventType);
        storedBody = redactSensitiveNotificationContent(wrappedHtml ?? rendered.body, eventType);
      }

      const recipientForRow = email != null && email !== '' ? email : '';
      const metadata: Record<string, string> = { driverId, ...subjectMetadata(variables) };
      if (failureReason != null) metadata['failureReason'] = failureReason;
      await recordNotificationAttempt(sql, {
        channel: 'email',
        recipient: recipientForRow,
        subject: storedSubject,
        body: storedBody,
        status,
        eventType,
        metadata,
      });
    }

    // Render the SMS template once and reuse it for both the SMS send and
    // the push row below. The push row exists regardless of whether SMS is
    // enabled (it's the in-app bell), so the render always gets used.
    const smsRendered = await renderTemplate(
      'sms',
      eventType,
      language,
      formattedVariables,
      sql,
      undefined,
      templatesDir,
    );

    // SMS path. Same audit-completeness guarantee as the email path above.
    if (smsEnabled) {
      let status: 'sent' | 'failed' = 'failed';
      let failureReason: string | null = null;
      let storedSmsSubject = `[${eventType}]`;
      let storedSmsBody = '';

      const testSink = getNotificationTestSinkUrl() != null;
      if (phone == null || phone === '') {
        failureReason = 'recipient_missing';
      } else if (notificationSettings.twilio == null && !testSink) {
        failureReason = 'twilio_not_configured';
      } else {
        const ok = await sendSms(notificationSettings.twilio, phone, smsRendered.body, {
          eventType,
          language,
        });
        status = ok ? 'sent' : 'failed';
        if (ok) delivered.push({ channel: 'sms', recipient: phone });
        if (!ok) failureReason = smsFailureReason(notificationSettings.twilio, testSink);
        storedSmsSubject = redactSensitiveNotificationContent(smsRendered.subject, eventType);
        storedSmsBody = redactSensitiveNotificationContent(smsRendered.body, eventType);
      }

      const recipientForRow = phone != null && phone !== '' ? phone : '';
      const metadata: Record<string, string> = { driverId, ...subjectMetadata(variables) };
      if (failureReason != null) metadata['failureReason'] = failureReason;
      await recordNotificationAttempt(sql, {
        channel: 'sms',
        recipient: recipientForRow,
        subject: storedSmsSubject,
        body: storedSmsBody,
        status,
        eventType,
        metadata,
      });
    }

    // Always insert a push notification for the in-app portal notification drawer.
    // Push stores a JSON body with title and plain-text message (rendered from SMS template).
    const pushBody = JSON.stringify({
      title: smsRendered.subject,
      message: redactSensitiveNotificationContent(smsRendered.body, eventType),
    });
    const pushSubject = redactSensitiveNotificationContent(smsRendered.subject, eventType);
    await recordNotificationAttempt(sql, {
      channel: 'push',
      recipient: driverId,
      subject: pushSubject,
      body: pushBody,
      status: 'sent',
      eventType,
      metadata: {
        driverId,
        ...subjectMetadata(variables),
        // Only this notice is about the station itself.
        ...(eventType === 'watch.StationAvailable' && typeof variables['stationId'] === 'string'
          ? { stationId: variables['stationId'] }
          : {}),
      },
    });

    // Deliver native push to the driver's registered devices. The drawer row
    // above is the in-app record; this is the OS-level notification. Best-effort:
    // a failed send never blocks the dispatch, and Expo-reported dead tokens are
    // pruned so they are not retried.
    if (pushEnabled) {
      try {
        const tokenRows = await sql`
          SELECT token FROM driver_push_tokens WHERE driver_id = ${driverId}
        `;
        if (tokenRows.length > 0) {
          const pushTitle = redactSensitiveNotificationContent(smsRendered.subject, eventType);
          const pushMessage = redactSensitiveNotificationContent(smsRendered.body, eventType);
          // Carry stationId and invoiceId when present so the app can deep-link
          // from the push (the station-watch availability alert, a member invoice).
          const stationIdVar = variables['stationId'];
          const invoiceIdVar = variables['invoiceId'];
          const pushData: Record<string, unknown> = { eventType };
          if (typeof stationIdVar === 'string' || typeof stationIdVar === 'number') {
            pushData['stationId'] = String(stationIdVar);
          }
          if (typeof invoiceIdVar === 'string' && invoiceIdVar !== '') {
            pushData['invoiceId'] = invoiceIdVar;
          }
          const results = await sendExpoPush(
            tokenRows.map((r) => ({
              to: r.token as string,
              title: pushTitle,
              body: pushMessage,
              data: pushData,
            })),
            { eventType, language },
          );
          const dead = results.filter((r) => r.unregistered).map((r) => r.token);
          const delivered = results.filter((r) => r.ok).map((r) => r.token);
          if (dead.length > 0) {
            await sql`DELETE FROM driver_push_tokens WHERE token = ANY(${dead})`;
          }
          if (delivered.length > 0) {
            await sql`
              UPDATE driver_push_tokens SET last_used_at = NOW() WHERE token = ANY(${delivered})
            `;
          }
        }
      } catch (err) {
        logger.warn({ err, eventType, driverId }, 'Native push delivery failed');
      }
    }

    // Notify the portal SSE channel so the bell icon updates in real time
    if (pubsub != null) {
      try {
        await pubsub.publish(
          'portal_events',
          JSON.stringify({ type: 'notification.created', driverId }),
        );
      } catch (err) {
        logger.warn(
          { err, eventType, driverId },
          'Portal notification event publish failed, the bell icon updates on the next poll',
        );
      }
    }
  } catch (err) {
    logger.error({ err, eventType, driverId }, 'Driver notification dispatch failed');
  }
  return { delivered };
}

/**
 * Single INSERT shape shared by every dispatch path (driver email/SMS/push,
 * system email/SMS, operator forgot-password, OCPP email/webhook). Keeps the
 * `notifications` row contract in one place so a new metadata field can be
 * added without sweeping six call sites.
 */
export async function recordNotificationAttempt(
  sql: postgres.Sql,
  args: {
    channel: 'email' | 'sms' | 'push' | 'webhook' | 'log';
    recipient: string;
    subject: string;
    body: string;
    status: 'sent' | 'failed';
    eventType: string;
    metadata: Record<string, string>;
  },
): Promise<void> {
  const anonymous = isAnonymousNotificationEvent(args.eventType);
  const recipient = anonymous ? '' : args.recipient;
  const subject = anonymous ? `[${args.eventType}]` : args.subject;
  const body = anonymous ? '' : args.body;
  await sql`
    INSERT INTO notifications (channel, recipient, subject, body, status, event_type, sent_at, metadata)
    VALUES (${args.channel}, ${recipient}, ${subject}, ${body}, ${args.status}, ${args.eventType}, NOW(), ${sql.json(args.metadata)})
  `;
  // The Email, SMS and Push Log tabs refresh (channel only: never the
  // recipient, subject or body). The insert above has committed.
  announceCsmsEvent(`notification.logged:${args.channel}`, {
    eventType: 'notification.logged',
    channel: args.channel,
  });
}

// --- System notification dispatch ---

/**
 * Sends a system event to one recipient: email and SMS, rendered in the
 * recipient's language, and records each attempt. `attachments` go with the
 * email only (SMTP; the SMS ignores them), such as the PDF of a fleet invoice.
 * Fail-open: an error is logged, never thrown.
 */
export async function dispatchSystemNotification(
  sql: postgres.Sql,
  eventType: string,
  recipient: {
    email?: string | undefined;
    phone?: string | undefined;
    firstName?: string | undefined;
    lastName?: string | undefined;
    language?: string | undefined;
    timezone?: string | undefined;
    userId?: string | undefined;
    /** The driver the notice goes to: its log row is found by it (driver erasure). */
    driverId?: string | undefined;
    /** A driver the notice to somebody else names, for the same reason. */
    aboutDriverId?: string | undefined;
  },
  variables: Record<string, unknown>,
  // Required, see dispatchDriverNotification.
  templatesDir: string | string[],
  attachments?: EmailAttachment[],
): Promise<NotificationDispatchResult> {
  const delivered: NotificationDelivery[] = [];
  try {
    // System events are always on. A driver event sent through this dispatcher
    // still honors the Driver Events switch.
    if (await isDriverEventDisabled(sql, eventType)) {
      logger.debug({ eventType }, 'Driver event type disabled, skipping');
      return { delivered };
    }

    // Company settings and SMTP/Twilio config are independent — fan them
    // out so cold-cache dispatch isn't bottlenecked by sequential awaits
    // (matches the pattern in dispatchDriverNotification).
    const [company, notificationSettings] = await Promise.all([
      getCompanySettings(sql),
      getNotificationSettings(sql),
    ]);
    const companyName = company.companyName;

    const email = recipient.email ?? undefined;
    const phone = recipient.phone ?? undefined;
    const language = recipient.language ?? 'en';
    const subjects: Record<string, string> = {
      ...(recipient.driverId != null ? { driverId: recipient.driverId } : {}),
      ...(recipient.aboutDriverId != null ? { aboutDriverId: recipient.aboutDriverId } : {}),
    };
    const timezone = await resolveNotificationTimezone(sql, recipient.timezone);

    const enrichedVariables: Record<string, unknown> = {
      ...company,
      firstName: recipient.firstName ?? '',
      lastName: recipient.lastName ?? '',
      email: email ?? '',
      ...maskTokenNumbers(variables),
      ...(await siteTimezoneOf(sql, eventType, variables, timezone)),
    };

    // Dates in the recipient's timezone, times at a site in the site's; dates, money and rates in their language.
    const formattedVariables = formatLocalizedVariables(
      formatDateVariables(enrichedVariables, timezone, language),
      language,
    );

    // Email path. Always records a history row so operators can answer
    // "did the system try to email this recipient?" without trawling logs.
    {
      let status: 'sent' | 'failed' = 'failed';
      let failureReason: string | null = null;
      let storedSubject = `[${eventType}]`;
      let storedBody = '';

      if (email == null || email === '') {
        failureReason = 'recipient_missing';
      } else if (notificationSettings.smtp == null) {
        failureReason = 'smtp_not_configured';
      } else {
        const rendered = await renderTemplate(
          'email',
          eventType,
          language,
          formattedVariables,
          sql,
          undefined,
          templatesDir,
        );
        const wrappedHtml =
          rendered.html != null
            ? wrapEmailHtml(
                rendered.html,
                companyName,
                notificationSettings.emailWrapperTemplate,
                formattedVariables,
              )
            : undefined;

        const ok = await sendEmail(
          notificationSettings.smtp,
          email,
          rendered.subject,
          rendered.body,
          wrappedHtml,
          attachments,
        );
        status = ok ? 'sent' : 'failed';
        if (ok) delivered.push({ channel: 'email', recipient: email });
        if (!ok) {
          failureReason =
            notificationSettings.smtp.credentialError === 'decrypt_failed'
              ? 'credentials_decrypt_failed'
              : 'smtp_send_failed';
        }
        storedSubject = redactSensitiveNotificationContent(rendered.subject, eventType);
        storedBody = redactSensitiveNotificationContent(wrappedHtml ?? rendered.body, eventType);
      }

      const recipientForRow = email != null && email !== '' ? email : '';
      const metadata: Record<string, string> = { ...subjects };
      if (failureReason != null) metadata['failureReason'] = failureReason;
      await recordNotificationAttempt(sql, {
        channel: 'email',
        recipient: recipientForRow,
        subject: storedSubject,
        body: storedBody,
        status,
        eventType,
        metadata,
      });
    }

    // Check operator SMS preferences (opt-out). A required event type (an MFA
    // code) is sent whatever the preference says.
    let smsEnabled = true;
    if (recipient.userId != null && !isRequiredDriverEventType(eventType)) {
      const prefRows = await sql`
        SELECT sms_enabled FROM user_notification_preferences
        WHERE user_id = ${recipient.userId}
        LIMIT 1
      `;
      if (prefRows[0] != null) {
        smsEnabled = prefRows[0].sms_enabled as boolean;
      }
    }

    // SMS path. Skips writing a row only when the operator explicitly
    // opted out of SMS -- in that case there's no failure to audit, just a
    // preference. Otherwise records the attempt with a failure reason.
    if (smsEnabled) {
      let status: 'sent' | 'failed' = 'failed';
      let failureReason: string | null = null;
      let storedSmsSubject = `[${eventType}]`;
      let storedSmsBody = '';

      const testSink = getNotificationTestSinkUrl() != null;
      if (phone == null || phone === '') {
        failureReason = 'recipient_missing';
      } else if (notificationSettings.twilio == null && !testSink) {
        failureReason = 'twilio_not_configured';
      } else {
        const rendered = await renderTemplate(
          'sms',
          eventType,
          language,
          formattedVariables,
          sql,
          undefined,
          templatesDir,
        );

        const ok = await sendSms(notificationSettings.twilio, phone, rendered.body, {
          eventType,
          language,
        });
        status = ok ? 'sent' : 'failed';
        if (ok) delivered.push({ channel: 'sms', recipient: phone });
        if (!ok) failureReason = smsFailureReason(notificationSettings.twilio, testSink);
        storedSmsSubject = redactSensitiveNotificationContent(rendered.subject, eventType);
        storedSmsBody = redactSensitiveNotificationContent(rendered.body, eventType);
      }

      const recipientForRow = phone != null && phone !== '' ? phone : '';
      const metadata: Record<string, string> = { ...subjects };
      if (failureReason != null) metadata['failureReason'] = failureReason;
      await recordNotificationAttempt(sql, {
        channel: 'sms',
        recipient: recipientForRow,
        subject: storedSmsSubject,
        body: storedSmsBody,
        status,
        eventType,
        metadata,
      });
    }
  } catch (err) {
    logger.error({ err, eventType }, 'System notification dispatch failed');
  }
  return { delivered };
}
