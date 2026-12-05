// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { INVOICE_LABELS, INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import type {
  InvoiceTableColumn,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface Props {
  document: InvoiceTemplateDocument;
  column: InvoiceTableColumn;
  onChange: (document: InvoiceTemplateDocument) => void;
  disabled?: boolean;
}

/**
 * The column caption in each invoice language. A standard column edits the
 * template label `columns.<key>`; the custom column has its own captions.
 */
export function ColumnCaptionFields({
  document,
  column,
  onChange,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-1 items-start gap-4 pt-3 md:grid-cols-2">
      {INVOICE_LANGUAGES.map((language) => {
        const id = `invoice-column-${column.key}-caption-${language}`;
        const value =
          column.key === 'custom'
            ? column.label[language]
            : document.labels[language][`columns.${column.key}`];
        const placeholder =
          column.key === 'custom' ? '' : INVOICE_LABELS[language].columns[column.key];
        return (
          <div key={language} className="space-y-2">
            <Label htmlFor={id}>
              {t('invoiceTemplates.columnFormat.caption', {
                language: t(`invoiceTemplates.languages.${language}`),
              })}
            </Label>
            <Input
              id={id}
              value={value}
              placeholder={placeholder}
              disabled={disabled}
              onChange={(e) => {
                const text = e.target.value;
                if (column.key === 'custom') {
                  onChange({
                    ...document,
                    columns: document.columns.map((c) =>
                      c.key === 'custom' ? { ...c, label: { ...c.label, [language]: text } } : c,
                    ),
                  });
                  return;
                }
                onChange({
                  ...document,
                  labels: {
                    ...document.labels,
                    [language]: { ...document.labels[language], [`columns.${column.key}`]: text },
                  },
                });
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
