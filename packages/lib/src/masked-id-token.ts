// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

const MASK = '••••';

/**
 * The number of an RFID card (or another token) for a reader who only has to tell the cards
 * apart: its last four characters. The number alone starts charging, and a notice lies in
 * inboxes and on lock screens. A number of four characters or fewer shows none of them, and
 * a masked number stays as it is.
 */
export function maskedIdToken(idToken: string): string {
  return idToken.length <= MASK.length ? MASK : `${MASK}${idToken.slice(-4)}`;
}

/** Every name a token number has in a notice or an OCPP message. */
const TOKEN_NUMBER_KEYS = new Set([
  'idToken',
  'additionalIdToken',
  'groupIdToken',
  'masterPassGroupId',
  'idTag',
  'parentIdTag',
]);

function masked(value: unknown, isNumber: boolean): unknown {
  if (typeof value === 'string') return isNumber && value !== '' ? maskedIdToken(value) : value;
  if (Array.isArray(value)) return value.map((item) => masked(item, isNumber));
  if (value == null || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, masked(item, TOKEN_NUMBER_KEYS.has(key))]),
  );
}

/**
 * The variables of a notice with every token number masked, at any depth. The dispatchers
 * apply it, so no template, own template of the operator or missing one can show a number.
 */
export function maskTokenNumbers(variables: Record<string, unknown>): Record<string, unknown> {
  return masked(variables, false) as Record<string, unknown>;
}
