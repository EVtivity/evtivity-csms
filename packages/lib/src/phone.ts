// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AsYouType, isSupportedCountry, parsePhoneNumberFromString } from 'libphonenumber-js';
import type { CountryCode } from 'libphonenumber-js';

/**
 * Removes spacing and punctuation and adds a country code where the old rule
 * did: 10 digits, or 11 starting with 1, read as North American.
 */
export function normalizeE164(phone: string): string {
  const cleaned = phone.replace(/[\s().-]/g, '');
  if (cleaned.startsWith('+')) return cleaned;
  if (/^[0-9]{10}$/.test(cleaned)) return `+1${cleaned}`;
  if (/^1[0-9]{10}$/.test(cleaned)) return `+${cleaned}`;
  return cleaned;
}

/**
 * A phone number in E.164 (`+15551234567`), the one form the CSMS stores,
 * compares, counts and texts, or null when the input is not a valid number.
 * "+1 555 123 4567", "+1 (555) 123-4567" and "5551234567" give the same result;
 * a number without a country code is read as North American, as SMS sending
 * always did.
 */
export function canonicalPhone(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  const parsed = parsePhoneNumberFromString(normalizeE164(trimmed));
  return parsed?.isValid() === true ? parsed.number : null;
}

/** The company country as a libphonenumber country, or undefined when there is none. */
function phoneCountry(country: string | null | undefined): CountryCode | undefined {
  const code = country?.trim().toUpperCase() ?? '';
  return isSupportedCountry(code) ? code : undefined;
}

/**
 * A phone number a driver typed, in E.164, or null when it is not a valid
 * number. A number with its country code (`+`, or `00`) keeps it; a national
 * number gets the company country's code (`030 1234567` in DE is
 * `+49301234567`); without a company country the North American rule of
 * `canonicalPhone` applies.
 */
export function phoneForCountry(input: string, country: string | null | undefined): string | null {
  const trimmed = input.trim();
  if (trimmed === '') return null;
  const region = phoneCountry(country);
  if (region == null || /^(\+|00)/.test(trimmed))
    return canonicalPhone(trimmed.replace(/^00/, '+'));
  const parsed = parsePhoneNumberFromString(trimmed, region);
  return parsed?.isValid() === true ? parsed.number : null;
}

/**
 * The phone field's text while the driver types: the usual grouping of the
 * company country for a national number, the international grouping for a
 * number with its country code. Display only: the stored form is E.164.
 */
export function formatPhoneAsTyped(input: string, country: string | null | undefined): string {
  if (input.trim() === '') return input;
  return new AsYouType(phoneCountry(country)).input(input);
}

/**
 * The phone field's text once the driver leaves it: a valid number in
 * international form with its country code (`+49 30 1234567`), else the text
 * as typed, so the field error can name it.
 */
export function formatPhoneForField(input: string, country: string | null | undefined): string {
  const e164 = phoneForCountry(input, country);
  if (e164 == null) return input;
  return parsePhoneNumberFromString(e164)?.formatInternational() ?? input;
}
