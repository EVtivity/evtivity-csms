// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { SaveButton } from '@/components/save-button';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { TimeInput } from '@/components/ui/time-input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { LoadingState } from '@/components/ui/content-state';
import { getErrorMessage } from '@/lib/error-message';
import { depotLocalToIso, formatDepotDateTime, isoToDepotLocal } from '@/lib/depot-time';
import {
  TargetFields,
  targetBody,
  changedTarget,
  targetError,
  targetMaxError,
  targetValues,
} from './DepartureScheduleDialog';
import { useSavedToast } from '@/components/saved-message';
import {
  fleetDepartureKeys,
  targetWithMaxLabel,
  vehicleLabel,
  type Departure,
  type DepotSite,
  type FleetVehicleOption,
} from './departure-types';
import { CancelButton } from '@/components/cancel-button';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { InfoNote } from '@/components/ui/info-note';

const MIN_AHEAD_MS = 5 * 60_000;
const MAX_AHEAD_MS = 30 * 86_400_000;
const SAME_DEPARTURE_MS = 10 * 60_000;

interface DepartureDialogProps {
  fleetId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The departure to edit (time, target, priority); absent for a new one-off departure. */
  departure?: Departure | null | undefined;
  vehicles: readonly FleetVehicleOption[];
}

/** Add a one-off departure or change one (times are local to the depot). */
export function DepartureDialog({
  fleetId,
  open,
  onOpenChange,
  departure,
  vehicles,
}: DepartureDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  // An edit fills its fields in the depot's time, so it waits for the zone.
  const siteId = departure?.siteId ?? '';
  const needsZone = open && departure != null && departure.siteTimezone == null;
  const site = useQuery({
    queryKey: ['sites', siteId],
    queryFn: () => api.get<DepotSite>(`/v1/sites/${encodeURIComponent(siteId)}`),
    enabled: needsZone,
  });
  const zoneKnown = !needsZone || site.data != null || site.isLoadingError;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[95vw] md:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {departure != null
              ? t('fleets.departures.editDeparture')
              : t('fleets.departures.addDeparture')}
          </DialogTitle>
          <DialogDescription>{t('fleets.departures.departureDialogDescription')}</DialogDescription>
        </DialogHeader>
        {open && !zoneKnown && <LoadingState />}
        {open && zoneKnown && (
          <DepartureForm
            fleetId={fleetId}
            departure={departure ?? null}
            vehicles={vehicles}
            siteTimezone={departure?.siteTimezone ?? site.data?.timezone ?? null}
            onDone={() => {
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function departureForm(departure: Departure | null, timezone: string | null) {
  // An ad hoc request has no time and the arrival is optional: they start empty.
  const local = (iso: string | null | undefined): { date: string; time: string } =>
    iso != null ? isoToDepotLocal(iso, timezone) : { date: '', time: '' };
  const leaves = local(departure?.departureAt);
  // The expected arrival, in the depot's time like the departure.
  const arrives = local(departure?.expectedArrivalAt);
  return {
    vehicleId: departure?.vehicleId ?? '',
    siteId: departure?.siteId ?? '',
    date: leaves.date,
    time: leaves.time,
    target: targetValues(departure ?? undefined),
    arrivalDate: arrives.date,
    arrivalTime: arrives.time,
    arrivalSoc:
      departure?.expectedArrivalSocPercent != null
        ? String(departure.expectedArrivalSocPercent)
        : '',
  };
}

function DepartureForm({
  fleetId,
  departure,
  vehicles,
  siteTimezone,
  onDone,
}: {
  fleetId: string;
  departure: Departure | null;
  vehicles: readonly FleetVehicleOption[];
  /** The depot's time zone of an edited departure. */
  siteTimezone: string | null;
  onDone: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();
  // A new departure takes the zone of the depot picked.
  const [pickedTimezone, setPickedTimezone] = useState<string | null>(null);
  // An edit takes the zone of its row, so its fields start in the depot's time.
  const timezone = departure != null ? siteTimezone : pickedTimezone;
  const [form, setForm, , base] = useLoadedValues(
    departureForm(departure, departure != null ? siteTimezone : null),
    undefined,
    { recordId: departure?.id ?? 'new' },
  );
  const { vehicleId, siteId, date, time, target, arrivalDate, arrivalTime, arrivalSoc } = form;
  const setField = fieldSetter(setForm);
  const setVehicleId = setField('vehicleId');
  const setSiteId = setField('siteId');
  const setDate = setField('date');
  const setTime = setField('time');
  const setTarget = setField('target');
  const setArrivalDate = setField('arrivalDate');
  const setArrivalTime = setField('arrivalTime');
  const setArrivalSoc = setField('arrivalSoc');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      departure != null
        ? api.patch(`/v1/departures/${departure.id}`, body)
        : api.post(`/v1/fleets/${fleetId}/departures`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: fleetDepartureKeys.all(fleetId) });
      void queryClient.invalidateQueries({ queryKey: ['site-charging-plan'] });
      onDone();
    },
  });

  const departureAt = date !== '' && time !== '' ? depotLocalToIso(date, time, timezone) : null;
  const errors: Record<string, string> = {};
  if (departure == null && vehicleId === '') errors['vehicle'] = t('validation.selectRequired');
  if (departure == null && siteId === '') errors['site'] = t('validation.selectRequired');
  if (date === '' || time === '' || departureAt == null) {
    errors['when'] = t('validation.required');
  } else {
    const ahead = new Date(departureAt).getTime() - Date.now();
    if (ahead < MIN_AHEAD_MS || ahead > MAX_AHEAD_MS)
      errors['when'] = t('fleets.departures.whenRange');
  }
  const targetProblem = targetError(target, t);
  if (targetProblem != null) errors['target'] = targetProblem;
  const targetMaxProblem = targetMaxError(target, t);
  if (targetMaxProblem != null) errors['targetMax'] = targetMaxProblem;
  const arrivalGiven = arrivalDate !== '' || arrivalTime !== '';
  const arrivalAt =
    arrivalDate !== '' && arrivalTime !== ''
      ? depotLocalToIso(arrivalDate, arrivalTime, timezone)
      : null;
  if (arrivalGiven && arrivalAt == null) {
    errors['arrival'] = t('fleets.departures.arrivalIncomplete');
  } else if (arrivalAt != null && departureAt != null && arrivalAt >= departureAt) {
    errors['arrival'] = t('fleets.departures.arrivalBeforeDeparture');
  }
  const socText = arrivalSoc.trim();
  const socValue = socText === '' ? null : Number(socText);
  if (socValue != null && (!Number.isInteger(socValue) || socValue < 0 || socValue > 100)) {
    errors['arrivalSoc'] = t('fleets.departures.arrivalSocRange');
  }
  // Two departures close together are allowed (a split shift), but one entered twice is
  // more likely: the same 10 minutes the CSV import takes as the same departure.
  const near = useQuery({
    queryKey: [...fleetDepartureKeys.all(fleetId), 'near', vehicleId, departureAt],
    queryFn: () => {
      const at = new Date(departureAt ?? '').getTime();
      const query = new URLSearchParams({
        vehicleId,
        status: 'scheduled',
        from: new Date(at - SAME_DEPARTURE_MS).toISOString(),
        to: new Date(at + SAME_DEPARTURE_MS).toISOString(),
      });
      return api.get<{ data: Departure[] }>(`/v1/fleets/${fleetId}/departures?${query.toString()}`);
    },
    enabled: vehicleId !== '' && departureAt != null && errors['when'] == null,
  });
  const other = near.data?.data.find((d) => d.id !== departure?.id && d.departureAt != null);
  const shown = (key: string): string | null => (hasSubmitted ? (errors[key] ?? null) : null);

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0 || departureAt == null) return;
    if (departure == null) {
      mutation.mutate({
        departureAt,
        ...targetBody(target),
        vehicleId,
        siteId,
        ...(arrivalAt != null ? { expectedArrivalAt: arrivalAt } : {}),
        ...(socValue != null ? { expectedArrivalSocPercent: socValue } : {}),
      });
      return;
    }
    // Only the edited fields; an emptied one removes the stored value (null).
    mutation.mutate({
      ...(date !== base.date || time !== base.time ? { departureAt } : {}),
      ...changedTarget(target, base.target),
      ...(arrivalDate !== base.arrivalDate || arrivalTime !== base.arrivalTime
        ? { expectedArrivalAt: arrivalAt }
        : {}),
      ...(socText !== base.arrivalSoc ? { expectedArrivalSocPercent: socValue } : {}),
    });
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="grid gap-4">
      {departure == null ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
          <FormField
            id="departure-vehicle"
            label={t('fleets.departures.vehicle')}
            error={shown('vehicle') != null ? shown('vehicle') : undefined}
          >
            <Select
              id="departure-vehicle"
              value={vehicleId}
              onChange={(e) => {
                setVehicleId(e.target.value);
              }}
            >
              <option value="">{t('fleets.departures.selectVehicle')}</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {vehicleLabel(v)}
                </option>
              ))}
            </Select>
          </FormField>
          <FormField
            id="departure-site"
            label={t('fleets.departures.depot')}
            error={shown('site') != null ? shown('site') : undefined}
          >
            <SiteCombobox
              id="departure-site"
              value={siteId}
              placeholder={t('fleets.departures.selectDepot')}
              invalid={shown('site') != null}
              onChange={(id, site) => {
                setSiteId(id);
                setPickedTimezone(site?.timezone ?? null);
              }}
            />
          </FormField>
        </div>
      ) : (
        <p className="text-sm">
          {vehicleLabel(departure.vehicle)}
          {departure.siteName != null ? ` · ${departure.siteName}` : ''}
        </p>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 items-start">
        <FormField id="departure-date" label={t('fleets.departures.departureDate')}>
          <DateInput
            id="departure-date"
            value={date}
            onChange={(value) => {
              setDate(value);
            }}
            invalid={shown('when') != null}
          />
        </FormField>
        <FormField id="departure-time" label={t('fleets.departures.departureTime')}>
          <TimeInput
            id="departure-time"
            value={time}
            onChange={setTime}
            allowEmpty={false}
            invalid={shown('when') != null}
          />
        </FormField>
      </div>
      <p className="text-xs text-muted-foreground">
        {timezone == null
          ? t('fleets.departures.depotTimeHelp')
          : t('fleets.departures.depotTimeZone', { timezone })}
      </p>
      {shown('when') != null && <FieldError>{shown('when')}</FieldError>}
      {other?.departureAt != null && (
        <InfoNote tone="warning">
          {t('fleets.departures.sameDeparture', {
            time: formatDepotDateTime(other.departureAt, other.siteTimezone ?? timezone),
            target: targetWithMaxLabel(t, other),
          })}
        </InfoNote>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 items-start">
        <FormField id="departure-arrival-date" label={t('fleets.departures.arrivalDate')}>
          <DateInput
            id="departure-arrival-date"
            value={arrivalDate}
            onChange={(value) => {
              setArrivalDate(value);
            }}
            invalid={shown('arrival') != null}
          />
        </FormField>
        <FormField id="departure-arrival-time" label={t('fleets.departures.arrivalTime')}>
          <TimeInput
            id="departure-arrival-time"
            value={arrivalTime}
            onChange={setArrivalTime}
            invalid={shown('arrival') != null}
          />
        </FormField>
        <FormField id="departure-arrival-soc" label={t('fleets.departures.arrivalSocPercent')}>
          <Input
            id="departure-arrival-soc"
            type="number"
            inputMode="numeric"
            value={arrivalSoc}
            onChange={(e) => {
              setArrivalSoc(e.target.value);
            }}
            invalid={shown('arrivalSoc') != null}
          />
        </FormField>
      </div>
      <p className="text-xs text-muted-foreground">{t('fleets.departures.arrivalHelp')}</p>
      {shown('arrival') != null && <FieldError>{shown('arrival')}</FieldError>}
      {shown('arrivalSoc') != null && <FieldError>{shown('arrivalSoc')}</FieldError>}

      <TargetFields
        idPrefix="departure"
        values={target}
        onChange={setTarget}
        error={shown('target')}
        maxError={shown('targetMax')}
      />

      {mutation.isError && (
        <SaveError>{getErrorMessage(mutation.error, t, 'fleets.departures.saveFailed')}</SaveError>
      )}

      <DialogFooter>
        <CancelButton onClick={onDone} />
        {departure != null ? (
          <SaveButton access="fleets:write" isPending={mutation.isPending} />
        ) : (
          <CreateButton
            access="fleets:write"
            type="submit"
            label={t('fleets.departures.addDeparture')}
            disabled={mutation.isPending}
          />
        )}
      </DialogFooter>
    </form>
  );
}
