// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, it, expect } from 'vitest';
import { templateStateProblem } from '../lib/charging-profile-template-rules.js';
import type { TemplateState } from '../lib/charging-profile-template-rules.js';

const valid: TemplateState = {
  ocppVersion: '2.1',
  profilePurpose: 'ChargingStationMaxProfile',
  profileKind: 'Absolute',
  recurrencyKind: null,
  schedulePeriods: [
    { startPeriod: 0, limit: 11000 },
    { startPeriod: 3600, limit: 7000 },
  ],
  startSchedule: '2026-10-13T00:00:00.000Z',
  validFrom: null,
  validTo: null,
};

describe('templateStateProblem', () => {
  it('accepts a valid template', () => {
    expect(templateStateProblem(valid)).toBeNull();
    expect(
      templateStateProblem({ ...valid, profileKind: 'Recurring', recurrencyKind: 'Daily' }),
    ).toBeNull();
  });

  it('refuses a purpose OCPP 1.6 does not have', () => {
    expect(
      templateStateProblem({ ...valid, ocppVersion: '1.6', profilePurpose: 'PriorityCharging' })
        ?.message,
    ).toMatch(/not available in OCPP 1.6/);
    expect(templateStateProblem({ ...valid, ocppVersion: '1.6' })).toBeNull();
  });

  it('takes 1024 time slots and refuses one more', () => {
    const slots = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ startPeriod: i * 60, limit: 7000 }));
    expect(templateStateProblem({ ...valid, schedulePeriods: slots(1024) })).toBeNull();
    expect(templateStateProblem({ ...valid, schedulePeriods: slots(1025) })).toEqual({
      field: 'schedulePeriods',
      message: 'At most 1024 schedule periods are allowed',
    });
  });

  it('requires startSchedule for Absolute and Recurring profiles (K01.FR.40)', () => {
    expect(templateStateProblem({ ...valid, startSchedule: null })?.message).toMatch(
      /startSchedule/,
    );
    expect(
      templateStateProblem({
        ...valid,
        profileKind: 'Recurring',
        recurrencyKind: 'Daily',
        startSchedule: null,
      })?.message,
    ).toMatch(/startSchedule/);
  });

  it('requires recurrencyKind for a Recurring profile', () => {
    expect(templateStateProblem({ ...valid, profileKind: 'Recurring' })?.message).toMatch(
      /recurrencyKind/,
    );
  });

  it('requires the first period at 0 and strictly ascending periods (K01.FR.31)', () => {
    expect(
      templateStateProblem({ ...valid, schedulePeriods: [{ startPeriod: 60, limit: 1 }] })?.message,
    ).toMatch(/start at 0/);
    expect(
      templateStateProblem({
        ...valid,
        schedulePeriods: [
          { startPeriod: 0, limit: 1 },
          { startPeriod: 0, limit: 2 },
        ],
      })?.message,
    ).toMatch(/strictly increasing/);
    expect(templateStateProblem({ ...valid, schedulePeriods: [] })?.message).toMatch(
      /At least one/,
    );
  });

  it('refuses a duration below 0 and names the field', () => {
    expect(templateStateProblem({ ...valid, duration: -5 })).toEqual({
      field: 'duration',
      message: 'duration must not be negative',
    });
    // 0 was stored by earlier versions: the push leaves it out.
    expect(templateStateProblem({ ...valid, duration: 0 })).toBeNull();
    expect(templateStateProblem({ ...valid, duration: 86400 })).toBeNull();
  });

  it('takes a limit below 0 on OCPP 2.1 only', () => {
    const discharging = { ...valid, schedulePeriods: [{ startPeriod: 0, limit: -1000 }] };
    expect(templateStateProblem(discharging)).toBeNull();
    expect(templateStateProblem({ ...discharging, ocppVersion: '1.6' })).toEqual({
      field: 'schedulePeriods',
      message: 'A limit below 0 is not available in OCPP 1.6',
    });
  });

  it('requires validFrom before validTo', () => {
    expect(
      templateStateProblem({
        ...valid,
        validFrom: new Date('2026-12-01T00:00:00Z'),
        validTo: '2026-01-01T00:00:00Z',
      })?.message,
    ).toMatch(/validFrom/);
  });
});
