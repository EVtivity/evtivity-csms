// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import type { InvoiceTemplateSummary } from '@/lib/invoice-templates';

interface Props {
  id: string;
  /** '' is the default template. */
  value: string;
  onChange: (value: string) => void;
  templates: readonly InvoiceTemplateSummary[];
  help: string;
  disabled?: boolean;
}

/** Picks the invoice template of a fleet or a driver; the first option is the default template. */
export function TemplateSelect({
  id,
  value,
  onChange,
  templates,
  help,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const listed = templates.some((tpl) => tpl.id === value);
  return (
    <FormField id={id} label={t('invoiceTemplates.assignment.label')} as="custom">
      <Select
        id={id}
        value={value}
        disabled={disabled}
        aria-describedby={`${id}-help`}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="">{t('invoiceTemplates.assignment.default')}</option>
        {templates.map((tpl) => (
          <option key={tpl.id} value={tpl.id}>
            {tpl.name}
          </option>
        ))}
        {value !== '' && !listed && <option value={value}>{t('common.unnamedTemplate')}</option>}
      </Select>
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {help}
      </p>
    </FormField>
  );
}
