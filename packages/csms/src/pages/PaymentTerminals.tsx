// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ListPageHeader } from '@/components/ui/list-page-header';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { Card, CardContent } from '@/components/ui/card';
import { FeatureOffCard } from '@/components/feature-off-card';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { SearchInput } from '@/components/search-input';
import { ListFilterBar } from '@/components/FilterBar';
import { CreateButton } from '@/components/create-button';
import { ExportButton } from '@/components/export-button';
import { useToast } from '@/components/ui/toast';
import { LoadingLogo } from '@/components/loading-logo';
import {
  PAYMENT_TERMINAL_SORT_KEYS,
  PaymentTerminalsTable,
} from '@/components/payment-terminals/PaymentTerminalsTable';
import { useListSort } from '@/hooks/use-list-sort';
import { booleanTexts, textsAt, textsOf } from '@/lib/sort-texts';
import {
  terminalProviderName,
  usePaymentTerminalFeature,
  type PaymentTerminal,
} from '@/components/payment-terminals/payment-terminal-types';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_IDS, urlFilterValue } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { downloadApiFile } from '@/lib/csv-download';
import { getErrorMessage } from '@/lib/error-message';
import { useHasPermission } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { useCanPickSites } from '@/components/picker-lookups';

/** The list filters kept in the URL. */
const FILTER_KEYS = ['status', 'online', 'siteId'] as const;
type FilterKey = (typeof FILTER_KEYS)[number];

function listFilters(params: URLSearchParams): Partial<Record<FilterKey, string>> {
  const filters: Partial<Record<FilterKey, string>> = {};
  const status = params.get('status');
  if (status === 'active' || status === 'inactive') filters.status = status;
  const online = params.get('online');
  if (online === 'true' || online === 'false') filters.online = online;
  const siteId = urlFilterValue(params.get('siteId'), URL_IDS.site);
  if (siteId !== '') filters.siteId = siteId;
  return filters;
}

/** The query of Export CSV: the search and the filters on screen. */
export function paymentTerminalExportQuery(
  search: string,
  filters: Partial<Record<FilterKey, string>>,
  sort: Record<string, string> = {},
): string {
  const params = new URLSearchParams();
  if (search !== '') params.set('search', search);
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value != null && value !== '') params.set(key, value);
  }
  for (const [key, value] of Object.entries(sort)) params.set(key, value);
  return params.toString();
}

/**
 * The payment terminals of the user's sites. While no terminal provider is
 * configured and no terminal exists the page says so instead of listing.
 */
export function PaymentTerminals(): React.JSX.Element {
  const { t } = useTranslation();
  const { available, isLoading } = usePaymentTerminalFeature();
  if (isLoading) return <LoadingLogo />;
  if (!available) {
    return (
      <div className="space-y-6">
        <ListPageHeader title={t('paymentTerminals.title')} />
        <FeatureOffCard>{t('paymentTerminals.featureOff')}</FeatureOffCard>
      </div>
    );
  }
  return <PaymentTerminalsList />;
}

function PaymentTerminalsList(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const timezone = useUserTimezone();
  const canWrite = useHasPermission('paymentTerminals:write');
  const canPickSites = useCanPickSites();
  const { toast } = useToast();

  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => listFilters(searchParams), [searchParams]);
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

  const listSort = useListSort(PAYMENT_TERMINAL_SORT_KEYS, {
    provider: textsOf(['simulated', 'idtech'], (provider) => terminalProviderName(t, provider)),
    status: textsAt(t, 'paymentTerminals.status'),
    online: booleanTexts(t('paymentTerminals.online'), t('paymentTerminals.offline')),
  });
  const extraParams = useMemo(() => {
    const params = { ...(filters as Record<string, string>), ...listSort.params };
    return Object.keys(params).length > 0 ? params : undefined;
  }, [filters, listSort.params]);
  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: terminals,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<PaymentTerminal>(
    ['payment-terminals', 'list'],
    '/v1/payment-terminals',
    extraParams,
    { search: listSearch },
  );

  const activeFilterCount = FILTER_KEYS.filter((key) => filters[key] != null).length;
  const clearFilters = (): void => {
    setFilters(Object.fromEntries(FILTER_KEYS.map((key) => [key, ''])));
  };

  function handleExport(): void {
    // Export CSV exports the list with the search, the filters and the sort on screen.
    const query = paymentTerminalExportQuery(search, filters, listSort.params);
    downloadApiFile(
      `/v1/payment-terminals/export${query ? `?${query}` : ''}`,
      'payment-terminals.csv',
    ).catch((err: unknown) => {
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    });
  }

  const searchInput = (
    <SearchInput
      value={search}
      onDebouncedChange={setSearch}
      resultCount={resultCount}
      placeholder={t('paymentTerminals.searchPlaceholder')}
      className="w-full"
    />
  );
  const filterControls = (
    <>
      <FormField
        id="field-payment-terminals-filters-status"
        label={t('paymentTerminals.filters.status')}
        as="custom"
      >
        <Select
          aria-label={t('paymentTerminals.filters.status')}
          value={filters.status ?? ''}
          onChange={(e) => {
            setFilters({ status: e.target.value });
          }}
        >
          <option value="">{t('paymentTerminals.filters.allStatuses')}</option>
          <option value="active">{t('paymentTerminals.status.active')}</option>
          <option value="inactive">{t('paymentTerminals.status.inactive')}</option>
        </Select>
      </FormField>
      <FormField
        id="field-payment-terminals-filters-online"
        label={t('paymentTerminals.filters.online')}
        as="custom"
      >
        <Select
          aria-label={t('paymentTerminals.filters.online')}
          value={filters.online ?? ''}
          onChange={(e) => {
            setFilters({ online: e.target.value });
          }}
        >
          <option value="">{t('paymentTerminals.filters.allOnline')}</option>
          <option value="true">{t('paymentTerminals.online')}</option>
          <option value="false">{t('paymentTerminals.offline')}</option>
        </Select>
      </FormField>
      {canPickSites && (
        <FormField
          id="field-payment-terminals-filters-site"
          label={t('paymentTerminals.filters.site')}
          as="custom"
        >
          <SiteCombobox
            aria-label={t('paymentTerminals.filters.site')}
            value={filters.siteId ?? ''}
            placeholder={t('paymentTerminals.filters.allSites')}
            onChange={(id) => {
              setFilters({ siteId: id });
            }}
          />
        </FormField>
      )}
    </>
  );

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('paymentTerminals.title')}
        subtitle={t('paymentTerminals.subtitle')}
        actions={
          <>
            <ExportButton label={t('paymentTerminals.exportCsv')} onClick={handleExport} />
            {canWrite && (
              <CreateButton
                access="paymentTerminals:write"
                label={t('paymentTerminals.create')}
                onClick={() => {
                  void navigate('/payment-terminals/new');
                }}
              />
            )}
          </>
        }
      />

      <Card>
        <CardContent className="p-4">
          <ListFilterBar
            search={searchInput}
            searchLabel={t('paymentTerminals.search')}
            filters={filterControls}
            activeCount={activeFilterCount}
            onClearAll={clearFilters}
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <PaymentTerminalsTable
            terminals={terminals}
            timezone={timezone}
            isLoading={isLoading}
            isError={isError}
            onRetry={() => {
              refetch();
            }}
            sort={listSort}
          />
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
