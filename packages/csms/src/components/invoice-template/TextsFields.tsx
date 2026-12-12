// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import {
  RichTextNotAllowedError,
  htmlToRichText,
  richTextToHtml,
} from '@evtivity/lib/invoice-rich-text';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { INVOICE_TEXT_VARIABLES } from '@evtivity/lib/invoice-template-rules';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { WysiwygEditor } from '@/components/wysiwyg-editor';
import type { WysiwygEditorHandle } from '@/components/wysiwyg-editor';
import { FieldError } from '@/components/ui/field-error';

const RICH_FIELDS = ['intro', 'closing', 'footer'] as const;
type RichField = (typeof RICH_FIELDS)[number];

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  language: InvoiceLanguage;
  disabled?: boolean;
}

/** One invoice text: bold, italic and lists, with a picker that inserts a variable. */
function RichTextField({
  field,
  language,
  document,
  onChange,
  disabled,
}: {
  field: RichField;
  language: InvoiceLanguage;
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  disabled: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const editor = useRef<WysiwygEditorHandle>(null);
  const [html, setHtml] = useState(() => richTextToHtml(document.texts[language][field]));
  const [refused, setRefused] = useState(false);
  const id = `invoice-text-${language}-${field}`;

  function update(next: string): void {
    setHtml(next);
    try {
      const rich = htmlToRichText(next);
      setRefused(false);
      onChange({
        ...document,
        texts: {
          ...document.texts,
          [language]: { ...document.texts[language], [field]: rich },
        },
      });
    } catch (err) {
      if (!(err instanceof RichTextNotAllowedError)) throw err;
      setRefused(true);
    }
  }

  return (
    <div className="space-y-2" data-testid={id}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <span className="text-sm font-medium">{t(`invoiceTemplates.textFields.${field}`)}</span>
        <Select
          className="w-auto"
          aria-label={`${t('invoiceTemplates.insertVariable')}: ${t(`invoiceTemplates.textFields.${field}`)}`}
          value=""
          disabled={disabled}
          onChange={(e) => {
            if (e.target.value !== '') editor.current?.insertText(`{{${e.target.value}}}`);
          }}
        >
          <option value="">{t('invoiceTemplates.insertVariable')}</option>
          {INVOICE_TEXT_VARIABLES.map((v) => (
            <option key={v} value={v}>
              {t(`invoiceTemplates.variables.${v}`)}
            </option>
          ))}
        </Select>
      </div>
      <fieldset disabled={disabled} className="min-w-0">
        <WysiwygEditor ref={editor} variant="invoiceText" value={html} onChange={update} />
      </fieldset>
      {field === 'footer' && (
        <p className="text-xs text-muted-foreground">{t('invoiceTemplates.footerHelp')}</p>
      )}
      {refused && (
        <FieldError>
          {t('invoiceTemplates.codes.template_not_allowed', {
            subject: t(`invoiceTemplates.textFields.${field}`),
          })}
        </FieldError>
      )}
    </div>
  );
}

/** The intro, closing and footer texts and the 0% tax note of one invoice language. */
export function TextsFields({
  document,
  onChange,
  language,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const noteId = `invoice-zero-rate-${language}`;
  return (
    // Keyed by language so each language's editors start from its own stored texts.
    <div key={language} className="space-y-6" data-testid="texts-fields">
      {RICH_FIELDS.map((field) => (
        <RichTextField
          key={`${language}-${field}`}
          field={field}
          language={language}
          document={document}
          onChange={onChange}
          disabled={disabled}
        />
      ))}
      <FormField id={noteId} label={t('invoiceTemplates.zeroRateNote')} as="custom">
        <Textarea
          id={noteId}
          rows={2}
          value={document.texts[language].zeroRateNote}
          disabled={disabled}
          aria-describedby={`${noteId}-help`}
          onChange={(e) => {
            onChange({
              ...document,
              texts: {
                ...document.texts,
                [language]: { ...document.texts[language], zeroRateNote: e.target.value },
              },
            });
          }}
        />
        <p id={`${noteId}-help`} className="text-xs text-muted-foreground">
          {t('invoiceTemplates.zeroRateNoteHelp')}
        </p>
      </FormField>
    </div>
  );
}
