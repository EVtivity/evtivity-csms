// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  addDays,
  addMonths,
  addMonthsToDay,
  dayInRange,
  daysInMonth,
  firstDayOfWeek,
  isIsoDay,
  isoDay,
  monthWeeks,
  parseTypedDay,
  splitIsoDay,
  todayIsoDay,
  weekdayOf,
} from '@evtivity/lib/calendar-date';
import { Button } from '@/components/ui/button';
import { useFieldDisabled } from '@/components/ui/field-lock';
import { FieldError } from '@/components/ui/field-error';
import { FieldMessageContext } from '@/components/ui/field-message';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { usePlacedBeside } from '@/hooks/use-placed-beside';
import { cn } from '@/lib/utils';
import { formatCalendarDate, uiLocale } from '@/lib/formatting';

export interface DateInputProps {
  /** Id of the text field, so a `Label htmlFor` names the control. */
  id?: string | undefined;
  /** `YYYY-MM-DD`, '' when unset. No time zone: the caller keeps its own. */
  value: string;
  onChange: (value: string) => void;
  /** Earliest and latest day (`YYYY-MM-DD`) the calendar offers. */
  min?: string | undefined;
  max?: string | undefined;
  disabled?: boolean | undefined;
  /** Draws the field in the error color (a form error after a submit). */
  invalid?: boolean | undefined;
  'aria-label'?: string | undefined;
  'aria-describedby'?: string | undefined;
  /** Classes of the outer element: width and layout only (`w-auto`, `w-40`, `flex-1`). */
  className?: string | undefined;
  /**
   * Below `sm`, shows the day in the short numeric form of the UI language
   * (10/20/26) with tighter padding, so two fields and a select fit one phone
   * row. The field keeps its height; focus shows the full day for typing.
   */
  compact?: boolean | undefined;
}

function dayLabel(value: string, locale: string): string {
  const parts = splitIsoDay(value);
  if (parts == null) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' }).format(
    new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12)),
  );
}

function monthName(month: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2000, month - 1, 1, 12)),
  );
}

function weekdayNames(firstDay: number, locale: string): string[] {
  const format = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  // 2000-01-02 was a Sunday.
  return Array.from({ length: 7 }, (_, i) =>
    format.format(new Date(Date.UTC(2000, 0, 2 + ((firstDay + i) % 7), 12))),
  );
}

/**
 * The shared date picker: a text field that takes a typed day (`YYYY-MM-DD`,
 * or the UI language's numeric form such as 11/22/2026) and a calendar button
 * that opens the shared calendar popover, with month and year selects, the
 * days of the month, Today and Clear. Every browser shows the same control;
 * the native date input shows its own popup, which differs per browser and
 * matches none of the app's dropdowns. The value is the native input's
 * `YYYY-MM-DD`, so it replaces `<Input type="date">` without changing how the
 * caller reads it. Like the native input, a typed day outside `min` and
 * `max` is still passed on; the calendar offers only days inside them. A text
 * that is no date stays in the field with a message, and the form around the
 * field is not submitted (outside a form: `stoppedByUnreadableDate`).
 */
export function DateInput({
  id,
  value,
  onChange,
  min,
  max,
  disabled: ownDisabled,
  invalid,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  className,
  compact = false,
}: DateInputProps): React.JSX.Element {
  const { t } = useTranslation();
  const disabled = useFieldDisabled(ownDisabled);
  const locale = uiLocale();
  const [text, setText] = React.useState(value);
  // Whether the field says that its text is no date: once the person left it or tried to save.
  const [told, setTold] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const messageId = React.useId();
  const setRowMessage = React.useContext(FieldMessageContext);
  const [open, setOpen] = React.useState(false);
  const [focusDay, setFocusDay] = React.useState('');
  const containerRef = React.useRef<HTMLDivElement>(null);
  const calendarRef = usePlacedBeside<HTMLDivElement>(open, containerRef);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const gridRef = React.useRef<HTMLDivElement>(null);
  // Set by opening the calendar and by the grid keys only: a month change from the
  // buttons or selects keeps the focus where it was (WAI-ARIA APG date picker dialog).
  const focusGridRef = React.useRef(false);
  const popoverId = React.useId();

  // Follow a value the caller changed; a partly typed day stays while it is typed.
  React.useEffect(() => {
    setText((current) => (parseTypedDay(current, uiLocale()) === value ? current : value));
  }, [value]);

  const unreadable = text.trim() !== '' && text !== value && parseTypedDay(text, locale) == null;
  const message =
    unreadable && told ? t('validation.dateUnreadable', { example: todayIsoDay() }) : null;
  React.useEffect(() => {
    if (setRowMessage == null || message == null) return;
    setRowMessage(message);
    return () => {
      setRowMessage(null);
    };
  }, [setRowMessage, message]);
  // Outside a FormField the field shows its message itself.
  const ownMessage = setRowMessage == null ? message : null;

  // The save would use the last day that could be read, not what the field shows.
  React.useEffect(() => {
    const form = inputRef.current?.form;
    if (!unreadable || form == null) return;
    function stop(e: Event): void {
      e.preventDefault();
      e.stopImmediatePropagation();
      setTold(true);
      inputRef.current?.focus();
    }
    form.addEventListener('submit', stop, true);
    return () => {
      form.removeEventListener('submit', stop, true);
    };
  }, [unreadable]);

  const today = todayIsoDay();
  const view = splitIsoDay(focusDay) ?? splitIsoDay(isIsoDay(value) ? value : today);

  function openCalendar(): void {
    if (disabled === true) return;
    const start = isIsoDay(value) ? value : today;
    focusGridRef.current = true;
    setFocusDay(dayInRange(start, min, max) ? start : (min ?? max ?? start));
    setOpen(true);
  }

  function closeCalendar(returnFocus: boolean): void {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  function pick(day: string): void {
    setText(day);
    onChange(day);
    closeCalendar(true);
  }

  React.useEffect(() => {
    if (!open) return;
    function handleDown(e: MouseEvent): void {
      if (containerRef.current != null && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleDown);
    return () => {
      document.removeEventListener('mousedown', handleDown);
    };
  }, [open]);

  // Move the keyboard focus to the focused day after an open or a grid key.
  React.useEffect(() => {
    if (!open || focusDay === '' || !focusGridRef.current) return;
    focusGridRef.current = false;
    const el = gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`);
    if (el != null && document.activeElement !== el) el.focus();
  }, [open, focusDay]);

  function moveFocus(next: string): void {
    if (!isIsoDay(next)) return;
    if (min != null && min !== '' && next < min) setFocusDay(min);
    else if (max != null && max !== '' && next > max) setFocusDay(max);
    else setFocusDay(next);
  }

  function handleGridKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    const keys: Record<string, () => string> = {
      ArrowLeft: () => addDays(focusDay, -1),
      ArrowRight: () => addDays(focusDay, 1),
      ArrowUp: () => addDays(focusDay, -7),
      ArrowDown: () => addDays(focusDay, 7),
      PageUp: () => addMonthsToDay(focusDay, e.shiftKey ? -12 : -1),
      PageDown: () => addMonthsToDay(focusDay, e.shiftKey ? 12 : 1),
      Home: () => addDays(focusDay, -((weekdayOf(focusDay) - firstDay + 7) % 7)),
      End: () => addDays(focusDay, 6 - ((weekdayOf(focusDay) - firstDay + 7) % 7)),
    };
    const next = keys[e.key];
    if (next != null) {
      e.preventDefault();
      focusGridRef.current = true;
      moveFocus(next());
    }
  }

  function handlePopoverKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (e.key === 'Escape') {
      // Consumed, so a dialog around the field stays open.
      e.preventDefault();
      e.stopPropagation();
      closeCalendar(true);
    }
  }

  const firstDay = firstDayOfWeek(locale);
  const viewYear = view?.year ?? new Date().getFullYear();
  const viewMonth = view?.month ?? 1;
  const weeks = monthWeeks(viewYear, viewMonth, firstDay);
  const currentYear = new Date().getFullYear();
  const minYear = splitIsoDay(min ?? '')?.year ?? Math.min(currentYear - 20, viewYear);
  const maxYear = splitIsoDay(max ?? '')?.year ?? Math.max(currentYear + 10, viewYear);
  const years = Array.from({ length: maxYear - minYear + 1 }, (_, i) => minYear + i);
  const prev = addMonths(viewYear, viewMonth, -1);
  const next = addMonths(viewYear, viewMonth, 1);
  const minMonth = (min ?? '').slice(0, 7);
  const maxMonth = (max ?? '').slice(0, 7);
  const prevDisabled = minMonth !== '' && isoDay(prev.year, prev.month, 1).slice(0, 7) < minMonth;
  const nextDisabled = maxMonth !== '' && isoDay(next.year, next.month, 1).slice(0, 7) > maxMonth;

  function showMonth(year: number, month: number): void {
    focusGridRef.current = false;
    const day = Math.min(splitIsoDay(focusDay)?.day ?? 1, daysInMonth(year, month));
    moveFocus(isoDay(year, month, day));
  }

  // Only a stored day (the field shows it as typed while focused or invalid).
  const shortDay =
    compact && isIsoDay(value) && text === value
      ? formatCalendarDate(value, { year: '2-digit', month: 'numeric', day: 'numeric' })
      : '';
  const showShort = shortDay !== '';

  return (
    <div className={cn('w-full', className)}>
      <div ref={containerRef} className="relative">
        <Input
          ref={inputRef}
          id={id}
          data-unreadable-date={unreadable ? '' : undefined}
          type="text"
          inputMode="numeric"
          placeholder={t('common.datePicker.placeholder')}
          aria-label={ariaLabel}
          aria-describedby={
            [describedBy, ownMessage != null && messageId].filter(Boolean).join(' ') || undefined
          }
          aria-invalid={invalid === true || message != null ? true : undefined}
          // The bounds the field holds, as the native input's min and max did.
          data-min={min}
          data-max={max}
          disabled={disabled}
          value={text}
          onChange={(e) => {
            const typed = e.target.value;
            setText(typed);
            setTold(false);
            if (typed.trim() === '') {
              if (value !== '') onChange('');
              return;
            }
            const day = parseTypedDay(typed, locale);
            if (day != null && day !== value) onChange(day);
          }}
          onBlur={() => {
            if (unreadable) {
              setTold(true);
              return;
            }
            // The day in use: a typed day the caller did not take goes (a form that keeps a wrong
            // day, with its message, holds it as its value).
            setText(value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && e.altKey) {
              e.preventDefault();
              openCalendar();
            }
          }}
          className={cn(
            'peer pr-10',
            compact && 'max-sm:pl-1.5 max-sm:pr-6',
            showShort && 'max-sm:text-transparent max-sm:focus:text-foreground',
            (invalid === true || message != null) && 'border-destructive',
          )}
        />
        {showShort && (
          <span
            aria-hidden="true"
            data-testid="date-input-short"
            className={cn(
              'pointer-events-none absolute inset-y-0 left-0 flex items-center pl-1.5 text-xs tracking-tight sm:hidden peer-focus:hidden',
              disabled === true && 'opacity-50',
            )}
          >
            {shortDay}
          </span>
        )}
        <button
          ref={buttonRef}
          type="button"
          disabled={disabled}
          aria-label={
            ariaLabel != null
              ? `${ariaLabel} ${t('common.datePicker.open')}`
              : t('common.datePicker.open')
          }
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={() => {
            if (open) closeCalendar(false);
            else openCalendar();
          }}
          className={cn(
            'absolute inset-y-0 right-0 flex items-center rounded-r-md px-3 text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
            compact && 'max-sm:px-1',
          )}
        >
          <CalendarDays className={cn('h-4 w-4', compact && 'max-sm:size-3.5')} />
        </button>
        {open && (
          <div
            ref={calendarRef}
            id={popoverId}
            role="dialog"
            aria-label={t('common.datePicker.title')}
            onKeyDown={handlePopoverKeyDown}
            className="fixed z-30 max-h-[calc(100dvh-1rem)] w-[min(20rem,calc(100vw-1rem))] overflow-y-auto rounded-md border border-border bg-popover p-3 text-popover-foreground shadow-md max-[359px]:p-2"
          >
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="w-8 shrink-0"
                aria-label={t('common.datePicker.previousMonth')}
                disabled={prevDisabled}
                onClick={() => {
                  showMonth(prev.year, prev.month);
                }}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Select
                aria-label={t('common.datePicker.month')}
                value={String(viewMonth)}
                onChange={(e) => {
                  showMonth(viewYear, Number(e.target.value));
                }}
                className="min-w-0 flex-1 pr-7 pl-2"
                style={{ backgroundPosition: 'right 0.5rem center' }}
              >
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={String(m)}>
                    {monthName(m, locale)}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={t('common.datePicker.year')}
                value={String(viewYear)}
                onChange={(e) => {
                  showMonth(Number(e.target.value), viewMonth);
                }}
                className="w-20 shrink-0 pr-7 pl-2"
                style={{ backgroundPosition: 'right 0.5rem center' }}
              >
                {years.map((y) => (
                  <option key={y} value={String(y)}>
                    {y}
                  </option>
                ))}
              </Select>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="w-8 shrink-0"
                aria-label={t('common.datePicker.nextMonth')}
                disabled={nextDisabled}
                onClick={() => {
                  showMonth(next.year, next.month);
                }}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <div ref={gridRef} role="grid" onKeyDown={handleGridKeyDown} className="mt-2">
              <div role="row" className="grid grid-cols-7">
                {weekdayNames(firstDay, locale).map((name) => (
                  <div
                    key={name}
                    role="columnheader"
                    className="py-1 text-center text-xs font-medium text-muted-foreground"
                  >
                    {name}
                  </div>
                ))}
              </div>
              {weeks.map((week) => (
                <div
                  key={week.find((d) => d != null) ?? ''}
                  role="row"
                  className="grid grid-cols-7"
                >
                  {week.map((day, i) =>
                    day == null ? (
                      <div key={`empty-${String(i)}`} role="gridcell" />
                    ) : (
                      <div key={day} role="gridcell" aria-selected={day === value}>
                        <button
                          type="button"
                          data-day={day}
                          tabIndex={day === focusDay ? 0 : -1}
                          disabled={!dayInRange(day, min, max)}
                          aria-label={dayLabel(day, locale)}
                          aria-current={day === today ? 'date' : undefined}
                          onClick={() => {
                            pick(day);
                          }}
                          className={cn(
                            'mx-auto flex h-9 w-9 items-center justify-center rounded-md text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40',
                            day === today &&
                              day !== value &&
                              'font-semibold ring-1 ring-inset ring-ring',
                            day === value &&
                              'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground',
                          )}
                        >
                          {Number(day.slice(8, 10))}
                        </button>
                      </div>
                    ),
                  )}
                </div>
              ))}
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 border-t pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!dayInRange(today, min, max)}
                onClick={() => {
                  pick(today);
                }}
              >
                {t('common.datePicker.today')}
              </Button>
              {value !== '' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setText('');
                    onChange('');
                    closeCalendar(true);
                  }}
                >
                  {t('common.datePicker.clear')}
                </Button>
              )}
            </div>
          </div>
        )}
      </div>
      {ownMessage != null && (
        <FieldError id={messageId} className="mt-1">
          {ownMessage}
        </FieldError>
      )}
    </div>
  );
}
