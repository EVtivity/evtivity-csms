// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { ParseKeys, TFunction } from 'i18next';
import { apiFieldErrors, fieldRefusal } from '@evtivity/lib/api-field-errors';
import { ApiError } from './api';
import { RecaptchaError } from './recaptcha';
import { auditFieldLabel } from './audit-diff';
import { formatNumberUpTo, uiLocale } from './formatting';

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
      if (typeof code === 'string' && code !== '') {
        if (code === 'VALIDATION_ERROR') {
          const refusal = validationRefusal(error, message, t);
          if (refusal != null) return refusal;
        }
        const key = `errors.${code}` as 'errors.unknown';
        const translated: string = t(key);
        if (translated !== key) {
          // A message that names values takes them from the reply's details.
          const replace = scalarDetails(details);
          return Object.keys(replace).length > 0 ? t(key, { replace }) : translated;
        }
      }
      if (typeof message === 'string' && message !== '') return message;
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

// What a refused request names: every field with its reason, else the server's
// own sentence in the English dashboard (the server writes English only).
function validationRefusal(error: ApiError, message: unknown, t: TFunction): string | null {
  const fields = Object.entries(apiFieldErrors(error.body)).map(([path, reason]) => {
    const [field = path] = path.split('/');
    return `${auditFieldLabel(t, field)}: ${serverFieldMessage(reason, t)}`;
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
  if (message !== '' && uiLocale().startsWith('en')) return message;
  return t('validation.invalidValue');
}

export const GATEWAY_STATUSES = new Set([502, 503, 504]);

// The string and number fields of a reply's details fill the placeholders of its translated
// message, numbers in the UI language (19,2 in German).
function scalarDetails(details: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (details == null || typeof details !== 'object' || Array.isArray(details)) return out;
  for (const [k, v] of Object.entries(details as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = formatNumberUpTo(v, 2);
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
