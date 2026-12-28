// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { endNotAfterStart } from '@/lib/date-time-range';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { InfoNote } from '@/components/ui/info-note';
import { DriverCombobox } from '@/components/driver-combobox';
import { SiteCombobox } from '@/components/site-combobox';
import { StationCombobox, type StationSelection } from '@/components/station-combobox';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { formatConnectorPowerKw } from '@/lib/connector-rating';
import { useCreatedToast } from '@/components/saved-message';
import {
  getDefaultStartsAt,
  getDefaultExpiresAt,
  isStartsAtInFuture,
} from '@/lib/reservation-datetime';
import { fromZonedInput, toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { SiteTimeZone } from '@/lib/site-timezone';
import { useUserTimezone } from '@/lib/timezone';
import { useConnectorTypeLabel } from '@/hooks/use-connector-type-label';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Reservation {
  id: string;
}

interface Connector {
  connectorId: number;
  connectorType: string | null;
  maxPowerKw: number | null;
  status: string;
}

interface Evse {
  evseId: number;
  status: string;
  connectors: Connector[];
}

// Datetime helpers extracted to packages/csms/src/lib/reservation-datetime.ts so
// the bulk reservation flow can share the same defaults and validation.

export function ReservationCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const userTimezone = useUserTimezone();
  const typeLabel = useConnectorTypeLabel();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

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

  // Fetch EVSEs/connectors when station is selected
  const connectorsQuery = useQuery({
    queryKey: ['stations', selectedStation?.id, 'connectors'],
    queryFn: () => api.get<Evse[]>(`/v1/stations/${selectedStation?.id ?? ''}/connectors`),
    enabled: selectedStation != null,
  });

  // Flatten connectors with their parent EVSE ID for the dropdown
  const connectorOptions = useMemo(() => {
    if (connectorsQuery.data == null) return [];
    const options: Array<{ key: string; evseId: number; connectorId: number; label: string }> = [];
    for (const evse of connectorsQuery.data) {
      for (const conn of evse.connectors) {
        const type = typeLabel(conn.connectorType);
        const power =
          conn.maxPowerKw != null ? `${formatConnectorPowerKw(conn.maxPowerKw)} kW` : '';
        const label = `Port ${String(evse.evseId)}-${String(conn.connectorId)}: ${type}${power ? ` (${power})` : ''}`;
        options.push({
          key: `${String(evse.evseId)}-${String(conn.connectorId)}`,
          evseId: evse.evseId,
          connectorId: conn.connectorId,
          label,
        });
      }
    }
    return options;
  }, [connectorsQuery.data, typeLabel]);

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

  const createMutation = useMutation({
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

    // Map selected connector back to EVSE ID
    const selectedOption = connectorOptions.find((o) => o.key === selectedConnectorKey);
    if (selectedOption != null) {
      body.evseId = selectedOption.evseId;
    }

    if (selectedDriver != null) {
      body.driverId = selectedDriver.id;
    }
    createMutation.mutate(body);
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
                onSelect={setSelectedStation}
                siteId={selectedSiteId || undefined}
              />
            </FormField>
            <FormField
              id="reservation-connector-select"
              label={t('reservations.connector')}
              as="custom"
              error={hasSubmitted && errors.evseId}
            >
              {selectedStation != null && connectorOptions.length > 0 ? (
                <Select
                  id="reservation-connector-select"
                  value={selectedConnectorKey}
                  onChange={(e) => {
                    setSelectedConnectorKey(e.target.value);
                  }}
                >
                  <option value="">{t('reservations.selectConnector')}</option>
                  {connectorOptions.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              ) : (
                <Select id="reservation-connector-select" disabled>
                  <option value="">
                    {selectedStation == null
                      ? t('reservations.selectStationFirst')
                      : t('common.loading')}
                  </option>
                </Select>
              )}
            </FormField>
            <SiteTimeZone timezone={selectedStation?.siteTimezone ?? null}>
              <DateTimeRangeControl
                id="reservation"
                from={startsAt}
                to={expiresAt}
                onFromChange={setStartsAt}
                onToChange={setExpiresAt}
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
                onSelect={setSelectedDriver}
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
