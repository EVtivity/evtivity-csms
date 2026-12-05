// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { LegalDocumentKey } from '@evtivity/lib/legal-documents';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { LEGAL_DOCUMENTS_KEY, type LegalVersionSummary } from '@/lib/legal-documents';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

/** The published versions of one document, newest first; a row opens its text. */
export function LegalVersionHistory({
  documentKey,
}: {
  documentKey: LegalDocumentKey;
}): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const { data, page, totalPages, setPage, isLoading, isError, refetch } =
    usePaginatedQuery<LegalVersionSummary>(
      [...LEGAL_DOCUMENTS_KEY, documentKey, 'versions'],
      `/v1/legal-documents/${encodeURIComponent(documentKey)}/versions`,
    );
  const rows = data ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('legalDocuments.versions.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('legalDocuments.versions.version')}</TableHead>
                <TableHead>{t('legalDocuments.versions.publishedAt')}</TableHead>
                <TableHead>{t('legalDocuments.versions.publishedBy')}</TableHead>
                <TableHead>{t('legalDocuments.versions.renewal')}</TableHead>
                <TableHead>{t('legalDocuments.versions.changeNote')}</TableHead>
                <TableHead className="text-right">
                  {t('legalDocuments.versions.acceptedDrivers')}
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableStateRow colSpan={6}>
                  <LoadingState />
                </TableStateRow>
              ) : isError ? (
                <TableStateRow colSpan={6}>
                  <ErrorState
                    onRetry={() => {
                      refetch();
                    }}
                  />
                </TableStateRow>
              ) : rows.length === 0 ? (
                <TableStateRow colSpan={6}>
                  <EmptyState>{t('legalDocuments.versions.empty')}</EmptyState>
                </TableStateRow>
              ) : (
                rows.map((v) => (
                  <TableRow
                    key={v.id}
                    className="cursor-pointer"
                    data-testid={`legal-version-row-${String(v.number)}`}
                    onClick={() => {
                      void navigate(
                        `/settings/legal-documents/${encodeURIComponent(documentKey)}/versions/${String(v.number)}`,
                      );
                    }}
                  >
                    <TableCell className="font-medium text-link">
                      {t('legalDocuments.versions.versionNumber', { number: v.number })}
                    </TableCell>
                    <TableCell data-testid="row-click-target">
                      {formatDateTime(v.publishedAt, timezone)}
                    </TableCell>
                    <TableCell>
                      {v.publishedByName ?? t('legalDocuments.versions.system')}
                    </TableCell>
                    <TableCell>
                      {v.requiresRenewal ? (
                        <Badge variant="warning">
                          {t('legalDocuments.versions.renewalRequired')}
                        </Badge>
                      ) : (
                        <Badge variant="secondary">
                          {t('legalDocuments.versions.renewalMinor')}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="max-w-xs truncate">
                      {v.changeNote ?? t('common.na')}
                    </TableCell>
                    <TableCell className="text-right" data-testid="legal-version-accepted">
                      {v.acceptedDrivers ?? 0}
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      </CardContent>
    </Card>
  );
}
