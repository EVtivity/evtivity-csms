// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { DateTimeInput, DateTimeZoneHint } from '@/components/ui/date-time-input';
import { Label } from '@/components/ui/label';
import { dateTimeRangeError } from '@/lib/date-time-range';
import { useUserTimezone } from '@/lib/timezone';
import { cn } from '@/lib/utils';

export interface DateTimeRangeControlProps {
  /** The date fields get the ids `<id>-from` and `<id>-to`. */
  id: string;
  /** Start and end as `YYYY-MM-DDTHH:mm` in the user's time zone (`toZonedInput`); '' when unset. */
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  /** The visible labels; each screen keeps its own words. */
  labels: { from: string; to: string };
  /** A screen's own error under a field (required, too short and the like); it wins over the order error. */
  errors?: { from?: string | undefined; to?: string | undefined } | undefined;
  /**
   * `grid` (default): both cells in a two-column grid from `md`. `fields`: the
   * two cells as a fragment, so they sit in the caller's grid or filter row.
   */
  layout?: 'grid' | 'fields' | undefined;
  /** Grid: classes of the grid, such as other columns or gap. */
  className?: string | undefined;
  /** Classes of each cell, such as a column span in a filter row. */
  cellClassName?: string | undefined;
  /** `sm`: filter row cells (`text-xs` labels, tighter spacing). */
  size?: 'default' | 'sm' | undefined;
  /** Renders the end cell only (an event that already started); no order error then. */
  startHidden?: boolean | undefined;
  /** Always names the time zone of the fields (`DateTimeZoneHint`). */
  alwaysNameZone?: boolean | undefined;
}

/**
 * The shared date-time window: every start and end pair of `DateTimeInput`
 * fields renders through it (`date-range-guard.test.ts`). The end field's
 * calendar starts at the start day, and an end that is not after the start
 * shows `validation.endAfterStart` under the end. Screens block their submit
 * with `endNotAfterStart` (`lib/date-time-range.ts`) and keep their own checks.
 */
export function DateTimeRangeControl({
  id,
  from,
  to,
  onFromChange,
  onToChange,
  labels,
  errors,
  layout = 'grid',
  className,
  cellClassName,
  size = 'default',
  startHidden = false,
  alwaysNameZone = false,
}: DateTimeRangeControlProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const fromId = `${id}-from`;
  const toId = `${id}-to`;
  const toError =
    errors?.to ?? (startHidden ? undefined : dateTimeRangeError(from, to, timezone, t));
  const fromError = errors?.from;
  const cell = cn(size === 'sm' ? 'min-w-0 space-y-1' : 'space-y-2', cellClassName);
  const labelClass = size === 'sm' ? 'text-xs leading-6' : 'leading-6';

  const endCell = (
    <div className={cell}>
      <Label htmlFor={toId} className={labelClass}>
        {labels.to}
      </Label>
      <DateTimeInput
        id={toId}
        aria-label={labels.to}
        aria-describedby={toError != null ? `${toId}-error` : undefined}
        value={to}
        min={startHidden || from === '' ? undefined : from}
        onChange={onToChange}
        invalid={toError != null}
        zoneHint={false}
      />
      {toError != null && (
        <p id={`${toId}-error`} className="text-sm text-destructive">
          {toError}
        </p>
      )}
      <DateTimeZoneHint value={to} always={alwaysNameZone} />
    </div>
  );

  if (startHidden) return endCell;

  const cells = (
    <>
      <div className={cell}>
        <Label htmlFor={fromId} className={labelClass}>
          {labels.from}
        </Label>
        <DateTimeInput
          id={fromId}
          aria-label={labels.from}
          aria-describedby={fromError != null ? `${fromId}-error` : undefined}
          value={from}
          onChange={onFromChange}
          invalid={fromError != null}
          zoneHint={false}
        />
        {fromError != null && (
          <p id={`${fromId}-error`} className="text-sm text-destructive">
            {fromError}
          </p>
        )}
      </div>
      {endCell}
    </>
  );

  if (layout === 'fields') return cells;
  return (
    <div className={cn('grid grid-cols-1 items-start gap-4 md:grid-cols-2', className)}>
      {cells}
    </div>
  );
}
