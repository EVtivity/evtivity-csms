// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { SIM_RANGE_MAX_DAYS } from '@evtivity/lib/sim-settings';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DownloadButton } from '@/components/download-button';
import { DateRangeControl } from '@/components/DateRangeControl';
import { LoadingLogo } from '@/components/loading-logo';
import { api } from '@/lib/api';
import { SimCoverageStrip } from './SimCoverageStrip';
import {
  customRange,
  DAY_MS,
  simSourceKey,
  simSourcePath,
  zonedDate,
  type SimSource,
  type SimTimelinePage,
} from './sim-connectivity';
import { ErrorState } from '@/components/ui/content-state';
import { CancelButton } from '@/components/cancel-button';
import { FieldError } from '@/components/ui/field-error';

interface SimRangeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The station SIM or the inventory SIM whose stored coverage the dialog shows. */
  source: SimSource;
  timezone: string;
  /** Days back a range may start (the history window or the retention). */
  windowDays: number;
  /** YYYY-MM-DD dates the dialog opens with. */
  initialFrom: string;
  initialTo: string;
  isPending: boolean;
  /** The failed Fetch, shown in the dialog. */
  errorText: string | null;
  onFetch: (range: { from: Date; to: Date }) => void;
}

/** The Custom Range dialog: two dates, the stored coverage of the days between, and Fetch. */
export function SimRangeDialog(props: SimRangeDialogProps): React.JSX.Element {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange} dismissible={!props.isPending}>
      {props.open && <SimRangeForm key={`${props.initialFrom}|${props.initialTo}`} {...props} />}
    </Dialog>
  );
}

function SimRangeForm({
  onOpenChange,
  source,
  timezone,
  windowDays,
  initialFrom,
  initialTo,
  isPending,
  errorText: fetchError,
  onFetch,
}: SimRangeDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const [fromDate, setFromDate] = useState(initialFrom);
  const [toDate, setToDate] = useState(initialTo);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [now] = useState(() => new Date());
  const range = customRange(fromDate, toDate, timezone, windowDays, now);
  const today = zonedDate(now, timezone);
  const earliest = zonedDate(new Date(now.getTime() - windowDays * DAY_MS), timezone);

  // The coverage of the chosen days, from the database only.
  const coverage = useQuery({
    queryKey: [
      ...simSourceKey(source),
      'coverage',
      range.from?.toISOString(),
      range.to?.toISOString(),
    ],
    queryFn: () => {
      const params = new URLSearchParams({
        from: range.from?.toISOString() ?? '',
        to: range.to?.toISOString() ?? '',
        limit: '1',
      });
      return api.get<SimTimelinePage>(`${simSourcePath(source)}/timeline?${params.toString()}`);
    },
    enabled: range.error == null,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const errorText =
    range.error === 'required'
      ? t('validation.required')
      : range.error === 'reversed'
        ? t('stations.sim.rangeReversed')
        : range.error === 'tooLong'
          ? t('stations.sim.rangeTooLong', { days: SIM_RANGE_MAX_DAYS })
          : range.error === 'beforeWindow'
            ? t('stations.sim.rangeBeforeWindow', { days: windowDays })
            : range.error === 'inFuture'
              ? t('stations.sim.rangeInFuture')
              : null;

  // The two dates do not go together; every other problem is one of them.
  const bothWrong = range.error === 'reversed' || range.error === 'tooLong';

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (range.from == null || range.to == null) return;
    onFetch({ from: range.from, to: range.to });
  }

  return (
    <DialogContent className="max-w-[95vw] md:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t('stations.sim.customRangeTitle')}</DialogTitle>
      </DialogHeader>
      <form onSubmit={handleSubmit} noValidate className="grid min-w-0 gap-4">
        <DialogDescription>
          {windowDays <= SIM_RANGE_MAX_DAYS
            ? t('stations.sim.customRangeWithinWindow', { days: windowDays })
            : t('stations.sim.customRangeDescription', { days: SIM_RANGE_MAX_DAYS, windowDays })}
        </DialogDescription>
        <div className="grid gap-4 sm:grid-cols-2 items-start">
          <DateRangeControl
            layout="fields"
            id="sim-range"
            labels={{ from: t('common.startDate'), to: t('common.endDate') }}
            from={fromDate}
            to={toDate}
            minDate={earliest}
            maxDate={today}
            invalid={{
              from:
                hasSubmitted &&
                (range.error === 'required'
                  ? fromDate === ''
                  : bothWrong || range.error === 'beforeWindow'),
              to:
                hasSubmitted &&
                (range.error === 'required'
                  ? toDate === ''
                  : bothWrong || range.error === 'inFuture'),
            }}
            onFromChange={setFromDate}
            onToChange={setToDate}
          />
        </div>
        {hasSubmitted && errorText != null && <FieldError>{errorText}</FieldError>}
        {fetchError != null && <FieldError>{fetchError}</FieldError>}
        {coverage.isLoading ? (
          <LoadingLogo size="inline" />
        ) : coverage.isLoadingError ? (
          <ErrorState
            onRetry={() => {
              void coverage.refetch();
            }}
            testId="sim-range-coverage-error"
          />
        ) : (
          coverage.data != null &&
          coverage.data.days.length > 0 && <SimCoverageStrip days={coverage.data.days} />
        )}
        <DialogFooter className="flex-col-reverse md:flex-row">
          <CancelButton
            onClick={() => {
              onOpenChange(false);
            }}
            className="w-full md:w-auto"
          />
          <DownloadButton
            type="submit"
            variant="default"
            label={t('stations.sim.fetch')}
            className="w-full md:w-auto"
            pending={isPending}
          />
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
