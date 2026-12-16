// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DateRangeControl } from '@/components/DateRangeControl';
import { Pagination } from '@/components/ui/pagination';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/formatting';
import { formatDateTime } from '@/lib/timezone';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { CancelButton } from '@/components/cancel-button';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { PaymentStateBadge } from '@/components/invoices/PaymentStateBadge';
import type { InvoicePaymentState } from '@/components/invoices/payment-labels';
import { useListPage } from '@/hooks/use-list-page';

/** The sort keys of `GET /v1/invoices` (`invoiceListSort` in the API). */
const INVOICE_SORT_KEYS = [
  'invoiceNumber',
  'kind',
  'status',
  'issuedAt',
  'dueAt',
  'total',
  'outstanding',
  'paymentState',
] as const;
type InvoiceSortKey = (typeof INVOICE_SORT_KEYS)[number];

export interface DriverInvoice {
  id: string;
  invoiceNumber: string;
  driverId: string | null;
  status: 'draft' | 'issued' | 'paid' | 'void' | 'credited';
  /** credit_note: a credit note that credits creditedInvoiceId in full (negative amounts). */
  kind: 'invoice' | 'credit_note';
  creditedInvoiceId: string | null;
  /** A member invoice: billed on account by the fleet fleetName, addressed to this driver. */
  memberBilled?: boolean;
  fleetName?: string | null;
  issuedAt: string | null;
  dueAt: string | null;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  createdAt: string;
}

export const INVOICE_STATUS_VARIANT: Record<
  DriverInvoice['status'],
  'outline' | 'warning' | 'success' | 'secondary'
> = {
  draft: 'outline',
  issued: 'warning',
  paid: 'success',
  void: 'secondary',
  credited: 'secondary',
};

/** A row of `GET /v1/invoices`, which adds the payment state and the outstanding amount. */
interface DriverInvoiceRow extends DriverInvoice {
  outstandingCents?: number;
  paymentState?: InvoicePaymentState | null;
}

interface Props {
  driverId: string;
  timezone: string;
}

export function DriverInvoicesTab({ driverId, timezone }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const canWrite = useHasPermission('invoices:write');
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const urlSort = useListSort(INVOICE_SORT_KEYS);
  // A new sort starts again at page 1.
  const listSort: ListSort<InvoiceSortKey> = {
    ...urlSort,
    toggle: (key) => {
      setPage(1);
      urlSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(urlSort.params).toString();

  const [generateOpen, setGenerateOpen] = useState(false);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['drivers', driverId, 'invoices', page, limit, urlSort.params],
    queryFn: () =>
      api.get<{ data: DriverInvoiceRow[]; total: number }>(
        `/v1/invoices?driverId=${driverId}&page=${String(page)}&limit=${String(limit)}${
          sortQuery === '' ? '' : `&${sortQuery}`
        }`,
      ),
    enabled: driverId !== '',
  });

  const generateMutation = useMutation({
    mutationFn: () =>
      api.post('/v1/invoices/aggregated', {
        driverId,
        startDate: new Date(startDate).toISOString(),
        endDate: new Date(`${endDate}T23:59:59.999`).toISOString(),
      }),
    onSuccess: () => {
      toast({ variant: 'success', title: t('invoices.generateSuccess') });
      resetGenerate();
      void queryClient.invalidateQueries({ queryKey: ['drivers', driverId, 'invoices'] });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  function resetGenerate(): void {
    setGenerateOpen(false);
    setStartDate('');
    setEndDate('');
    setHasSubmitted(false);
    generateMutation.reset();
  }

  function openGenerate(): void {
    // YYYY-MM-DD in the browser's local timezone (en-CA formats as ISO-like).
    const today = new Date().toLocaleDateString('en-CA');
    setStartDate(today);
    setEndDate(today);
    setGenerateOpen(true);
  }

  function getValidationErrors(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (startDate === '') errs['startDate'] = t('validation.required');
    if (endDate === '') errs['endDate'] = t('validation.required');
    // Same-day ranges are valid: the end date is inclusive of the whole day.
    if (startDate !== '' && endDate !== '' && new Date(endDate) < new Date(startDate)) {
      errs['endDate'] = t('validation.invalidValue');
    }
    return errs;
  }

  const errors = getValidationErrors();

  function handleGenerate(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    generateMutation.mutate();
  }

  const totalPages = pageCount(data?.total ?? 0);
  const invoices = data?.data ?? [];

  return (
    <>
      <TabPanel
        title={t('invoices.title')}
        actions={
          canWrite ? (
            <Button onClick={openGenerate}>{t('invoices.generateInvoice')}</Button>
          ) : undefined
        }
        isLoading={isLoading}
        isError={isError}
        onRetry={() => {
          void refetch();
        }}
        isEmpty={invoices.length === 0}
        emptyMessage={t('invoices.noInvoices')}
      >
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="invoiceNumber" sort={listSort}>
                  {t('invoices.invoiceNumber')}
                </SortableTableHead>
                <SortableTableHead sortKey="kind" sort={listSort}>
                  {t('invoices.kind')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={listSort}>
                  {t('common.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="issuedAt" sort={listSort}>
                  {t('invoices.issuedAt')}
                </SortableTableHead>
                <SortableTableHead sortKey="dueAt" sort={listSort}>
                  {t('invoices.dueAt')}
                </SortableTableHead>
                <SortableTableHead sortKey="total" sort={listSort} className="text-right">
                  {t('invoices.total')}
                </SortableTableHead>
                <SortableTableHead sortKey="outstanding" sort={listSort} className="text-right">
                  {t('invoices.columns.outstanding')}
                </SortableTableHead>
                <SortableTableHead sortKey="paymentState" sort={listSort}>
                  {t('invoices.columns.paymentState')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {invoices.map((inv) => (
                <TableRow
                  key={inv.id}
                  className={canOpen(`/invoices/${inv.id}`) ? 'cursor-pointer' : undefined}
                  data-testid={`invoice-row-${inv.id}`}
                  onClick={
                    canOpen(`/invoices/${inv.id}`)
                      ? () => {
                          void navigate(`/invoices/${inv.id}`);
                        }
                      : undefined
                  }
                >
                  <TableCell className="font-medium text-link" data-testid="row-click-target">
                    {inv.invoiceNumber}
                    {inv.memberBilled === true && (
                      <Badge
                        variant="info"
                        className="ml-2"
                        data-testid={`invoice-fleet-${inv.id}`}
                      >
                        {t('invoices.viaFleetBadge', { fleet: inv.fleetName ?? '' })}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell>
                    {inv.kind === 'credit_note' ? (
                      <Badge variant="outline">{t('invoices.kinds.credit_note')}</Badge>
                    ) : (
                      t('invoices.kinds.invoice')
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={INVOICE_STATUS_VARIANT[inv.status]}>
                      {t(
                        // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
                        `invoices.status.${inv.status}` as never,
                      )}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {inv.issuedAt != null ? formatDateTime(inv.issuedAt, timezone) : '--'}
                  </TableCell>
                  <TableCell>
                    {inv.dueAt != null ? formatDateTime(inv.dueAt, timezone) : '--'}
                  </TableCell>
                  <TableCell className="text-right">
                    {formatCents(inv.totalCents, inv.currency)}
                  </TableCell>
                  <TableCell className="text-right">
                    {formatCents(inv.outstandingCents ?? 0, inv.currency)}
                  </TableCell>
                  <TableCell>
                    <PaymentStateBadge state={inv.paymentState ?? null} />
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
      </TabPanel>
      <Dialog
        open={generateOpen}
        onOpenChange={(open) => {
          if (!open) resetGenerate();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('invoices.generateInvoice')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleGenerate} noValidate className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('invoices.generateInvoiceDescription')}
            </p>
            <DateRangeControl
              layout="fields"
              id="invoice-date"
              labels={{ from: t('invoices.startDate'), to: t('invoices.endDate') }}
              from={startDate}
              to={endDate}
              onFromChange={setStartDate}
              onToChange={setEndDate}
              errors={
                hasSubmitted ? { from: errors['startDate'], to: errors['endDate'] } : undefined
              }
            />
            <DialogFooter>
              <CancelButton onClick={resetGenerate} disabled={generateMutation.isPending} />
              <Button type="submit" disabled={generateMutation.isPending} className="relative">
                <ButtonPendingLabel pending={generateMutation.isPending}>
                  {t('invoices.generateInvoice')}
                </ButtonPendingLabel>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
