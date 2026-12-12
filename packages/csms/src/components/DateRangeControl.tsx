// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { presetRange } from '@/lib/date-range';

interface BoundProps {
  /** Earliest selectable date (e.g. oldest snapshot). */
  minDate?: string | undefined;
  /** Latest selectable date (with presets, defaults to the derived range's end). */
  maxDate?: string | undefined;
}

/** A preset window (last N days) that turns custom once a day is edited. */
interface PresetRangeProps extends BoundProps {
  days: number;
  from: string | null;
  to: string | null;
  onPresetChange: (days: number) => void;
  onCustomChange: (from: string, to: string) => void;
}

/** Two days chosen directly, no presets. An empty string is an open end. */
interface PlainRangeProps extends BoundProps {
  days?: undefined;
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  /**
   * `inline` (default): one row, From "to" To. `fields`: two labelled cells
   * (a fragment, so the cells sit in the caller's grid or filter row).
   */
  layout?: 'inline' | 'fields' | undefined;
  /** Inline: the row and both days fill the width at every breakpoint. */
  fullWidth?: boolean | undefined;
  /** Fields: the two visible labels that name the fields (default From and To). */
  labels?: { from: string; to: string } | undefined;
  /** Fields: the ids of the two text fields are `<id>-from` and `<id>-to`. */
  id?: string | undefined;
  /** Fields: marks a day invalid. */
  invalid?: { from?: boolean | undefined; to?: boolean | undefined } | undefined;
  /** Fields: an error text under a day. */
  errors?: { from?: string | undefined; to?: string | undefined } | undefined;
  /** Fields: shows Clear Dates beside the To label while a day is set. */
  onClear?: (() => void) | undefined;
  /** Fields: extra classes of both date inputs, such as a fixed width. */
  inputClassName?: string | undefined;
  /**
   * True (default): the From calendar offers no day after To and the To
   * calendar none before From. False: both offer every day from minDate to maxDate.
   */
  linked?: boolean | undefined;
}

export type DateRangeControlProps = PresetRangeProps | PlainRangeProps;

const PRESETS = [
  { days: 7, key: 'dashboard.last7d' as const },
  { days: 14, key: 'dashboard.last14d' as const },
  { days: 21, key: 'dashboard.last21d' as const },
  { days: 30, key: 'dashboard.last30d' as const },
  { days: 60, key: 'dashboard.last60d' as const },
];

/**
 * The shared date range: every pair of From and To days in the app renders
 * through it (`date-range-guard.test.ts`). Unless `linked` is false, the
 * calendar of From offers no day after To and the calendar of To no day before
 * From; a typed day still passes on, as with `DateInput`, so each screen keeps
 * its own validation.
 */
export function DateRangeControl(props: DateRangeControlProps): React.JSX.Element {
  if (props.days == null && props.layout === 'fields') {
    return <DateRangeFields {...props} />;
  }
  return <DateRangeRow {...props} />;
}

function bounds(
  from: string,
  to: string,
  minDate: string | undefined,
  maxDate: string | undefined,
  linked: boolean,
): { fromMax: string | undefined; toMin: string | undefined } {
  if (!linked) return { fromMax: maxDate, toMin: minDate };
  return {
    fromMax: to !== '' ? to : maxDate,
    toMin: from !== '' ? from : minDate,
  };
}

function DateRangeRow(props: DateRangeControlProps): React.JSX.Element {
  const { t } = useTranslation();
  const preset = props.days != null ? props : null;
  const fullWidth = props.days == null && props.fullWidth === true;

  let displayFrom: string;
  let displayTo: string;
  let changeFrom: (value: string) => void;
  let changeTo: (value: string) => void;
  if (props.days != null) {
    // Presets display their implied dates so the inputs are never blank; the
    // range only becomes custom once the user edits a date.
    const derived = presetRange(props.days);
    const presetFrom = props.from ?? derived.from;
    const presetTo = props.to ?? derived.to;
    const onCustomChange = props.onCustomChange;
    displayFrom = presetFrom;
    displayTo = presetTo;
    changeFrom = (value) => {
      if (value) onCustomChange(value, presetTo);
    };
    changeTo = (value) => {
      if (value) onCustomChange(presetFrom, value);
    };
  } else {
    displayFrom = props.from;
    displayTo = props.to;
    changeFrom = props.onFromChange;
    changeTo = props.onToChange;
  }
  // max stops the user from picking a start that comes after the end. Without
  // it the chart endpoints (energy-history, session-history, revenue-history,
  // peak-usage, utilization) saw diffDays < 1 in parseDateRange and silently
  // fell back to a 7-day window, so the picker and the rendered data disagreed.
  const linked = props.days != null || props.linked !== false;
  const { fromMax, toMin } = bounds(displayFrom, displayTo, props.minDate, props.maxDate, linked);
  const inputClass = fullWidth ? 'min-w-0 flex-1' : 'min-w-0 flex-1 sm:w-auto sm:flex-none';

  return (
    <div
      data-testid="date-range-control"
      // One row on phones (a wrap put the three parts on three phone rows); from
      // sm the parts wrap instead of overflowing a narrow card.
      className={
        fullWidth
          ? 'flex w-full items-center gap-1.5 sm:flex-wrap sm:gap-2'
          : 'flex w-full items-center gap-1.5 sm:w-auto sm:flex-wrap sm:gap-2'
      }
    >
      {preset != null && (
        <Select
          aria-label={t('common.dateRange')}
          value={preset.from != null && preset.to != null ? '' : String(preset.days)}
          onChange={(e) => {
            if (e.target.value) {
              preset.onPresetChange(Number(e.target.value));
            }
          }}
          className="w-auto shrink-0"
        >
          {preset.from != null && preset.to != null && (
            <option value="">{t('dashboard.custom')}</option>
          )}
          {PRESETS.map((p) => (
            <option key={p.days} value={String(p.days)}>
              {t(p.key)}
            </option>
          ))}
        </Select>
      )}
      <div
        className={
          fullWidth
            ? 'flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2'
            : 'flex min-w-0 flex-1 items-center gap-1.5 sm:flex-none sm:gap-2'
        }
      >
        <DateInput
          aria-label={t('common.startDate')}
          value={displayFrom}
          min={props.minDate}
          max={fromMax}
          onChange={changeFrom}
          compact
          className={inputClass}
        />
        <span aria-hidden="true" className="text-xs text-muted-foreground sm:hidden">
          -
        </span>
        <span className="hidden text-xs text-muted-foreground sm:inline">{t('dashboard.to')}</span>
        <DateInput
          aria-label={t('common.endDate')}
          value={displayTo}
          min={toMin}
          max={props.maxDate}
          onChange={changeTo}
          compact
          className={inputClass}
        />
      </div>
    </div>
  );
}

function DateRangeFields(props: PlainRangeProps): React.JSX.Element {
  const { t } = useTranslation();
  const generatedId = useId();
  const baseId = props.id ?? generatedId;
  const fromId = `${baseId}-from`;
  const toId = `${baseId}-to`;
  const fromLabel = props.labels?.from ?? t('common.from');
  const toLabel = props.labels?.to ?? t('common.to');
  const { fromMax, toMin } = bounds(
    props.from,
    props.to,
    props.minDate,
    props.maxDate,
    props.linked !== false,
  );
  const hasRange = props.from !== '' || props.to !== '';
  const onClear = props.onClear;

  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={fromId} className="leading-6">
          {fromLabel}
        </Label>
        <DateInput
          id={fromId}
          value={props.from}
          min={props.minDate}
          max={fromMax}
          invalid={props.invalid?.from === true || props.errors?.from != null}
          onChange={props.onFromChange}
          className={props.inputClassName}
        />
        {props.errors?.from != null && (
          <p className="text-sm text-destructive">{props.errors.from}</p>
        )}
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={toId} className="leading-6">
            {toLabel}
          </Label>
          {onClear != null && hasRange && (
            <Button type="button" variant="link" size="inline" onClick={onClear}>
              {t('common.clearDates')}
            </Button>
          )}
        </div>
        <DateInput
          id={toId}
          value={props.to}
          min={toMin}
          max={props.maxDate}
          invalid={props.invalid?.to === true || props.errors?.to != null}
          onChange={props.onToChange}
          className={props.inputClassName}
        />
        {props.errors?.to != null && <p className="text-sm text-destructive">{props.errors.to}</p>}
      </div>
    </>
  );
}
