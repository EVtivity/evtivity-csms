// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { LegalDocumentList } from '@/components/legal/LegalDocumentList';
import { LegalDocumentPanel } from '@/components/legal/LegalDocumentPanel';
import { LoadingLogo } from '@/components/loading-logo';
import { ErrorState } from '@/components/ui/content-state';
import { useTab } from '@/hooks/use-tab';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentForSub,
  type LegalDocumentSummary,
} from '@/lib/legal-documents';

/**
 * Settings > Legal Documents: the list of documents (the Terms of Service,
 * the Privacy Policy and the ones operators added), and one document's
 * editor when `sub` names its key.
 */
export function LegalDocumentsSettings(): React.JSX.Element {
  const { t } = useTranslation();
  const canWrite = useHasPermission('legalDocuments:write');
  const [sub, setSub] = useTab('', 'sub');
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [...LEGAL_DOCUMENTS_KEY, 'list'],
    queryFn: () => api.get<{ data: LegalDocumentSummary[] }>('/v1/legal-documents'),
  });

  if (isLoading) return <LoadingLogo size="inline" />;
  if (isError || data == null) {
    return (
      <ErrorState
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }

  const selected = legalDocumentForSub(sub, data.data);

  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">{t('legalDocuments.description')}</p>
      {selected == null ? (
        <LegalDocumentList documents={data.data} canWrite={canWrite} onOpen={setSub} />
      ) : (
        <LegalDocumentPanel
          key={selected.key}
          documentKey={selected.key}
          onBack={() => {
            setSub('');
          }}
        />
      )}
    </div>
  );
}
