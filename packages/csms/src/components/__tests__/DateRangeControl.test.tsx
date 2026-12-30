// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, fireEvent, screen } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

import { DateRangeControl } from '../DateRangeControl';

afterEach(cleanup);

// Independent reimplementation of the preset window (today - N days through
// today, local calendar dates) so the test does not assert the component
// against its own helper.
function expectedRange(days: number): { from: string; to: string } {
  const fmt = (d: Date): string =>
    `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate(),
    ).padStart(2, '0')}`;
  const today = new Date();
  const start = new Date();
  start.setDate(today.getDate() - days);
  return { from: fmt(start), to: fmt(today) };
}

function getDateInputs(container: HTMLElement): HTMLInputElement[] {
  // The text fields of the two shared DateInput pickers.
  return [
    ...container.querySelectorAll('input[placeholder="common.datePicker.placeholder"]'),
  ] as HTMLInputElement[];
}

describe('DateRangeControl', () => {
  it('counts the preset, This Month and the last day in the time zone of the API', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      // 1 July in Auckland, still 30 June in New York, where the API counts.
      vi.setSystemTime(new Date('2026-06-30T20:00:00Z'));
      const onCustomChange = vi.fn();
      const { container } = render(
        <DateRangeControl
          days={7}
          timezone="America/New_York"
          from={null}
          to={null}
          maxRangeDays={90}
          onPresetChange={() => {}}
          onCustomChange={onCustomChange}
        />,
      );
      expect(getDateInputs(container).map((i) => i.value)).toEqual(['2026-06-23', '2026-06-30']);
      fireEvent.change(screen.getByRole('combobox', { name: 'common.dateRange' }), {
        target: { value: 'thisMonth' },
      });
      expect(onCustomChange).toHaveBeenLastCalledWith('2026-06-01', '2026-06-30');
    } finally {
      vi.useRealTimers();
    }
  });

  it('populates the date inputs with the preset-derived range', () => {
    const { container } = render(
      <DateRangeControl
        days={7}
        timezone="America/New_York"
        from={null}
        to={null}
        onPresetChange={() => {}}
        onCustomChange={() => {}}
      />,
    );
    const expected = expectedRange(7);
    const [start, end] = getDateInputs(container);
    expect(start?.value).toBe(expected.from);
    expect(end?.value).toBe(expected.to);
  });

  it('offers this month and last month, and names a range that is one of them', () => {
    const onCustomChange = vi.fn();
    const control = (from: string | null, to: string | null): React.JSX.Element => (
      <DateRangeControl
        days={30}
        timezone="America/New_York"
        from={from}
        to={to}
        onPresetChange={() => {}}
        onCustomChange={onCustomChange}
      />
    );
    const { rerender } = render(control(null, null));
    const select = screen.getByLabelText<HTMLSelectElement>('common.dateRange');
    fireEvent.change(select, { target: { value: 'lastMonth' } });
    const [from, to] = onCustomChange.mock.calls[0] as [string, string];
    expect(from).toMatch(/-01$/);
    // The day after the last month is the first of this one.
    const next = new Date(`${to}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const thisMonth = expectedRange(0).to.slice(0, 7);
    expect(next.toISOString().slice(0, 10)).toBe(`${thisMonth}-01`);
    expect(from.slice(0, 7)).toBe(to.slice(0, 7));
    rerender(control(from, to));
    expect(select.value).toBe('lastMonth');

    fireEvent.change(select, { target: { value: 'thisMonth' } });
    expect(onCustomChange).toHaveBeenLastCalledWith(`${thisMonth}-01`, expectedRange(0).to);
    rerender(control('2026-06-01', '2026-06-03'));
    expect(select.value).toBe('');
  });

  it('keeps an end before the start in the field with a message and asks for nothing', () => {
    const onCustomChange = vi.fn();
    const { container } = render(
      <DateRangeControl
        days={7}
        timezone="America/New_York"
        from="2026-06-10"
        to="2026-06-20"
        onPresetChange={() => {}}
        onCustomChange={onCustomChange}
      />,
    );
    const end = getDateInputs(container)[1] as HTMLInputElement;
    fireEvent.change(end, { target: { value: '2026-06-01' } });
    fireEvent.blur(end);
    expect(onCustomChange).not.toHaveBeenCalled();
    expect(screen.getByText('validation.endBeforeStart')).toBeTruthy();
    expect(getDateInputs(container)[1]?.value).toBe('2026-06-01');

    const start = getDateInputs(container)[0] as HTMLInputElement;
    fireEvent.change(start, { target: { value: '2026-05-20' } });
    fireEvent.blur(start);
    expect(onCustomChange).toHaveBeenLastCalledWith('2026-05-20', '2026-06-01');
    expect(screen.queryByText('validation.endBeforeStart')).toBeNull();
  });

  it('keeps a range the charts cannot show in the fields and says why', () => {
    const onCustomChange = vi.fn();
    const { container } = render(
      <DateRangeControl
        days={7}
        timezone="America/New_York"
        from="2026-06-10"
        to="2026-06-20"
        maxRangeDays={90}
        onPresetChange={() => {}}
        onCustomChange={onCustomChange}
      />,
    );
    const type = (index: number, value: string): void => {
      const field = getDateInputs(container)[index] as HTMLInputElement;
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    // 91 days, both included.
    type(0, '2026-03-22');
    expect(onCustomChange).not.toHaveBeenCalled();
    expect(screen.getByText('validation.rangeTooLong')).toBeTruthy();
    type(0, '2026-03-23');
    expect(onCustomChange).toHaveBeenLastCalledWith('2026-03-23', '2026-06-20');
    expect(screen.queryByText('validation.rangeTooLong')).toBeNull();

    onCustomChange.mockClear();
    // Each day has its own message, from the first one that is wrong.
    const invalid = (): (string | null)[] =>
      getDateInputs(container).map((field) => field.getAttribute('aria-invalid'));
    type(1, '2999-01-02');
    expect(onCustomChange).not.toHaveBeenCalled();
    expect(screen.getByText('common.endDate: validation.dayInFuture')).toBeTruthy();
    expect(screen.queryByText('common.startDate: validation.dayInFuture')).toBeNull();
    expect(invalid()[0]).not.toBe('true');
    expect(invalid()[1]).toBe('true');
    type(0, '2999-01-01');
    expect(onCustomChange).not.toHaveBeenCalled();
    expect(screen.getByText('common.startDate: validation.dayInFuture')).toBeTruthy();
    expect(screen.getByText('common.endDate: validation.dayInFuture')).toBeTruthy();
    type(1, '2026-06-20');
    expect(screen.queryByText('common.endDate: validation.dayInFuture')).toBeNull();
  });

  it('shows custom dates when set', () => {
    const { container } = render(
      <DateRangeControl
        days={7}
        timezone="America/New_York"
        from="2026-06-01"
        to="2026-06-03"
        onPresetChange={() => {}}
        onCustomChange={() => {}}
      />,
    );
    const [start, end] = getDateInputs(container);
    expect(start?.value).toBe('2026-06-01');
    expect(end?.value).toBe('2026-06-03');
  });

  it('switches to a custom range keeping the derived end date when start is edited', () => {
    const onCustomChange = vi.fn();
    const { container } = render(
      <DateRangeControl
        days={7}
        timezone="America/New_York"
        from={null}
        to={null}
        onPresetChange={() => {}}
        onCustomChange={onCustomChange}
      />,
    );
    const [start] = getDateInputs(container);
    if (start == null) throw new Error('start input missing');
    fireEvent.change(start, { target: { value: '2026-06-01' } });
    expect(onCustomChange).toHaveBeenCalledWith('2026-06-01', expectedRange(7).to);
  });

  it('applies minDate and maxDate bounds', () => {
    render(
      <DateRangeControl
        days={7}
        timezone="America/New_York"
        from="2026-01-01"
        to="2026-06-06"
        onPresetChange={() => {}}
        onCustomChange={() => {}}
        minDate="2026-01-01"
        maxDate="2026-06-06"
      />,
    );
    const button = (name: string): HTMLButtonElement =>
      screen.getByRole<HTMLButtonElement>('button', { name });
    fireEvent.click(button('common.startDate common.datePicker.open'));
    expect(button('common.datePicker.previousMonth').disabled).toBe(true);
    fireEvent.click(button('common.startDate common.datePicker.open'));
    fireEvent.click(button('common.endDate common.datePicker.open'));
    expect(button('common.datePicker.nextMonth').disabled).toBe(true);
  });

  it('keeps the preset and both days on one row at phone width', () => {
    const { container } = render(
      <DateRangeControl
        days={30}
        timezone="America/New_York"
        from="2026-10-20"
        to="2026-11-19"
        onPresetChange={() => {}}
        onCustomChange={() => {}}
      />,
    );
    const root = screen.getByTestId('date-range-control');
    // No wrap below sm: a wrap put the three parts on three phone rows.
    const baseClasses = (el: Element): string[] =>
      (el.getAttribute('class') ?? '').split(' ').filter((c) => !c.includes(':'));
    for (const el of [root, ...root.querySelectorAll('*')]) {
      expect(baseClasses(el)).not.toContain('flex-wrap');
    }
    expect(root.className.split(' ')).toContain('w-full');
    // The days show in the short form below sm, full in the field.
    expect(screen.getAllByTestId('date-input-short').map((s) => s.className)).toEqual([
      expect.stringContaining('sm:hidden'),
      expect.stringContaining('sm:hidden'),
    ]);
    expect(getDateInputs(container).map((i) => i.value)).toEqual(['2026-10-20', '2026-11-19']);
    // The preset is as wide as its picked range and the calendar button narrow, so the button
    // never covers the end of a short day.
    expect(screen.getByRole('combobox').className).toContain('max-sm:field-sizing-content');
    for (const open of screen.getAllByRole('button', { name: /datePicker\.open/ })) {
      expect(open.className.split(' ')).toContain('max-sm:px-1');
      expect(open.querySelector('svg')?.getAttribute('class')).toContain('max-sm:size-3.5');
    }
    // "To" only from sm; the inputs carry their own labels.
    expect(screen.getByText('dashboard.to').className.split(' ')).toEqual(
      expect.arrayContaining(['hidden', 'sm:inline']),
    );
  });

  it('wraps from sm instead of overflowing a half-width Dashboard card', () => {
    render(
      <DateRangeControl
        days={30}
        timezone="America/New_York"
        from={null}
        to={null}
        onPresetChange={() => {}}
        onCustomChange={() => {}}
      />,
    );
    const classes = screen.getByTestId('date-range-control').className.split(' ');
    expect(classes).toContain('sm:flex-wrap');
    expect(classes).not.toContain('flex-wrap');
  });

  describe('without presets', () => {
    it('renders two days in one row with no preset select and links the calendars', () => {
      const onFromChange = vi.fn();
      const onToChange = vi.fn();
      const { container } = render(
        <DateRangeControl
          from="2026-06-01"
          to="2026-06-10"
          maxDate="2026-06-30"
          onFromChange={onFromChange}
          onToChange={onToChange}
        />,
      );
      expect(screen.queryByRole('combobox', { name: 'common.dateRange' })).toBeNull();
      const [start, end] = getDateInputs(container);
      if (start == null || end == null) throw new Error('date inputs missing');
      expect(start.value).toBe('2026-06-01');
      expect(end.value).toBe('2026-06-10');
      fireEvent.change(start, { target: { value: '2026-06-02' } });
      expect(onFromChange).toHaveBeenCalledWith('2026-06-02');
      fireEvent.change(end, { target: { value: '2026-06-12' } });
      expect(onToChange).toHaveBeenCalledWith('2026-06-12');
      // From offers nothing after To, To nothing before From or after maxDate.
      expect(start.getAttribute('data-max')).toBe('2026-06-10');
      expect(end.getAttribute('data-min')).toBe('2026-06-01');
      expect(end.getAttribute('data-max')).toBe('2026-06-30');
      expect(screen.getByTestId('date-range-control').className).toContain('sm:w-auto');
      // A fixed day width: an automatic one ran out of a half-width chart card.
      expect(screen.getByTestId('date-range-control').innerHTML).toContain('sm:w-36');
    });

    it('links the two calendars in the fields layout too', () => {
      const { container } = render(
        <DateRangeControl
          layout="fields"
          from="2026-06-01"
          to="2026-06-10"
          minDate="2026-05-01"
          maxDate="2026-06-30"
          onFromChange={() => {}}
          onToChange={() => {}}
        />,
      );
      const [start, end] = getDateInputs(container);
      expect(start?.getAttribute('data-min')).toBe('2026-05-01');
      expect(start?.getAttribute('data-max')).toBe('2026-06-10');
      expect(end?.getAttribute('data-min')).toBe('2026-06-01');
      expect(end?.getAttribute('data-max')).toBe('2026-06-30');
    });

    it('accepts open ends', () => {
      const { container } = render(
        <DateRangeControl from="" to="" onFromChange={() => {}} onToChange={() => {}} />,
      );
      expect(getDateInputs(container).map((i) => i.value)).toEqual(['', '']);
    });

    it('fills the row at every width with fullWidth', () => {
      const { container } = render(
        <DateRangeControl
          fullWidth
          from="2026-06-01"
          to="2026-06-10"
          onFromChange={() => {}}
          onToChange={() => {}}
        />,
      );
      const root = screen.getByTestId('date-range-control');
      expect(root.className.split(' ')).toContain('w-full');
      expect(root.className).not.toContain('sm:w-auto');
      expect(container.innerHTML).not.toContain('sm:flex-none');
    });
  });

  describe('fields layout', () => {
    it('labels both days, names their ids and links the bounds', () => {
      render(
        <DateRangeControl
          layout="fields"
          id="report"
          labels={{ from: 'Start', to: 'End' }}
          from="2026-06-01"
          to="2026-06-10"
          minDate="2026-01-01"
          maxDate="2026-12-31"
          onFromChange={() => {}}
          onToChange={() => {}}
        />,
      );
      const start = screen.getByLabelText<HTMLInputElement>('Start');
      const end = screen.getByLabelText<HTMLInputElement>('End');
      expect(start.id).toBe('report-from');
      // The visible label names the field; no second name.
      expect(start.getAttribute('aria-label')).toBeNull();
      expect(end.id).toBe('report-to');
      expect(start.value).toBe('2026-06-01');
      expect(end.value).toBe('2026-06-10');
      expect(start.getAttribute('data-min')).toBe('2026-01-01');
      expect(start.getAttribute('data-max')).toBe('2026-06-10');
      expect(end.getAttribute('data-min')).toBe('2026-06-01');
      expect(end.getAttribute('data-max')).toBe('2026-12-31');
      expect(screen.queryByTestId('date-range-control')).toBeNull();
    });

    it('defaults the labels to From and To and clears both days', () => {
      const onClear = vi.fn();
      const { rerender } = render(
        <DateRangeControl
          layout="fields"
          from=""
          to=""
          onFromChange={() => {}}
          onToChange={() => {}}
          onClear={onClear}
        />,
      );
      expect(screen.getByLabelText('common.from')).toBeDefined();
      expect(screen.getByLabelText('common.to')).toBeDefined();
      expect(screen.queryByText('common.clearDates')).toBeNull();
      rerender(
        <DateRangeControl
          layout="fields"
          from="2026-06-01"
          to=""
          onFromChange={() => {}}
          onToChange={() => {}}
          onClear={onClear}
        />,
      );
      fireEvent.click(screen.getByText('common.clearDates'));
      expect(onClear).toHaveBeenCalledTimes(1);
    });

    it('shows the error under its day and marks it invalid', () => {
      render(
        <DateRangeControl
          layout="fields"
          from="2026-06-10"
          to="2026-06-01"
          errors={{ to: 'End before start' }}
          invalid={{ from: true }}
          inputClassName="w-40"
          onFromChange={() => {}}
          onToChange={() => {}}
        />,
      );
      expect(screen.getByText('End before start').className).toContain('text-destructive');
      expect(screen.getByLabelText('common.to').getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByLabelText('common.from').getAttribute('aria-invalid')).toBe('true');
      const described = screen.getByLabelText('common.to').getAttribute('aria-describedby') ?? '';
      expect(document.getElementById(described)?.textContent).toBe('End before start');
    });
  });
});
