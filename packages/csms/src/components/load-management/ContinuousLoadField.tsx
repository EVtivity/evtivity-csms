// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';

interface ContinuousLoadFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** The site country default, shown while the field is empty. */
  defaultPercent: number;
  error?: string | null;
}

/**
 * Continuous Load (%) of a panel, circuit or unit box, beside its breaker or
 * fuse rating: a whole number from 50 to 100, empty for the site country default.
 */
export function ContinuousLoadField({
  id,
  value,
  onChange,
  defaultPercent,
  error,
}: ContinuousLoadFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField
      id={id}
      label={t('loadManagement.continuousLoad')}
      error={error}
      help={t('loadManagement.continuousLoadHelp')}
    >
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        value={value}
        placeholder={t('loadManagement.continuousLoadPlaceholder', {
          percent: String(defaultPercent),
        })}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      />
    </FormField>
  );
}
