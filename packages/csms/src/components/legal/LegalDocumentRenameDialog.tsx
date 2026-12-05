// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toUiLanguage } from '@evtivity/lib/languages';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  normalizeLegalNames,
  type LegalDocumentKey,
  type LegalDocumentNames,
} from '@evtivity/lib/legal-documents';
import { SaveButton } from '@/components/save-button';
import { useSavedToast } from '@/components/saved-message';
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
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { legalNameErrors } from '@/lib/legal-document-names';
import { LEGAL_DOCUMENTS_KEY, legalDocumentProblemMessages } from '@/lib/legal-documents';
import { LegalDocumentNamesFields } from './LegalDocumentNamesFields';

/** Renames a document an operator added. Its key and its records stay the same. */
export function LegalDocumentRenameDialog({
  open,
  onOpenChange,
  documentKey,
  names: loadedNames,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentKey: LegalDocumentKey;
  names: LegalDocumentNames;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  const [names, setNames] = useState<LegalDocumentNames>(loadedNames);
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const mutation = useMutation({
    mutationFn: (next: LegalDocumentNames) =>
      api.patch(`/v1/legal-documents/${encodeURIComponent(documentKey)}`, { names: next }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LEGAL_DOCUMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
      savedToast();
      onOpenChange(false);
    },
  });

  function changeOpen(next: boolean): void {
    if (next) setNames(loadedNames);
    setHasSubmitted(false);
    mutation.reset();
    onOpenChange(next);
  }

  // Every language can be set here; at least one keeps a name.
  const errors = legalNameErrors(names, t, toUiLanguage(i18n.language));
  const problems = mutation.isError ? legalDocumentProblemMessages(mutation.error, t) : [];

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('legalDocuments.documents.renameTitle')}</DialogTitle>
        </DialogHeader>
        <DialogForm
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            setHasSubmitted(true);
            if (Object.keys(errors).length > 0) return;
            mutation.mutate(normalizeLegalNames(names));
          }}
        >
          <DialogBody className="space-y-4">
            <LegalDocumentNamesFields
              idPrefix="legal-rename"
              names={names}
              errors={hasSubmitted ? errors : {}}
              onChange={(next) => {
                setNames(next);
                mutation.reset();
              }}
            />
            {mutation.isError && (
              <div className="space-y-1" role="alert" data-testid="legal-rename-error">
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
            <SaveButton isPending={mutation.isPending} />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
