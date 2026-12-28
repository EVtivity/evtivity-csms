// Copyright (c) 2024-2027 EVtivity. All rights reserved.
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
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { legalNameErrors } from '@/lib/legal-document-names';
import { LEGAL_DOCUMENTS_KEY, legalDocumentProblemMessages } from '@/lib/legal-documents';
import { LegalDocumentNamesFields } from './LegalDocumentNamesFields';
import { CancelButton } from '@/components/cancel-button';
import { FieldError, SaveError } from '@/components/ui/field-error';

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
  const [names, setNames, , base] = useLoadedValues<LegalDocumentNames>(loadedNames, undefined, {
    recordId: open ? documentKey : 'closed',
  });
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const mutation = useMutation({
    // The API changes the names that differ from the loaded ones (`base`): a
    // language another user named meanwhile stays.
    mutationFn: () =>
      api.patch(`/v1/legal-documents/${encodeURIComponent(documentKey)}`, {
        names: normalizeLegalNames(names),
        base: { names: base },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LEGAL_DOCUMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
      savedToast();
      onOpenChange(false);
    },
  });

  function changeOpen(next: boolean): void {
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
            mutation.mutate();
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
                  problems.map((message) => <FieldError key={message}>{message}</FieldError>)
                ) : (
                  <SaveError error={mutation.error} />
                )}
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <CancelButton
              onClick={() => {
                changeOpen(false);
              }}
            />
            <SaveButton access="legalDocuments:write" isPending={mutation.isPending} />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
