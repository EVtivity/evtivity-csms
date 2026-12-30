// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { TEMPLATE_SCHEDULE_PERIODS_MAX } from '@evtivity/lib/template-limits';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { TimeInput } from '@/components/ui/time-input';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { offsetToWallClockHHMM, wallClockHHMMToOffset } from '@/lib/schedule-anchor';
import { RemoveIconButton } from '@/components/remove-icon-button';
import { FieldError } from '@/components/ui/field-error';
import { EmptyState } from '@/components/ui/content-state';

export interface SchedulePeriod {
  startPeriod: number;
  /** Null while the operator has not entered a limit. */
  limit: number | null;
  numberPhases?: number;
}

/** Only OCPP 2.1 has a limit below 0, for discharging. */
function limitInvalid(period: SchedulePeriod, ocppVersion: string): boolean {
  return period.limit == null || (ocppVersion === '1.6' && period.limit < 0);
}

/** The error of a schedule that cannot be saved. */
export function timeSlotsError(
  periods: readonly SchedulePeriod[],
  ocppVersion: string,
  t: TFunction,
): string | null {
  if (periods.length === 0) return t('smartCharging.timeSlotRequired');
  if (periods.length > TEMPLATE_SCHEDULE_PERIODS_MAX) {
    return t('validation.maxItems', { max: TEMPLATE_SCHEDULE_PERIODS_MAX });
  }
  if (periods.some((p) => p.limit == null)) return t('smartCharging.limitRequired');
  if (periods.some((p) => limitInvalid(p, ocppVersion))) return t('smartCharging.limitNegative');
  // OCPP 2.1 K01.FR.31: the first slot starts with the schedule, each later one after the one before.
  const starts = periods.map((p) => p.startPeriod);
  if (Math.min(...starts) !== 0) return t('smartCharging.firstSlotStart');
  return new Set(starts).size < starts.length ? t('smartCharging.sameSlotStart') : null;
}

/** True when a time slot stops charging: the save asks before it stores one. */
export function stopsCharging(periods: readonly SchedulePeriod[]): boolean {
  return periods.some((p) => p.limit === 0);
}

interface TimeSlotEditorProps {
  periods: SchedulePeriod[];
  onChange: (periods: SchedulePeriod[]) => void;
  rateUnit: 'W' | 'A';
  ocppVersion: string;
  // When provided, time pickers show wall-clock time in this timezone using
  // startSchedule + offset. Otherwise the offset is interpreted as a raw
  // time-of-day. Targets Daily Recurring schedules.
  startSchedule?: string | null;
  timezone?: string;
  /** Marks what is missing, after the first submit. */
  showErrors?: boolean;
}

function sortPeriods(periods: SchedulePeriod[]): SchedulePeriod[] {
  return [...periods].sort((a, b) => a.startPeriod - b.startPeriod);
}

export function TimeSlotEditor({
  periods,
  onChange,
  rateUnit,
  ocppVersion,
  startSchedule = null,
  timezone,
  showErrors = false,
}: TimeSlotEditorProps): React.JSX.Element {
  const { t } = useTranslation();
  const anchor = timezone != null ? startSchedule : null;
  const tz = timezone ?? 'UTC';

  function addPeriod(): void {
    const lastPeriod = periods[periods.length - 1];
    const newStart = lastPeriod != null ? lastPeriod.startPeriod + 3600 : 0;
    const newPeriods = sortPeriods([
      ...periods,
      { startPeriod: newStart, limit: null, numberPhases: 3 },
    ]);
    onChange(newPeriods);
  }

  function updatePeriod(index: number, field: keyof SchedulePeriod, value: string): void {
    const sorted = sortPeriods(periods);
    const updated = [...sorted];
    const existing = updated[index];
    if (existing == null) return;

    if (field === 'startPeriod') {
      existing.startPeriod = wallClockHHMMToOffset(anchor, value, tz);
    } else if (field === 'limit') {
      const parsed = parseFloat(value);
      existing.limit = Number.isNaN(parsed) ? null : parsed;
    } else {
      // Empty is the default. A text that is no number is NaN, which no save sends.
      if (value === '') delete existing.numberPhases;
      else existing.numberPhases = parseInt(value, 10);
    }

    onChange(sortPeriods(updated));
  }

  function removePeriod(index: number): void {
    const sorted = sortPeriods(periods);
    onChange(sorted.filter((_, i) => i !== index));
  }

  const sorted = sortPeriods(periods);
  const error = showErrors ? timeSlotsError(periods, ocppVersion, t) : null;

  return (
    <Card>
      <CardHeader
        variant="actions"
        title={t('smartCharging.schedulePeriods')}
        titleClassName="text-base"
        actions={
          <CreateButton
            access="local"
            label={t('smartCharging.addTimeSlot')}
            variant="outline"
            size="sm"
            onClick={addPeriod}
          />
        }
      />
      <CardContent>
        {sorted.length === 0 ? (
          <EmptyState>{t('smartCharging.noTimeSlots')}</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('smartCharging.startTime')}</TableHead>
                  <TableHead>
                    {t('smartCharging.powerLimit')} ({rateUnit})
                  </TableHead>
                  <TableHead>{t('smartCharging.phases')}</TableHead>
                  <TableHead className="w-16" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((period, i) => (
                  <TableRow key={i}>
                    <TableCell>
                      <TimeInput
                        value={offsetToWallClockHHMM(anchor, period.startPeriod, tz)}
                        onChange={(value) => {
                          updatePeriod(i, 'startPeriod', value);
                        }}
                        aria-label={t('smartCharging.startTime')}
                        allowEmpty={false}
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min={0}
                        step={rateUnit === 'W' ? 100 : 1}
                        value={period.limit ?? ''}
                        aria-label={t('smartCharging.powerLimit')}
                        invalid={showErrors && limitInvalid(period, ocppVersion)}
                        onChange={(e) => {
                          updatePeriod(i, 'limit', e.target.value);
                        }}
                        className="w-32"
                      />
                    </TableCell>
                    <TableCell>
                      <Input
                        type="number"
                        min={1}
                        max={3}
                        value={period.numberPhases ?? ''}
                        placeholder="3"
                        aria-label={t('smartCharging.phases')}
                        onChange={(e) => {
                          updatePeriod(i, 'numberPhases', e.target.value);
                        }}
                        className="w-20"
                      />
                    </TableCell>
                    <TableCell>
                      <RemoveIconButton
                        access="local"
                        title={t('common.delete')}
                        onClick={() => {
                          removePeriod(i);
                        }}
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {error != null && <FieldError>{error}</FieldError>}
      </CardContent>
    </Card>
  );
}
