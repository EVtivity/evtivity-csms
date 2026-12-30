// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorTone } from '@evtivity/lib/record-status';
import { useCallback, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { LoadingState, ErrorState, EmptyState, TableStateRow } from '@/components/ui/content-state';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useToast } from '@/components/ui/toast';
import { SearchInput } from '@/components/search-input';
import { ListFilterBar } from '@/components/FilterBar';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { FormField } from '@/components/ui/form-field';
import { ExportButton } from '@/components/export-button';
import { DateRangeControl } from '@/components/DateRangeControl';
import { PaymentStateBadge } from '@/components/invoices/PaymentStateBadge';
import { paymentMethodLabel } from '@/components/invoices/payment-labels';
import { type DriverInvoice } from '@/components/driver/DriverInvoicesTab';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/formatting';
import { formatPeriodMonth } from '@/lib/fleet-invoice';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { formatDate } from '@/lib/timezone';
import {
  INVOICE_CHOICE_FILTERS,
  INVOICE_FILTER_KEYS,
  invoiceExportFilters,
  invoiceFiltersOutsideExport,
  invoiceListApiParams,
  readInvoiceFilters,
  type InvoiceChoiceFilter,
  type InvoiceFilterKey,
} from '@/lib/invoice-list-filters';
import type { InvoicePaymentState } from '@/components/invoices/payment-labels';

/** The sort keys of `GET /v1/invoices` (`invoiceListSort` in the API). */
export const INVOICES_SORT_KEYS = [
  'invoiceNumber',
  'kind',
  'status',
  'issuedAt',
  'recipientName',
  'periodStart',
  'subtotal',
  'tax',
  'total',
  'outstanding',
  'paymentState',
  'paymentMethod',
  'dueAt',
] as const;

/** A row of `GET /v1/invoices` with the finance fields. */
export interface InvoiceListRow extends DriverInvoice {
  fleetId: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  recipientName: string | null;
  driverName: string | null;
  amountPaidCents: number;
  outstandingCents: number;
  paymentState: InvoicePaymentState | null;
  paymentMethod: string | null;
}

const COLUMN_COUNT = 12;

/** Who the invoice names, and under it the driver or fleet when that is somebody else. */
function InvoiceRecipient({ row }: { row: InvoiceListRow }): React.JSX.Element {
  const { t } = useTranslation();
  const account = row.driverName ?? row.fleetName ?? null;
  const name = row.recipientName ?? account ?? t('common.na');
  return (
    <>
      {name}
      {account != null && account !== name && (
        <div className="text-xs text-muted-foreground">{account}</div>
      )}
    </>
  );
}

/** The label key of each value of a choice filter; null for a currency, named by its code. */
function choiceLabelKey(filter: InvoiceChoiceFilter, value: string): string | null {
  switch (filter) {
    case 'paymentState':
      return `finance.paymentStates.${value}`;
    case 'recipientType':
      return `invoices.recipientTypes.${value}`;
    case 'paymentMethod':
      return `finance.paymentMethods.${value}`;
    case 'status':
      return `invoices.status.${value}`;
    case 'kind':
      return `invoices.kinds.${value}`;
    case 'currency':
      return null;
  }
}

export function Invoices(): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  // An invoice day is a day of the company time zone, as the finance figures count it.
  const timezone = useCompanyTimezone();
  const { toast } = useToast();
  // The export is a report: it needs reports:write on top of the page's invoices:read.
  const canExport = useHasPermission('reports:write');

  // Every filter lives in the URL, so Back, a reload and a Dashboard link keep it.
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => readInvoiceFilters(searchParams), [searchParams]);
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

  const listSort = useListSort(INVOICES_SORT_KEYS, {
    kind: textsAt(t, 'invoices.kinds'),
    status: textsAt(t, 'invoices.status'),
    paymentState: textsAt(t, 'finance.paymentStates'),
    paymentMethod: textsAt(t, 'finance.paymentMethods'),
  });
  const extraParams = useMemo(
    () => ({ ...invoiceListApiParams(filters, timezone), ...listSort.params }),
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
  } = usePaginatedQuery<InvoiceListRow>(['invoices', 'list'], '/v1/invoices', extraParams, {
    search: listSearch,
  });

  const exportMutation = useMutation({
    mutationFn: () =>
      api.post<{ id: string }>('/v1/reports/generate', {
        name: t('invoices.exportName', { date: formatDate(new Date(), timezone) }),
        reportType: 'invoices',
        format: 'csv',
        filters: invoiceExportFilters(filters),
        reportPeriod: 'custom',
      }),
    onSuccess: () => {
      const outside = invoiceFiltersOutsideExport(filters, search);
      toast({
        variant: 'success',
        title: t('invoices.exportQueued'),
        ...(outside.length > 0 ? { description: t('invoices.exportFiltersNote') } : {}),
        action: { label: t('invoices.openReports'), href: '/reports?tab=generated' },
      });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const activeFilterCount = INVOICE_FILTER_KEYS.filter((key) => filters[key] != null).length;
  const clearFilters = (): void => {
    setFilters(Object.fromEntries(INVOICE_FILTER_KEYS.map((key) => [key, ''])));
  };
  const setDay = (key: InvoiceFilterKey, value: string): void => {
    setFilters({ [key]: value });
  };

  const searchInput = (
    <SearchInput
      value={search}
      onDebouncedChange={setSearch}
      resultCount={resultCount}
      placeholder={t('invoices.searchPlaceholder')}
      ariaLabel={t('invoices.search')}
      className="w-full"
    />
  );

  const choiceFilter = (filter: InvoiceChoiceFilter): React.JSX.Element => (
    <FormField
      key={filter}
      id={`invoices-filter-${filter}`}
      label={t(`invoices.filters.${filter}`)}
    >
      <Select
        id={`invoices-filter-${filter}`}
        value={filters[filter] ?? ''}
        onChange={(e) => {
          setFilters({ [filter]: e.target.value });
        }}
      >
        <option value="">{t('common.all')}</option>
        {INVOICE_CHOICE_FILTERS[filter].map((value) => {
          const labelKey = choiceLabelKey(filter, value);
          return (
            <option key={value} value={value}>
              {labelKey == null ? value : t(labelKey as never)}
            </option>
          );
        })}
      </Select>
    </FormField>
  );

  const filterControls = (
    <>
      {(Object.keys(INVOICE_CHOICE_FILTERS) as InvoiceChoiceFilter[]).map(choiceFilter)}
      <DateRangeControl
        layout="fields"
        filter
        id="invoices-issued"
        labels={{ from: t('invoices.filters.issuedFrom'), to: t('invoices.filters.issuedTo') }}
        from={filters.issuedFrom ?? ''}
        to={filters.issuedTo ?? ''}
        onFromChange={(value) => {
          setDay('issuedFrom', value);
        }}
        onToChange={(value) => {
          setDay('issuedTo', value);
        }}
        onClear={() => {
          setFilters({ issuedFrom: '', issuedTo: '' });
        }}
      />
      <DateRangeControl
        layout="fields"
        filter
        id="invoices-due"
        labels={{ from: t('invoices.filters.dueFrom'), to: t('invoices.filters.dueTo') }}
        from={filters.dueFrom ?? ''}
        to={filters.dueTo ?? ''}
        onFromChange={(value) => {
          setDay('dueFrom', value);
        }}
        onToChange={(value) => {
          setDay('dueTo', value);
        }}
        onClear={() => {
          setFilters({ dueFrom: '', dueTo: '' });
        }}
      />
      <DateRangeControl
        layout="fields"
        filter
        id="invoices-period"
        labels={{ from: t('invoices.filters.periodFrom'), to: t('invoices.filters.periodTo') }}
        from={filters.periodFrom ?? ''}
        to={filters.periodTo ?? ''}
        onFromChange={(value) => {
          setDay('periodFrom', value);
        }}
        onToChange={(value) => {
          setDay('periodTo', value);
        }}
        onClear={() => {
          setFilters({ periodFrom: '', periodTo: '' });
        }}
      />
    </>
  );

  const rows = data ?? [];

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('invoices.title')}
        subtitle={t('invoices.subtitle')}
        actions={
          canExport && (
            <ExportButton
              label={t('invoices.export')}
              onClick={() => {
                if (!exportMutation.isPending) exportMutation.mutate();
              }}
            />
          )
        }
      />

      <Card>
        <CardContent className="p-4">
          <ListFilterBar
            search={searchInput}
            searchLabel={t('invoices.search')}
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
                  <SortableTableHead sortKey="invoiceNumber" sort={listSort}>
                    {t('invoices.invoiceNumber')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="issuedAt" sort={listSort}>
                    {t('invoices.issuedAt')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="recipientName" sort={listSort}>
                    {t('invoices.columns.recipient')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="total" sort={listSort} className="text-right">
                    {t('invoices.columns.gross')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="outstanding" sort={listSort} className="text-right">
                    {t('invoices.columns.outstanding')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="paymentState" sort={listSort}>
                    {t('invoices.columns.paymentState')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="dueAt" sort={listSort}>
                    {t('invoices.dueAt')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="periodStart" sort={listSort}>
                    {t('invoices.columns.billingPeriod')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="subtotal" sort={listSort} className="text-right">
                    {t('invoices.columns.net')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="tax" sort={listSort} className="text-right">
                    {t('invoices.tax')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="paymentMethod" sort={listSort}>
                    {t('invoices.columns.paymentMethod')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="status" sort={listSort}>
                    {t('common.status')}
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
                        ? t('invoices.noMatches')
                        : t('invoices.noInvoices')}
                    </EmptyState>
                  </TableStateRow>
                ) : (
                  rows.map((row) => (
                    <TableRow
                      key={row.id}
                      className="cursor-pointer"
                      data-testid={`invoice-row-${row.id}`}
                      onClick={() => {
                        void navigate(`/invoices/${row.id}`);
                      }}
                    >
                      <TableCell
                        className="whitespace-nowrap font-medium text-link"
                        data-testid="row-click-target"
                      >
                        {row.invoiceNumber}
                        {row.kind === 'credit_note' && (
                          <Badge variant="outline" className="ml-2">
                            {t('invoices.kinds.credit_note')}
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {row.issuedAt != null ? formatDate(row.issuedAt, timezone) : t('common.na')}
                      </TableCell>
                      <TableCell>
                        <InvoiceRecipient row={row} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {formatCents(row.totalCents, row.currency)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {formatCents(row.outstandingCents, row.currency)}
                      </TableCell>
                      <TableCell>
                        <PaymentStateBadge state={row.paymentState} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {row.dueAt != null ? formatDate(row.dueAt, timezone) : t('common.na')}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {row.periodStart != null
                          ? formatPeriodMonth(row.periodStart, i18n.language)
                          : t('common.na')}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {formatCents(row.subtotalCents, row.currency)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        {formatCents(row.taxCents, row.currency)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {row.paymentMethod != null
                          ? paymentMethodLabel(t, row.paymentMethod)
                          : t('common.na')}
                      </TableCell>
                      <TableCell>
                        <Badge variant={operatorTone('invoice', row.status)}>
                          {t(`invoices.status.${row.status}`)}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))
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
