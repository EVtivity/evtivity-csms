// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { Info } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import type { LegalDocumentDetail } from '@/lib/legal-documents';
import { LegalDocumentWarnings } from './LegalDocumentWarnings';
import { LegalDraftEditor } from './LegalDraftEditor';
import { LegalRequirementCard } from './LegalRequirementCard';
import { LegalVersionHistory } from './LegalVersionHistory';

/**
 * The body of one document's page: what drivers must do with it, its draft
 * and its published versions. An archived document shows its versions only.
 */
export function LegalDocumentPanel({
  doc,
  documentName,
  canWrite,
  onReload,
}: {
  doc: LegalDocumentDetail;
  documentName: string;
  canWrite: boolean;
  onReload: () => Promise<LegalDocumentDetail | undefined>;
}): React.JSX.Element {
  const { t } = useTranslation();

  return (
    <>
      {doc.archivedAt != null ? (
        <Alert variant="info" data-testid="legal-document-archived">
          <Info className="h-4 w-4" />
          <AlertDescription>{t('legalDocuments.documents.archivedNotice')}</AlertDescription>
        </Alert>
      ) : (
        <>
          <LegalDocumentWarnings doc={doc} />
          <LegalRequirementCard
            documentKey={doc.key}
            requirement={doc.requirement}
            canWrite={canWrite}
          />
          <LegalDraftEditor
            doc={doc}
            documentName={documentName}
            canWrite={canWrite}
            onReload={onReload}
          />
        </>
      )}
      <LegalVersionHistory documentKey={doc.key} requirement={doc.requirement} />
    </>
  );
}
