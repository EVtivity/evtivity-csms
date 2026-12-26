// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DateInput } from '@/components/ui/date-input';
import { TimeInput } from '@/components/ui/time-input';
import { fromZonedInput, zoneOffsetMs } from '@evtivity/lib/timezone';
import { useUserTimezone } from '@/lib/timezone';
import { foreignZoneName } from '@/lib/viewer-timezone';
import { cn } from '@/lib/utils';

/** The date (`YYYY-MM-DD`) and time (`HH:mm[:ss]`) of a `YYYY-MM-DDTHH:mm[:ss]` value. */
export function splitDateTime(value: string): { date: string; time: string } {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)/.exec(value);
  if (m == null) return { date: '', time: '' };
  return { date: m[1] ?? '', time: m[2] ?? '' };
}

export interface DateTimeInputProps {
  /** Id of the date field, so a `Label htmlFor` names the control. */
  id?: string | undefined;
  /** `YYYY-MM-DDTHH:mm` (or `...:ss` with `seconds`) in the user's time zone; '' when unset. */
  value: string;
  onChange: (value: string) => void;
  /** Earliest and latest value (`YYYY-MM-DDTHH:mm`); only the day bounds the date field. */
  min?: string | undefined;
  max?: string | undefined;
  /** Adds a seconds select. */
  seconds?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Draws every part in the error color (a form error after a submit). */
  invalid?: boolean | undefined;
  'aria-label'?: string | undefined;
  'aria-describedby'?: string | undefined;
  className?: string | undefined;
  /** `false` where the caller shows the hint once for several fields (`DateTimeRangeControl`). */
  zoneHint?: boolean | undefined;
}

/**
 * Names the zone of a date-time field ("Times in Europe/Berlin") where its
 * clock differs from the user's profile zone (the page of a site in another
 * zone) or from the browser's, so nobody enters the time of the wall clock
 * beside them. Renders nothing otherwise.
 */
export function DateTimeZoneHint({
  value,
  always = false,
}: {
  value: string;
  /** Named also where every clock agrees (a form whose zone depends on what is chosen). */
  always?: boolean | undefined;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const entered = fromZonedInput(value, timezone);
  const at = Number.isNaN(entered.getTime()) ? new Date() : entered;
  const browserAgrees = zoneOffsetMs(at, timezone) === -at.getTimezoneOffset() * 60_000;
  if (!always && browserAgrees && foreignZoneName(at, timezone, 'en') === '') return null;
  return <p className="text-xs text-muted-foreground">{t('common.timesInZone', { timezone })}</p>;
}

/**
 * The shared date and time picker: the shared `DateInput` and the shared
 * `TimeInput` (hour and minute selects). It replaces `<input
 * type="datetime-local">`, whose picker differs per browser (a combined
 * calendar and time column popup in Chrome, a date-only popup in Firefox and
 * Safari). The value is a wall clock in the user's time zone, the zone every
 * list shows: callers fill it with `toZonedInput` and read it with
 * `fromZonedInput` or `zonedInputToIso` (`@evtivity/lib/timezone`), never with
 * `new Date(value)`, which reads the browser's zone. While the date is empty the
 * value is '' and a picked time waits for the date; once a date is set the
 * time is always concrete (midnight until picked).
 */
export function DateTimeInput({
  id,
  value,
  onChange,
  min,
  max,
  seconds = false,
  disabled,
  invalid,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
  className,
  zoneHint = true,
}: DateTimeInputProps): React.JSX.Element {
  const { date, time } = splitDateTime(value);
  // The time picked before a date, kept until the date is set.
  const [draftTime, setDraftTime] = useState('');
  const shownTime = date === '' ? draftTime : time;
  const midnight = seconds ? '00:00:00' : '00:00';

  const fields = (
    <div className={cn('flex flex-wrap gap-2', className)}>
      <DateInput
        id={id}
        aria-label={ariaLabel}
        aria-describedby={describedBy}
        invalid={invalid}
        disabled={disabled}
        min={min?.slice(0, 10)}
        max={max?.slice(0, 10)}
        value={date}
        onChange={(nextDate) => {
          if (nextDate === '') {
            setDraftTime(time);
            onChange('');
            return;
          }
          onChange(`${nextDate}T${shownTime === '' ? midnight : shownTime}`);
        }}
        className="min-w-40 flex-1 basis-40"
      />
      <TimeInput
        value={shownTime}
        seconds={seconds}
        allowEmpty={date === ''}
        disabled={disabled}
        invalid={invalid}
        aria-label={ariaLabel}
        onChange={(nextTime) => {
          if (date === '') {
            setDraftTime(nextTime);
            return;
          }
          onChange(`${date}T${nextTime === '' ? midnight : nextTime}`);
        }}
      />
    </div>
  );
  if (!zoneHint) return fields;
  return (
    <div className="space-y-1">
      {fields}
      <DateTimeZoneHint value={value} />
    </div>
  );
}
