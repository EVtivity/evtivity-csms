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
      days: 'validation.dayRequired',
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
    ).toEqual({ startDate: 'validation.monthDayFormat' });
    expect(restrictionErrors('energy', { ...fields, thresholdKwh: '0' })).toEqual({
      thresholdKwh: 'validation.aboveZero',
    });
    expect(restrictionErrors('time', { ...fields, startTime: '25:00', endTime: '20:00' })).toEqual({
      startTime: 'validation.timeFormat',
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

  it('refuses a window that ends when it starts, as the API does', () => {
    const same = { ...fields, startTime: '16:00', endTime: '16:00' };
    expect(restrictionErrors('time', same)).toEqual({ endTime: 'validation.timesDiffer' });
    expect(restrictionErrors('dayTime', { ...same, days: [1] })).toEqual({
      endTime: 'validation.timesDiffer',
    });
    expect(restrictionErrors('dayTime', { ...same, days: [1], allDay: true })).toEqual({});
    expect(restrictionErrors('time', { ...same, endTime: '16:01' })).toEqual({});
  });

  it('says that the month comes first when day and month are swapped', () => {
    expect(
      restrictionErrors('seasonal', { ...fields, startDate: '31-05', endDate: '30-09' }),
    ).toEqual({
      startDate: 'validation.monthDayFormat',
      endDate: 'validation.monthDayFormat',
    });
  });

  it('refuses a season day that no year has, and takes 29 February', () => {
    for (const day of ['02-30', '04-31', '11-31', '02-00']) {
      expect(restrictionErrors('seasonal', { ...fields, startDate: day, endDate: day })).toEqual({
        startDate: 'validation.dayMissing',
        endDate: 'validation.dayMissing',
      });
    }
    expect(
      restrictionErrors('seasonal', { ...fields, startDate: '02-29', endDate: '12-31' }),
    ).toEqual({});
  });
});
