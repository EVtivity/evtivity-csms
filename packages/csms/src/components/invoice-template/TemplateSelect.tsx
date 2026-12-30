// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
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

/**
 * Picks the invoice template of a fleet or a driver; the first option is the default template.
 * A chosen template that left the list (archived meanwhile) keeps its name, with an error.
 */
export function TemplateSelect({
  id,
  value,
  onChange,
  templates,
  help,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const [lastListed, setLastListed] = useState<{ id: string; name: string } | null>(null);
  const listed = templates.find((tpl) => tpl.id === value);
  if (listed != null && (lastListed?.id !== listed.id || lastListed.name !== listed.name)) {
    setLastListed({ id: listed.id, name: listed.name });
  }
  const missing = value !== '' && listed == null;
  // The built-in templates are always listed, so an empty list has not loaded.
  const gone = missing && templates.length > 0;
  return (
    <FormField
      id={id}
      label={t('invoiceTemplates.assignment.label')}
      help={help}
      error={gone ? t('common.choiceGone') : undefined}
    >
      <Select
        id={id}
        value={value}
        disabled={disabled}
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
        {missing && (
          <option value={value}>
            {lastListed?.id === value ? lastListed.name : t('common.unnamedTemplate')}
          </option>
        )}
      </Select>
    </FormField>
  );
}
