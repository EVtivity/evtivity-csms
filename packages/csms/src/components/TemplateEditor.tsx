// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { WysiwygEditor, type WysiwygEditorHandle } from '@/components/wysiwyg-editor';
import type { TemplateVariable } from '@/lib/template-variables';
import { Textarea } from '@/components/ui/textarea';
import { VariableChip } from '@/components/ui/variable-chip';
import { FormField } from '@/components/ui/form-field';

interface TemplateEditorProps {
  channel: 'email' | 'sms' | 'webhook';
  subject: string;
  onSubjectChange: (subject: string) => void;
  subjectError?: string | undefined;
  bodyError?: string | undefined;
  bodyText: string;
  onBodyTextChange: (bodyText: string) => void;
  bodyHtml: string;
  onBodyHtmlChange: (bodyHtml: string) => void;
  variables: TemplateVariable[];
}

export function TemplateEditor({
  channel,
  subject,
  onSubjectChange,
  subjectError,
  bodyError,
  bodyText,
  onBodyTextChange,
  bodyHtml,
  onBodyHtmlChange,
  variables,
}: TemplateEditorProps): React.JSX.Element {
  const { t } = useTranslation();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const wysiwygRef = useRef<WysiwygEditorHandle>(null);

  const isEmail = channel === 'email';
  const isSms = channel === 'sms';

  const handleVariableClick = useCallback(
    (variableName: string) => {
      const token = `{{${variableName}}}`;
      if (isEmail) {
        wysiwygRef.current?.insertText(token);
      } else if (textareaRef.current != null) {
        const textarea = textareaRef.current;
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const before = bodyText.slice(0, start);
        const after = bodyText.slice(end);
        onBodyTextChange(before + token + after);
        requestAnimationFrame(() => {
          textarea.selectionStart = start + token.length;
          textarea.selectionEnd = start + token.length;
          textarea.focus();
        });
      }
    },
    [isEmail, bodyText, onBodyTextChange],
  );

  const handleTextareaDrop = useCallback(
    (e: React.DragEvent<HTMLTextAreaElement>) => {
      e.preventDefault();
      const text = e.dataTransfer.getData('text/plain');
      if (text === '' || textareaRef.current == null) return;

      const textarea = textareaRef.current;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const before = bodyText.slice(0, start);
      const after = bodyText.slice(end);
      const newValue = before + text + after;
      onBodyTextChange(newValue);

      requestAnimationFrame(() => {
        textarea.selectionStart = start + text.length;
        textarea.selectionEnd = start + text.length;
        textarea.focus();
      });
    },
    [bodyText, onBodyTextChange],
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  return (
    <div className="space-y-4">
      {isEmail && (
        <FormField id="tpl-subject" label={t('notifications.templateSubject')} error={subjectError}>
          <Input
            id="tpl-subject"
            value={subject}
            onChange={(e) => {
              onSubjectChange(e.target.value);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
            }}
            onDrop={(e) => {
              e.preventDefault();
              const text = e.dataTransfer.getData('text/plain');
              if (text !== '') {
                const input = e.target as HTMLInputElement;
                const start = input.selectionStart ?? subject.length;
                onSubjectChange(subject.slice(0, start) + text + subject.slice(start));
              }
            }}
            placeholder={t('notifications.templateSubject')}
          />
        </FormField>
      )}

      <FormField
        id="tpl-body"
        label={t('notifications.templateBody')}
        as="custom"
        error={bodyError}
      >
        {isEmail ? (
          <WysiwygEditor ref={wysiwygRef} value={bodyHtml} onChange={onBodyHtmlChange} />
        ) : (
          <div>
            <Textarea
              id="tpl-body"
              invalid={bodyError != null}
              aria-describedby={bodyError != null ? 'tpl-body-error' : undefined}
              ref={textareaRef}
              value={bodyText}
              onChange={(e) => {
                onBodyTextChange(e.target.value);
              }}
              onDragOver={handleDragOver}
              onDrop={handleTextareaDrop}
              className="min-h-[200px] font-mono"
            />
            {isSms && (
              <p className="mt-2 text-xs text-muted-foreground">
                {bodyText.length}/160 {t('notifications.characters')}
              </p>
            )}
          </div>
        )}
      </FormField>

      {variables.length > 0 && (
        <FormField
          id="field-notifications-variable-hint"
          label={t('notifications.variableHint')}
          as="group"
          labelClassName="text-xs text-muted-foreground"
        >
          <div className="flex flex-wrap gap-2">
            {variables.map((v) => (
              <VariableChip
                key={v.name}
                name={v.name}
                description={v.description}
                draggable
                onInsert={handleVariableClick}
              />
            ))}
          </div>
        </FormField>
      )}
    </div>
  );
}
