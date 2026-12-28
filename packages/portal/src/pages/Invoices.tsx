// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { driverTone } from '@evtivity/lib/record-status';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { CardContent } from '@/components/ui/card';
import { LinkCard } from '@/components/ui/link-card';
import { PageHeader } from '@/components/PageHeader';
import { api } from '@/lib/api';
import { formatCents, formatDay } from '@/lib/utils';
import { useDriverTimezone } from '@/lib/timezone';
import type { PortalInvoice } from '@/lib/invoices';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import { useListPage } from '@/hooks/use-list-page';

/** The driver's invoices and credit notes (GET /v1/portal/invoices), newest first. */
export function Invoices(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useDriverTimezone();
  const { page, setPage, pageSize, pageCount } = useListPage();

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['portal-invoices', page, pageSize],
    queryFn: () =>
      api.get<{ data: PortalInvoice[]; total: number }>(
        `/v1/portal/invoices?page=${String(page)}&limit=${String(pageSize)}`,
      ),
    staleTime: 60_000,
  });

  const invoices = data?.data ?? [];
  const totalPages = pageCount(data?.total ?? 0);

  return (
    <div className="space-y-4">
      <PageHeader title={t('invoices.title')} backTo="/account" />

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          message={t('invoices.loadFailed')}
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {!isLoading && !isError && invoices.length === 0 && (
        <EmptyState>{t('invoices.empty')}</EmptyState>
      )}

      {invoices.map((invoice) => (
        <LinkCard
          key={invoice.id}
          to={`/account/invoices/${invoice.id}`}
          data-testid={`invoice-row-${invoice.id}`}
        >
          <CardContent className="space-y-2 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">
                {invoice.kind === 'credit_note' ? t('invoices.creditNote') : t('invoices.invoice')}{' '}
                {invoice.invoiceNumber}
              </span>
              <Badge variant={driverTone('invoice', invoice.status)}>
                {t(`invoices.status.${invoice.status}`)}
              </Badge>
            </div>
            {invoice.viaFleetName != null && (
              <p className="text-xs text-muted-foreground">
                {t('invoices.viaFleet', { fleet: invoice.viaFleetName })}
              </p>
            )}
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{formatDay(invoice.issuedAt ?? invoice.createdAt, timezone)}</span>
              <span className="text-sm font-medium text-foreground">
                {formatCents(invoice.totalCents, invoice.currency)}
              </span>
            </div>
          </CardContent>
        </LinkCard>
      ))}

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
