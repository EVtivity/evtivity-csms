// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { Card, CardContent } from '@/components/ui/card';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { isTypedEvccid } from '@evtivity/lib/vehicle-id';
import { modelForMake } from '@evtivity/lib/vehicle-model';
import {
  FIRST_VEHICLE_YEAR,
  isVehicleYear,
  lastVehicleYear,
  vehicleYearOptions,
} from '@evtivity/lib/vehicle-year';
import {
  VehicleAppearanceFields,
  type VehicleAppearance,
} from '@/components/VehicleAppearanceFields';
import {
  VehicleBatteryFields,
  batteryBodyValue,
  vehicleBatteryErrors,
  type VehicleBattery,
} from '@/components/VehicleBatteryFields';
import { VehicleAcPhasesField, type VehicleAcPhases } from '@/components/VehicleAcPhasesField';
import { useCreatedToast } from '@/components/saved-message';
import {
  VehiclePreconditioningFields,
  preconditioningInputValues,
  preconditioningMinutesBody,
  preconditioningPowerBody,
  vehiclePreconditioningErrors,
  type VehiclePreconditioning,
} from '@/components/VehiclePreconditioningFields';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface VehicleLookup {
  makes: string[];
  models: { make: string; model: string }[];
}

const YEAR_OPTIONS = vehicleYearOptions();

interface Vehicle {
  id: string;
  driverId: string;
  make: string | null;
  model: string | null;
  year: string | null;
  vin: string | null;
  licensePlate: string | null;
}

export function VehicleCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState('');
  const [vin, setVin] = useState('');
  const [licensePlate, setLicensePlate] = useState('');
  const [appearance, setAppearance] = useState<VehicleAppearance>({
    color: null,
    bodyType: null,
  });
  const [battery, setBattery] = useState<VehicleBattery>({
    batteryCapacityKwh: '',
    maxChargePowerKw: '',
  });
  const [acPhases, setAcPhases] = useState<VehicleAcPhases | null>(null);
  const [preconditioning, setPreconditioning] = useState<VehiclePreconditioning>(
    preconditioningInputValues(),
  );
  const [evccid, setEvccid] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const { data: lookup } = useQuery({
    queryKey: ['vehicle-lookup'],
    queryFn: () => api.get<VehicleLookup>('/v1/vehicles/lookup'),
    staleTime: 5 * 60 * 1000,
  });

  const filteredModels = useMemo(() => {
    if (lookup == null) return [];
    const trimmed = make.trim().toLowerCase();
    if (trimmed === '') return lookup.models.map((m) => m.model);
    return lookup.models.filter((m) => m.make.toLowerCase() === trimmed).map((m) => m.model);
  }, [lookup, make]);

  const createMutation = useCreateMutation({
    mutationFn: (body: {
      make: string;
      model: string;
      year?: string;
      vin?: string;
      licensePlate?: string;
      evccid?: string;
      color?: string;
      bodyType?: string;
      batteryCapacityKwh?: number;
      maxChargePowerKw?: number;
      acPhases?: VehicleAcPhases;
      preconditioningPowerKw?: number;
      preconditioningMinutes?: number;
    }) => api.post<Vehicle>(`/v1/drivers/${id ?? ''}/vehicles`, body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', id ?? '', 'vehicles'] });
      createdToast();
      void navigate(`/drivers/${id ?? ''}/vehicles/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!make.trim()) errors.make = t('validation.required');
    if (!model.trim()) errors.model = t('validation.required');
    if (year.trim() !== '' && !isVehicleYear(year.trim())) {
      errors.year = t('vehicles.yearFormat', {
        from: FIRST_VEHICLE_YEAR,
        to: lastVehicleYear(),
      });
    }
    if (vin.trim() !== '' && !/^[A-HJ-NPR-Z0-9]{17}$/i.test(vin.trim())) {
      errors.vin = t('vehicles.vinFormat');
    }
    if (evccid.trim() !== '' && !isTypedEvccid(evccid)) {
      errors.evccid = t('vehicles.evccidFormat');
    }
    Object.assign(errors, vehicleBatteryErrors(battery, t));
    Object.assign(errors, vehiclePreconditioningErrors(preconditioning, t));
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    make,
    model,
    year,
    vin,
    licensePlate,
    evccid,
    ...appearance,
    ...battery,
    acPhases,
    ...preconditioning,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const body: {
      make: string;
      model: string;
      year?: string;
      vin?: string;
      licensePlate?: string;
      evccid?: string;
      color?: string;
      bodyType?: string;
      batteryCapacityKwh?: number;
      maxChargePowerKw?: number;
      acPhases?: VehicleAcPhases;
      preconditioningPowerKw?: number;
      preconditioningMinutes?: number;
    } = { make, model };
    if (year.trim() !== '') body.year = year.trim();
    if (vin.trim() !== '') body.vin = vin.trim();
    if (licensePlate.trim() !== '') body.licensePlate = licensePlate;
    if (evccid.trim() !== '') body.evccid = evccid.trim();
    if (appearance.color != null) body.color = appearance.color;
    if (appearance.bodyType != null) body.bodyType = appearance.bodyType;
    const capacity = batteryBodyValue(battery.batteryCapacityKwh);
    if (capacity != null) body.batteryCapacityKwh = capacity;
    const maxPower = batteryBodyValue(battery.maxChargePowerKw);
    if (maxPower != null) body.maxChargePowerKw = maxPower;
    if (acPhases != null) body.acPhases = acPhases;
    const preconditioningPower = preconditioningPowerBody(preconditioning);
    if (preconditioningPower != null) body.preconditioningPowerKw = preconditioningPower;
    body.preconditioningMinutes = preconditioningMinutesBody(preconditioning);
    createMutation.mutate(body);
  }

  return (
    <DetailPage backTo={`/drivers/${id ?? ''}?tab=vehicles`} title={t('vehicles.createVehicle')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              <FormField
                id="vehicle-make"
                label={t('vehicles.make')}
                error={hasSubmitted && errors.make}
              >
                <Combobox
                  id="vehicle-make"
                  value={make}
                  onChange={setMake}
                  onCommit={(value) => {
                    setModel(modelForMake(model, value, lookup?.models ?? []));
                  }}
                  options={lookup?.makes ?? []}
                />
              </FormField>
              <FormField
                id="vehicle-model"
                label={t('vehicles.model')}
                error={hasSubmitted && errors.model}
              >
                <Combobox
                  id="vehicle-model"
                  value={model}
                  onChange={setModel}
                  options={filteredModels}
                />
              </FormField>
              <FormField
                id="vehicle-year"
                label={t('vehicles.year')}
                error={hasSubmitted && errors.year}
              >
                <Combobox
                  id="vehicle-year"
                  value={year}
                  onChange={setYear}
                  options={YEAR_OPTIONS}
                  inputMode="numeric"
                  maxLength={4}
                />
              </FormField>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="vehicle-vin"
                label={t('vehicles.vin')}
                error={hasSubmitted && errors.vin}
              >
                <Input
                  id="vehicle-vin"
                  value={vin}
                  onChange={(e) => {
                    setVin(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="vehicle-plate"
                label={t('vehicles.licensePlate')}
                error={hasSubmitted && errors.licensePlate}
              >
                <Input
                  id="vehicle-plate"
                  value={licensePlate}
                  onChange={(e) => {
                    setLicensePlate(e.target.value);
                  }}
                />
              </FormField>
              <VehicleAppearanceFields
                idPrefix="vehicle"
                value={appearance}
                onChange={setAppearance}
              />
              <VehicleBatteryFields
                idPrefix="vehicle"
                value={battery}
                onChange={setBattery}
                errors={hasSubmitted ? vehicleBatteryErrors(battery, t) : undefined}
              />
              <VehicleAcPhasesField idPrefix="vehicle" value={acPhases} onChange={setAcPhases} />
              <VehiclePreconditioningFields
                idPrefix="vehicle"
                value={preconditioning}
                onChange={setPreconditioning}
                errors={hasSubmitted ? vehiclePreconditioningErrors(preconditioning, t) : undefined}
              />
              <FormField
                id="vehicle-evccid"
                label={t('vehicles.evccid')}
                help={t('vehicles.evccidHelp')}
                error={hasSubmitted && errors.evccid}
                className="md:col-span-2"
              >
                <Input
                  id="vehicle-evccid"
                  value={evccid}
                  onChange={(e) => {
                    setEvccid(e.target.value);
                  }}
                  maxLength={255}
                  invalid={hasSubmitted && errors.evccid != null}
                />
              </FormField>
            </div>
            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate(`/drivers/${id ?? ''}?tab=vehicles`);
                }}
              />
              <CreateButton
                access="drivers:write"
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
