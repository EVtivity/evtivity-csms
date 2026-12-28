// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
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
import { paymentMethodLabel } from '@/components/invoices/payment-labels';

/** A row of `GET /v1/invoices/:id/payments`: one allocation of a received payment. */
export interface InvoicePaymentRow {
  allocationId: number;
  paymentId: string;
  amountCents: number;
  currency: string;
  method: string;
  receivedAt: string;
  reference: string | null;
  paymentReversedAt: string | null;
  releasedAt: string | null;
  releasedReason: string | null;
  createdAt: string;
}

/** The detail page of a received payment. */
export function receivedPaymentPath(paymentId: string): string {
  return `/payments/received/${encodeURIComponent(paymentId)}`;
}

interface InvoicePaymentsCardProps {
  invoiceId: string;
  timezone: string;
}

/**
 * The money assigned to an invoice: every allocation, active and released,
 * oldest first. A released allocation or a reversed payment says so in its
 * state column and no longer counts toward the paid amount.
 */
export function InvoicePaymentsCard({
  invoiceId,
  timezone,
}: InvoicePaymentsCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    // Under the invoice's key, so every invoice mutation refreshes it.
    queryKey: ['invoices', invoiceId, 'payments'],
    queryFn: () => api.get<InvoicePaymentRow[]>(`/v1/invoices/${invoiceId}/payments`),
  });
  const rows = data ?? [];
  const { pageItems, page, totalPages, setPage } = useClientPage(rows, invoiceId);

  return (
    <Card data-testid="invoice-payments-card">
      <CardHeader>
        <CardTitle>{t('invoices.paymentsTitle')}</CardTitle>
        <CardDescription>{t('invoices.paymentsDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <LoadingState />
        ) : isError ? (
          <ErrorState
            onRetry={() => {
              void refetch();
            }}
          />
        ) : rows.length === 0 ? (
          <EmptyState>{t('invoices.noPayments')}</EmptyState>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('invoices.paymentDate')}</TableHead>
                    <TableHead>{t('invoices.paymentMethod')}</TableHead>
                    <TableHead>{t('invoices.paymentReference')}</TableHead>
                    <TableHead>{t('common.status')}</TableHead>
                    <TableHead className="text-right">{t('invoices.amount')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pageItems.map((row) => {
                    const counted = row.releasedAt == null && row.paymentReversedAt == null;
                    return (
                      <TableRow
                        key={row.allocationId}
                        className="cursor-pointer"
                        data-testid={`invoice-payment-row-${String(row.allocationId)}`}
                        onClick={() => {
                          void navigate(receivedPaymentPath(row.paymentId));
                        }}
                      >
                        <TableCell
                          className="whitespace-nowrap font-medium text-link"
                          data-testid="row-click-target"
                        >
                          {formatDateTime(row.receivedAt, timezone)}
                        </TableCell>
                        <TableCell>{paymentMethodLabel(t, row.method)}</TableCell>
                        <TableCell className="wrap-anywhere">
                          {row.reference ?? t('common.na')}
                        </TableCell>
                        <TableCell>
                          {row.paymentReversedAt != null ? (
                            <Badge variant="secondary">
                              {t('invoices.allocationStates.reversed')}
                            </Badge>
                          ) : row.releasedAt != null ? (
                            row.releasedReason != null ? (
                              <Tooltip content={row.releasedReason}>
                                <Badge variant="secondary">
                                  {t('invoices.allocationStates.released')}
                                </Badge>
                              </Tooltip>
                            ) : (
                              <Badge variant="secondary">
                                {t('invoices.allocationStates.released')}
                              </Badge>
                            )
                          ) : (
                            <Badge variant="success">
                              {t('invoices.allocationStates.assigned')}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell
                          className={`whitespace-nowrap text-right ${counted ? '' : 'text-muted-foreground'}`}
                        >
                          {formatCents(row.amountCents, row.currency)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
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
