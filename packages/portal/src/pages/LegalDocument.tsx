// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ChevronLeft } from 'lucide-react';
import { toUiLanguage } from '@evtivity/lib/languages';
import { ApiError, api, getApiErrorCode } from '@/lib/api';
import { AuthBranding, AuthFooter, useAuthBranding } from '@/components/AuthBranding';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { safeLegalHtml } from '@/lib/legal-html';

interface LegalDocumentContent {
  key: string;
  name: string;
  html: string;
  version: number | null;
  publishedAt: string | null;
}

/**
 * The public page of any legal document, `/legal/<key>`: its name and current
 * text in the UI language. An archived or unknown document, or one never
 * published, answers 404 and shows that the document was not found.
 */
export function LegalDocument(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const lang = toUiLanguage(i18n.language);
  const { key = '' } = useParams<{ key: string }>();
  const { companyName, companyLogo, branding } = useAuthBranding();
  const {
    data,
    isLoading,
    isLoadingError: isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['content', 'legal', key, lang],
    queryFn: () =>
      api.get<LegalDocumentContent>(`/v1/portal/content/${encodeURIComponent(key)}?lang=${lang}`),
    // A missing document stays missing: retry only other failures.
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 1,
  });
  const notFound = isError && getApiErrorCode(error) === 'LEGAL_DOCUMENT_NOT_FOUND';

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-3xl mx-auto px-6 py-12">
        <AuthBranding companyName={companyName} companyLogo={companyLogo} linkTo="/login" />
        <Link
          to="/login"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground mb-8"
        >
          <ChevronLeft className="h-4 w-4" />
          {t('common.back')}
        </Link>
        {isLoading ? (
          <LoadingState />
        ) : notFound ? (
          <EmptyState>{t('errors.LEGAL_DOCUMENT_NOT_FOUND')}</EmptyState>
        ) : isError || data == null ? (
          <ErrorState
            onRetry={() => {
              void refetch();
            }}
          />
        ) : (
          <article data-testid="legal-document">
            <h1 className="mb-6 text-2xl font-semibold">{data.name}</h1>
            {/* Content is sanitized with the legal HTML policy before rendering. */}
            <div
              className="prose prose-sm dark:prose-invert max-w-none"
              dangerouslySetInnerHTML={{ __html: safeLegalHtml(data.html) }}
            />
          </article>
        )}
      </div>
      <AuthFooter companyName={companyName} branding={branding} />
    </div>
  );
}
