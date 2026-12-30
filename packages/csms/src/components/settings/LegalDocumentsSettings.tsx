// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { Navigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { LegalDocumentList } from '@/components/legal/LegalDocumentList';
import { LoadingLogo } from '@/components/loading-logo';
import { useTab } from '@/hooks/use-tab';
import { api } from '@/lib/api';
import { SettingsLoadError } from './LoadedSettings';
import { useHasPermission } from '@/lib/auth';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentForSub,
  legalDocumentPath,
  type LegalDocumentSummary,
} from '@/lib/legal-documents';

/**
 * Settings > Legal Documents: the list of documents (the Terms of Service,
 * the Privacy Policy and the ones operators added). An older link that names
 * a document by `sub` opens that document's page.
 */
export function LegalDocumentsSettings(): React.JSX.Element {
  const canWrite = useHasPermission('legalDocuments:write');
  const [sub] = useTab('', 'sub');
  const {
    data,
    isLoading,
    isLoadingError: isError,
    error,
    refetch,
  } = useQuery({
    queryKey: [...LEGAL_DOCUMENTS_KEY, 'list'],
    queryFn: () => api.get<{ data: LegalDocumentSummary[] }>('/v1/legal-documents'),
  });

  if (isLoading) return <LoadingLogo size="inline" />;
  if (isError || data == null) {
    return (
      <SettingsLoadError
        error={error}
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  const selected = legalDocumentForSub(sub, data.data);
  if (selected != null) return <Navigate replace to={legalDocumentPath(selected.key)} />;

  return (
    <div className="space-y-6">
      <LegalDocumentList documents={data.data} canWrite={canWrite} />
    </div>
  );
}
