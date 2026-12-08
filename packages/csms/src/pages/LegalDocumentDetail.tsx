// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { SquarePen } from 'lucide-react';
import { isSystemLegalDocumentKey, isValidLegalDocumentKey } from '@evtivity/lib/legal-documents';
import { CopyableId } from '@/components/copyable-id';
import { LegalDocumentPanel } from '@/components/legal/LegalDocumentPanel';
import { LegalDocumentRenameDialog } from '@/components/legal/LegalDocumentRenameDialog';
import { LoadingLogo } from '@/components/loading-logo';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/content-state';
import { DetailPage } from '@/components/ui/detail-page';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentName,
  type LegalDocumentDetail as LegalDocumentData,
} from '@/lib/legal-documents';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { NotFound } from '@/pages/NotFound';

const BACK_TO = '/settings?tab=content';

/** One legal document: its requirement, draft editor and published versions. */
export function LegalDocumentDetail(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const timezone = useUserTimezone();
  const hasWrite = useHasPermission('legalDocuments:write');
  const { key = '' } = useParams<{ key: string }>();
  const [renaming, setRenaming] = useState(false);
  const valid = isSystemLegalDocumentKey(key) || isValidLegalDocumentKey(key);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [...LEGAL_DOCUMENTS_KEY, key],
    queryFn: () => api.get<LegalDocumentData>(`/v1/legal-documents/${encodeURIComponent(key)}`),
    enabled: valid,
  });

  if (!valid) return <NotFound />;
  if (isLoading) return <LoadingLogo />;
  if (isError || data == null) {
    return (
      <DetailPage backTo={BACK_TO} title={key}>
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      </DetailPage>
    );
  }

  const canWrite = hasWrite && data.archivedAt == null;
  const name = legalDocumentName(data.names, i18n.language, data.key);

  return (
    <DetailPage
      backTo={BACK_TO}
      title={name}
      subtitle={
        <div className="space-y-1">
          <CopyableId id={data.key} />
          <p className="text-sm text-muted-foreground" data-testid="legal-current-version">
            {data.current == null
              ? t(data.system ? 'legalDocuments.current.none' : 'legalDocuments.current.noneCustom')
              : t('legalDocuments.current.published', {
                  number: data.current.number,
                  time: formatDateTime(data.current.publishedAt, timezone),
                  name: data.current.publishedByName ?? t('legalDocuments.versions.system'),
                })}
          </p>
        </div>
      }
      badges={
        data.hasDraft && data.archivedAt == null ? (
          <Badge variant="warning">{t('legalDocuments.documents.draftBadge')}</Badge>
        ) : undefined
      }
      actions={
        canWrite && !data.system ? (
          <Button
            type="button"
            size="header"
            variant="outline"
            onClick={() => {
              setRenaming(true);
            }}
          >
            <SquarePen className="h-4 w-4" />
            {t('legalDocuments.documents.rename')}
          </Button>
        ) : undefined
      }
    >
      <LegalDocumentPanel
        key={data.key}
        doc={data}
        documentName={name}
        canWrite={canWrite}
        onReload={async () => (await refetch()).data}
      />
      {renaming && (
        <LegalDocumentRenameDialog
          open
          onOpenChange={setRenaming}
          documentKey={data.key}
          names={data.names}
        />
      )}
    </DetailPage>
  );
}
