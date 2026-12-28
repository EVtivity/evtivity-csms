// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { paymentStatusLabel, paymentStatusTone } from '@/components/payments/payment-list-labels';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ErrorState } from '@/components/ui/content-state';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useClientPage } from '@/hooks/use-client-page';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/formatting';
import { formatDateTime } from '@/lib/timezone';

/** A row of `GET /v1/invoices/:id/refunds`: one refund of a credit card payment. */
export interface InvoiceRefundRow {
  id: string;
  refundedAt: string;
  amountCents: number;
  currency: string;
  state: string;
  reference: string | null;
  sessionId: string | null;
  reservationId: string | null;
}

/**
 * The money paid back for the sessions and fees of an invoice, with the page each refund was
 * made on. The invoice keeps its amounts and number. Nothing shows without a refund.
 */
export function InvoiceRefundsCard({
  invoiceId,
  timezone,
}: {
  invoiceId: string;
  timezone: string;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const {
    data,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: ['invoices', invoiceId, 'refunds'],
    queryFn: () => api.get<InvoiceRefundRow[]>(`/v1/invoices/${invoiceId}/refunds`),
  });
  const rows = data ?? [];
  const { pageItems, page, totalPages, setPage } = useClientPage(rows, invoiceId);
  if (rows.length === 0 && !isError) return null;

  return (
    <Card data-testid="invoice-refunds-card">
      <CardHeader>
        <CardTitle>{t('invoices.refundsTitle')}</CardTitle>
        <CardDescription>{t('invoices.refundsDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        {isError ? (
          <ErrorState
            onRetry={() => {
              void refetch();
            }}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('invoices.refundDate')}</TableHead>
                    <TableHead>{t('invoices.refundFor')}</TableHead>
                    <TableHead>{t('invoices.paymentReference')}</TableHead>
                    <TableHead>{t('common.status')}</TableHead>
                    <TableHead className="text-right">{t('invoices.amount')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageItems.map((row) => (
                    <TableRow key={row.id}>
                      <TableCell className="whitespace-nowrap">
                        {formatDateTime(row.refundedAt, timezone)}
                      </TableCell>
                      <TableCell>
                        {row.sessionId != null ? (
                          <EntityLink
                            to={`/sessions/${row.sessionId}?tab=payment`}
                            className="text-link hover:underline"
                          >
                            {t('invoices.refundOfSession')}
                          </EntityLink>
                        ) : row.reservationId != null ? (
                          <EntityLink
                            to={`/reservations/${row.reservationId}`}
                            className="text-link hover:underline"
                          >
                            {t('invoices.refundOfReservation')}
                          </EntityLink>
                        ) : (
                          t('common.na')
                        )}
                      </TableCell>
                      <TableCell className="wrap-anywhere">
                        {row.reference ?? t('common.na')}
                      </TableCell>
                      <TableCell>
                        <Badge variant={paymentStatusTone(row.state)}>
                          {paymentStatusLabel(t, 'refund', row.state)}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {formatCents(-row.amountCents, row.currency)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            {totalPages > 1 && (
              <div className="mt-4">
                <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
