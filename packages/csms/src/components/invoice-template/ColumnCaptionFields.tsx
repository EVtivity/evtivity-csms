// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { INVOICE_LABELS, type InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import {
  INVOICE_TEMPLATE_LABEL_MAX_LENGTH,
  isCustomInvoiceColumn,
} from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceTableColumn,
  InvoiceTemplateDocument,
} from '@evtivity/lib/invoice-template-document';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { templateTextError } from '@/lib/invoice-templates';

interface Props {
  document: InvoiceTemplateDocument;
  column: InvoiceTableColumn;
  onChange: (document: InvoiceTemplateDocument) => void;
  /** The invoice language the editor edits. */
  language: InvoiceLanguage;
  /** The editor's save problems: the caption shows its own. */
  problems?: readonly string[];
  disabled?: boolean;
}

/** The caption of a column as the problem codes name it. */
export function captionSubject(column: InvoiceTableColumn, language: InvoiceLanguage): string {
  return isCustomInvoiceColumn(column)
    ? `${language}.${column.key}`
    : `${language}.columns.${column.key}`;
}

/**
 * The column caption in the invoice language the editor edits. A standard
 * column edits the template label `columns.<key>`; each custom column has its
 * own captions. The other languages keep their captions while hidden.
 */
export function ColumnCaptionFields({
  document,
  column,
  onChange,
  language,
  problems = [],
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const id = `invoice-column-${column.key}-caption-${language}`;
  const custom = isCustomInvoiceColumn(column);
  const caption = isCustomInvoiceColumn(column)
    ? column.label[language]
    : document.labels[language][`columns.${column.key}`];
  const standard = isCustomInvoiceColumn(column)
    ? ''
    : INVOICE_LABELS[language].columns[column.key];

  const error = templateTextError(problems, captionSubject(column, language), t);

  const setCaption = (text: string): void => {
    if (custom) {
      onChange({
        ...document,
        columns: document.columns.map((c) =>
          c.key === column.key && isCustomInvoiceColumn(c)
            ? { ...c, label: { ...c.label, [language]: text } }
            : c,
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
    <FormField
      id={id}
      label={t('invoiceTemplates.columnFormat.caption', {
        language: t(`invoiceTemplates.languages.${language}`),
      })}
      help={
        error == null
          ? t('validation.maxLength', { max: INVOICE_TEMPLATE_LABEL_MAX_LENGTH })
          : undefined
      }
      error={error}
      className="pt-3"
    >
      <Input
        id={id}
        value={caption}
        placeholder={standard}
        disabled={disabled}
        onChange={(e) => {
          setCaption(e.target.value);
        }}
      />
    </FormField>
  );
}
