// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { endNotAfterStart } from '@/lib/date-time-range';
import { Card, CardContent } from '@/components/ui/card';
import { InfoNote } from '@/components/ui/info-note';
import { ConnectorSelect } from '@/components/connector-select';
import { DriverCombobox } from '@/components/driver-combobox';
import { SiteCombobox } from '@/components/site-combobox';
import { StationCombobox, type StationSelection } from '@/components/station-combobox';
import { ReservationsOffNote } from '@/components/reservation/ReservationsOffNote';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { useCreatedToast } from '@/components/saved-message';
import {
  getDefaultStartsAt,
  getDefaultExpiresAt,
  isStartsAtInFuture,
} from '@/lib/reservation-datetime';
import { fromZonedInput, toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { SiteTimeZone } from '@/lib/site-timezone';
import { useUserTimezone } from '@/lib/timezone';
import { evseIdOfChoice, useConnectorChoices } from '@/hooks/use-connector-choices';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Reservation {
  id: string;
}

// Datetime helpers extracted to packages/csms/src/lib/reservation-datetime.ts so
// the bulk reservation flow can share the same defaults and validation.

export function ReservationCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const userTimezone = useUserTimezone();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { reservationEnabled } = useFeatureFlags().flags;

  const [selectedSiteId, setSelectedSiteId] = useState('');
  const [selectedStation, setSelectedStation] = useState<StationSelection | null>(null);
  const [selectedConnectorKey, setSelectedConnectorKey] = useState('');
  const [selectedDriver, setSelectedDriver] = useState<{ id: string; name: string } | null>(null);
  // The times are in the zone of the station's site, named beside the fields. Null: the
  // default moment, which stays the same moment when a station in another zone is picked;
  // a time the operator entered stays as entered.
  const timezone = selectedStation?.siteTimezone ?? userTimezone;
  const [defaultStart] = useState(() =>
    fromZonedInput(getDefaultStartsAt(userTimezone), userTimezone),
  );
  const [startsAtPick, setStartsAt] = useState<string | null>(null);
  const [expiresAtPick, setExpiresAt] = useState<string | null>(null);
  const startsAt = startsAtPick ?? toZonedInput(defaultStart, timezone);
  const expiresAt =
    expiresAtPick ?? getDefaultExpiresAt(toZonedInput(defaultStart, timezone), timezone);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  // Reset station and connector when site changes
  useEffect(() => {
    setSelectedStation(null);
    setSelectedConnectorKey('');
  }, [selectedSiteId]);

  const connectorChoices = useConnectorChoices(selectedStation?.id);

  // Reset connector selection when station changes
  useEffect(() => {
    setSelectedConnectorKey('');
  }, [selectedStation?.id]);

  // System-wide reservation policy (max hours, cancellation fee, ...). Public
  // endpoint so we don't need a separate operator query.
  const policyQuery = useQuery({
    queryKey: ['reservation-policy'],
    queryFn: () => api.get<{ reservationMaxHours: number }>('/v1/portal/features'),
    staleTime: 5 * 60_000,
  });
  const maxHours = policyQuery.data?.reservationMaxHours ?? 0;

  // Driver payment-method probe. Reservation may incur a no-show holding fee
  // or cancellation fee, so the API requires a default payment method when a
  // driver is attached. Block submit upfront for a clearer UX.
  const driverPaymentMethodsQuery = useQuery({
    queryKey: ['driver-payment-methods', selectedDriver?.id],
    queryFn: () =>
      api.get<{ id: number; isDefault: boolean }[]>(
        `/v1/drivers/${selectedDriver?.id ?? ''}/payment-methods`,
      ),
    enabled: selectedDriver != null,
  });
  const driverHasDefaultPm =
    driverPaymentMethodsQuery.data != null &&
    driverPaymentMethodsQuery.data.some((pm) => pm.isDefault);
  const driverPaymentMissing =
    selectedDriver != null && driverPaymentMethodsQuery.data != null && !driverHasDefaultPm;

  const createMutation = useCreateMutation({
    mutationFn: (body: {
      stationId: string;
      evseId?: number;
      driverId?: string;
      expiresAt: string;
      startsAt?: string;
    }) => api.post<Reservation>('/v1/reservations', body),
    onSuccess: (created) => {
      // Invalidate every cached reservations query (list, station tab, driver
      // tab, etc.) so the operator sees the new row when they navigate back.
      void queryClient.invalidateQueries({ queryKey: ['reservations'] });
      createdToast();
      void navigate(`/reservations/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (selectedStation == null) errors.stationId = t('validation.required');
    // Never the whole station because its connectors are not known yet.
    else if (!connectorChoices.isLoaded) errors.evseId = t('reservations.connectorsNotLoaded');
    if (startsAt.trim() === '') errors.startsAt = t('validation.required');
    if (expiresAt.trim() === '') errors.expiresAt = t('validation.required');
    else if (endNotAfterStart(startsAt, expiresAt, timezone))
      errors.expiresAt = t('validation.endAfterStart');
    if (driverPaymentMissing) errors.driverId = t('reservations.paymentMethodRequired');
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    stationId: selectedStation?.id,
    evseId: selectedConnectorKey,
    startsAt,
    expiresAt,
    driverId: selectedDriver?.id,
  });

  /** A refusal belongs to the values it was given for: any change takes it away. */
  function clearing<T>(set: (value: T) => void): (value: T) => void {
    return (value) => {
      if (createMutation.isError) createMutation.reset();
      set(value);
    };
  }

  const isStartInFuture = isStartsAtInFuture(startsAt, timezone);

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    if (selectedStation == null) return;

    const body: {
      stationId: string;
      evseId?: number;
      driverId?: string;
      expiresAt: string;
      startsAt?: string;
    } = {
      stationId: selectedStation.stationId,
      expiresAt: zonedInputToIso(expiresAt, timezone),
    };

    if (startsAt.trim() !== '') {
      body.startsAt = zonedInputToIso(startsAt, timezone);
    }

    const evseId = evseIdOfChoice(selectedConnectorKey);
    if (evseId != null) body.evseId = evseId;

    if (selectedDriver != null) {
      body.driverId = selectedDriver.id;
    }
    createMutation.mutate(body);
  }

  if (!reservationEnabled) {
    return (
      <DetailPage backTo="/reservations" title={t('reservations.createReservation')}>
        <Card>
          <CardContent className="pt-6">
            <ReservationsOffNote />
          </CardContent>
        </Card>
      </DetailPage>
    );
  }

  return (
    <DetailPage backTo="/reservations" title={t('reservations.createReservation')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField id="reservation-site-select" label={t('stations.site')}>
              <SiteCombobox
                id="reservation-site-select"
                value={selectedSiteId}
                placeholder={t('reservations.allSites')}
                onChange={(id) => {
                  setSelectedSiteId(id);
                }}
              />
            </FormField>
            <FormField
              id="reservations-station-id"
              label={t('reservations.stationId')}
              error={hasSubmitted && errors.stationId ? errors.stationId : undefined}
            >
              <StationCombobox
                id="reservations-station-id"
                value={selectedStation}
                onSelect={clearing(setSelectedStation)}
                siteId={selectedSiteId || undefined}
              />
            </FormField>
            <FormField
              id="reservation-connector-select"
              label={t('reservations.connector')}
              error={hasSubmitted && errors.evseId}
            >
              <ConnectorSelect
                id="reservation-connector-select"
                hasStation={selectedStation != null}
                choices={connectorChoices}
                value={selectedConnectorKey}
                onChange={clearing(setSelectedConnectorKey)}
              />
            </FormField>
            <SiteTimeZone timezone={selectedStation?.siteTimezone ?? null}>
              <DateTimeRangeControl
                id="reservation"
                from={startsAt}
                to={expiresAt}
                onFromChange={clearing(setStartsAt)}
                onToChange={clearing(setExpiresAt)}
                labels={{ from: t('reservations.startsAt'), to: t('reservations.expiresAt') }}
                errors={{
                  from: hasSubmitted ? errors.startsAt : undefined,
                  to: hasSubmitted ? errors.expiresAt : undefined,
                }}
              />
            </SiteTimeZone>
            <InfoNote>
              {maxHours > 0
                ? `${t('reservations.maxHoursHint', { hours: maxHours })} ${t('reservations.noShowFeeNote')}`
                : t('reservations.noShowFeeNote')}
            </InfoNote>
            {isStartInFuture && <InfoNote>{t('reservations.scheduledNote')}</InfoNote>}
            <FormField
              id="reservations-driver"
              label={t('reservations.driver')}
              error={
                selectedDriver != null && driverPaymentMissing
                  ? t('reservations.paymentMethodRequired')
                  : undefined
              }
            >
              <DriverCombobox
                id="reservations-driver"
                value={selectedDriver}
                onSelect={clearing(setSelectedDriver)}
              />
            </FormField>
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/reservations');
                }}
              />
              <CreateButton
                access="reservations:write"
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
