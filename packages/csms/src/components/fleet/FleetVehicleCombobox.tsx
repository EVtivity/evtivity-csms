// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox } from '@/components/entity-combobox';
import { vehicleLabel, type FleetVehicleOption } from './departure-types';

interface FleetVehicleComboboxProps {
  id: string;
  fleetId: string;
  /** The picked vehicle id, '' for none. */
  value: string;
  /** The picked vehicle as the caller knows it (an edited schedule). */
  vehicle?: Partial<FleetVehicleOption> | null | undefined;
  onChange: (vehicleId: string) => void;
  disabled?: boolean | undefined;
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
}

/** Search the vehicles of a fleet by plate, make, model, VIN or driver, and pick one. */
export function FleetVehicleCombobox({
  id,
  fleetId,
  value,
  vehicle,
  onChange,
  disabled,
  invalid,
  'aria-describedby': describedBy,
}: FleetVehicleComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<FleetVehicleOption>
      id={id}
      aria-describedby={describedBy}
      value={value}
      valueLabel={vehicle != null ? vehicleLabel(vehicle) : null}
      onChange={onChange}
      disabled={disabled}
      invalid={invalid}
      placeholder={t('fleets.departures.selectVehicle')}
      pickedAriaLabel={null}
      queryKey="fleet-vehicles"
      source="/fleets"
      listPath={`/v1/fleets/${encodeURIComponent(fleetId)}/vehicles`}
      getLabel={vehicleLabel}
    />
  );
}
