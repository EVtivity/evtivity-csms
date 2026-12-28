// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Info } from 'lucide-react';
import type { LegalDocumentKey, LegalRequirement } from '@evtivity/lib/legal-documents';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { LoadingState } from '@/components/ui/content-state';
import { api } from '@/lib/api';
import { formatNumber } from '@/lib/formatting';
import { LEGAL_DOCUMENTS_KEY, type LegalPublishImpact } from '@/lib/legal-documents';

export type LegalImpactChange =
  | { kind: 'publish'; requiresRenewal: boolean }
  | { kind: 'requirement'; requirement: LegalRequirement }
  | { kind: 'unarchive' };

function impactUrl(documentKey: LegalDocumentKey, change: LegalImpactChange): string {
  const params = new URLSearchParams({ change: change.kind });
  if (change.kind === 'publish') params.set('requiresRenewal', String(change.requiresRenewal));
  else if (change.kind === 'requirement') params.set('requirement', change.requirement);
  return `/v1/legal-documents/${encodeURIComponent(documentKey)}/publish-impact?${params.toString()}`;
}

/** The impact of a publish or requirement change, read from the API. */
export function useLegalImpact(
  documentKey: LegalDocumentKey,
  change: LegalImpactChange,
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...LEGAL_DOCUMENTS_KEY, documentKey, 'impact', change],
    queryFn: () => api.get<LegalPublishImpact>(impactUrl(documentKey, change)),
    enabled,
  });
}

/**
 * What the change does to drivers. When drivers are asked: how many, that the
 * portal and app stay blocked for them until they answer (charging goes on),
 * and that it cannot be undone. Otherwise: nobody is asked, the text applies at once.
 */
export function LegalImpactNotice({
  documentKey,
  change,
  asksDrivers,
}: {
  documentKey: LegalDocumentKey;
  change: LegalImpactChange;
  /** False for a minor change: drivers are not asked. */
  asksDrivers: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const {
    data,
    isLoading,
    isLoadingError: isError,
  } = useLegalImpact(documentKey, change, asksDrivers);

  if (!asksDrivers) {
    return (
      <Alert variant="info" data-testid="legal-impact-minor">
        <Info />
        <AlertDescription>{t('legalDocuments.impact.minor')}</AlertDescription>
      </Alert>
    );
  }
  if (isLoading) return <LoadingState />;
  return (
    <Alert variant="warning" data-testid="legal-impact-warning">
      <AlertTriangle />
      <AlertDescription className="space-y-2">
        {isError || data == null ? (
          <p>{t('legalDocuments.impact.countFailed')}</p>
        ) : (
          <p data-testid="legal-impact-count">
            {t('legalDocuments.impact.driversAsked', {
              count: data.driversAsked,
              formatted: formatNumber(data.driversAsked, 0),
            })}
          </p>
        )}
        <p>{t('legalDocuments.impact.blocked')}</p>
        {change.kind !== 'unarchive' && <p>{t('legalDocuments.impact.irreversible')}</p>}
      </AlertDescription>
    </Alert>
  );
}
