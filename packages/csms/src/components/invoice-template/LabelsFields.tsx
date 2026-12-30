// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { RotateCcw } from 'lucide-react';
import { INVOICE_LABELS, INVOICE_LANGUAGES } from '@evtivity/lib/invoice-labels';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import {
  INVOICE_TEMPLATE_LABEL_KEYS,
  flattenInvoiceLabels,
} from '@evtivity/lib/invoice-template-document';
import type {
  InvoiceTemplateDocument,
  InvoiceTemplateLabelKey,
} from '@evtivity/lib/invoice-template-document';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { FieldError } from '@/components/ui/field-error';
import { templateTextError } from '@/lib/invoice-templates';

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  language: InvoiceLanguage;
  /** The editor's save problems: each label shows its own. */
  problems?: readonly string[];
  disabled?: boolean;
}

/** The UI language as an invoice language, English when the UI uses another one. */
export function uiInvoiceLanguage(uiLanguage: string): InvoiceLanguage {
  return (INVOICE_LANGUAGES as readonly string[]).includes(uiLanguage)
    ? (uiLanguage as InvoiceLanguage)
    : 'en';
}

/**
 * The printed wording of one invoice language. Each field is named by its
 * standard wording in the UI language and shows the standard wording of the
 * invoice language as its placeholder; Reset to Default puts it back.
 */
export function LabelsFields({
  document,
  onChange,
  language,
  problems = [],
  disabled = false,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const names = flattenInvoiceLabels(INVOICE_LABELS[uiInvoiceLanguage(i18n.language)]);
  const defaults = flattenInvoiceLabels(INVOICE_LABELS[language]);
  const labels = document.labels[language];

  const setLabel = (key: InvoiceTemplateLabelKey, text: string): void => {
    onChange({
      ...document,
      labels: { ...document.labels, [language]: { ...labels, [key]: text } },
    });
  };

  return (
    <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2" data-testid="labels-fields">
      {INVOICE_TEMPLATE_LABEL_KEYS.map((key) => {
        const id = `invoice-label-${language}-${key.replace('.', '-')}`;
        const value = labels[key];
        const error = templateTextError(problems, `${language}.${key}`, t);
        return (
          <div key={key} className="space-y-2">
            <Label htmlFor={id}>{names[key]}</Label>
            <div className="flex items-center gap-2">
              <Input
                id={id}
                value={value}
                placeholder={defaults[key]}
                disabled={disabled}
                invalid={error != null}
                aria-describedby={error != null ? `${id}-error` : undefined}
                onChange={(e) => {
                  setLabel(key, e.target.value);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={`${t('invoiceTemplates.resetLabel')}: ${names[key]}`}
                title={t('invoiceTemplates.resetLabel')}
                disabled={disabled || value === defaults[key]}
                onClick={() => {
                  setLabel(key, defaults[key]);
                }}
              >
                <RotateCcw className="h-4 w-4" />
              </Button>
            </div>
            {error != null && <FieldError id={`${id}-error`}>{error}</FieldError>}
          </div>
        );
      })}
    </div>
  );
}
