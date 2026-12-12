// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { DISTANCE_UNITS, isDistanceUnit, type DistanceUnit } from '@evtivity/lib/driver-defaults';
import { Select } from '@/components/ui/select';

const LABEL_KEYS = {
  miles: 'profile.distanceMiles',
  km: 'profile.distanceKm',
} as const satisfies Record<DistanceUnit, string>;

interface DistanceUnitSelectProps {
  id?: string | undefined;
  /** Marks the control invalid (set by `FormField`). */
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
  value: string;
  onChange: (value: DistanceUnit) => void;
  disabled?: boolean | undefined;
}

/** Miles or kilometers, the driver's distance unit. The CSMS holds its own copy. */
export function DistanceUnitSelect({
  id,
  invalid,
  'aria-describedby': describedBy,
  value,
  onChange,
  disabled,
}: DistanceUnitSelectProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Select
      id={id}
      invalid={invalid}
      aria-describedby={describedBy}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        if (isDistanceUnit(e.target.value)) onChange(e.target.value);
      }}
    >
      {DISTANCE_UNITS.map((unit) => (
        <option key={unit} value={unit}>
          {t(LABEL_KEYS[unit])}
        </option>
      ))}
    </Select>
  );
}
