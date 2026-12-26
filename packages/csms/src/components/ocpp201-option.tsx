// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';

interface Ocpp201OptionProps {
  value: string;
  /** Shown instead of the value. */
  label?: string;
  /** The value exists in OCPP 2.1 only and the station uses OCPP 2.0.1. */
  unavailable: boolean;
}

/** A select option that an OCPP 2.0.1 station cannot take is shown disabled, with the reason. */
export function Ocpp201Option({
  value,
  label = value,
  unavailable,
}: Ocpp201OptionProps): React.JSX.Element {
  const { t } = useTranslation();
  if (!unavailable) return <option value={value}>{label}</option>;
  const reason = t('stations.notAvailableOcpp201');
  return (
    <option value={value} disabled title={reason}>
      {`${label} (${reason})`}
    </option>
  );
}
