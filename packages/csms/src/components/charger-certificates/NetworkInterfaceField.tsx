// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { OCPP201_NETWORK_INTERFACES } from '@evtivity/lib/ocpp-version';
import type { Ocpp201NetworkInterface } from '@evtivity/lib/ocpp-version';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';

/** The network interface of the new network profile, which OCPP 2.0.1 asks the CSMS for. */
export function NetworkInterfaceField({
  value,
  onChange,
}: {
  value: Ocpp201NetworkInterface;
  onChange: (value: Ocpp201NetworkInterface) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField
      id="certificate-network-interface"
      label={t('stations.networkInterface')}
      help={t('stations.networkInterfaceHelp')}
    >
      <Select
        id="certificate-network-interface"
        value={value}
        onChange={(e) => {
          onChange(e.target.value as Ocpp201NetworkInterface);
        }}
      >
        {OCPP201_NETWORK_INTERFACES.map((name) => (
          <option key={name} value={name}>
            {name.startsWith('Wireless')
              ? t('stations.networkInterfaceWireless', { n: name.slice(-1) })
              : t('stations.networkInterfaceWired', { n: name.slice(-1) })}
          </option>
        ))}
      </Select>
    </FormField>
  );
}
