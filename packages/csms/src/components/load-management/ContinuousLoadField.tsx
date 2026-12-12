// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { FieldError } from '@/components/ui/field-error';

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
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  return (
    <FormField id={id} label={t('loadManagement.continuousLoad')} as="custom">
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
        aria-invalid={error != null}
        aria-describedby={error != null ? `${errorId} ${helpId}` : helpId}
        invalid={error != null}
      />
      {error != null && <FieldError id={errorId}>{error}</FieldError>}
      <p id={helpId} className="text-xs text-muted-foreground">
        {t('loadManagement.continuousLoadHelp')}
      </p>
    </FormField>
  );
}
