// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { tooManyRowsMessage } from '../csv-parse.js';
import { apiFieldErrors, fieldRefusal } from '../api-field-errors.js';
import { DISPLAY_LABEL_PATTERN } from '../display-label.js';

describe('apiFieldErrors', () => {
  it('reads the details map and the single field of a refusal', () => {
    expect(apiFieldErrors({ details: { email: 'bad', count: 3 } })).toEqual({ email: 'bad' });
    expect(apiFieldErrors({ error: 'The unit name must not be empty', field: 'name' })).toEqual({
      name: 'The unit name must not be empty',
    });
  });

  it('takes a field named in the details with the sentence of the reply', () => {
    expect(
      apiFieldErrors({ error: 'This value cannot be added', details: { field: 'idToken' } }),
    ).toEqual({ idToken: 'This value cannot be added' });
  });

  it('names no field for another body', () => {
    for (const body of [null, 'x', [], {}, { details: ['a'] }, { details: null }]) {
      expect(apiFieldErrors(body)).toEqual({});
    }
  });
});

describe('fieldRefusal', () => {
  it('maps the reasons of the schema validator', () => {
    const cases: Array<[string, unknown]> = [
      ["must have required property 'name'", { key: 'required', values: {} }],
      ['must match format "email"', { key: 'email', values: {} }],
      ['must match format "uri"', { key: 'invalidUrl', values: {} }],
      ['must NOT have fewer than 1 characters', { key: 'required', values: {} }],
      ['must NOT have fewer than 8 characters', { key: 'minLength', values: { min: 8 } }],
      ['must NOT have more than 255 characters', { key: 'maxLength', values: { max: 255 } }],
      ['must NOT have fewer than 1 items', { key: 'minItems', values: { min: 1 } }],
      ['must NOT have more than 20 items', { key: 'maxItems', values: { max: 20 } }],
      [tooManyRowsMessage(2000), { key: 'maxItems', values: { max: 2000 } }],
      ['must be >= -90', { key: 'min', values: { min: -90 } }],
      ['must be <= 90.5', { key: 'max', values: { max: 90.5 } }],
      ['must be number', { key: 'invalidNumber', values: {} }],
      ['must be integer', { key: 'wholeNumber', values: {} }],
      ['must be equal to one of the allowed values', { key: 'selectRequired', values: {} }],
    ];
    const invisible = { key: 'invisibleCharacters', values: {} };
    cases.push(
      [`must match pattern "${DISPLAY_LABEL_PATTERN.source}"`, invisible],
      ['Must not contain control or invisible format characters', invisible],
      ['The label must not contain control or invisible format characters', invisible],
      ['must match pattern "^[a-z]+$"', { key: 'invalidValue', values: {} }],
    );
    for (const [message, refusal] of cases) expect(fieldRefusal(message), message).toEqual(refusal);
    expect(fieldRefusal('Invalid IANA timezone')).toBeNull();
  });
});
