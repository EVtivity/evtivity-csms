// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toUiLanguage } from '@evtivity/lib/languages';
import {
  LEGAL_DOCUMENT_NAME_MAX_LENGTH,
  isReservedLegalDocumentKey,
  isValidLegalDocumentKey,
  type LegalDocumentNames,
} from '@evtivity/lib/legal-documents';
import { CreateButton } from '@/components/create-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LANGUAGES } from '@/components/ui/language-select';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentProblemMessages,
  suggestLegalKey,
} from '@/lib/legal-documents';

/**
 * Adds a document with exactly two required fields: its name in the user's UI
 * language (English when the UI language is none of the five) and its key.
 * The other languages are set later with Rename. The key follows the name's
 * suggestion until the operator edits it, and never changes after the save.
 */
export function LegalDocumentAddDialog({
  open,
  onOpenChange,
  onCreated,
  takenKeys,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (key: string) => void;
  /** Every document's key, archived ones included: a key is never reused. */
  takenKeys: readonly string[];
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const language = toUiLanguage(i18n.language);
  const languageLabel = LANGUAGES.find((l) => l.code === language)?.label ?? language;
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [keyEdited, setKeyEdited] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const mutation = useMutation({
    mutationFn: (body: { key: string; names: LegalDocumentNames }) =>
      api.post<{ key: string }>('/v1/legal-documents', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: LEGAL_DOCUMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
      changeOpen(false);
      onCreated(created.key);
    },
  });

  function changeOpen(next: boolean): void {
    if (!next) {
      setName('');
      setKey('');
      setKeyEdited(false);
      setHasSubmitted(false);
      mutation.reset();
    }
    onOpenChange(next);
  }

  const nameError =
    name.trim() === ''
      ? t('validation.required')
      : name.trim().length > LEGAL_DOCUMENT_NAME_MAX_LENGTH
        ? t('validation.maxLength', { max: LEGAL_DOCUMENT_NAME_MAX_LENGTH })
        : null;
  const keyError =
    key === ''
      ? t('validation.required')
      : isReservedLegalDocumentKey(key)
        ? t('legalDocuments.documents.keyReserved')
        : !isValidLegalDocumentKey(key)
          ? t('legalDocuments.documents.keyInvalid')
          : takenKeys.includes(key)
            ? t('legalDocuments.documents.keyTaken')
            : null;
  const problems = mutation.isError ? legalDocumentProblemMessages(mutation.error, t) : [];

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('legalDocuments.documents.addTitle')}</DialogTitle>
        </DialogHeader>
        <DialogForm
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setHasSubmitted(true);
            if (nameError != null || keyError != null) return;
            mutation.mutate({ key, names: { [language]: name.trim() } });
          }}
        >
          <DialogBody className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="legal-add-name">
                {t('legalDocuments.documents.nameIn', { language: languageLabel })}
              </Label>
              <Input
                id="legal-add-name"
                value={name}
                aria-invalid={hasSubmitted && nameError != null}
                className={hasSubmitted && nameError != null ? 'border-destructive' : ''}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!keyEdited) setKey(suggestLegalKey(e.target.value, takenKeys));
                  mutation.reset();
                }}
              />
              {hasSubmitted && nameError != null && (
                <p className="text-sm text-destructive">{nameError}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="legal-add-key">{t('legalDocuments.documents.key')}</Label>
              <Input
                id="legal-add-key"
                value={key}
                aria-invalid={hasSubmitted && keyError != null}
                aria-describedby="legal-add-key-help"
                className={hasSubmitted && keyError != null ? 'border-destructive' : ''}
                onChange={(e) => {
                  setKey(e.target.value);
                  setKeyEdited(true);
                  mutation.reset();
                }}
              />
              {hasSubmitted && keyError != null && (
                <p className="text-sm text-destructive">{keyError}</p>
              )}
              <p id="legal-add-key-help" className="text-xs text-muted-foreground">
                {t('legalDocuments.documents.keyHelp', { path: `/legal/${key || '<key>'}` })}
              </p>
            </div>
            {mutation.isError && (
              <div className="space-y-1" role="alert" data-testid="legal-add-error">
                {problems.length > 0 ? (
                  problems.map((message) => (
                    <p key={message} className="text-sm text-destructive">
                      {message}
                    </p>
                  ))
                ) : (
                  <p className="text-sm text-destructive">{getErrorMessage(mutation.error, t)}</p>
                )}
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                changeOpen(false);
              }}
            >
              {t('common.cancel')}
            </Button>
            <CreateButton
              type="submit"
              pending={mutation.isPending}
              label={t('legalDocuments.documents.add')}
            />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
