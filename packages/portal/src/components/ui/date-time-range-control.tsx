// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { dateTimeRangeError, oneHourAfter } from '@/lib/date-time-range';
import { cn } from '@/lib/utils';

export interface DateTimeRangeControlProps {
  /** The date fields get the ids `<id>-from` and `<id>-to`. */
  id: string;
  /** The timezone both values count in. */
  timeZone: string;
  /** Start and end as `YYYY-MM-DDTHH:mm` in that timezone; '' when unset. */
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  /** The visible labels; each screen keeps its own words. */
  labels: { from: string; to: string };
  /** A screen's own error under a field; it wins over the order error. */
  errors?: { from?: string | undefined; to?: string | undefined } | undefined;
  /**
   * `grid` (default): both cells in a two-column grid from `md`. `fields`: the
   * two cells as a fragment, so they stack in the caller's column.
   */
  layout?: 'grid' | 'fields' | undefined;
  /** Grid: classes of the grid. */
  className?: string | undefined;
}

/**
 * The shared date-time window of the portal: every start and end pair of
 * `DateTimeInput` fields renders through it (`date-range-guard.test.ts`).
 * While the end is empty, picking a start fills the end with start + 1 hour.
 * The end field's calendar starts at the start day, and an end that is not
 * after the start shows `validation.endAfterStart` under the end.
 */
export function DateTimeRangeControl({
  id,
  timeZone,
  from,
  to,
  onFromChange,
  onToChange,
  labels,
  errors,
  layout = 'grid',
  className,
}: DateTimeRangeControlProps): React.JSX.Element {
  const { t } = useTranslation();
  const fromId = `${id}-from`;
  const toId = `${id}-to`;
  const toError = errors?.to ?? dateTimeRangeError(from, to, timeZone, t);
  const fromError = errors?.from;

  const cells = (
    <>
      <div className="space-y-2">
        <label className="block text-sm font-medium leading-none" htmlFor={fromId}>
          {labels.from}
        </label>
        <DateTimeInput
          id={fromId}
          aria-label={labels.from}
          aria-describedby={fromError != null ? `${fromId}-error` : undefined}
          value={from}
          onChange={(next) => {
            onFromChange(next);
            if (next !== '' && to === '') {
              const end = oneHourAfter(next, timeZone);
              if (end !== '') onToChange(end);
            }
          }}
          invalid={fromError != null}
        />
        {fromError != null && (
          <p id={`${fromId}-error`} className="text-sm text-destructive">
            {fromError}
          </p>
        )}
      </div>
      <div className="space-y-2">
        <label className="block text-sm font-medium leading-none" htmlFor={toId}>
          {labels.to}
        </label>
        <DateTimeInput
          id={toId}
          aria-label={labels.to}
          aria-describedby={toError != null ? `${toId}-error` : undefined}
          value={to}
          min={from === '' ? undefined : from}
          onChange={onToChange}
          invalid={toError != null}
        />
        {toError != null && (
          <p id={`${toId}-error`} className="text-sm text-destructive">
            {toError}
          </p>
        )}
      </div>
    </>
  );

  if (layout === 'fields') return cells;
  return (
    <div className={cn('grid grid-cols-1 items-start gap-4 md:grid-cols-2', className)}>
      {cells}
    </div>
  );
}
