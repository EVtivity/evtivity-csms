// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Select } from '@/components/ui/select';
import { useTranslation } from 'react-i18next';
import { timezoneOptions } from '@evtivity/lib/timezone-options';

interface TimezoneSelectProps {
  id?: string | undefined;
  /** Marks the control invalid (set by `FormField`). */
  invalid?: boolean | undefined;
  'aria-describedby'?: string | undefined;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean | undefined;
}

/** The time zones of `@evtivity/lib/timezone-options`; a stored one outside the list stays selectable. */
export function TimezoneSelect({
  id,
  invalid,
  'aria-describedby': describedBy,
  value,
  onChange,
  disabled,
}: TimezoneSelectProps): React.JSX.Element {
  const { i18n } = useTranslation();
  return (
    <Select
      id={id}
      invalid={invalid}
      aria-describedby={describedBy}
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value);
      }}
    >
      {timezoneOptions(i18n.language, value).map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </Select>
  );
}
