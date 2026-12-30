// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Checkbox } from '@/components/ui/checkbox';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { DateRangeControl } from '@/components/DateRangeControl';
import { Label } from '@/components/ui/label';
import { SaveButton } from '@/components/save-button';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { Textarea } from '@/components/ui/textarea';
import { TimeInput } from '@/components/ui/time-input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { apiFieldErrors } from '@evtivity/lib/api-field-errors';
import { api, ApiError } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { isoWeekdayNames } from '@/lib/depot-time';
import { useSavedToast } from '@/components/saved-message';
import {
  fleetDepartureKeys,
  type DepartureSchedule,
  type DepartureTargetKind,
} from './departure-types';
import { FleetVehicleCombobox } from './FleetVehicleCombobox';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { CancelButton } from '@/components/cancel-button';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

/** The target and priority a departure or a schedule holds, as the form edits them. */
export interface TargetFormValues {
  targetKind: DepartureTargetKind;
  /** The kWh or percent as typed. */
  targetValue: string;
  /** "Up To": the maximum state of charge as typed (soc targets), '' for none. */
  targetMaxValue: string;
  priority: string;
}

export const PRIORITIES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

/** The validation error of the target, or null. */
export function targetError(values: TargetFormValues, t: TFunction): string | null {
  const value = Number(values.targetValue);
  if (values.targetValue.trim() === '' || !Number.isFinite(value)) return t('validation.required');
  if (values.targetKind === 'energy' && (value < 0.1 || value > 2000)) {
    return t('fleets.departures.energyRange');
  }
  if (values.targetKind === 'soc' && (!Number.isInteger(value) || value < 1 || value > 100)) {
    return t('fleets.departures.socRange');
  }
  return null;
}

/** The validation error of the "Up To" state of charge, or null (soc targets only). */
export function targetMaxError(values: TargetFormValues, t: TFunction): string | null {
  if (values.targetKind !== 'soc' || values.targetMaxValue.trim() === '') return null;
  const max = Number(values.targetMaxValue);
  const min = Number(values.targetValue);
  if (!Number.isInteger(max) || max < 1 || max > 100) return t('fleets.departures.socRange');
  if (Number.isFinite(min) && max < min) return t('fleets.departures.upToBelowTarget');
  return null;
}

/** The target fields of a request body. */
export function targetBody(values: TargetFormValues): Record<string, unknown> {
  const value = Number(values.targetValue);
  const max = values.targetMaxValue.trim();
  return {
    targetKind: values.targetKind,
    ...(values.targetKind === 'energy'
      ? { targetEnergyKwh: value }
      : { targetSocPercent: value, targetSocMaxPercent: max === '' ? null : Number(max) }),
    priority: Number(values.priority),
  };
}

/** Why a departure or a schedule was not saved. */
export function departureSaveError(error: unknown, t: TFunction): string {
  // The missing battery size is a field of the vehicle, not of this form.
  const refused = error instanceof ApiError ? apiFieldErrors(error.body) : {};
  return 'batteryCapacityKwh' in refused
    ? t('fleets.departures.batteryMissing')
    : getErrorMessage(error, t, 'fleets.departures.saveFailed');
}

/** The edited target fields: the kind with its values (the API takes them together), the priority alone. */
export function changedTarget(
  values: TargetFormValues,
  base: TargetFormValues,
): Record<string, unknown> {
  const { priority, ...target } = targetBody(values);
  const { priority: loadedPriority, ...loadedTarget } = targetBody(base);
  return {
    ...(JSON.stringify(target) !== JSON.stringify(loadedTarget) ? target : {}),
    ...(priority !== loadedPriority ? { priority } : {}),
  };
}

export function targetValues(source?: {
  targetKind: DepartureTargetKind;
  targetEnergyKwh: number | null;
  targetSocPercent: number | null;
  targetSocMaxPercent?: number | null;
  priority: number;
}): TargetFormValues {
  if (source == null) {
    return { targetKind: 'energy', targetValue: '', targetMaxValue: '', priority: '5' };
  }
  return {
    targetKind: source.targetKind,
    targetValue: String(
      source.targetKind === 'energy'
        ? (source.targetEnergyKwh ?? '')
        : (source.targetSocPercent ?? ''),
    ),
    targetMaxValue:
      source.targetKind === 'soc' && source.targetSocMaxPercent != null
        ? String(source.targetSocMaxPercent)
        : '',
    priority: String(source.priority),
  };
}

interface TargetFieldsProps {
  idPrefix: string;
  values: TargetFormValues;
  onChange: (values: TargetFormValues) => void;
  error: string | null;
  /** The error of the "Up To" field, shown for soc targets. */
  maxError?: string | null | undefined;
}

/** Target kind, target value, "Up To" and priority, shared by the schedule and departure dialogs. */
export function TargetFields({
  idPrefix,
  values,
  onChange,
  error,
  maxError = null,
}: TargetFieldsProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 items-start">
      <FormField id={`${idPrefix}-target-kind`} label={t('fleets.departures.targetKind')}>
        <Select
          id={`${idPrefix}-target-kind`}
          value={values.targetKind}
          onChange={(e) => {
            onChange({ ...values, targetKind: e.target.value as DepartureTargetKind });
          }}
        >
          <option value="energy">{t('fleets.departures.targetEnergy')}</option>
          <option value="soc">{t('fleets.departures.targetSoc')}</option>
        </Select>
      </FormField>
      <FormField
        id={`${idPrefix}-target-value`}
        label={
          values.targetKind === 'energy'
            ? t('fleets.departures.energyKwh')
            : t('fleets.departures.socPercent')
        }
        error={error != null ? error : undefined}
      >
        <Input
          id={`${idPrefix}-target-value`}
          type="number"
          inputMode="decimal"
          value={values.targetValue}
          onChange={(e) => {
            onChange({ ...values, targetValue: e.target.value });
          }}
        />
      </FormField>
      <FormField id={`${idPrefix}-priority`} label={t('fleets.departures.priority')}>
        <Select
          id={`${idPrefix}-priority`}
          value={values.priority}
          onChange={(e) => {
            onChange({ ...values, priority: e.target.value });
          }}
        >
          {PRIORITIES.map((p) => (
            <option key={p} value={String(p)}>
              {String(p)}
            </option>
          ))}
        </Select>
      </FormField>
      {values.targetKind === 'soc' && (
        <FormField
          id={`${idPrefix}-target-max`}
          label={t('fleets.departures.upToPercent')}
          help={t('fleets.departures.upToHelp')}
          error={maxError != null ? maxError : undefined}
        >
          <Input
            id={`${idPrefix}-target-max`}
            type="number"
            inputMode="numeric"
            value={values.targetMaxValue}
            onChange={(e) => {
              onChange({ ...values, targetMaxValue: e.target.value });
            }}
          />
        </FormField>
      )}
    </div>
  );
}

interface DepartureScheduleDialogProps {
  fleetId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The schedule to edit; absent for a new one. */
  schedule?: DepartureSchedule | null | undefined;
}

/** Add or edit a weekly departure schedule (times are local to the depot). */
export function DepartureScheduleDialog({
  fleetId,
  open,
  onOpenChange,
  schedule,
}: DepartureScheduleDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[95vw] md:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {schedule != null
              ? t('fleets.departures.editSchedule')
              : t('fleets.departures.addSchedule')}
          </DialogTitle>
          <DialogDescription>{t('fleets.departures.scheduleDialogDescription')}</DialogDescription>
        </DialogHeader>
        {open && (
          <ScheduleForm
            fleetId={fleetId}
            schedule={schedule ?? null}
            onDone={() => {
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function scheduleForm(schedule: DepartureSchedule | null) {
  return {
    vehicleId: schedule?.vehicleId ?? '',
    siteId: schedule?.siteId ?? '',
    days: schedule?.daysOfWeek ?? [1, 2, 3, 4, 5],
    time: schedule?.departureTime ?? '',
    target: targetValues(schedule ?? undefined),
    validFrom: schedule?.validFrom ?? '',
    validTo: schedule?.validTo ?? '',
    isActive: schedule?.isActive ?? true,
    notes: schedule?.notes ?? '',
  };
}

function scheduleBody(form: ReturnType<typeof scheduleForm>) {
  return {
    siteId: form.siteId,
    daysOfWeek: [...form.days].sort((a, b) => a - b),
    departureTime: form.time,
    validFrom: form.validFrom === '' ? null : form.validFrom,
    validTo: form.validTo === '' ? null : form.validTo,
    notes: form.notes.trim() === '' ? null : form.notes.trim(),
  };
}

function ScheduleForm({
  fleetId,
  schedule,
  onDone,
}: {
  fleetId: string;
  schedule: DepartureSchedule | null;
  onDone: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();
  const editing = schedule != null;
  const [form, setForm, , base] = useLoadedValues(scheduleForm(schedule), undefined, {
    recordId: schedule?.id ?? 'new',
  });
  const { vehicleId, siteId, days, time, target, validFrom, validTo, isActive, notes } = form;
  const setField = fieldSetter(setForm);
  const setVehicleId = setField('vehicleId');
  const setSiteId = setField('siteId');
  const setDays = setField('days');
  const setTime = setField('time');
  const setTarget = setField('target');
  const setValidFrom = setField('validFrom');
  const setValidTo = setField('validTo');
  const setIsActive = setField('isActive');
  const setNotes = setField('notes');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const weekdays = isoWeekdayNames();

  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      schedule != null
        ? api.patch(`/v1/departure-schedules/${schedule.id}`, body)
        : api.post(`/v1/fleets/${fleetId}/departure-schedules`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: fleetDepartureKeys.all(fleetId) });
      onDone();
    },
  });

  const errors: Record<string, string> = {};
  if (!editing && vehicleId === '') errors['vehicle'] = t('validation.selectRequired');
  if (siteId === '') errors['site'] = t('validation.selectRequired');
  if (days.length === 0) errors['days'] = t('fleets.departures.daysRequired');
  if (time === '') errors['time'] = t('validation.required');
  const targetProblem = targetError(target, t);
  const targetMaxProblem = targetMaxError(target, t);
  if (targetMaxProblem != null) errors['targetMax'] = targetMaxProblem;
  if (targetProblem != null) errors['target'] = targetProblem;
  if (validFrom !== '' && validTo !== '' && validFrom > validTo) {
    errors['validTo'] = t('fleets.departures.validRange');
  }
  const shown = (key: string): string | null => (hasSubmitted ? (errors[key] ?? null) : null);

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    if (!editing) {
      mutation.mutate({ ...scheduleBody(form), ...targetBody(target), vehicleId });
      return;
    }
    mutation.mutate({
      ...changedFields(scheduleBody(form), scheduleBody(base)),
      ...changedTarget(target, base.target),
      ...(isActive !== base.isActive ? { isActive } : {}),
    });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="grid gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
        <FormField
          id="schedule-vehicle"
          label={t('fleets.departures.vehicle')}
          error={shown('vehicle') != null ? shown('vehicle') : undefined}
        >
          <FleetVehicleCombobox
            id="schedule-vehicle"
            fleetId={fleetId}
            value={vehicleId}
            vehicle={vehicleId === schedule?.vehicleId ? schedule.vehicle : null}
            disabled={editing}
            onChange={setVehicleId}
            invalid={shown('vehicle') != null}
          />
        </FormField>
        <FormField
          id="schedule-site"
          label={t('fleets.departures.depot')}
          error={shown('site') != null ? shown('site') : undefined}
        >
          <SiteCombobox
            id="schedule-site"
            value={siteId}
            valueLabel={
              siteId !== '' && siteId === schedule?.siteId ? schedule.siteName : undefined
            }
            placeholder={t('fleets.departures.selectDepot')}
            invalid={shown('site') != null}
            onChange={(id) => {
              setSiteId(id);
            }}
          />
        </FormField>
      </div>

      <fieldset className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">{t('fleets.departures.days')}</legend>
        <div className="grid grid-cols-4 gap-2 sm:flex sm:flex-wrap sm:gap-4 items-start">
          {weekdays.map((name, index) => {
            const day = index + 1;
            return (
              <div key={day} className="flex items-center gap-2">
                <Checkbox
                  id={`schedule-day-${String(day)}`}
                  checked={days.includes(day)}
                  onChange={(e) => {
                    setDays(e.target.checked ? [...days, day] : days.filter((d) => d !== day));
                  }}
                />
                <Label htmlFor={`schedule-day-${String(day)}`}>{name}</Label>
              </div>
            );
          })}
        </div>
        {shown('days') != null && <FieldError>{shown('days')}</FieldError>}
      </fieldset>

      <FormField
        id="schedule-time"
        label={t('fleets.departures.departureTime')}
        help={t('fleets.departures.depotTimeHelp')}
        error={shown('time') != null ? shown('time') : undefined}
      >
        <TimeInput
          id="schedule-time"
          value={time}
          onChange={setTime}
          allowEmpty={false}
          invalid={shown('time') != null}
        />
      </FormField>

      <TargetFields
        idPrefix="schedule"
        values={target}
        onChange={setTarget}
        error={shown('target')}
        maxError={shown('targetMax')}
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
        <DateRangeControl
          layout="fields"
          id="schedule-valid"
          labels={{ from: t('fleets.departures.validFrom'), to: t('fleets.departures.validTo') }}
          from={validFrom}
          to={validTo}
          onFromChange={setValidFrom}
          onToChange={setValidTo}
          errors={{ to: shown('validTo') ?? undefined }}
        />
      </div>

      {editing && (
        <CheckboxField
          id="schedule-active"
          label={t('fleets.departures.scheduleActive')}
          checked={isActive}
          onChange={(e) => {
            setIsActive(e.target.checked);
          }}
        />
      )}

      <FormField id="schedule-notes" label={t('fleets.departures.notes')}>
        <Textarea
          id="schedule-notes"
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value.slice(0, 500));
          }}
        />
      </FormField>

      {mutation.isError && <SaveError>{departureSaveError(mutation.error, t)}</SaveError>}

      <DialogFooter>
        <CancelButton onClick={onDone} />
        {editing ? (
          <SaveButton access="fleets:write" isPending={mutation.isPending} />
        ) : (
          <CreateButton
            access="fleets:write"
            type="submit"
            label={t('fleets.departures.addSchedule')}
            disabled={mutation.isPending}
          />
        )}
      </DialogFooter>
    </form>
  );
}
