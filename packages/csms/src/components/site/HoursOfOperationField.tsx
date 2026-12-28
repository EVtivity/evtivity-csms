// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Textarea } from '@/components/ui/textarea';
import { FormField } from '@/components/ui/form-field';

interface HoursOfOperationFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  error?: React.ReactNode;
}

export function HoursOfOperationField({
  id,
  value,
  onChange,
  error,
}: HoursOfOperationFieldProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <FormField id={id} label={t('sites.hoursOfOperation')} error={error}>
      <Textarea
        id={id}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        placeholder={t('sites.hoursOfOperationPlaceholder')}
        rows={3}
      />
    </FormField>
  );
}
