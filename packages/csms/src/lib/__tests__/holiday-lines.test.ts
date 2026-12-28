// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { parseHolidayLines } from '../holiday-lines';

it('takes a space, a comma or a semicolon after the date and skips empty lines', () => {
  expect(
    parseHolidayLines('2027-01-01 New Year\n\n2027-05-01, Labor Day\n2027-12-25;Christmas\n'),
  ).toEqual({
    holidays: [
      { date: '2027-01-01', name: 'New Year' },
      { date: '2027-05-01', name: 'Labor Day' },
      { date: '2027-12-25', name: 'Christmas' },
    ],
    wrongLine: null,
  });
});

// A line it could not read was left out without a word.
it.each(['2027-13-40 Wrong day', '2027-02-30 Wrong day', '2027-01-01', '01.01.2027 New Year'])(
  'names the line "%s" and adds none',
  (line) => {
    expect(parseHolidayLines(`2027-01-01 New Year\n${line}`)).toEqual({
      holidays: [],
      wrongLine: { number: 2, text: line },
    });
  },
);
