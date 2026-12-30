// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { EMAIL_ADDRESS_MAX, isEmailAddress } from '@evtivity/lib/email-address';
import { holdsOtherPem } from '@evtivity/lib/pem';
import { formatNumberUpTo } from '@/lib/formatting';

/** The message of a field that must not be empty. */
export function requiredError(t: TFunction, value: string): string | undefined {
  return value.trim() === '' ? t('validation.required') : undefined;
}

/** The message of a field that takes a whole number from `min` to `max`. */
export function wholeNumberError(
  t: TFunction,
  value: string | number,
  min: number,
  max: number,
): string | undefined {
  const n = Number(value);
  if (String(value).trim() === '') return t('validation.required');
  return Number.isInteger(n) && n >= min && n <= max
    ? undefined
    : t('validation.wholeNumberRange', { min, max });
}

/** The message of a number field that takes `min` and more; an empty or unclear text has its own. */
export function minimumError(t: TFunction, value: string, min: number): string | undefined {
  return value.trim() !== '' && Number(value) < min
    ? t('validation.min', { min: formatNumberUpTo(min, 2) })
    : undefined;
}

/** The message of a text that takes at most `max` characters. */
export function maxLengthError(t: TFunction, value: string, max: number): string | undefined {
  return value.length > max ? t('validation.maxLength', { max }) : undefined;
}

/** The message of an email address that was typed: too long, or not an address. */
export function emailError(t: TFunction, value: string): string | undefined {
  const email = value.trim();
  return (
    maxLengthError(t, email, EMAIL_ADDRESS_MAX) ??
    (isEmailAddress(email) ? undefined : t('validation.email'))
  );
}

/** The message of an email address that may be left empty. */
export function optionalEmailError(t: TFunction, value: string): string | undefined {
  return value.trim() === '' ? undefined : emailError(t, value);
}

/** The message of a certificate field that also holds something else, such as a private key. */
export function certificateOnlyError(t: TFunction, value: string): string | undefined {
  return holdsOtherPem(value) ? t('errors.CERTIFICATE_ONLY') : undefined;
}
