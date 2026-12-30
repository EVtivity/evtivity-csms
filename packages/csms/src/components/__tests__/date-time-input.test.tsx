// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The shared date and time pickers: the date field and hour and minute
// selects that replace the browser's datetime-local and time pickers.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('@/lib/timezone', () => ({ useUserTimezone: () => 'America/New_York' }));

import { DateTimeInput, splitDateTime } from '../ui/date-time-input';
import { TimeInput, hourLabel, joinTime, splitTime } from '../ui/time-input';
import { Label } from '../ui/label';
import { FormField } from '../ui/form-field';

afterEach(cleanup);

function heights(el: HTMLElement): string[] {
  return el.className.split(/\s+/).filter((c) => /^h-\d/.test(c));
}

function Harness({
  initial = '',
  seconds,
  onValue,
}: {
  initial?: string;
  seconds?: boolean;
  onValue: (v: string) => void;
}): React.JSX.Element {
  const [value, setValue] = useState(initial);
  return (
    <>
      <Label htmlFor="when">When</Label>
      <DateTimeInput
        id="when"
        value={value}
        seconds={seconds}
        onChange={(v) => {
          setValue(v);
          onValue(v);
        }}
      />
    </>
  );
}

describe('time helpers', () => {
  it('splits and joins times', () => {
    expect(splitTime('09:05')).toEqual({ hour: '09', minute: '05', second: '' });
    expect(splitTime('09:05:30')).toEqual({ hour: '09', minute: '05', second: '30' });
    expect(splitTime('')).toEqual({ hour: '', minute: '', second: '' });
    expect(joinTime('09', '', '', false)).toBe('09:00');
    expect(joinTime('09', '05', '', true)).toBe('09:05:00');
    expect(joinTime('', '05', '', false)).toBe('');
    expect(splitDateTime('2026-10-30T14:05')).toEqual({ date: '2026-10-30', time: '14:05' });
    expect(splitDateTime('bad')).toEqual({ date: '', time: '' });
  });

  it('labels hours in the UI language', () => {
    expect(hourLabel(13, 'en-US')).toBe('1 PM');
    expect(hourLabel(13, 'de')).toContain('13');
  });
});

describe('TimeInput', () => {
  it('emits HH:mm from the hour and minute selects', () => {
    const onChange = vi.fn();
    render(<TimeInput value="" onChange={onChange} aria-label="Start" />);
    fireEvent.change(screen.getByLabelText('Start common.hour'), { target: { value: '07' } });
    expect(onChange).toHaveBeenLastCalledWith('07:00');
    cleanup();
    render(<TimeInput value="07:00" onChange={onChange} aria-label="Start" />);
    fireEvent.change(screen.getByLabelText('Start common.minute'), { target: { value: '45' } });
    expect(onChange).toHaveBeenLastCalledWith('07:45');
    fireEvent.change(screen.getByLabelText('Start common.hour'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it('has no time without an hour: the minute and the second are off until one is chosen', () => {
    const onChange = vi.fn();
    const field = (part: string) => screen.getByLabelText<HTMLSelectElement>(`Start ${part}`);
    const { rerender } = render(
      <TimeInput value="" seconds onChange={onChange} aria-label="Start" />,
    );
    expect(field('common.minute').disabled).toBe(true);
    expect(field('common.second').disabled).toBe(true);
    fireEvent.change(field('common.hour'), { target: { value: '09' } });
    expect(onChange).toHaveBeenLastCalledWith('09:00:00');
    rerender(<TimeInput value="09:00:00" seconds onChange={onChange} aria-label="Start" />);
    expect(field('common.minute').disabled).toBe(false);
    expect([...field('common.minute').options].some((o) => o.value === '')).toBe(false);
    fireEvent.change(field('common.hour'), { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith('');
  });

  it('offers no empty choice when allowEmpty is false', () => {
    render(<TimeInput value="07:00" allowEmpty={false} onChange={vi.fn()} aria-label="T" />);
    const hour = screen.getByLabelText<HTMLSelectElement>('T common.hour');
    expect(hour.options).toHaveLength(24);
  });

  it('is 40 px and marks an error', () => {
    render(<TimeInput value="" invalid onChange={vi.fn()} aria-label="T" />);
    const hour = screen.getByLabelText('T common.hour');
    expect(heights(hour)).toEqual(['h-10']);
    expect(hour.className).toContain('border-destructive');
    expect(hour.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('DateTimeInput', () => {
  it('is named by its Label through the date field', () => {
    render(<Harness onValue={vi.fn()} />);
    const date = screen.getByLabelText<HTMLInputElement>('When');
    expect(date.type).toBe('text');
    expect(heights(date)).toEqual(['h-10']);
  });

  it('emits the datetime-local format, midnight until a time is picked', () => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    fireEvent.change(screen.getByLabelText('When'), { target: { value: '2026-11-02' } });
    expect(onValue).toHaveBeenLastCalledWith('2026-11-02T00:00');
    fireEvent.change(screen.getByLabelText('common.hour'), { target: { value: '14' } });
    expect(onValue).toHaveBeenLastCalledWith('2026-11-02T14:00');
    fireEvent.change(screen.getByLabelText('common.minute'), { target: { value: '30' } });
    expect(onValue).toHaveBeenLastCalledWith('2026-11-02T14:30');
  });

  it('keeps a time picked before the date and clears to an empty value', () => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    fireEvent.change(screen.getByLabelText('common.hour'), { target: { value: '09' } });
    expect(onValue).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('When'), { target: { value: '2026-11-02' } });
    expect(onValue).toHaveBeenLastCalledWith('2026-11-02T09:00');
    fireEvent.change(screen.getByLabelText('When'), { target: { value: '' } });
    expect(onValue).toHaveBeenLastCalledWith('');
  });

  it('shows a stored value and keeps seconds', () => {
    const onValue = vi.fn();
    render(<Harness initial="2026-11-02T08:15:20" seconds onValue={onValue} />);
    expect(screen.getByLabelText<HTMLInputElement>('When').value).toBe('2026-11-02');
    expect(screen.getByLabelText<HTMLSelectElement>('common.hour').value).toBe('08');
    expect(screen.getByLabelText<HTMLSelectElement>('common.second').value).toBe('20');
    fireEvent.change(screen.getByLabelText('common.minute'), { target: { value: '16' } });
    expect(onValue).toHaveBeenLastCalledWith('2026-11-02T08:16:20');
  });

  it('bounds the date field by the day of min and max', () => {
    render(
      <DateTimeInput
        id="b"
        aria-label="B"
        value=""
        min="2026-11-01T10:00"
        max="2026-11-30T10:00"
        onChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'B common.datePicker.open' }));
    const day = (name: RegExp): HTMLButtonElement =>
      screen.getByRole<HTMLButtonElement>('button', { name });
    expect(day(/November 1, 2026/).disabled).toBe(false);
    expect(day(/November 30, 2026/).disabled).toBe(false);
    expect(day(/common.datePicker.previousMonth/).disabled).toBe(true);
    expect(day(/common.datePicker.nextMonth/).disabled).toBe(true);
  });
});

describe('the names of two times on one page', () => {
  it('start with the label of their row', () => {
    render(
      <>
        <FormField id="start" label="Start Time">
          <TimeInput id="start" value="08:00" onChange={() => {}} seconds />
        </FormField>
        <FormField id="end" label="End Time">
          <TimeInput id="end" value="10:00" onChange={() => {}} />
        </FormField>
        <FormField id="until" label="Until">
          <DateTimeInput id="until" value="2026-12-28T10:00" onChange={() => {}} />
        </FormField>
      </>,
    );
    const names = screen.getAllByRole('combobox').map((s) => s.getAttribute('aria-label'));
    expect(names).toEqual([
      'Start Time common.hour',
      'Start Time common.minute',
      'Start Time common.second',
      'End Time common.hour',
      'End Time common.minute',
      'Until common.hour',
      'Until common.minute',
    ]);
  });
});
