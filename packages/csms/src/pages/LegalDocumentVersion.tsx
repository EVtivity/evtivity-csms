// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isUiLanguage, type UiLanguage } from '@evtivity/lib/languages';
import {
  isSystemLegalDocumentKey,
  isValidLegalDocumentKey,
  legalTextFor,
} from '@evtivity/lib/legal-documents';
import { DetailLoadError } from '@/components/ui/detail-load-error';
import { LoadingLogo } from '@/components/loading-logo';
import { Card, CardContent } from '@/components/ui/card';
import { DetailPage } from '@/components/ui/detail-page';
import { LanguageSelect } from '@/components/ui/language-select';
import { LegalRenewalBadge } from '@/components/legal/LegalRenewalBadge';
import { api } from '@/lib/api';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentName,
  legalDocumentPath,
  type LegalDocumentDetail,
  type LegalVersionDetail,
} from '@/lib/legal-documents';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { NotFound } from '@/pages/NotFound';
import { safeLegalHtml } from '@/lib/legal-html';
import { FormField } from '@/components/ui/form-field';

/** One published version of a legal document with its text per language. Read only. */
export function LegalDocumentVersion(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const timezone = useUserTimezone();
  const { key = '', number = '' } = useParams<{ key: string; number: string }>();
  const [lang, setLang] = useState<UiLanguage>('en');
  const valid =
    (isSystemLegalDocumentKey(key) || isValidLegalDocumentKey(key)) && /^[1-9][0-9]*$/.test(number);
  const path = `/v1/legal-documents/${encodeURIComponent(key)}`;
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [...LEGAL_DOCUMENTS_KEY, key, 'versions', number],
    queryFn: () => api.get<LegalVersionDetail>(`${path}/versions/${number}`),
    enabled: valid,
  });
  const documentQuery = useQuery({
    queryKey: [...LEGAL_DOCUMENTS_KEY, key],
    queryFn: () => api.get<LegalDocumentDetail>(path),
    enabled: valid,
  });

  if (!valid) return <NotFound />;
  const backTo = legalDocumentPath(key);
  const documentName =
    documentQuery.data == null
      ? key
      : legalDocumentName(documentQuery.data.names, i18n.language, key);
  if (isLoading) return <LoadingLogo />;
  if (data == null) {
    return <DetailLoadError backTo={backTo} title={documentName} error={error} onRetry={refetch} />;
  }
  const html = safeLegalHtml(legalTextFor(data.texts, lang));

  return (
    <DetailPage
      backTo={backTo}
      title={t('legalDocuments.version.title', {
        document: documentName,
        number: data.number,
      })}
      subtitle={
        <p className="text-sm text-muted-foreground">
          {t('legalDocuments.current.published', {
            number: data.number,
            time: formatDateTime(data.publishedAt, timezone),
            name: data.publishedByName ?? t('legalDocuments.versions.system'),
          })}
        </p>
      }
      badges={
        <LegalRenewalBadge
          requiresRenewal={data.requiresRenewal}
          requirement={documentQuery.data?.requirement}
        />
      }
    >
      {data.changeNote != null && (
        <p className="text-sm">
          <span className="font-medium">{t('legalDocuments.versions.changeNote')}: </span>
          {data.changeNote}
        </p>
      )}
      <FormField id="legal-version-language" label={t('settings.language')} className="max-w-xs">
        <LanguageSelect
          id="legal-version-language"
          value={lang}
          onChange={(value) => {
            if (isUiLanguage(value)) setLang(value);
          }}
        />
      </FormField>
      <Card>
        <CardContent className="pt-6">
          <div
            className="prose prose-sm dark:prose-invert max-w-none"
            data-testid="legal-version-text"
            // Sanitized with the legal HTML policy before rendering.
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </CardContent>
      </Card>
    </DetailPage>
  );
}
