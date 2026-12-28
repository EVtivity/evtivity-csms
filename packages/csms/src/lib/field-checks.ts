// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { isEmailAddress } from '@evtivity/lib/email-address';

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

/** The message of an email address that may be left empty. */
export function optionalEmailError(t: TFunction, value: string): string | undefined {
  const email = value.trim();
  return email === '' || isEmailAddress(email) ? undefined : t('validation.email');
}
