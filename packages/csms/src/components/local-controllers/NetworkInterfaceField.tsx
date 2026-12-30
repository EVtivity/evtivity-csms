// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { OCPP201_NETWORK_INTERFACES } from '@evtivity/lib/ocpp-version';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';

/**
 * The network interface an OCPP 2.0.1 station uses for its new address. That
 * version has no "any interface", so the person names it.
 */
export function NetworkInterfaceField({
  id,
  value,
  onChange,
  submitted,
  className,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Shows the error of an empty field. */
  submitted: boolean;
  /** Layout classes only. */
  className?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      label={t('localControllers.station.interface')}
      error={submitted && value === '' ? t('validation.selectRequired') : undefined}
      className={className}
    >
      <Select
        id={id}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="">{t('localControllers.station.selectInterface')}</option>
        {OCPP201_NETWORK_INTERFACES.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </Select>
    </FormField>
  );
}
