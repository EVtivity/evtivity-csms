// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { CertificateHealth } from '@evtivity/lib/certificate-health';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { ListFilterBar } from '@/components/FilterBar';
import { CreateButton } from '@/components/create-button';
import { EntityLink } from '@/components/entity-link';
import { useCanPickSites } from '@/components/picker-lookups';
import { SearchInput } from '@/components/search-input';
import { SiteCombobox } from '@/components/site-combobox';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { StatTile } from '@/components/ui/stat-tile';
import { TabPanel } from '@/components/ui/tab-panel';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { useListSort } from '@/hooks/use-list-sort';
import { textsAt } from '@/lib/sort-texts';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { api } from '@/lib/api';
import { formatNumberUpTo } from '@/lib/formatting';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { DevicesTable } from './DevicesTable';
import { ReadinessChecks, useChargerCertificateReadiness } from './ReadinessChecks';
import { CHARGER_CERTIFICATES_KEY } from './authority';
import { NEW_BATCH_PATH, useCanChangeCertificates, type BatchKind } from './batches';
import {
  DEVICE_COLUMNS,
  DEVICE_SORT_KEYS,
  HEALTH_TILES,
  HEALTH_TONE,
  type CertificateDevice,
} from './devices';
import { LostChargersNotice } from './LostChargersNotice';

const DEVICES_KEY = [...CHARGER_CERTIFICATES_KEY, 'devices'];

/** What is missing before a charger can get a certificate, until nothing is. */
function SetupCard(): React.JSX.Element | null {
  const { t } = useTranslation();
  const canSetUp = useHasCompanyWidePermission('settings.system:read');
  const { data: readiness } = useChargerCertificateReadiness();
  if (readiness == null || readiness.ready) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('chargerCertificates.setup.title')}</CardTitle>
        <CardDescription>{t('chargerCertificates.setup.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ReadinessChecks readiness={readiness} />
        {canSetUp && (
          <EntityLink
            to="/settings?tab=security&sub=charger-certificates"
            className="text-sm text-link hover:underline"
            fallback={null}
          >
            {t('chargerCertificates.setup.open')}
          </EntityLink>
        )}
      </CardContent>
    </Card>
  );
}

/** Chargers and Controllers: the counts by status, which filter the list, and the list. */
export function DevicesTab(): React.JSX.Element {
  const { t } = useTranslation();
  const canPickSites = useCanPickSites();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const status = HEALTH_TILES.find((state) => state === searchParams.get('status'));
  const siteId = searchParams.get('siteId') ?? '';
  const setFilter = useCallback(
    (key: 'status' | 'siteId', value: string) => {
      setSearchParams(
        () => {
          // From the URL as it is now: react-router passes the params of the last render.
          const next = new URLSearchParams(window.location.search);
          if (value === '') next.delete(key);
          else next.set(key, value);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const sort = useListSort(DEVICE_SORT_KEYS, {
    type: textsAt(t, 'chargerCertificates.type'),
    status: null,
  });
  const extraParams = useMemo(
    () => ({
      ...(status != null ? { status } : {}),
      ...(siteId !== '' ? { siteId } : {}),
      ...sort.params,
    }),
    [status, siteId, sort.params],
  );
  const list = usePaginatedQuery<CertificateDevice>(
    DEVICES_KEY,
    '/v1/certificates/devices',
    extraParams,
    { search: useUrlSearch() },
  );
  const { search } = list;
  const counts = useQuery({
    queryKey: [...CHARGER_CERTIFICATES_KEY, 'summary', search, siteId],
    queryFn: () => {
      const query = new URLSearchParams({
        ...(search !== '' ? { search } : {}),
        ...(siteId !== '' ? { siteId } : {}),
      }).toString();
      return api.get<Record<CertificateHealth, number>>(
        `/v1/certificates/summary${query === '' ? '' : `?${query}`}`,
      );
    },
    placeholderData: keepPreviousData,
  });
  // The selection stays over pages and filters; the page of the new batch says how many it is.
  const canChange = useCanChangeCertificates();
  const [selected, setSelected] = useState<ReadonlyMap<string, BatchKind>>(new Map());
  const select = (devices: CertificateDevice[], on: boolean): void => {
    const next = new Map(selected);
    for (const device of devices) {
      if (on) next.set(device.id, device.status === 'none' ? 'install' : 'renewal');
      else next.delete(device.id);
    }
    setSelected(next);
  };
  const newBatch = (kind: BatchKind, stationIds?: string[]): void => {
    const query = new URLSearchParams({
      kind,
      ...(siteId === '' ? {} : { siteId }),
      ...(search === '' ? {} : { search }),
      ...(status == null ? {} : { status }),
    });
    void navigate(`${NEW_BATCH_PATH}?${query.toString()}`, {
      ...(stationIds == null ? {} : { state: { stationIds } }),
    });
  };
  const chosen = (kind: BatchKind): string[] =>
    [...selected].filter(([, fits]) => fits === kind).map(([id]) => id);
  const toInstall = chosen('install');
  const toRenew = chosen('renewal');
  const { visibility, setVisibility } = useColumnVisibility('certificate-devices', DEVICE_COLUMNS);

  return (
    <div className="space-y-6">
      <SetupCard />
      <LostChargersNotice />
      <div
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
        role="group"
        aria-label={t('chargerCertificates.filterByStatus')}
      >
        {HEALTH_TILES.map((state) => {
          const count = counts.data?.[state] ?? 0;
          return (
            <StatTile
              key={state}
              testId={`tile-${state}`}
              label={t(`chargerCertificates.health.${state}`)}
              value={formatNumberUpTo(count, 0)}
              tone={count > 0 ? HEALTH_TONE[state] : 'default'}
              selected={status === state}
              onSelect={() => {
                setFilter('status', status === state ? '' : state);
              }}
              state={{
                isLoading: counts.isLoading,
                isError: counts.isLoadingError,
                onRetry: () => {
                  void counts.refetch();
                },
              }}
            />
          );
        })}
      </div>
      <TabPanel
        title={t('chargerCertificates.devicesTab')}
        body="flush"
        actions={
          canChange ? (
            <>
              <CreateButton
                access={canChange}
                size="sm"
                label={t('chargerCertificates.batch.new')}
                onClick={() => {
                  newBatch(status == null || status === 'none' ? 'install' : 'renewal');
                }}
              />
              <Button
                size="sm"
                variant="outline"
                disabled={toRenew.length === 0}
                onClick={() => {
                  newBatch('renewal', toRenew);
                }}
              >
                {toRenew.length === 0
                  ? t('chargerCertificates.renewNow')
                  : t('chargerCertificates.renewSelected', { count: toRenew.length })}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={toInstall.length === 0}
                onClick={() => {
                  newBatch('install', toInstall);
                }}
              >
                {toInstall.length === 0
                  ? t('chargerCertificates.installCertificate')
                  : t('chargerCertificates.installSelected', { count: toInstall.length })}
              </Button>
            </>
          ) : undefined
        }
      >
        <ListFilterBar
          className="px-6 pb-4"
          search={
            <SearchInput
              value={search}
              onDebouncedChange={list.setSearch}
              resultCount={list.resultCount}
              placeholder={t('chargerCertificates.search')}
              className="w-full"
            />
          }
          searchLabel={t('common.search')}
          filters={
            canPickSites ? (
              <FormField
                id="certificate-site"
                label={t('chargerCertificates.columns.site')}
                as="custom"
              >
                <SiteCombobox
                  aria-label={t('chargerCertificates.columns.site')}
                  value={siteId}
                  placeholder={t('chargerCertificates.allSites')}
                  onChange={(id) => {
                    setFilter('siteId', id);
                  }}
                />
              </FormField>
            ) : undefined
          }
          activeCount={siteId === '' ? 0 : 1}
          onClearAll={() => {
            setFilter('siteId', '');
          }}
          columns={
            <ColumnVisibilityToggle
              tableKey="certificate-devices"
              columns={DEVICE_COLUMNS}
              visibility={visibility}
              onChange={setVisibility}
            />
          }
        />
        <DevicesTable
          devices={list.data}
          isLoading={list.isLoading}
          isError={list.isError}
          onRetry={list.refetch}
          visibility={visibility}
          sort={sort}
          {...(canChange ? { selection: { has: (id) => selected.has(id), select } } : {})}
        />
      </TabPanel>
      <Pagination page={list.page} totalPages={list.totalPages} onPageChange={list.setPage} />
    </div>
  );
}
