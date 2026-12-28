// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { DateInput } from '@/components/ui/date-input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';
import { monthRanges, presetRange, rangeDays } from '@/lib/date-range';
import { useUserTimezone } from '@/lib/timezone';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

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
  /**
   * The most days the charts of this range take (`CHART_MAX_RANGE_DAYS`): a longer range, or a
   * day after today, stays in the fields with a message and is not asked for.
   */
  maxRangeDays?: number | undefined;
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
}

export type DateRangeControlProps = PresetRangeProps | PlainRangeProps;

const PRESETS = [
  { days: 7, key: 'dashboard.last7d' as const },
  { days: 14, key: 'dashboard.last14d' as const },
  { days: 21, key: 'dashboard.last21d' as const },
  { days: 30, key: 'dashboard.last30d' as const },
  { days: 60, key: 'dashboard.last60d' as const },
];

const MONTH_PRESETS = ['thisMonth', 'lastMonth'] as const;

/**
 * The shared date range: every pair of From and To days in the app renders
 * through it (`date-range-guard.test.ts`). The calendar of From offers no
 * day after To and the calendar of To no day before From (every range, owner
 * decision 2026-12-11); a typed day still passes on, as with `DateInput`, so each screen keeps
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
): { fromMax: string | undefined; toMin: string | undefined } {
  return {
    fromMax: to !== '' ? to : maxDate,
    toMin: from !== '' ? from : minDate,
  };
}

interface RefusedRange {
  from: string;
  to: string;
  /** What is wrong with a day by itself. */
  fromInFuture: boolean;
  toInFuture: boolean;
  /** What is wrong with the two together, told once each day is right by itself. */
  range: 'order' | 'tooLong' | null;
}

/** Why two days are no range the charts can show, else null. */
function rangeRefusal(
  from: string,
  to: string,
  maxRangeDays: number | undefined,
  today: string,
): RefusedRange | null {
  const fromInFuture = maxRangeDays != null && from > today;
  const toInFuture = maxRangeDays != null && to > today;
  const range =
    fromInFuture || toInFuture
      ? null
      : from > to
        ? 'order'
        : maxRangeDays != null && rangeDays(from, to) > maxRangeDays
          ? 'tooLong'
          : null;
  if (!fromInFuture && !toInFuture && range == null) return null;
  return { from, to, fromInFuture, toInFuture, range };
}

function DateRangeRow(props: DateRangeControlProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const preset = props.days != null ? props : null;
  const fullWidth = props.days == null && props.fullWidth === true;
  const generatedId = useId();
  // Two days that make no range stay in the fields with a message; the range before stands.
  const [refused, setRefused] = useState<RefusedRange | null>(null);

  let displayFrom: string;
  let displayTo: string;
  let changeFrom: (value: string) => void;
  let changeTo: (value: string) => void;
  if (props.days != null) {
    // Presets display their implied dates so the inputs are never blank; the
    // range only becomes custom once the user edits a date.
    const derived = presetRange(props.days, timezone);
    const presetFrom = props.from ?? derived.from;
    const presetTo = props.to ?? derived.to;
    const { onCustomChange, maxRangeDays } = props;
    const today = derived.to;
    displayFrom = refused?.from ?? presetFrom;
    displayTo = refused?.to ?? presetTo;
    const change = (from: string, to: string): void => {
      const refusal = rangeRefusal(from, to, maxRangeDays, today);
      setRefused(refusal);
      if (refusal == null) onCustomChange(from, to);
    };
    changeFrom = (value) => {
      if (value) change(value, displayTo);
    };
    changeTo = (value) => {
      if (value) change(displayFrom, value);
    };
  } else {
    displayFrom = props.from;
    displayTo = props.to;
    changeFrom = props.onFromChange;
    changeTo = props.onToChange;
  }
  // max stops the user from picking a start that comes after the end. Without
  // it the chart endpoints (energy-history, session-history, revenue-history,
  // peak-usage, utilization) refuse the range with 400 VALIDATION_ERROR.
  const { fromMax, toMin } = bounds(displayFrom, displayTo, props.minDate, props.maxDate);
  // A fixed width from sm: an automatic one follows the text field's default of 20 characters, so
  // the two days ran out of a half-width chart card.
  const inputClass = fullWidth ? 'min-w-0 flex-1' : 'min-w-0 flex-1 sm:w-36 sm:flex-none';

  const months = monthRanges(timezone);
  const month =
    preset?.from == null || preset.to == null
      ? undefined
      : MONTH_PRESETS.find((m) => months[m].from === preset.from && months[m].to === preset.to);
  const fromErrorId = `${generatedId}-from-error`;
  const toErrorId = `${generatedId}-to-error`;
  const rangeErrorId = `${generatedId}-range-error`;
  const rangeError = refused?.range != null ? rangeErrorId : undefined;
  const fromError = refused?.fromInFuture === true ? fromErrorId : rangeError;
  const toError = refused?.toInFuture === true ? toErrorId : rangeError;

  const row = (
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
          value={preset.from != null && preset.to != null ? (month ?? '') : String(preset.days)}
          onChange={(e) => {
            const value = e.target.value;
            if (value === '') return;
            setRefused(null);
            const picked = MONTH_PRESETS.find((m) => m === value);
            if (picked != null) preset.onCustomChange(months[picked].from, months[picked].to);
            else preset.onPresetChange(Number(value));
          }}
          className="w-auto shrink-0"
        >
          {preset.from != null && preset.to != null && month == null && (
            <option value="">{t('dashboard.custom')}</option>
          )}
          {PRESETS.map((p) => (
            <option key={p.days} value={String(p.days)}>
              {t(p.key)}
            </option>
          ))}
          {MONTH_PRESETS.map((m) => (
            <option key={m} value={m}>
              {t(`dashboard.${m}`)}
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
          max={refused != null ? props.maxDate : fromMax}
          onChange={changeFrom}
          invalid={fromError != null}
          aria-describedby={fromError}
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
          min={refused != null ? props.minDate : toMin}
          max={props.maxDate}
          onChange={changeTo}
          invalid={toError != null}
          aria-describedby={toError}
          compact
          className={inputClass}
        />
      </div>
    </div>
  );
  if (refused == null) return row;
  return (
    <div className="space-y-1">
      {row}
      {refused.fromInFuture && (
        <FieldError id={fromErrorId}>
          {`${t('common.startDate')}: ${t('validation.dayInFuture')}`}
        </FieldError>
      )}
      {refused.toInFuture && (
        <FieldError id={toErrorId}>
          {`${t('common.endDate')}: ${t('validation.dayInFuture')}`}
        </FieldError>
      )}
      {refused.range != null && (
        <FieldError id={rangeErrorId}>
          {refused.range === 'tooLong'
            ? t('validation.rangeTooLong', { days: preset?.maxRangeDays })
            : t('validation.endBeforeStart')}
        </FieldError>
      )}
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
  const { fromMax, toMin } = bounds(props.from, props.to, props.minDate, props.maxDate);
  const hasRange = props.from !== '' || props.to !== '';
  const onClear = props.onClear;

  return (
    <>
      <FormField
        id={fromId}
        label={fromLabel}
        error={props.errors?.from != null ? props.errors.from : undefined}
      >
        <DateInput
          id={fromId}
          value={props.from}
          min={props.minDate}
          max={fromMax}
          invalid={props.invalid?.from === true || props.errors?.from != null}
          onChange={props.onFromChange}
          className={props.inputClassName}
        />
      </FormField>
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
        {props.errors?.to != null && <FieldError>{props.errors.to}</FieldError>}
      </div>
    </>
  );
}
