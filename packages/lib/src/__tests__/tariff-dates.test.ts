// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { expect, it } from 'vitest';
import { dateInYear, yearlyOccurrences } from '../tariff-dates.js';

it('clamps 29 February to a common year', () => {
  expect(dateInYear(2027, '02-29')).toBe('2027-02-28');
  expect(dateInYear(2028, '02-29')).toBe('2028-02-29');
});

it('leaves out the occurrences that have ended', () => {
  expect(yearlyOccurrences({ startDate: '06-01', endDate: '08-31' }, '2026-08-31')).toEqual([
    { start: '2026-06-01', end: '2026-09-01' },
    { start: '2027-06-01', end: '2027-09-01' },
  ]);
  expect(yearlyOccurrences({ startDate: '06-01', endDate: '08-31' }, '2026-09-01')).toEqual([
    { start: '2027-06-01', end: '2027-09-01' },
  ]);
});

it('goes over new year', () => {
  expect(yearlyOccurrences({ startDate: '11-15', endDate: '02-29' }, '2027-01-10')).toEqual([
    { start: '2026-11-15', end: '2027-03-01' },
    { start: '2027-11-15', end: '2028-03-01' },
    { start: '2028-11-15', end: '2029-03-01' },
  ]);
});
