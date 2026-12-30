// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

/**
 * The fields an API reply refused, and why, for the forms of the dashboard and
 * the driver portal. Browser-safe: import it via `@evtivity/lib/api-field-errors`.
 */

import { DISPLAY_LABEL_PATTERN } from './display-label.js';

/**
 * The refused fields of an error reply body with the server's reason:
 * `details` (`{ email: 'must match format "email"' }`), and the single `field` the reply or
 * its `details` names, with the sentence of the reply. Empty when the reply names none.
 */
export function apiFieldErrors(body: unknown): Record<string, string> {
  if (body == null || typeof body !== 'object' || Array.isArray(body)) return {};
  const { details, field, error } = body as Record<string, unknown>;
  const out: Record<string, string> = {};
  if (typeof field === 'string' && field !== '') {
    out[field] = typeof error === 'string' ? error : '';
  }
  if (details != null && typeof details === 'object' && !Array.isArray(details)) {
    const named = (details as Record<string, unknown>)['field'];
    // `details: { field: 'idToken' }` names the field; the reason is the sentence of the reply.
    const namesField = typeof named === 'string' && /^[A-Za-z][\w.]*$/.test(named);
    if (namesField) out[named] = typeof error === 'string' ? error : '';
    for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
      if (key === 'field' && namesField) continue;
      if (typeof value === 'string') out[key] = value;
    }
  }
  return out;
}

/** A refusal as a message key of the `validation` texts and its values. */
export interface FieldRefusal {
  key:
    | 'required'
    | 'email'
    | 'invalidUrl'
    | 'minLength'
    | 'maxLength'
    | 'minItems'
    | 'maxItems'
    | 'min'
    | 'max'
    | 'invalidNumber'
    | 'wholeNumber'
    | 'selectRequired'
    | 'invisibleCharacters'
    | 'invalidValue';
  values: Record<string, number>;
}

/** The schema validator prints the whole pattern, which says nothing to a person. */
const LABEL_PATTERN_MESSAGE = `must match pattern "${DISPLAY_LABEL_PATTERN.source}"`;

const NUMBER = '(-?\\d+(?:\\.\\d+)?)';
const RULES: Array<[RegExp, (n: number) => FieldRefusal]> = [
  [/^must have required property/, () => ({ key: 'required', values: {} })],
  [/^must match format "email"/, () => ({ key: 'email', values: {} })],
  [/^must match format "(?:uri|url)"/, () => ({ key: 'invalidUrl', values: {} })],
  [
    new RegExp(`^must NOT have fewer than ${NUMBER} characters`),
    (n) => (n <= 1 ? { key: 'required', values: {} } : { key: 'minLength', values: { min: n } }),
  ],
  [
    new RegExp(`^must NOT have more than ${NUMBER} characters`),
    (n) => ({ key: 'maxLength', values: { max: n } }),
  ],
  [
    new RegExp(`^must NOT have fewer than ${NUMBER} items`),
    (n) => ({ key: 'minItems', values: { min: n } }),
  ],
  [
    new RegExp(`^must NOT have more than ${NUMBER} items`),
    (n) => ({ key: 'maxItems', values: { max: n } }),
  ],
  [
    new RegExp(`^A CSV import takes at most ${NUMBER} rows`),
    (n) => ({ key: 'maxItems', values: { max: n } }),
  ],
  [new RegExp(`^must be >= ${NUMBER}`), (n) => ({ key: 'min', values: { min: n } })],
  [new RegExp(`^must be <= ${NUMBER}`), (n) => ({ key: 'max', values: { max: n } })],
  [/^must be number/, () => ({ key: 'invalidNumber', values: {} })],
  [/^must be integer/, () => ({ key: 'wholeNumber', values: {} })],
  [/^must match pattern/, () => ({ key: 'invalidValue', values: {} })],
  [/^must be equal to one of the allowed values/, () => ({ key: 'selectRequired', values: {} })],
];

/** The schema validator's English reason as a translatable refusal, or null for another text. */
export function fieldRefusal(message: string): FieldRefusal | null {
  // One text for the one rule of every display label, from the schema or from the route.
  if (
    message.startsWith(LABEL_PATTERN_MESSAGE) ||
    /must not contain control or invisible format characters/i.test(message)
  ) {
    return { key: 'invisibleCharacters', values: {} };
  }
  for (const [pattern, build] of RULES) {
    const match = pattern.exec(message);
    if (match != null) return build(Number(match[1] ?? 0));
  }
  return null;
}
