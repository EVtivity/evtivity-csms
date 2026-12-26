// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import {
  buildRestrictions,
  EMPTY_RESTRICTION_FIELDS,
  restrictionErrors,
  restrictionFieldsOf,
  type TariffRestrictions,
} from '../tariff-restrictions';

const fields = EMPTY_RESTRICTION_FIELDS;

describe('restrictionErrors', () => {
  it('names each empty field of the tariff type', () => {
    expect(restrictionErrors('time', { ...fields, startTime: '08:00' })).toEqual({
      endTime: 'validation.required',
    });
    expect(restrictionErrors('dayTime', fields)).toEqual({
      startTime: 'validation.required',
      endTime: 'validation.required',
      days: 'validation.selectRequired',
    });
    expect(restrictionErrors('dayTime', { ...fields, allDay: true, days: [1] })).toEqual({});
    expect(restrictionErrors('seasonal', fields)).toEqual({
      startDate: 'validation.required',
      endDate: 'validation.required',
    });
    expect(restrictionErrors('energy', fields)).toEqual({ thresholdKwh: 'validation.required' });
    expect(restrictionErrors('default', fields)).toEqual({});
    expect(restrictionErrors('holiday', fields)).toEqual({});
  });

  it('refuses a date that is not MM-DD and a threshold of 0', () => {
    expect(
      restrictionErrors('seasonal', { ...fields, startDate: '24.12.', endDate: '12-31' }),
    ).toEqual({ startDate: 'validation.invalidValue' });
    expect(restrictionErrors('energy', { ...fields, thresholdKwh: '0' })).toEqual({
      thresholdKwh: 'validation.invalidValue',
    });
  });
});

describe('restrictionFieldsOf', () => {
  it.each<[Parameters<typeof buildRestrictions>[0], TariffRestrictions]>([
    ['time', { timeRange: { startTime: '08:00', endTime: '20:00' } }],
    ['dayTime', { daysOfWeek: [0, 6] }],
    ['dayTime', { daysOfWeek: [1], timeRange: { startTime: '08:00', endTime: '20:00' } }],
    ['seasonal', { dateRange: { startDate: '06-01', endDate: '08-31' } }],
    ['energy', { energyThresholdKwh: 50 }],
  ])('fills the form so a save sends the same %s restriction', (type, stored) => {
    const filled = restrictionFieldsOf(stored);
    expect(restrictionErrors(type, filled)).toEqual({});
    expect(buildRestrictions(type, filled)).toEqual(stored);
  });
});
