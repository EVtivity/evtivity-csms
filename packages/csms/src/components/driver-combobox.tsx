// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityCombobox } from '@/components/entity-combobox';

interface Driver {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
}

interface DriverComboboxProps {
  /** Ids of the help and error lines that describe the field (`FormField` passes them). */
  'aria-describedby'?: string | undefined;
  /** The input id, so a `Label htmlFor` names the field. */
  id?: string | undefined;
  /** Draws the field border in the error color (a form error after a submit). */
  invalid?: boolean | undefined;
  /** Shows the picked driver read-only (a viewer who may not change it). */
  disabled?: boolean | undefined;
  /** The search field text; a filter passes its "All" label. */
  placeholder?: string | undefined;
  /** The picked driver; with an empty name the name is read by id. */
  value: { id: string; name: string } | null;
  onSelect: (driver: { id: string; name: string } | null) => void;
}

function driverName(driver: Driver): string {
  return `${driver.firstName} ${driver.lastName}`;
}

/** Search the drivers by name or email and pick one (the first results show on focus). */
export function DriverCombobox({
  'aria-describedby': describedBy,
  id,
  invalid,
  disabled,
  placeholder,
  value,
  onSelect,
}: DriverComboboxProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <EntityCombobox<Driver>
      aria-describedby={describedBy}
      id={id}
      invalid={invalid}
      disabled={disabled}
      value={value?.id ?? ''}
      valueLabel={value?.name ?? null}
      onChange={(_driverId, driver) => {
        onSelect(driver == null ? null : { id: driver.id, name: driverName(driver) });
      }}
      placeholder={placeholder ?? t('tokens.searchDrivers')}
      aria-label={id == null ? t('tokens.searchDrivers') : undefined}
      pickedAriaLabel={id == null ? t('tokens.driver') : null}
      queryKey="drivers"
      source="/drivers"
      listPath="/v1/drivers"
      itemPath={(driverId) => `/v1/drivers/${encodeURIComponent(driverId)}`}
      getLabel={driverName}
      renderItem={(driver) => (
        <>
          <span className="font-medium">{driverName(driver)}</span>{' '}
          {driver.email && <span className="ml-2 text-muted-foreground">{driver.email}</span>}
        </>
      )}
    />
  );
}
