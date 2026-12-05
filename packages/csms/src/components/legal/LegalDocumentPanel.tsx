// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Info, SquarePen } from 'lucide-react';
import type { LegalDocumentKey } from '@evtivity/lib/legal-documents';
import { LoadingLogo } from '@/components/loading-logo';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/content-state';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentName,
  type LegalDocumentDetail,
} from '@/lib/legal-documents';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { LegalDocumentRenameDialog } from './LegalDocumentRenameDialog';
import { LegalDocumentWarnings } from './LegalDocumentWarnings';
import { LegalDraftEditor } from './LegalDraftEditor';
import { LegalRequirementCard } from './LegalRequirementCard';
import { LegalVersionHistory } from './LegalVersionHistory';

/**
 * One document: what drivers must do with it, its draft and its published
 * versions. An archived document shows its versions only, read only.
 */
export function LegalDocumentPanel({
  documentKey,
  onBack,
}: {
  documentKey: LegalDocumentKey;
  onBack: () => void;
}): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const timezone = useUserTimezone();
  const hasWrite = useHasPermission('legalDocuments:write');
  const [renaming, setRenaming] = useState(false);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [...LEGAL_DOCUMENTS_KEY, documentKey],
    queryFn: () =>
      api.get<LegalDocumentDetail>(`/v1/legal-documents/${encodeURIComponent(documentKey)}`),
  });

  const back = (
    <Button type="button" variant="outline" className="gap-1.5" onClick={onBack}>
      <ArrowLeft className="h-4 w-4" />
      {t('legalDocuments.documents.allDocuments')}
    </Button>
  );

  if (isLoading) return <LoadingLogo size="inline" />;
  if (isError || data == null) {
    return (
      <div className="space-y-4">
        {back}
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      </div>
    );
  }

  const archived = data.archivedAt != null;
  const canWrite = hasWrite && !archived;
  const name = legalDocumentName(data.names, i18n.language, data.key);

  return (
    <div className="space-y-6">
      {back}
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1.5">
            <CardTitle className="wrap-anywhere">{name}</CardTitle>
            <p className="text-sm text-muted-foreground" data-testid="legal-current-version">
              {data.current == null
                ? t(
                    data.system
                      ? 'legalDocuments.current.none'
                      : 'legalDocuments.current.noneCustom',
                  )
                : t('legalDocuments.current.published', {
                    number: data.current.number,
                    time: formatDateTime(data.current.publishedAt, timezone),
                    name: data.current.publishedByName ?? t('legalDocuments.versions.system'),
                  })}
            </p>
          </div>
          {canWrite && !data.system && (
            <Button
              type="button"
              variant="outline"
              className="gap-1.5"
              onClick={() => {
                setRenaming(true);
              }}
            >
              <SquarePen className="h-4 w-4" />
              {t('legalDocuments.documents.rename')}
            </Button>
          )}
        </CardHeader>
      </Card>
      {archived ? (
        <Alert variant="info" data-testid="legal-document-archived">
          <Info className="h-4 w-4" />
          <AlertDescription>{t('legalDocuments.documents.archivedNotice')}</AlertDescription>
        </Alert>
      ) : (
        <>
          <LegalDocumentWarnings doc={data} />
          <LegalRequirementCard
            documentKey={data.key}
            requirement={data.requirement}
            canWrite={canWrite}
          />
          <LegalDraftEditor
            doc={data}
            documentName={name}
            canWrite={canWrite}
            onReload={async () => (await refetch()).data}
          />
        </>
      )}
      <LegalVersionHistory documentKey={data.key} />
      {renaming && (
        <LegalDocumentRenameDialog
          open
          onOpenChange={setRenaming}
          documentKey={data.key}
          names={data.names}
        />
      )}
    </div>
  );
}
