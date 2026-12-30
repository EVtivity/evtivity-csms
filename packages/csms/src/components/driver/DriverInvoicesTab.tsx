// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { useRef, useState } from 'react';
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
import { formatCalendarDate, formatCents } from '@/lib/formatting';
import { InfoNote } from '@/components/ui/info-note';
import { zonedDay } from '@evtivity/lib/timezone';
import { formatDateTime } from '@/lib/timezone';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { CancelButton } from '@/components/cancel-button';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { changedInvoiceTotal, type InvoiceTotalQuestion } from '@/lib/invoice-total';
import { InvoiceTotalChanged } from '@/components/invoices/InvoiceTotalChanged';
import {
  RecipientAddressWarning,
  useDriverAddressMissing,
} from '@/components/invoices/RecipientAddressWarning';
import { PaymentStateBadge } from '@/components/invoices/PaymentStateBadge';
import type { InvoicePaymentState } from '@/components/invoices/payment-labels';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { useListPage } from '@/hooks/use-list-page';
import { driverInvoicesKey } from '@/lib/list-query-keys';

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

/** A row of `GET /v1/invoices`, which adds the payment state and the outstanding amount. */
interface DriverInvoiceRow extends DriverInvoice {
  outstandingCents?: number;
  paymentState?: InvoicePaymentState | null;
}

/** What `GET /v1/invoices/aggregated/preview` answers. */
interface InvoicePreview {
  totalCents: number;
  currency: string;
  sessionCount: number;
  feeCount: number;
  /** Sessions left out because the payment provider has not said whether they are paid. */
  waitingSessionCount: number;
  /** The first and last day they ended on. */
  waitingFrom: string | null;
  waitingTo: string | null;
}

interface Props {
  driverId: string;
}

/** One day, or the first and the last. */
function dayRange(from: string, to: string): string {
  return from === to
    ? formatCalendarDate(from)
    : `${formatCalendarDate(from)} - ${formatCalendarDate(to)}`;
}

export function DriverInvoicesTab({ driverId }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // The API bills days of the company time zone.
  const companyTimezone = useCompanyTimezone();
  const canWrite = useHasPermission('invoices:write');
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const urlSort = useListSort(INVOICE_SORT_KEYS, {
    kind: textsAt(t, 'invoices.kinds'),
    status: textsAt(t, 'invoices.status'),
    paymentState: textsAt(t, 'finance.paymentStates'),
  });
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
  const generating = useRef(false);
  /** The question before the invoice is issued, over the total it names. */
  const [question, setQuestion] = useState<InvoiceTotalQuestion | null>(null);
  const addressMissing = useDriverAddressMissing(driverId, generateOpen);

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...driverInvoicesKey(driverId), page, limit, urlSort.params],
    queryFn: () =>
      api.get<{ data: DriverInvoiceRow[]; total: number }>(
        `/v1/invoices?driverId=${driverId}&page=${String(page)}&limit=${String(limit)}${
          sortQuery === '' ? '' : `&${sortQuery}`
        }`,
      ),
    enabled: driverId !== '',
  });

  // Part of the mutations, not of one call: a reset in onSuccess drops the callbacks of the call,
  // and the next Show Total would do nothing.
  const onSettled = (): void => {
    generating.current = false;
  };
  const generateMutation = useMutation({
    mutationFn: (expectedTotalCents: number) =>
      api.post('/v1/invoices/aggregated', {
        driverId,
        // Calendar days: the API bills them in the company time zone.
        startDate,
        endDate,
        expectedTotalCents,
      }),
    onSuccess: () => {
      toast({ variant: 'success', title: t('invoices.generateSuccess') });
      resetGenerate();
      void queryClient.invalidateQueries({ queryKey: driverInvoicesKey(driverId) });
    },
    onError: (err: unknown) => {
      const changed = changedInvoiceTotal(err);
      if (changed != null) setQuestion({ ...changed, changed: true });
      else toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
    onSettled,
  });

  // The total is read before the question, so the user confirms an amount.
  const previewMutation = useMutation({
    mutationFn: () =>
      api.get<InvoicePreview>(
        `/v1/invoices/aggregated/preview?${new URLSearchParams({ driverId, startDate, endDate }).toString()}`,
      ),
    onSuccess: ({ totalCents, currency, sessionCount, feeCount }) => {
      // Every session of the days waits for the payment provider: nothing to confirm.
      if (sessionCount + feeCount > 0) setQuestion({ totalCents, currency, changed: false });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
    onSettled,
  });
  const waiting = previewMutation.data;
  const isPending = generateMutation.isPending || previewMutation.isPending;

  function resetGenerate(): void {
    setQuestion(null);
    previewMutation.reset();
    setGenerateOpen(false);
    setStartDate('');
    setEndDate('');
    setHasSubmitted(false);
    generateMutation.reset();
  }

  function openGenerate(): void {
    const today = zonedDay(new Date(), companyTimezone);
    setStartDate(today);
    setEndDate(today);
    setGenerateOpen(true);
  }

  function getValidationErrors(): Record<string, string> {
    const errs: Record<string, string> = {};
    if (startDate === '') errs['startDate'] = t('validation.required');
    if (endDate === '') errs['endDate'] = t('validation.required');
    // Same-day ranges are valid: the end date is inclusive of the whole day.
    if (startDate !== '' && endDate !== '' && endDate < startDate) {
      errs['endDate'] = t('validation.invalidValue');
    }
    return errs;
  }

  const errors = getValidationErrors();

  function handleGenerate(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    // The ref answers a double click before the pending state is on the page.
    if (Object.keys(errors).length > 0 || generating.current) return;
    generating.current = true;
    if (question == null) previewMutation.mutate();
    else generateMutation.mutate(question.totalCents);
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
                    <Badge variant={operatorTone('invoice', inv.status)}>
                      {t(`invoices.status.${inv.status}`)}
                    </Badge>
                  </TableCell>
                  <TableCell>
                    {inv.issuedAt != null ? formatDateTime(inv.issuedAt, companyTimezone) : '-'}
                  </TableCell>
                  <TableCell>
                    {inv.dueAt != null ? formatDateTime(inv.dueAt, companyTimezone) : '-'}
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
              onFromChange={(day) => {
                setStartDate(day);
                setQuestion(null);
                previewMutation.reset();
              }}
              onToChange={(day) => {
                setEndDate(day);
                setQuestion(null);
                previewMutation.reset();
              }}
              errors={
                hasSubmitted ? { from: errors['startDate'], to: errors['endDate'] } : undefined
              }
            />
            {question?.changed === true && <InvoiceTotalChanged question={question} />}
            {question != null && (
              <p data-testid="invoice-total-question">
                {t('invoices.generateConfirm', {
                  total: formatCents(question.totalCents, question.currency),
                })}
              </p>
            )}
            {waiting?.waitingFrom != null && waiting.waitingTo != null && (
              <InfoNote tone="warning" role="status">
                {t('invoices.waitingSessions', {
                  count: waiting.waitingSessionCount,
                  days: dayRange(waiting.waitingFrom, waiting.waitingTo),
                })}
              </InfoNote>
            )}
            {addressMissing && <RecipientAddressWarning />}
            <DialogFooter>
              <CancelButton onClick={resetGenerate} disabled={isPending} />
              <Button type="submit" disabled={isPending} className="relative">
                <ButtonPendingLabel pending={isPending}>
                  {question == null ? t('invoices.showTotal') : t('invoices.generateInvoice')}
                </ButtonPendingLabel>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
