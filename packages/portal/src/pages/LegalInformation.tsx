// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { AnalyticsChoiceLink } from '@/components/AnalyticsConsent';
import { useTranslation } from 'react-i18next';
import { toUiLanguage } from '@evtivity/lib/languages';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { PageHeader } from '@/components/PageHeader';
import { useDriverLegal } from '@/lib/legal';
import { useDriverTimezone } from '@/lib/timezone';
import { formatDate } from '@/lib/utils';
import { safeLegalHtml } from '@/lib/legal-html';

/**
 * Account > Legal Information: each active document with a published version,
 * in the operator's order, with its name, version and date, the driver's own
 * answer and the full text, at any time after sign-in.
 */
export function LegalInformation(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const timezone = useDriverTimezone();
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useDriverLegal(toUiLanguage(i18n.language));

  return (
    <div className="space-y-4">
      <PageHeader title={t('legal.title')} backTo="/account" />
      {isLoading ? (
        <LoadingState />
      ) : isError || data == null ? (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      ) : data.documents.every((d) => d.current == null) ? (
        <EmptyState>{t('legal.nonePublished')}</EmptyState>
      ) : (
        data.documents.map((doc) =>
          doc.current == null ? null : (
            <Card key={doc.key} data-testid={`legal-info-${doc.key}`}>
              <CardHeader className="space-y-1">
                <h2 className="text-lg font-semibold">{doc.name}</h2>
                <p className="text-sm text-muted-foreground">
                  {t('legal.versionPublished', {
                    number: doc.current.number,
                    date: formatDate(doc.current.publishedAt, timezone),
                  })}
                </p>
                <div>
                  {doc.acceptance == null ? (
                    <Badge variant="secondary">{t('legal.notAnswered')}</Badge>
                  ) : (
                    <Badge
                      variant={doc.owed ? 'warning' : 'success'}
                      className="whitespace-normal text-left"
                    >
                      {t(`legal.answered.${doc.acceptance.kind}`, {
                        number: doc.acceptance.versionNumber,
                        date: formatDate(doc.acceptance.acceptedAt, timezone),
                      })}
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-link">
                    {t('legal.readFullText')}
                  </summary>
                  {/* Sanitized with the legal HTML policy before rendering. */}
                  <div
                    className="prose prose-sm dark:prose-invert mt-3 max-w-none"
                    dangerouslySetInnerHTML={{ __html: safeLegalHtml(doc.current.html) }}
                  />
                </details>
              </CardContent>
            </Card>
          ),
        )
      )}
      <AnalyticsChoiceLink />
    </div>
  );
}
