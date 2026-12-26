// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/** Text settings with a form of their own, checked by the page and the API. Empty is off. */
interface TextSettingCheck {
  valid: (text: string) => boolean;
  /** The form in words, after "must be". */
  form: string;
}

const MEASUREMENT_ID = /^G-[A-Z0-9]{4,20}$/;

/**
 * The Google Analytics 4 measurement ID to use, null for none. An ID of another Google product
 * (`AW-`, `GTM-`, `UA-`), stored by an earlier version, is not used.
 */
export function usableMeasurementId(text: string | null | undefined): string | null {
  return text != null && MEASUREMENT_ID.test(text) ? text : null;
}

/** `https://<key>@<host>/<project>`, the DSN Sentry shows for a project. */
function isSentryDsn(text: string): boolean {
  if (text === '') return true;
  const url = URL.parse(text);
  return (
    url != null &&
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.username !== '' &&
    /\/\d+$/.test(url.pathname)
  );
}

const measurementId: TextSettingCheck = {
  valid: (text) => text === '' || usableMeasurementId(text) != null,
  form: 'empty or a Google Analytics 4 measurement ID such as G-XXXXXXXXXX',
};

const CHECKS: Readonly<Record<string, TextSettingCheck>> = {
  'marketing.gtagCsms': measurementId,
  'marketing.gtagPortal': measurementId,
  'sentry.dsn': {
    valid: isSentryDsn,
    form: 'empty or a Sentry DSN: https://<key>@<host>/<project number>',
  },
};

export function checkedTextSetting(key: string): TextSettingCheck | null {
  return Object.hasOwn(CHECKS, key) ? (CHECKS[key] ?? null) : null;
}
