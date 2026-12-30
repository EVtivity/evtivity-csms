// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router';
import { FeatureGate } from '@/components/FeatureGate';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { Card, CardContent } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { SearchInput } from '@/components/search-input';
import { SiteCombobox } from '@/components/site-combobox';
import { ListFilterBar } from '@/components/FilterBar';
import { CreateButton } from '@/components/create-button';
import { LocalControllersTable } from '@/components/local-controllers/LocalControllersTable';
import {
  LOCAL_CONTROLLER_SORT_KEYS,
  type LocalController,
} from '@/components/local-controllers/local-controller-types';
import { useListSort } from '@/hooks/use-list-sort';
import { booleanTexts } from '@/lib/sort-texts';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { URL_IDS, urlFilterValue } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useCanPickSites } from '@/components/picker-lookups';

/** The OCPP Local Controllers of the user's sites. */
export function LocalControllers(): React.JSX.Element {
  return (
    <FeatureGate feature="localControllers">
      <LocalControllersList />
    </FeatureGate>
  );
}

function LocalControllersList(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canPickSites = useCanPickSites();
  const [searchParams, setSearchParams] = useSearchParams();
  const siteId = urlFilterValue(searchParams.get('siteId'), URL_IDS.site);
  const setSiteId = useCallback(
    (value: string) => {
      setSearchParams(
        () => {
          const next = new URLSearchParams(window.location.search);
          if (value === '') next.delete('siteId');
          else next.set('siteId', value);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const listSort = useListSort(LOCAL_CONTROLLER_SORT_KEYS, {
    online: booleanTexts(t('localControllers.online'), t('localControllers.offline')),
  });
  const extraParams = useMemo(() => {
    const params: Record<string, string> = { ...listSort.params };
    if (siteId !== '') params.siteId = siteId;
    return Object.keys(params).length > 0 ? params : undefined;
  }, [siteId, listSort.params]);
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
  } = usePaginatedQuery<LocalController>(
    ['local-controllers', 'list'],
    '/v1/local-controllers',
    extraParams,
    { search: listSearch },
  );

  const searchInput = (
    <SearchInput
      value={search}
      onDebouncedChange={setSearch}
      resultCount={resultCount}
      placeholder={t('localControllers.searchPlaceholder')}
      className="w-full"
    />
  );
  const filterControls = canPickSites ? (
    <FormField
      id="field-local-controllers-site"
      label={t('localControllers.filters.site')}
      as="custom"
    >
      <SiteCombobox
        aria-label={t('localControllers.filters.site')}
        value={siteId}
        placeholder={t('localControllers.filters.allSites')}
        onChange={setSiteId}
      />
    </FormField>
  ) : null;

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('localControllers.title')}
        subtitle={t('localControllers.subtitle')}
        actions={
          <CreateButton
            access="stations:write"
            label={t('localControllers.create')}
            onClick={() => {
              void navigate('/local-controllers/new');
            }}
          />
        }
      />

      <Card>
        <CardContent className="p-4">
          <ListFilterBar
            search={searchInput}
            searchLabel={t('localControllers.search')}
            filters={filterControls}
            activeCount={siteId === '' ? 0 : 1}
            onClearAll={() => {
              setSiteId('');
            }}
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          <LocalControllersTable
            controllers={data}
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
