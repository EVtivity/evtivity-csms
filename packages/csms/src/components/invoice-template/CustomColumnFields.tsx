// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { INVOICE_LINE_TEXT_VARIABLES } from '@evtivity/lib/invoice-line-description';
import type { InvoiceCustomColumn } from '@evtivity/lib/invoice-template-document';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select } from '@/components/ui/select';

interface Props {
  column: InvoiceCustomColumn;
  onChange: (column: InvoiceCustomColumn) => void;
  disabled?: boolean;
}

/** The cell text of a custom column, with a picker that inserts a line variable at the cursor. */
export function CustomColumnFields({
  column,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const id = `invoice-column-${column.key}-text`;

  const insert = (variable: string): void => {
    const token = `{{${variable}}}`;
    const start = input.current?.selectionStart ?? column.text.length;
    const end = input.current?.selectionEnd ?? start;
    onChange({ ...column, text: column.text.slice(0, start) + token + column.text.slice(end) });
  };

  return (
    <div className="space-y-2 pt-3" data-testid={`${column.key}-column-fields`}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <Label htmlFor={id}>{t('invoiceTemplates.customColumn.text')}</Label>
        <Select
          className="w-auto"
          aria-label={`${t('invoiceTemplates.insertVariable')}: ${t('invoiceTemplates.customColumn.text')}`}
          value=""
          disabled={disabled}
          onChange={(e) => {
            if (e.target.value !== '') insert(e.target.value);
          }}
        >
          <option value="">{t('invoiceTemplates.insertVariable')}</option>
          {INVOICE_LINE_TEXT_VARIABLES.map((v) => (
            <option key={v} value={v}>
              {t(`invoiceTemplates.lineVariables.${v}`)}
            </option>
          ))}
        </Select>
      </div>
      <Input
        ref={input}
        id={id}
        value={column.text}
        disabled={disabled}
        aria-describedby={`${id}-help`}
        onChange={(e) => {
          onChange({ ...column, text: e.target.value });
        }}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t('invoiceTemplates.customColumn.textHelp')}
      </p>
    </div>
  );
}
