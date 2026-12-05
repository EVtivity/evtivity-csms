// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { INVOICE_LABELS, type InvoiceLanguage } from '@evtivity/lib/invoice-labels';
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
  /** The invoice language the editor edits. */
  language: InvoiceLanguage;
  disabled?: boolean;
}

/**
 * The column caption in the invoice language the editor edits. A standard
 * column edits the template label `columns.<key>`; the custom column has its
 * own captions. The other languages keep their captions while hidden.
 */
export function ColumnCaptionFields({
  document,
  column,
  onChange,
  language,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const id = `invoice-column-${column.key}-caption-${language}`;
  const caption =
    column.key === 'custom'
      ? column.label[language]
      : document.labels[language][`columns.${column.key}`];
  const standard = column.key === 'custom' ? '' : INVOICE_LABELS[language].columns[column.key];

  const setCaption = (text: string): void => {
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
  };

  return (
    <div className="space-y-2 pt-3">
      <Label htmlFor={id}>
        {t('invoiceTemplates.columnFormat.caption', {
          language: t(`invoiceTemplates.languages.${language}`),
        })}
      </Label>
      <Input
        id={id}
        value={caption}
        placeholder={standard}
        disabled={disabled}
        onChange={(e) => {
          setCaption(e.target.value);
        }}
      />
    </div>
  );
}
