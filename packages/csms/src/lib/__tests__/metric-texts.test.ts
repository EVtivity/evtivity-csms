// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { describe, expect, it } from 'vitest';
import { formatDowntime, sessionSuccessText } from '../formatting';
import { quarterProblem } from '../report-quarter';

describe('formatDowntime', () => {
  it('shows seconds under one minute and nothing only for no downtime', () => {
    expect(formatDowntime(0.4)).toBe('24s');
    expect(formatDowntime(0.001)).toBe('1s');
    expect(formatDowntime(0)).toBe('0m');
    expect(formatDowntime(61.4)).toBe('1h 1m');
  });
});

describe('sessionSuccessText', () => {
  it('claims no success while no session has ended', () => {
    expect(sessionSuccessText({ sessionSuccessPercent: 100, endedSessions: 0 }, '-')).toBe('-');
    expect(sessionSuccessText({ sessionSuccessPercent: 0, endedSessions: 2 }, '-')).toBe('0%');
    expect(sessionSuccessText({ sessionSuccessPercent: 100, endedSessions: 2 }, '-')).toBe('100%');
  });
});

describe('quarterProblem', () => {
  it('takes a quarter that has begun, and names what is wrong with another', () => {
    const now = new Date(2026, 11, 24);
    expect(quarterProblem('4', '2026', now)).toBeNull();
    expect(quarterProblem('1', '2027', now)).toBe('nevi.quarterNotBegun');
    expect(quarterProblem('1', '', now)).toBe('validation.required');
    for (const year of ['20', '1999', '2020.5']) {
      expect(quarterProblem('1', year, now)).toBe('validation.wholeNumberRange');
    }
  });
});
