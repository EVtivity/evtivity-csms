// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import type { ClientConfig } from '../types';

/** One entry of the simulated provider's `testCards` (client config and setup session). */
export interface TestCard {
  number: string;
  scenario: string;
  label: string;
}

const REFUSED_KEYS: Record<string, string> = {
  card_declined: 'paymentProviders.refused.card_declined',
  insufficient_funds: 'paymentProviders.refused.insufficient_funds',
  authentication_failed: 'paymentProviders.refused.authentication_failed',
};

function isTestCard(value: unknown): value is TestCard {
  if (value == null || typeof value !== 'object') return false;
  const card = value as Record<string, unknown>;
  return (
    typeof card['number'] === 'string' &&
    card['number'] !== '' &&
    typeof card['scenario'] === 'string' &&
    typeof card['label'] === 'string'
  );
}

/** The test cards the API lists; malformed entries are skipped. */
export function readTestCards(config: ClientConfig): TestCard[] {
  const cards = config['testCards'];
  return Array.isArray(cards) ? cards.filter(isTestCard) : [];
}

/** The digits of a typed value, without spaces or other characters. */
export function digitsOf(value: string): string {
  return value.replace(/\D/g, '');
}

/** Groups a typed card number in blocks of four, at most 19 digits. */
export function formatCardNumber(value: string): string {
  return digitsOf(value)
    .slice(0, 19)
    .replace(/(.{4})(?=.)/g, '$1 ');
}

/** Formats a typed expiration date as `MM / YY`; a first digit above 1 is a month below 10. */
export function formatExpiry(value: string): string {
  let digits = digitsOf(value);
  if (/^[2-9]/.test(digits)) digits = `0${digits}`;
  digits = digits.slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)} / ${digits.slice(2)}` : digits;
}

/** Whether the number has the length and the check digit (Luhn) of a card number. */
export function isCardNumber(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const digit = Number(digits[digits.length - 1 - i]);
    const doubled = i % 2 === 1 ? digit * 2 : digit;
    sum += doubled > 9 ? doubled - 9 : doubled;
  }
  return sum % 10 === 0;
}

/** Whether `MM / YY` is a real month that has not ended yet. */
export function isOpenExpiry(value: string, now: Date = new Date()): boolean {
  const digits = digitsOf(value);
  if (digits.length !== 4) return false;
  const month = Number(digits.slice(0, 2));
  const year = 2000 + Number(digits.slice(2));
  if (month < 1 || month > 12) return false;
  return new Date(year, month, 1) > now;
}

/** Text for a refused card; unknown provider reasons get the generic message. */
export function refusedMessage(reason: string, t: TFunction): string {
  return t(REFUSED_KEYS[reason] ?? 'paymentProviders.refused.default');
}

/** The method id of a simulated `method_setup` challenge, or null for another action. */
export function challengeMethodId(data: unknown): string | null {
  if (data == null || typeof data !== 'object') return null;
  const challenge = data as Record<string, unknown>;
  if (challenge['challenge'] !== 'method_setup') return null;
  const methodId = challenge['methodId'];
  return typeof methodId === 'string' && methodId !== '' ? methodId : null;
}
