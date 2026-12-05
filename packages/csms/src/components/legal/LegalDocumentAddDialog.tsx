// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  isReservedLegalDocumentKey,
  isValidLegalDocumentKey,
  normalizeLegalNames,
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
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { legalNameErrors } from '@/lib/legal-document-names';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentProblemMessages,
  legalKeyFromName,
} from '@/lib/legal-documents';
import { LegalDocumentNamesFields } from './LegalDocumentNamesFields';

/**
 * Adds a document: its names and its key. The key follows the English name
 * until the operator edits it, and never changes after the save.
 */
export function LegalDocumentAddDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (key: string) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [names, setNames] = useState<LegalDocumentNames>({});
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
      setNames({});
      setKey('');
      setKeyEdited(false);
      setHasSubmitted(false);
      mutation.reset();
    }
    onOpenChange(next);
  }

  const nameErrors = legalNameErrors(names, t);
  const keyError =
    key === ''
      ? t('validation.required')
      : isReservedLegalDocumentKey(key)
        ? t('legalDocuments.documents.keyReserved')
        : isValidLegalDocumentKey(key)
          ? null
          : t('legalDocuments.documents.keyInvalid');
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
            if (Object.keys(nameErrors).length > 0 || keyError != null) return;
            mutation.mutate({ key, names: normalizeLegalNames(names) });
          }}
        >
          <DialogBody className="space-y-4">
            <LegalDocumentNamesFields
              idPrefix="legal-add"
              names={names}
              errors={hasSubmitted ? nameErrors : {}}
              onChange={(next) => {
                setNames(next);
                if (!keyEdited) setKey(legalKeyFromName(next.en ?? ''));
                mutation.reset();
              }}
            />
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
