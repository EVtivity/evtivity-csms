// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
// The user's day is ahead of the company's, where the API counts.
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'Pacific/Auckland' }));
vi.mock('@/hooks/use-company-timezone', () => ({ useCompanyTimezone: () => 'America/New_York' }));

import { useDateRange } from '../useDateRange';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-06-11T02:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useDateRange', () => {
  it('starts on the preset number of days, its range ending today', () => {
    const { result } = renderHook(() => useDateRange(30));
    expect(result.current.days).toBe(30);
    expect(result.current.dateQuery).toBe('days=30');
    expect(result.current.effectiveFrom).toBe('2026-05-11');
    expect(result.current.effectiveTo).toBe('2026-06-10');
  });

  it('counts in the time zone of the caller when its API uses another one, such as a site', () => {
    const { result } = renderHook(() => useDateRange(7, 'Asia/Tokyo'));
    expect(result.current.timezone).toBe('Asia/Tokyo');
    expect(result.current.effectiveTo).toBe('2026-06-11');
  });

  it('queries a custom range by its dates, and a preset clears it again', () => {
    const { result } = renderHook(() => useDateRange());
    expect(result.current.days).toBe(7);
    act(() => {
      result.current.handleCustom('2026-01-01', '2026-01-31');
    });
    expect(result.current.dateQuery).toBe('from=2026-01-01&to=2026-01-31');
    expect(result.current.effectiveFrom).toBe('2026-01-01');
    expect(result.current.effectiveTo).toBe('2026-01-31');
    act(() => {
      result.current.handlePreset(90);
    });
    expect(result.current.customFrom).toBeNull();
    expect(result.current.customTo).toBeNull();
    expect(result.current.dateQuery).toBe('days=90');
    expect(result.current.effectiveFrom).toBe('2026-03-12');
  });
});
