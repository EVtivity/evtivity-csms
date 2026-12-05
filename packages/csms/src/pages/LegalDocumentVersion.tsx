// Copyright (c) 2024-2026 EVtivity. All rights reserved.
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
import { BackButton } from '@/components/back-button';
import { LoadingLogo } from '@/components/loading-logo';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/content-state';
import { Label } from '@/components/ui/label';
import { LanguageSelect } from '@/components/ui/language-select';
import { api } from '@/lib/api';
import {
  LEGAL_DOCUMENTS_KEY,
  legalDocumentName,
  legalDocumentSettingsPath,
  type LegalDocumentDetail,
  type LegalVersionDetail,
} from '@/lib/legal-documents';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { NotFound } from '@/pages/NotFound';
import { safeLegalHtml } from '@/lib/legal-html';

/** One published version of a legal document with its text per language. Read only. */
export function LegalDocumentVersion(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const timezone = useUserTimezone();
  const { key = '', number = '' } = useParams<{ key: string; number: string }>();
  const [lang, setLang] = useState<UiLanguage>('en');
  const valid =
    (isSystemLegalDocumentKey(key) || isValidLegalDocumentKey(key)) && /^[1-9][0-9]*$/.test(number);
  const path = `/v1/legal-documents/${encodeURIComponent(key)}`;
  const { data, isLoading, isError, refetch } = useQuery({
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
  const backTo = legalDocumentSettingsPath(key);
  const documentName =
    documentQuery.data == null
      ? key
      : legalDocumentName(documentQuery.data.names, i18n.language, key);
  if (isLoading) return <LoadingLogo />;
  if (isError || data == null) {
    return (
      <ErrorState
        onRetry={() => {
          void refetch();
        }}
      />
    );
  }
  const html = safeLegalHtml(legalTextFor(data.texts, lang));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <BackButton to={backTo} />
        <div className="min-w-0">
          <h1 className="text-2xl font-bold wrap-anywhere md:text-3xl">
            {t('legalDocuments.version.title', {
              document: documentName,
              number: data.number,
            })}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t('legalDocuments.current.published', {
              number: data.number,
              time: formatDateTime(data.publishedAt, timezone),
              name: data.publishedByName ?? t('legalDocuments.versions.system'),
            })}
          </p>
        </div>
        {data.requiresRenewal ? (
          <Badge variant="warning">{t('legalDocuments.versions.renewalRequired')}</Badge>
        ) : (
          <Badge variant="secondary">{t('legalDocuments.versions.renewalMinor')}</Badge>
        )}
      </div>
      {data.changeNote != null && (
        <p className="text-sm">
          <span className="font-medium">{t('legalDocuments.versions.changeNote')}: </span>
          {data.changeNote}
        </p>
      )}
      <div className="max-w-xs space-y-2">
        <Label htmlFor="legal-version-language">{t('settings.language')}</Label>
        <LanguageSelect
          id="legal-version-language"
          value={lang}
          onChange={(value) => {
            if (isUiLanguage(value)) setLang(value);
          }}
        />
      </div>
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
    </div>
  );
}
