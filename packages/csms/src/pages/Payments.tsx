// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { LoadingState, ErrorState, EmptyState, TableStateRow } from '@/components/ui/content-state';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { SearchInput } from '@/components/search-input';
import { ListFilterBar } from '@/components/FilterBar';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { CreateButton } from '@/components/create-button';
import { DateRangeControl } from '@/components/DateRangeControl';
import { receivedPaymentPath } from '@/components/invoices/InvoicePaymentsCard';
import type { PaymentAttentionReason } from '@/components/session/SessionPaymentAttention';
import { paymentMethodLabel } from '@/components/invoices/payment-labels';
import {
  paymentSourceBadge,
  paymentSourceLabel,
  paymentStatusLabel,
  paymentStatusTone,
} from '@/components/payments/payment-list-labels';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { paymentSortTexts } from '@/components/payments/payment-list-labels';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { SUPPORTED_CURRENCIES } from '@evtivity/lib/currency';
import { formatCents } from '@/lib/formatting';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { formatDateTime } from '@/lib/timezone';
import {
  PAYMENT_FILTER_KEYS,
  PAYMENT_SOURCES,
  paymentListApiParams,
  readPaymentFilters,
  PAYMENT_LIST_METHODS,
  statusesForSource,
  type PaymentSource,
} from '@/lib/payment-list-filters';
import { FormField } from '@/components/ui/form-field';
import { FINANCE_PAYMENTS_KEY } from '@/lib/list-query-keys';

/** The sort keys the table offers (`financePaymentListSort` in the API). */
export const PAYMENTS_SORT_KEYS = [
  'occurredAt',
  'source',
  'payerName',
  'amountCents',
  'method',
  'status',
  'reference',
] as const;

/** A row of `GET /v1/finance/payments`. */
export interface PaymentListRow {
  id: string;
  source: PaymentSource;
  occurredAt: string;
  amountCents: number;
  /** What the driver of a session still owes, null for other rows. */
  owedCents?: number | null;
  /** The part of the cost the payment provider has not answered for: not owed until it is known. */
  waitingCents?: number | null;
  /** Why an operator has to act on the payment, null when nothing is to do. */
  attentionReason?: PaymentAttentionReason | null;
  currency: string;
  status: string;
  method: string;
  reference: string | null;
  payerName: string | null;
  receivedPaymentId: string | null;
  paymentRecordId: number | null;
  sessionId: string | null;
  reservationId: string | null;
  invoiceId: string | null;
}

const COLUMN_COUNT = 7;

/**
 * Where a row opens: a recorded payment its own page, a credit card payment its session
 * or reservation, a refund its payment, session or invoice: the first of them the user
 * may open (`canOpen`, the page guard's rules). Null when the user may open none.
 */
export function paymentRowTarget(
  row: PaymentListRow,
  canOpen: (path: string) => boolean,
): string | null {
  const candidates = [
    row.receivedPaymentId != null ? receivedPaymentPath(row.receivedPaymentId) : null,
    row.sessionId != null ? `/sessions/${encodeURIComponent(row.sessionId)}` : null,
    row.reservationId != null ? `/reservations/${encodeURIComponent(row.reservationId)}` : null,
    row.invoiceId != null ? `/invoices/${encodeURIComponent(row.invoiceId)}` : null,
  ];
  const target = candidates.find((path): path is string => path != null && canOpen(path)) ?? null;
  // A payment that needs an operator opens where the operator can act.
  const act = row.attentionReason != null && target?.startsWith('/sessions/') === true;
  return act ? `${target}?tab=payment` : target;
}

export function Payments(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // A payment day is a day of the company time zone, in the list and its date filter.
  const timezone = useCompanyTimezone();
  const canRecord = useHasCompanyWidePermission('payments:write');
  const canOpen = useCanOpenPath();

  // Every filter lives in the URL, so Back, a reload and the Dashboard link keep it.
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => readPaymentFilters(searchParams), [searchParams]);
  const setFilters = useCallback(
    (changes: Record<string, string>) => {
      setSearchParams(
        () => {
          // From the URL as it is now, not `prev` (a debounced search, then a filter).
          const next = new URLSearchParams(window.location.search);
          for (const [key, value] of Object.entries(changes)) {
            if (value === '') next.delete(key);
            else next.set(key, value);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const listSort = useListSort(PAYMENTS_SORT_KEYS, paymentSortTexts(t));
  const extraParams = useMemo(
    () => ({ ...paymentListApiParams(filters, timezone), ...listSort.params }),
    [filters, timezone, listSort.params],
  );
  const listSearch = useUrlSearch();
  const {
    resultCount,
    data,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<PaymentListRow>(FINANCE_PAYMENTS_KEY, '/v1/finance/payments', extraParams, {
    search: listSearch,
  });

  const activeFilterCount = PAYMENT_FILTER_KEYS.filter((key) => filters[key] != null).length;
  const clearFilters = (): void => {
    setFilters(Object.fromEntries(PAYMENT_FILTER_KEYS.map((key) => [key, ''])));
  };

  const searchInput = (
    <SearchInput
      value={search}
      onDebouncedChange={setSearch}
      resultCount={resultCount}
      placeholder={t('finance.payments.searchPlaceholder')}
      ariaLabel={t('finance.payments.search')}
      className="w-full"
    />
  );

  const statusOptions = statusesForSource(filters.source);

  const filterControls = (
    <>
      <FormField id="payments-filter-source" label={t('finance.payments.filters.source')}>
        <Select
          id="payments-filter-source"
          value={filters.source ?? ''}
          onChange={(e) => {
            const source = e.target.value as PaymentSource | '';
            const keepStatus =
              filters.status != null &&
              statusesForSource(source === '' ? undefined : source).includes(filters.status);
            setFilters({ source, ...(keepStatus ? {} : { status: '' }) });
          }}
        >
          <option value="">{t('common.all')}</option>
          {PAYMENT_SOURCES.map((source) => (
            <option key={source} value={source}>
              {paymentSourceLabel(t, source)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="payments-filter-method" label={t('finance.payments.filters.method')}>
        <Select
          id="payments-filter-method"
          value={filters.method ?? ''}
          onChange={(e) => {
            setFilters({ method: e.target.value });
          }}
        >
          <option value="">{t('common.all')}</option>
          {PAYMENT_LIST_METHODS.map((method) => (
            <option key={method} value={method}>
              {paymentMethodLabel(t, method)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="payments-filter-status" label={t('finance.payments.filters.status')}>
        <Select
          id="payments-filter-status"
          value={filters.status ?? ''}
          onChange={(e) => {
            setFilters({ status: e.target.value });
          }}
        >
          <option value="">{t('common.all')}</option>
          {statusOptions.map((status) => (
            <option key={status} value={status}>
              {paymentStatusLabel(t, filters.source, status)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="payments-filter-currency" label={t('finance.payments.currency')}>
        <Select
          id="payments-filter-currency"
          value={filters.currency ?? ''}
          onChange={(e) => {
            setFilters({ currency: e.target.value });
          }}
        >
          <option value="">{t('common.all')}</option>
          {SUPPORTED_CURRENCIES.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </Select>
      </FormField>
      <DateRangeControl
        layout="fields"
        filter
        id="payments-date"
        labels={{ from: t('finance.payments.filters.from'), to: t('finance.payments.filters.to') }}
        from={filters.from ?? ''}
        to={filters.to ?? ''}
        onFromChange={(value) => {
          setFilters({ from: value });
        }}
        onToChange={(value) => {
          setFilters({ to: value });
        }}
        onClear={() => {
          setFilters({ from: '', to: '' });
        }}
      />
      <CheckboxField
        id="payments-filter-unassigned"
        label={t('finance.payments.filters.unassigned')}
        help={t('finance.payments.filters.unassignedHelp')}
        helpId="payments-filter-unassigned-help"
        checked={filters.unassigned === true}
        onChange={(e) => {
          setFilters({ unassigned: e.target.checked ? 'true' : '' });
        }}
      />
      <CheckboxField
        id="payments-filter-needs-attention"
        label={t('finance.payments.filters.needsAttention')}
        help={t('finance.payments.filters.needsAttentionHelp')}
        helpId="payments-filter-needs-attention-help"
        checked={filters.needsAttention === true}
        onChange={(e) => {
          setFilters({ needsAttention: e.target.checked ? 'true' : '' });
        }}
      />
      <CheckboxField
        id="payments-filter-assignments"
        label={t('finance.payments.filters.assignments')}
        help={t('finance.payments.filters.assignmentsHelp')}
        helpId="payments-filter-assignments-help"
        checked={filters.assignments === true}
        onChange={(e) => {
          setFilters({ assignments: e.target.checked ? 'true' : '' });
        }}
      />
    </>
  );

  const rows = data ?? [];

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('finance.payments.title')}
        subtitle={t('finance.payments.subtitle')}
        actions={
          canRecord && (
            <CreateButton
              access="payments:write"
              label={t('finance.payments.recordPayment')}
              onClick={() => {
                void navigate('/payments/received/new');
              }}
            />
          )
        }
      />

      <Card>
        <CardContent className="p-4">
          <ListFilterBar
            search={searchInput}
            searchLabel={t('finance.payments.search')}
            filters={filterControls}
            activeCount={activeFilterCount}
            onClearAll={clearFilters}
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableTableHead sortKey="occurredAt" sort={listSort}>
                    {t('finance.payments.columns.date')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="source" sort={listSort}>
                    {t('finance.payments.columns.source')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="payerName" sort={listSort}>
                    {t('finance.payments.columns.payer')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="amountCents" sort={listSort} className="text-right">
                    {t('finance.payments.columns.amount')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="method" sort={listSort}>
                    {t('finance.payments.columns.method')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="status" sort={listSort}>
                    {t('common.status')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="reference" sort={listSort}>
                    {t('finance.payments.columns.reference')}
                  </SortableTableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableStateRow colSpan={COLUMN_COUNT}>
                    <LoadingState />
                  </TableStateRow>
                ) : isError ? (
                  <TableStateRow colSpan={COLUMN_COUNT}>
                    <ErrorState onRetry={refetch} />
                  </TableStateRow>
                ) : rows.length === 0 ? (
                  <TableStateRow colSpan={COLUMN_COUNT}>
                    <EmptyState>
                      {activeFilterCount > 0 || search !== ''
                        ? t('finance.payments.noMatches')
                        : t('finance.payments.noPayments')}
                    </EmptyState>
                  </TableStateRow>
                ) : (
                  rows.map((row) => {
                    const target = paymentRowTarget(row, canOpen);
                    // A refund is money paid back: it shows as a negative amount.
                    const amount = row.source === 'refund' ? -row.amountCents : row.amountCents;
                    return (
                      <TableRow
                        key={row.id}
                        data-testid={`payment-row-${row.id}`}
                        {...(target != null
                          ? {
                              className: 'cursor-pointer',
                              onClick: () => {
                                void navigate(target);
                              },
                            }
                          : {})}
                      >
                        <TableCell
                          className={`whitespace-nowrap font-medium ${target != null ? 'text-link' : ''}`}
                          data-testid="row-click-target"
                        >
                          {formatDateTime(row.occurredAt, timezone)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant="outline">
                            {paymentSourceBadge(t, row.source, row.method)}
                          </Badge>
                        </TableCell>
                        <TableCell>{row.payerName ?? t('common.na')}</TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          {formatCents(amount, row.currency)}
                          {(row.owedCents ?? 0) > 0 && (
                            <div className="text-xs text-muted-foreground">
                              {t('sessions.stillOwed', {
                                amount: formatCents(row.owedCents ?? 0, row.currency),
                              })}
                            </div>
                          )}
                          {(row.waitingCents ?? 0) > 0 && (
                            <div className="text-xs text-muted-foreground">
                              {t('finance.payments.waiting', {
                                amount: formatCents(row.waitingCents ?? 0, row.currency),
                              })}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {paymentMethodLabel(t, row.method)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={paymentStatusTone(row.status)}>
                            {paymentStatusLabel(t, row.source, row.status)}
                          </Badge>
                          {row.attentionReason != null && (
                            <div className="mt-1 text-xs text-warning-text">
                              {t(`finance.payments.attention.${row.attentionReason}`)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="wrap-anywhere">
                          {row.reference ?? t('common.na')}
                        </TableCell>
                      </TableRow>
                    );
                  })
                )}
              </TableBody>
            </Table>
          </div>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
