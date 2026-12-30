// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { InvoiceLanguage } from '@evtivity/lib/invoice-labels';
import {
  RichTextNotAllowedError,
  htmlToRichText,
  richTextToHtml,
} from '@evtivity/lib/invoice-rich-text';
import { sameJson } from '@evtivity/lib/merge-edits';
import type { RichText } from '@evtivity/lib/invoice-rich-text';
import type { InvoiceTemplateDocument } from '@evtivity/lib/invoice-template-document';
import { INVOICE_TEXT_VARIABLES } from '@evtivity/lib/invoice-template-rules';
import { FormField } from '@/components/ui/form-field';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { WysiwygEditor } from '@/components/wysiwyg-editor';
import type { WysiwygEditorHandle } from '@/components/wysiwyg-editor';
import { FieldError } from '@/components/ui/field-error';
import { templateTextError } from '@/lib/invoice-templates';

const RICH_FIELDS = ['intro', 'closing', 'footer'] as const;
type RichField = (typeof RICH_FIELDS)[number];

interface Props {
  document: InvoiceTemplateDocument;
  onChange: (document: InvoiceTemplateDocument) => void;
  language: InvoiceLanguage;
  /** The typed texts the document cannot hold, by their problem code (`TemplateEditor`). */
  refused: Readonly<Record<string, string>>;
  /** Hands a refused text to the editor, or null once the field holds an allowed one. */
  onRefused: (code: string, text: string | null) => void;
  /** The editor's save problems: each text shows its own. */
  problems: readonly string[];
  disabled?: boolean;
}

/**
 * One invoice text: bold, italic and lists, with a picker that inserts a variable. It shows
 * the refused text while there is one, else the document's text.
 */
function RichTextField({
  field,
  language,
  document,
  onChange,
  refused,
  onRefused,
  problems,
  disabled,
}: Omit<Props, 'disabled'> & { field: RichField; disabled: boolean }): React.JSX.Element {
  const { t } = useTranslation();
  const editor = useRef<WysiwygEditorHandle>(null);
  const stored = document.texts[language][field];
  // The HTML as typed, kept while the document holds that text: the editor's own HTML
  // for it can differ from `richTextToHtml`, and writing it back would move the cursor.
  const [typed, setTyped] = useState<{ html: string; rich: RichText } | null>(null);
  const refusedCode = `template_not_allowed:${language}.${field}`;
  const html =
    refused[refusedCode] ??
    (typed != null && sameJson(typed.rich, stored) ? typed.html : richTextToHtml(stored));
  const error = templateTextError(problems, `${language}.${field}`, t);
  const id = `invoice-text-${language}-${field}`;

  function update(next: string): void {
    let rich: RichText;
    try {
      rich = htmlToRichText(next);
    } catch (err) {
      if (!(err instanceof RichTextNotAllowedError)) throw err;
      onRefused(refusedCode, next);
      return;
    }
    setTyped({ html: next, rich });
    if (refused[refusedCode] != null) onRefused(refusedCode, null);
    onChange({
      ...document,
      texts: {
        ...document.texts,
        [language]: { ...document.texts[language], [field]: rich },
      },
    });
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
      {error != null && <FieldError id={`${id}-error`}>{error}</FieldError>}
    </div>
  );
}

/** The intro, closing and footer texts and the 0% tax note of one invoice language. */
export function TextsFields({
  document,
  onChange,
  language,
  refused,
  onRefused,
  problems,
  disabled = false,
}: Props): React.JSX.Element {
  const { t } = useTranslation();
  const noteId = `invoice-zero-rate-${language}`;
  const noteError = templateTextError(problems, `${language}.zeroRateNote`, t);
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
          refused={refused}
          onRefused={onRefused}
          problems={problems}
          disabled={disabled}
        />
      ))}
      <FormField
        id={noteId}
        label={t('invoiceTemplates.zeroRateNote')}
        as="custom"
        error={noteError}
      >
        <Textarea
          id={noteId}
          rows={2}
          value={document.texts[language].zeroRateNote}
          disabled={disabled}
          invalid={noteError != null}
          aria-describedby={noteError != null ? `${noteId}-error ${noteId}-help` : `${noteId}-help`}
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
