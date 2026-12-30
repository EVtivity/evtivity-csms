// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { api } from '@/lib/api';
import { Card, CardContent } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { Badge } from '@/components/ui/badge';
import { Tooltip } from '@/components/ui/tooltip';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { actorDisplay, AuditActorBadge, type AuditEntry } from '@/components/EntityHistoryTab';
import {
  AUDIT_ACTIONS,
  AUDIT_ACTORS,
  AUDIT_ENTITY_TYPES,
  auditActionLabel,
  auditActorLabel,
  auditEntityLabel,
  auditSortTexts,
  auditEntryActionLabel,
  auditEntryEntityLabel,
} from '@/lib/audit-labels';
import { auditEntryNote } from '@/lib/audit-notes';
import { ListFilterBar } from '@/components/FilterBar';
import { DateRangeControl } from '@/components/DateRangeControl';
import { SearchInput } from '@/components/search-input';
import { urlFilterValue } from '@/hooks/use-url-filters';
import { useUrlSearch } from '@/hooks/use-url-search';
import { useUrlDateRange } from '@/hooks/use-url-date-range';
import { AuditEntryDialog } from '@/components/audit/AuditEntryDialog';
import { LoadingLogo } from '@/components/loading-logo';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort, type ListSort } from '@/hooks/use-list-sort';
import { ErrorState, EmptyState } from '@/components/ui/content-state';
import { useListPage } from '@/hooks/use-list-page';

interface AuditPage {
  data: AuditEntry[];
  total: number;
}

function formatTimestamp(iso: string, timezone: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatDateTime(d, timezone);
}

/** The sort keys of `GET /v1/audit` (`auditListSort` in the API). */
export const AUDIT_SORT_KEYS = ['createdAt', 'entityType', 'action', 'actorType'] as const;
export type AuditSortKey = (typeof AUDIT_SORT_KEYS)[number];

export function Audit(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const { page, setPage, pageSize: limit, pageCount } = useListPage();
  const [openEntry, setOpenEntry] = useState<AuditEntry | null>(null);
  // Every filter lives in the URL, so it survives Back, a reload and a shared link.
  const [searchParams, setSearchParams] = useSearchParams();
  const entityType = urlFilterValue(searchParams.get('entityType'), AUDIT_ENTITY_TYPES);
  const actor = urlFilterValue(searchParams.get('actor'), AUDIT_ACTORS);
  const action = urlFilterValue(searchParams.get('action'), AUDIT_ACTIONS);
  const urlEntityId = searchParams.get('entityId') ?? '';
  const listSearch = useUrlSearch();
  const range = useUrlDateRange();
  const [entityId, setEntityId] = useState(urlEntityId);
  const sortTexts = useMemo(() => auditSortTexts(t), [t]);
  const urlSort = useListSort(AUDIT_SORT_KEYS, sortTexts);
  // A new sort starts again at page 1.
  const listSort: ListSort<AuditSortKey> = {
    ...urlSort,
    toggle: (key) => {
      urlSort.toggle(key);
      setPage(1);
    },
  };

  const setParam = useCallback(
    (key: string, value: string) => {
      setSearchParams(
        () => {
          // From the URL as it is now, not `prev` (frontend/ui.md).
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

  // Debounce the only free-text filter (entityId) so a 10-keystroke input
  // does not fire 10 audit queries. Selects and date pickers commit at once.
  useEffect(() => {
    if (entityId === urlEntityId) return;
    const timer = setTimeout(() => {
      setParam('entityId', entityId);
    }, 300);
    return () => {
      clearTimeout(timer);
    };
  }, [entityId, urlEntityId, setParam]);

  const queryString = useMemo(() => {
    const p = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (entityType !== '') p.set('entityType', entityType);
    if (actor !== '') p.set('actor', actor);
    if (action !== '') p.set('action', action);
    if (urlEntityId !== '') p.set('entityId', urlEntityId);
    if (listSearch.value !== '') p.set('search', listSearch.value);
    for (const [key, value] of Object.entries(range.apiParams)) p.set(key, value);
    for (const [key, value] of Object.entries(listSort.params)) p.set(key, value);
    return p.toString();
  }, [
    page,
    limit,
    entityType,
    actor,
    action,
    urlEntityId,
    listSearch.value,
    range.apiParams,
    listSort.params,
  ]);

  const { data, isLoading, isLoadingError, refetch } = useQuery<AuditPage>({
    queryKey: ['audit-global', queryString],
    queryFn: () => api.get<AuditPage>(`/v1/audit?${queryString}`),
  });

  const rows = data?.data ?? [];
  const total = data?.total ?? 0;
  const totalPages = pageCount(total);

  const activeFilterCount =
    (entityType !== '' ? 1 : 0) +
    (actor !== '' ? 1 : 0) +
    (action !== '' ? 1 : 0) +
    (entityId !== '' ? 1 : 0) +
    (range.from !== '' ? 1 : 0) +
    (range.to !== '' ? 1 : 0);

  const filters = (
    <>
      <FormField
        id="field-audit-entity-type"
        label={t('audit.entityType', 'Entity type')}
        as="custom"
      >
        <Select
          aria-label={t('audit.entityType', 'Entity type')}
          value={entityType}
          onChange={(e) => {
            setParam('entityType', e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('audit.all', 'All')}</option>
          {AUDIT_ENTITY_TYPES.map((tt) => (
            <option key={tt} value={tt}>
              {auditEntityLabel(t, tt)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="field-audit-actor" label={t('audit.actor', 'Actor')} as="custom">
        <Select
          aria-label={t('audit.actor', 'Actor')}
          value={actor}
          onChange={(e) => {
            setParam('actor', e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('audit.all', 'All')}</option>
          {AUDIT_ACTORS.map((a) => (
            <option key={a} value={a}>
              {auditActorLabel(t, a)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="field-audit-action" label={t('audit.action', 'Action')} as="custom">
        <Select
          aria-label={t('audit.action', 'Action')}
          value={action}
          onChange={(e) => {
            setParam('action', e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('audit.all', 'All')}</option>
          {AUDIT_ACTIONS.map((a) => (
            <option key={a} value={a}>
              {auditActionLabel(t, a)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="audit-entity-id" label={t('audit.entityId', 'Entity id')}>
        <Input
          id="audit-entity-id"
          value={entityId}
          placeholder={t('audit.entityIdPlaceholder', 'sta_... / sit_... / etc')}
          onChange={(e) => {
            setEntityId(e.target.value);
            setPage(1);
          }}
        />
      </FormField>
      <DateRangeControl
        layout="fields"
        filter
        from={range.from}
        to={range.to}
        onFromChange={(value) => {
          range.setFrom(value);
          setPage(1);
        }}
        onToChange={(value) => {
          range.setTo(value);
          setPage(1);
        }}
        onClear={() => {
          range.clear();
          setPage(1);
        }}
      />
    </>
  );

  const clearAllFilters = (): void => {
    setSearchParams(
      () => {
        const next = new URLSearchParams(window.location.search);
        for (const key of ['entityType', 'actor', 'action', 'entityId', 'search', 'from', 'to']) {
          next.delete(key);
        }
        return next;
      },
      { replace: true },
    );
    setEntityId('');
    setPage(1);
  };

  return (
    <div className="space-y-6">
      <ListPageHeader
        title={t('audit.title', 'Audit Log')}
        subtitle={t(
          'audit.subtitle',
          'Every operator-initiated mutation across the system. Filter by entity, actor, action, or time range.',
        )}
      />

      <Card>
        <CardContent className="p-4">
          <ListFilterBar
            search={
              <SearchInput
                value={listSearch.value}
                onDebouncedChange={(value) => {
                  listSearch.set(value);
                  setPage(1);
                }}
                resultCount={data?.total ?? null}
                placeholder={t('audit.searchPlaceholder')}
                className="w-full"
              />
            }
            searchLabel={t('audit.search')}
            filters={filters}
            activeCount={activeFilterCount}
            onClearAll={clearAllFilters}
          />
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <LoadingLogo size="inline" />
          ) : isLoadingError ? (
            <ErrorState
              message={t('audit.loadFailed')}
              onRetry={() => {
                void refetch();
              }}
            />
          ) : rows.length === 0 ? (
            <EmptyState>{t('audit.noEntries')}</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortableTableHead sortKey="createdAt" sort={listSort}>
                      {t('audit.when', 'When')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="entityType" sort={listSort}>
                      {t('audit.entityType', 'Entity')}
                    </SortableTableHead>
                    <TableHead>{t('audit.entityName')}</TableHead>
                    <SortableTableHead sortKey="action" sort={listSort}>
                      {t('audit.action', 'Action')}
                    </SortableTableHead>
                    <SortableTableHead sortKey="actorType" sort={listSort}>
                      {t('audit.actorType', 'Type')}
                    </SortableTableHead>
                    <TableHead>{t('audit.actor', 'Actor')}</TableHead>
                    <TableHead>{t('audit.notes', 'Notes')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((row) => (
                    <TableRow
                      key={`${row.entityType}-${String(row.id)}`}
                      className="cursor-pointer"
                      data-testid={`audit-row-${row.entityType}-${String(row.id)}`}
                      onClick={() => {
                        setOpenEntry(row);
                      }}
                    >
                      <TableCell
                        className="whitespace-nowrap text-xs"
                        data-testid="row-click-target"
                      >
                        {formatTimestamp(row.createdAt, timezone)}
                      </TableCell>
                      <TableCell>
                        <Tooltip content={row.entityType}>
                          <Badge variant="secondary">{auditEntryEntityLabel(t, row)}</Badge>
                        </Tooltip>
                      </TableCell>
                      <TableCell data-testid="audit-entity-name">{row.entityName ?? '-'}</TableCell>
                      <TableCell>
                        <Tooltip content={row.action}>
                          <Badge variant="outline">{auditEntryActionLabel(t, row)}</Badge>
                        </Tooltip>
                      </TableCell>
                      <TableCell>
                        <AuditActorBadge actor={row.actor} />
                      </TableCell>
                      <TableCell className="text-sm">{actorDisplay(t, row)}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {auditEntryNote(t, row)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {totalPages > 1 ? (
            <div className="border-t p-3">
              <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
            </div>
          ) : null}
        </CardContent>
      </Card>
      <AuditEntryDialog
        entry={openEntry}
        onOpenChange={(open) => {
          if (!open) setOpenEntry(null);
        }}
      />
    </div>
  );
}
