// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';

/**
 * One field shows one message. A number, date or time field names what is wrong with the typed
 * text itself, and `FormField` shows that in place of its `error`. A `FieldError` drawn by hand in
 * the same row stood below it as a second message ("Enter a valid number" under "Enter a number
 * without a minus sign."). The form's own message goes into `error`.
 */

const SOURCES = import.meta.glob<string>(['../../**/*.tsx', '!**/__tests__/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

function rowsWithTwoMessages(source: string): number {
  return [...source.matchAll(/<FormField\b[\s\S]*?<\/FormField>/g)].filter(
    ([row]) =>
      row.includes('<FieldError') &&
      /<(?:Decimal|Date|DateTime|Time)Input\b|type="number"/.test(row),
  ).length;
}

describe('the message of a field', () => {
  it('is the only one in its row', () => {
    const offenders = Object.entries(SOURCES)
      .filter(([, source]) => rowsWithTwoMessages(source) > 0)
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('finds a second one', () => {
    const row = '<FormField id="a"><DecimalInput /><FieldError>x</FieldError></FormField>';
    expect(rowsWithTwoMessages(row)).toBe(1);
    expect(rowsWithTwoMessages('<FormField error="x"><DecimalInput /></FormField>')).toBe(0);
  });
});
