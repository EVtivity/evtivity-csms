// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ParseKeys, TFunction } from 'i18next';
import { apiFieldErrors, fieldRefusal } from '@evtivity/lib/api-field-errors';
import { isUiLanguage, LANGUAGE_NAMES } from '@evtivity/lib/languages';
import { ApiError } from './api';
import { RecaptchaError } from './recaptcha';
import { auditFieldLabel, hasFormLabel } from './audit-diff';
import { tooManyRowsText } from './csv-table-problem';
import { formatNumberUpTo, uiLocale } from './formatting';
import { ocppVersionText } from './ocpp-version-text';
import { stateText } from './state-text';
import { stationErrorText } from './station-error-text';
import { templateRuleText } from './template-rule-text';
import { firmwareSignatureRefusal } from './firmware-signature-text';

// Never show ApiError.message ("API error 400") or a fetch TypeError ("Failed to fetch").
// Other Errors keep their message because callers throw them with translated text.
export function getErrorMessage(
  error: unknown,
  t: TFunction,
  fallbackKey: ParseKeys = 'errors.unknown',
): string {
  if (error instanceof RecaptchaError) return t('auth.recaptchaUnavailable');
  if (error instanceof ApiError) {
    const body = error.body;
    if (body != null && typeof body === 'object' && !Array.isArray(body)) {
      const {
        code,
        error: message,
        details,
      } = body as {
        code?: unknown;
        error?: unknown;
        details?: unknown;
      };
      // The OCPP error of the station says more than "Command failed".
      const callError =
        typeof message === 'string' && message.startsWith('CALLERROR ')
          ? stationErrorText(t, message)
          : null;
      if (typeof code === 'string' && code !== '') {
        if (code === 'VALIDATION_ERROR') {
          const refusal = validationRefusal(error, message, t);
          if (refusal != null) return refusal;
        }
        if (code === 'OCPP_VERSION_MISMATCH' && typeof message === 'string') {
          const missing = ocppVersionText(t, message);
          if (missing != null) return missing;
        }
        const key = `errors.${code}` as 'errors.unknown';
        const translated: string = t(key);
        if (translated !== key) {
          // A message that names values takes them from the reply's details.
          const replace = scalarDetails(details, t);
          if (Object.keys(replace).length === 0) return callError ?? translated;
          return t(key, { replace, ...contextOf(replace) });
        }
      }
      if (typeof message === 'string' && message !== '') return callError ?? message;
    }
    // A gateway answer without a body: the API itself never answered.
    if (fallbackKey === 'errors.unknown' && GATEWAY_STATUSES.has(error.status)) {
      return t('errors.networkError');
    }
    return t(fallbackKey);
  }
  if (error instanceof Error && !(error instanceof TypeError)) return error.message;
  // A fetch TypeError: the request never reached the server.
  if (error instanceof TypeError && fallbackKey === 'errors.unknown') {
    return t('errors.networkError');
  }
  return t(fallbackKey);
}

/** A refusal that is about one connector, one role, or the SIM, has a text of its own (`<code>_<context>`). */
function contextOf(details: Record<string, string>): { context?: string } {
  if (details['connector'] != null) return { context: 'connector' };
  if (details['role'] != null) return { context: 'role' };
  return details['permission'] === 'sims:write' ? { context: 'sims' } : {};
}

/** The text of a refusal that came inside a reply (one slot of several), as if the request was refused. */
export function refusalMessage(
  refusal: { code?: string | null | undefined; error: string; details?: unknown },
  t: TFunction,
): string {
  return getErrorMessage(new ApiError(409, refusal), t);
}

// What a refused request names: every field with its reason, else the server's
// own sentence in the English dashboard (the server writes English only).
function validationRefusal(error: ApiError, message: unknown, t: TFunction): string | null {
  const refused = apiFieldErrors(error.body);
  // The rows of an import file, sent as rows or as the text of the file.
  const rows = fieldRefusal(refused['rows'] ?? refused['csv'] ?? '');
  if (rows?.key === 'maxItems') {
    return tooManyRowsText(rows.values['max'] ?? 0, t);
  }
  // What else is wrong with the file is a sentence of its own: the person knows no field "csv".
  if (refused['csv'] != null) {
    const column = /^The CSV file has no (.+) column$/.exec(refused['csv'])?.[1];
    return column == null
      ? serverFieldMessage(refused['csv'], t)
      : t('validation.fileNoColumn', { column: column.replace(' or ', ' / ') });
  }
  const fields = Object.entries(refused).map(([path, reason]) => {
    const [record = path] = path.split('/');
    const whole = path.replaceAll('/', '.');
    const label = auditFieldLabel(t, hasFormLabel(whole) ? whole : record);
    // One of the texts of a document, in the language its editor names.
    const language = record === 'texts' ? path.slice('texts/'.length) : '';
    return `${isUiLanguage(language) ? `${label} (${LANGUAGE_NAMES[language]})` : label}: ${serverFieldMessage(reason, t)}`;
  });
  if (fields.length > 0)
    return t('errors.checkFields', { fields: [...new Set(fields)].join('; ') });
  const generic = message === 'Validation error' || message === 'Validation failed';
  return typeof message === 'string' && message !== '' && !generic && uiLocale().startsWith('en')
    ? message
    : null;
}

/** The server's reason at a field in the UI language: a schema rule, or its own words in English. */
export function serverFieldMessage(message: string, t: TFunction): string {
  const refusal = fieldRefusal(message);
  if (refusal != null) return t(`validation.${refusal.key}`, refusal.values);
  const rule = templateRuleText(t, message) ?? firmwareSignatureRefusal(t, message);
  if (rule != null) return rule;
  if (message !== '' && uiLocale().startsWith('en')) return message;
  return t('validation.invalidValue');
}

export const GATEWAY_STATUSES = new Set([502, 503, 504]);

function stationAnswerText(t: TFunction, answer: string): string {
  return /^\w+$/.test(answer) ? stateText(t, answer) : stationErrorText(t, answer);
}

// The string, text list and number fields of a reply's details fill the placeholders of its translated
// message, numbers in the UI language (19,2 in German). `stationAnswer` is what the station said
// to a command: its OCPP status word and an OCPP error show in the UI language, any other text as it came.
function scalarDetails(details: unknown, t: TFunction): Record<string, string> {
  const out: Record<string, string> = {};
  if (details == null || typeof details !== 'object' || Array.isArray(details)) return out;
  for (const [k, v] of Object.entries(details as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = k !== 'stationAnswer' ? v : stationAnswerText(t, v);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = formatNumberUpTo(v, 2);
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[k] = v.join(', ');
  }
  return out;
}

// A throttled request (429 RATE_LIMITED) gets the translated "too many requests" text, so a
// page that maps its own failures (wrong password, invalid code) never shows those instead.
export function rateLimitedMessage(error: unknown, t: TFunction): string | null {
  return isRateLimited(error) ? t('errors.RATE_LIMITED') : null;
}

// True for a throttled request (429 or code RATE_LIMITED). For pages that keep the error as a
// translation key (errors.RATE_LIMITED) and translate it at render.
export function isRateLimited(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const body = error.body as { code?: unknown } | null;
  const code = body != null && typeof body === 'object' ? body.code : undefined;
  return error.status === 429 || code === 'RATE_LIMITED';
}

/**
 * Whether a request of one record says that there is none: 404, or 400 for an id of the wrong form
 * (`/stations/x`), which no record can have.
 */
export function isMissingRecord(error: unknown): boolean {
  // `ApiError` carries the HTTP status.
  const status = (error as { status?: unknown } | null | undefined)?.status;
  return status === 404 || status === 400;
}

/**
 * Whether the server refused an action because the record is in another state than the page shows
 * (409): nothing in the window can change that, so it closes and the page reads again. Not for a lost answer or a server error: there a second try helps.
 */
export function isStateConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/** The text for a missing record: what the API names for a 404, a plain "not found" for a 400. */
export function missingRecordMessage(error: unknown, t: TFunction): string {
  return (error as { status?: unknown }).status === 400
    ? t('common.recordNotFound')
    : getErrorMessage(error, t);
}
