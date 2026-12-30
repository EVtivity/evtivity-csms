// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { BrowserRouter } from 'react-router';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'America/New_York' }));

import { useUrlDateRange } from '../use-url-date-range';
import { dayRangeApiParams, validDay } from '@/lib/date-range';
import { DateRangeControl } from '@/components/DateRangeControl';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('day helpers', () => {
  it('accepts real calendar days only', () => {
    expect(validDay('2026-10-05')).toBe('2026-10-05');
    expect(validDay('2026-13-05')).toBe('');
    expect(validDay('yesterday')).toBe('');
    expect(validDay(null)).toBe('');
  });

  it('sends the start of from and the end of to', () => {
    expect(dayRangeApiParams('2026-10-01', '2026-10-02', 'Europe/Berlin')).toEqual({
      from: '2026-09-30T22:00:00.000Z',
      to: '2026-10-02T21:59:59.999Z',
    });
    expect(dayRangeApiParams('', '', 'UTC')).toEqual({});
  });
});

describe('useUrlDateRange', () => {
  it('keeps the range in the URL next to the other params', () => {
    window.history.replaceState(null, '', '/logs?tab=api');
    const { result } = renderHook(() => useUrlDateRange(), { wrapper: BrowserRouter });
    act(() => {
      result.current.setFrom('2026-10-01');
    });
    act(() => {
      result.current.setTo('2026-10-03');
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get('tab')).toBe('api');
    expect(params.get('from')).toBe('2026-10-01');
    expect(params.get('to')).toBe('2026-10-03');
    expect(result.current.apiParams['from']).toBe('2026-10-01T04:00:00.000Z');
    expect(result.current.dayParams).toEqual({
      fromDay: '2026-10-01',
      toDay: '2026-10-03',
      timeZone: 'America/New_York',
    });
    act(() => {
      result.current.clear();
    });
    expect(window.location.search).toBe('?tab=api');
    expect(result.current.dayParams).toEqual({});
  });
});

describe('a filter whose last day is before its first', () => {
  function Filter(): React.JSX.Element {
    const range = useUrlDateRange();
    return (
      <>
        <DateRangeControl
          layout="fields"
          filter
          id="range"
          from={range.from}
          to={range.to}
          onFromChange={range.setFrom}
          onToChange={range.setTo}
          onClear={range.clear}
        />
        <output>{JSON.stringify(range.dayParams)}</output>
      </>
    );
  }
  const type = (label: string, day: string): void => {
    fireEvent.change(screen.getByLabelText(label), { target: { value: day } });
  };

  it('says so, keeps the typed day and asks for nothing until the order is right', () => {
    render(<Filter />, { wrapper: BrowserRouter });
    type('common.from', '2026-12-27');
    type('common.to', '2026-12-26');
    expect(screen.getByText('validation.endBeforeStart')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('common.to').value).toBe('2026-12-26');
    expect(window.location.search).toBe('?from=2026-12-27');
    type('common.from', '2026-12-25');
    expect(screen.queryByText('validation.endBeforeStart')).toBeNull();
    expect(window.location.search).toBe('?from=2026-12-25&to=2026-12-26');
  });

  it('forgets the wrong day with Clear Dates', () => {
    render(<Filter />, { wrapper: BrowserRouter });
    type('common.from', '2026-12-27');
    type('common.to', '2026-12-26');
    fireEvent.click(screen.getByText('common.clearDates'));
    expect(screen.getByLabelText<HTMLInputElement>('common.to').value).toBe('');
    expect(screen.queryByText('validation.endBeforeStart')).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('loads an address with a wrong order without its last day', () => {
    window.history.replaceState(null, '', '/?from=2026-12-27&to=2026-12-26');
    const { result } = renderHook(() => useUrlDateRange(), { wrapper: BrowserRouter });
    expect(result.current.dayParams).toEqual({
      fromDay: '2026-12-27',
      timeZone: 'America/New_York',
    });
  });
});

describe('log date range filter (DateRangeControl fields)', () => {
  function Harness(): React.JSX.Element {
    const range = useUrlDateRange();
    return (
      <DateRangeControl
        layout="fields"
        from={range.from}
        to={range.to}
        onFromChange={range.setFrom}
        onToChange={range.setTo}
        onClear={range.clear}
      />
    );
  }

  it('limits To to days on or after From and clears both', () => {
    window.history.replaceState(null, '', '/logs?from=2026-10-01');
    render(
      <BrowserRouter>
        <Harness />
      </BrowserRouter>,
    );
    const to = screen.getByLabelText('common.to');
    expect(to.getAttribute('data-min')).toBe('2026-10-01');
    fireEvent.change(to, { target: { value: '2026-10-04' } });
    expect(screen.getByLabelText('common.from').getAttribute('data-max')).toBe('2026-10-04');
    fireEvent.click(screen.getByText('common.clearDates'));
    expect(window.location.search).toBe('');
    expect(screen.queryByText('common.clearDates')).toBeNull();
  });
});
