// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArchiveRestore } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { LEGAL_DOCUMENTS_KEY, type LegalDocumentSummary } from '@/lib/legal-documents';
import { LegalImpactNotice } from './LegalImpactNotice';

/**
 * Brings an archived document back, last in the order. When drivers must
 * acknowledge or accept it, the dialog shows how many drivers are asked.
 */
export function LegalDocumentUnarchiveDialog({
  document,
  documentName,
  onOpenChange,
}: {
  /** The document to bring back; the dialog is open while it is set. */
  document: LegalDocumentSummary | null;
  documentName: string;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (key: string) =>
      api.post(`/v1/legal-documents/${encodeURIComponent(key)}/unarchive`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: LEGAL_DOCUMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'setting'] });
      onOpenChange(false);
    },
  });

  return (
    <ConfirmDialog
      open={document != null}
      onOpenChange={(next) => {
        if (!next) mutation.reset();
        onOpenChange(next);
      }}
      title={t('legalDocuments.documents.unarchiveTitle')}
      description={t('legalDocuments.documents.unarchiveDescription', { document: documentName })}
      confirmLabel={t('legalDocuments.documents.unarchive')}
      confirmIcon={<ArchiveRestore className="h-4 w-4" />}
      variant="default"
      isPending={mutation.isPending}
      onConfirm={() => {
        if (document != null) mutation.mutate(document.key);
        return false;
      }}
    >
      {document != null && document.requirement !== 'none' && (
        <LegalImpactNotice documentKey={document.key} change={{ kind: 'unarchive' }} asksDrivers />
      )}
      {mutation.isError && (
        <p className="text-sm text-destructive">{getErrorMessage(mutation.error, t)}</p>
      )}
    </ConfirmDialog>
  );
}
