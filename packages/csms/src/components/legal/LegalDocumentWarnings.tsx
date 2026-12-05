// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { legalDocumentWarnings, type LegalDocumentDetail } from '@/lib/legal-documents';

/**
 * Owner decision OD-5: warns while nothing is published (the public page of a
 * system document shows the built-in template, a document an operator added
 * is not shown to drivers) and while the current version or the draft still holds
 * a template placeholder such as [Company Name].
 */
export function LegalDocumentWarnings({
  doc,
}: {
  doc: LegalDocumentDetail;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const warnings = legalDocumentWarnings(doc);
  if (warnings.length === 0) return null;
  return (
    <div className="space-y-3" data-testid="legal-document-warnings">
      {warnings.map((warning) => (
        <Alert
          key={warning.kind === 'placeholders' ? warning.where : warning.kind}
          variant="warning"
          data-testid={`legal-warning-${warning.kind === 'placeholders' ? warning.where : warning.kind}`}
        >
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>
            {warning.kind === 'template'
              ? t('legalDocuments.placeholders.templateShown')
              : warning.kind === 'unpublished'
                ? t('legalDocuments.placeholders.unpublished')
                : t(
                    warning.where === 'current'
                      ? 'legalDocuments.placeholders.inCurrent'
                      : 'legalDocuments.placeholders.inDraft',
                    { placeholders: warning.placeholders.join(', ') },
                  )}
          </AlertDescription>
        </Alert>
      ))}
    </div>
  );
}
