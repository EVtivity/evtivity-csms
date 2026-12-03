// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { fromParent } from '@/hooks/use-back-to-parent';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { CreateButton } from '@/components/create-button';
import { PageHeader } from '@/components/PageHeader';
import { Card, CardContent } from '@/components/ui/card';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { ACTIVATABLE_FOCUS_CLASS } from '@/lib/activatable';
import { useDriverTimezone } from '@/lib/timezone';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';

/** Support cases per page. */
export const SUPPORT_CASES_PAGE_SIZE = 10;

interface SupportCase {
  id: string;
  caseNumber: string;
  subject: string;
  status: string;
  category: string;
  priority: string;
  createdAt: string;
  updatedAt: string;
}

interface PaginatedResponse {
  data: SupportCase[];
  total: number;
}

function statusVariant(
  status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' | 'info' {
  switch (status) {
    case 'ai_assist':
      return 'info';
    case 'open':
      return 'default';
    case 'in_progress':
      return 'secondary';
    case 'resolved':
      return 'secondary';
    case 'closed':
    case 'waiting_on_driver':
      return 'outline';
    default:
      return 'outline';
  }
}

export function SupportCases(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useDriverTimezone();

  const [page, setPage] = useState(1);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['portal-support-cases', page],
    queryFn: () =>
      api.get<PaginatedResponse>(
        `/v1/portal/support-cases?page=${String(page)}&limit=${String(SUPPORT_CASES_PAGE_SIZE)}`,
      ),
    placeholderData: keepPreviousData,
  });

  const cases = data?.data ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / SUPPORT_CASES_PAGE_SIZE));
  // The list shrank past the current page: step back to the last page.
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  return (
    <div className="space-y-4">
      <PageHeader title={t('supportCases.title')} fallbackTo="/">
        <CreateButton
          label={t('supportCases.newCase')}
          size="sm"
          onClick={() => {
            void navigate('/support/new', fromParent('/support'));
          }}
        />
      </PageHeader>

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {cases.length === 0 && !isLoading && !isError && (
        <EmptyState>{t('supportCases.noCases')}</EmptyState>
      )}

      {cases.map((c) => (
        // A link, so Tab reaches each case and Enter opens it.
        <Link
          key={c.id}
          to={`/support/${c.id}`}
          {...fromParent('/support')}
          className={`block rounded-lg ${ACTIVATABLE_FOCUS_CLASS}`}
          data-testid="support-case-row"
        >
          <Card className="cursor-pointer">
            <CardContent className="p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{c.caseNumber}</span>
                <Badge variant={statusVariant(c.status)}>
                  {t(`supportCases.statuses.${c.status}`)}
                </Badge>
              </div>
              <p className="font-medium text-sm truncate">{c.subject}</p>
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{t(`supportCases.categories.${c.category}`)}</span>
                <span>{formatDate(c.updatedAt, timezone)}</span>
              </div>
            </CardContent>
          </Card>
        </Link>
      ))}

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
