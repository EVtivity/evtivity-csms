// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { ACCESS_LOG_SEARCH_DAYS } from '@evtivity/lib/access-log-search';
import { WORKER_LOG_QUEUES } from '@evtivity/lib/worker-queues';
import { stateText } from '@/lib/state-text';
import { useState, useMemo, Fragment } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { PlainName } from '@/components/ui/plain-name';
import {
  accessLogActionName,
  accessLogActionsNamed,
  accessLogActionTexts,
} from '@/lib/plain-names';
import { ListPageHeader } from '@/components/ui/list-page-header';
import { useTab } from '@/hooks/use-tab';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
  ExpandedTableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { SearchInput } from '@/components/search-input';
import { ListFilterBar } from '@/components/FilterBar';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort } from '@/hooks/use-list-sort';
import { stateTexts } from '@/lib/sort-texts';
import { useUrlDateRange, type UrlDateRange } from '@/hooks/use-url-date-range';
import { DateRangeControl } from '@/components/DateRangeControl';
import { httpMethodVariant, httpStatusVariant, workerStatusVariant } from '@/lib/status-variants';
import { LoadingLogo } from '@/components/loading-logo';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { EmptyState, ErrorState, TableStateRow } from '@/components/ui/content-state';

interface AccessLog {
  id: number;
  userId: string | null;
  driverId: string | null;
  action: string;
  category: string;
  authType: string | null;
  apiKeyName: string | null;
  method: string | null;
  path: string | null;
  statusCode: number | null;
  durationMs: number | null;
  remoteAddress: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string;
  userEmail: string | null;
  userFirstName: string | null;
  userLastName: string | null;
}

function userName(log: AccessLog): string {
  if (log.userFirstName || log.userLastName) {
    return [log.userFirstName, log.userLastName].filter(Boolean).join(' ');
  }
  return log.userEmail ?? '-';
}

function DetailRow({ log, colSpan }: { log: AccessLog; colSpan: number }): React.JSX.Element {
  const { t } = useTranslation();
  const meta = log.metadata;
  const body =
    meta != null && typeof meta === 'object' && Object.keys(meta).length > 0 ? meta : null;

  return (
    <ExpandedTableRow colSpan={colSpan}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-2 text-sm">
        <div>
          <span className="font-medium text-muted-foreground">{t('logs.ipAddress')}: </span>
          <span className="text-xs">{log.remoteAddress ?? '-'}</span>
        </div>
        {log.userAgent != null && (
          <div className="md:col-span-2">
            <span className="font-medium text-muted-foreground">User Agent: </span>
            <span className="text-xs break-all">{log.userAgent}</span>
          </div>
        )}
        {body != null && (
          <div className="md:col-span-2">
            <p className="font-medium text-muted-foreground mb-1">{t('logs.requestBody')}</p>
            <div className="rounded-sm border bg-background p-3 font-mono text-xs whitespace-pre-wrap">
              {JSON.stringify(body, null, 2)}
            </div>
          </div>
        )}
      </div>
    </ExpandedTableRow>
  );
}

/**
 * The filter card of a log tab: on phones the search and a filter popover, from
 * `md` the search and every filter in one grid. The date range lives in the
 * URL, so it stays when the tab changes.
 */
function LogFilterCard({
  search,
  setSearch,
  resultCount,
  filters,
  activeCount,
  onClearAll,
  range,
  onRangeChange,
  searchDays = ACCESS_LOG_SEARCH_DAYS,
  placeholder,
}: {
  search: string;
  setSearch: (value: string) => void;
  resultCount: number | null;
  filters?: React.ReactNode;
  activeCount: number;
  onClearAll: () => void;
  range: UrlDateRange;
  onRangeChange: () => void;
  /** How many days a search reads without From (before To, else until now); null for all. */
  searchDays?: number | null;
  placeholder?: string;
}): React.JSX.Element {
  const { t } = useTranslation();
  const searchInput = (
    <SearchInput
      value={search}
      onDebouncedChange={setSearch}
      resultCount={resultCount}
      placeholder={placeholder ?? t('logs.searchPlaceholder')}
      className="w-full"
    />
  );
  const allFilters = (
    <>
      {filters}
      <DateRangeControl
        layout="fields"
        filter
        from={range.from}
        to={range.to}
        onFromChange={(value) => {
          range.setFrom(value);
          onRangeChange();
        }}
        onToChange={(value) => {
          range.setTo(value);
          onRangeChange();
        }}
        onClear={() => {
          range.clear();
          onRangeChange();
        }}
      />
    </>
  );
  const rangeCount = (range.from !== '' ? 1 : 0) + (range.to !== '' ? 1 : 0);
  return (
    <Card>
      <CardContent className="p-4">
        <ListFilterBar
          search={searchInput}
          searchLabel={t('logs.search')}
          filters={allFilters}
          activeCount={activeCount + rangeCount}
          onClearAll={() => {
            onClearAll();
            range.clear();
            onRangeChange();
          }}
        />
        {searchDays != null && search !== '' && range.from === '' && (
          <p className="mt-2 text-sm text-muted-foreground">
            {t(range.to === '' ? 'logs.searchPeriod' : 'logs.searchPeriodBefore', {
              days: searchDays,
            })}
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * The sort keys of `GET /v1/access-logs` (`accessLogListSort` in the API) that the CSMS and
 * portal tabs show.
 */
const ACCESS_LOG_UI_SORT_KEYS = ['createdAt', 'user', 'action', 'remoteAddress'] as const;

/** The sort keys of `GET /v1/access-logs` that the API tab shows. */
const ACCESS_LOG_API_SORT_KEYS = [
  'createdAt',
  'apiKeyName',
  'user',
  'method',
  'path',
  'statusCode',
  'durationMs',
] as const;

/** The sort keys of `GET /v1/worker-logs` (`workerLogListSort` in the API). */
const WORKER_LOG_SORT_KEYS = ['startedAt', 'jobName', 'queue', 'status', 'durationMs'] as const;

/** The filter values each API list accepts; another value in the URL reads as unset. */
const API_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'] as const;
const API_STATUS_CLASSES = ['2xx', '3xx', '4xx', '5xx'] as const;

const WORKER_STATUSES = ['started', 'completed', 'failed'] as const;

/** The URL filters of the tabs, dropped on a tab change like the search and sort. */
const TAB_FILTER_PARAMS = ['method', 'statusClass', 'queue', 'status'];

/** A filter kept in the URL: the value when the list accepts it, else ''. */
function useUrlFilter(param: string, allowed: readonly string[]): [string, (v: string) => void] {
  const state = useUrlSearch(param);
  return [allowed.includes(state.value) ? state.value : '', state.set];
}

/** Sign-ins that failed are no action of a user: the Audit page has them. */
function FailedSignInsNote(): React.JSX.Element {
  return (
    <p className="text-sm text-muted-foreground">
      <Trans
        i18nKey="logs.failedSignInsNote"
        components={{
          auditLink: (
            <EntityLink to="/audit?action=login_failed" className="text-link hover:underline" />
          ),
        }}
      />
    </p>
  );
}

function BrowserLogTab(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const actionTexts = useMemo(() => ({ action: accessLogActionTexts(t) }), [t]);
  const listSort = useListSort(ACCESS_LOG_UI_SORT_KEYS, actionTexts);
  const range = useUrlDateRange();
  const listSearch = useUrlSearch();
  const searchActions = useMemo(
    () => accessLogActionsNamed(t, listSearch.value).join(','),
    [t, listSearch.value],
  );
  const extraParams = useMemo(
    () => ({
      category: 'csms',
      ...(searchActions !== '' ? { searchActions } : {}),
      ...range.apiParams,
      ...listSort.params,
    }),
    [searchActions, range.apiParams, listSort.params],
  );
  const {
    data: logs,
    resultCount,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<AccessLog>('access-logs-csms', '/v1/access-logs', extraParams, {
    search: listSearch,
  });

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
        resultCount={resultCount}
        activeCount={0}
        onClearAll={() => undefined}
        range={range}
        onRangeChange={() => {
          setPage(1);
        }}
      />
      <FailedSignInsNote />

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.timestamp')}
                </SortableTableHead>
                <SortableTableHead sortKey="user" sort={listSort}>
                  {t('logs.user')}
                </SortableTableHead>
                <SortableTableHead sortKey="action" sort={listSort}>
                  {t('logs.action')}
                </SortableTableHead>
                <SortableTableHead sortKey="remoteAddress" sort={listSort}>
                  {t('logs.ipAddress')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={4}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={4}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {logs?.map((log) => (
                <Fragment key={log.id}>
                  <TableRow
                    className="cursor-pointer"
                    data-testid={`admin-log-row-${String(log.id)}`}
                    onClick={() => {
                      setExpandedId(expandedId === log.id ? null : log.id);
                    }}
                  >
                    <TableCell className="whitespace-nowrap" data-testid="row-click-target">
                      {formatDateTime(log.createdAt, timezone)}
                    </TableCell>
                    <TableCell>{userName(log)}</TableCell>
                    <TableCell>
                      <PlainName name={accessLogActionName(t, log.action, log)} code={log.action} />
                    </TableCell>
                    <TableCell>{log.remoteAddress ?? '-'}</TableCell>
                  </TableRow>
                  {expandedId === log.id && <DetailRow log={log} colSpan={4} />}
                </Fragment>
              ))}
              {logs?.length === 0 && (
                <TableStateRow colSpan={4}>
                  <EmptyState>{t('logs.noLogs')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}

function PortalLogTab(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const actionTexts = useMemo(() => ({ action: accessLogActionTexts(t) }), [t]);
  const listSort = useListSort(ACCESS_LOG_UI_SORT_KEYS, actionTexts);
  const range = useUrlDateRange();
  const listSearch = useUrlSearch();
  const searchActions = useMemo(
    () => accessLogActionsNamed(t, listSearch.value).join(','),
    [t, listSearch.value],
  );
  const extraParams = useMemo(
    () => ({
      category: 'portal',
      ...(searchActions !== '' ? { searchActions } : {}),
      ...range.apiParams,
      ...listSort.params,
    }),
    [searchActions, range.apiParams, listSort.params],
  );
  const {
    data: logs,
    resultCount,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<AccessLog>('access-logs-portal', '/v1/access-logs', extraParams, {
    search: listSearch,
  });

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
        resultCount={resultCount}
        activeCount={0}
        onClearAll={() => undefined}
        range={range}
        onRangeChange={() => {
          setPage(1);
        }}
      />
      <FailedSignInsNote />

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.timestamp')}
                </SortableTableHead>
                <SortableTableHead sortKey="user" sort={listSort}>
                  {t('logs.user')}
                </SortableTableHead>
                <SortableTableHead sortKey="action" sort={listSort}>
                  {t('logs.action')}
                </SortableTableHead>
                <SortableTableHead sortKey="remoteAddress" sort={listSort}>
                  {t('logs.ipAddress')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={4}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={4}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {logs?.map((log) => (
                <Fragment key={log.id}>
                  <TableRow
                    className="cursor-pointer"
                    data-testid={`portal-log-row-${String(log.id)}`}
                    onClick={() => {
                      setExpandedId(expandedId === log.id ? null : log.id);
                    }}
                  >
                    <TableCell className="whitespace-nowrap" data-testid="row-click-target">
                      {formatDateTime(log.createdAt, timezone)}
                    </TableCell>
                    <TableCell>{userName(log)}</TableCell>
                    <TableCell>
                      <PlainName name={accessLogActionName(t, log.action, log)} code={log.action} />
                    </TableCell>
                    <TableCell>{log.remoteAddress ?? '-'}</TableCell>
                  </TableRow>
                  {expandedId === log.id && <DetailRow log={log} colSpan={4} />}
                </Fragment>
              ))}
              {logs?.length === 0 && (
                <TableStateRow colSpan={4}>
                  <EmptyState>{t('logs.noLogs')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}

function ApiLogTab(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [filterMethod, setFilterMethod] = useUrlFilter('method', API_METHODS);
  const [filterStatus, setFilterStatus] = useUrlFilter('statusClass', API_STATUS_CLASSES);

  const listSort = useListSort(ACCESS_LOG_API_SORT_KEYS, { method: null });
  const range = useUrlDateRange();
  const extraParams = useMemo(() => {
    const params: Record<string, string> = {
      category: 'api',
      ...range.apiParams,
      ...listSort.params,
    };
    if (filterMethod) params['method'] = filterMethod;
    if (filterStatus) params['statusClass'] = filterStatus;
    return params;
  }, [filterMethod, filterStatus, range.apiParams, listSort.params]);

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: logs,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<AccessLog>('access-logs-api', '/v1/access-logs', extraParams, {
    search: listSearch,
  });

  const filters = (
    <>
      <FormField id="field-logs-method" label={t('logs.method')} as="custom">
        <Select
          aria-label={t('logs.method')}
          value={filterMethod}
          onChange={(e) => {
            setFilterMethod(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('logs.allMethods')}</option>
          {API_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="field-logs-status" label={t('logs.status')} as="custom">
        <Select
          aria-label={t('logs.status')}
          value={filterStatus}
          onChange={(e) => {
            setFilterStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('logs.allStatuses')}</option>
          {API_STATUS_CLASSES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </FormField>
    </>
  );

  const activeFilterCount = (filterMethod !== '' ? 1 : 0) + (filterStatus !== '' ? 1 : 0);

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
        resultCount={resultCount}
        filters={filters}
        activeCount={activeFilterCount}
        onClearAll={() => {
          setFilterMethod('');
          setFilterStatus('');
          setPage(1);
        }}
        range={range}
        onRangeChange={() => {
          setPage(1);
        }}
      />

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="createdAt" sort={listSort}>
                  {t('common.timestamp')}
                </SortableTableHead>
                <SortableTableHead sortKey="apiKeyName" sort={listSort}>
                  {t('logs.apiKeyColumn')}
                </SortableTableHead>
                <SortableTableHead sortKey="user" sort={listSort}>
                  {t('logs.user')}
                </SortableTableHead>
                <SortableTableHead sortKey="method" sort={listSort}>
                  {t('logs.method')}
                </SortableTableHead>
                <SortableTableHead sortKey="path" sort={listSort}>
                  {t('logs.path')}
                </SortableTableHead>
                <SortableTableHead sortKey="statusCode" sort={listSort}>
                  {t('logs.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="durationMs" sort={listSort}>
                  {t('logs.duration')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={7}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={7}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {logs?.map((log) => (
                <Fragment key={log.id}>
                  <TableRow
                    className="cursor-pointer"
                    data-testid={`api-log-row-${String(log.id)}`}
                    onClick={() => {
                      setExpandedId(expandedId === log.id ? null : log.id);
                    }}
                  >
                    <TableCell className="whitespace-nowrap" data-testid="row-click-target">
                      {formatDateTime(log.createdAt, timezone)}
                    </TableCell>
                    <TableCell>{log.apiKeyName ?? '-'}</TableCell>
                    <TableCell>{userName(log)}</TableCell>
                    <TableCell>
                      {log.method != null && (
                        <Badge variant={httpMethodVariant(log.method)}>{log.method}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="max-w-[300px] truncate">{log.path ?? '-'}</TableCell>
                    <TableCell>
                      {log.statusCode != null && (
                        <Badge variant={httpStatusVariant(log.statusCode)}>{log.statusCode}</Badge>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {log.durationMs != null
                        ? t('logs.durationMs', { value: log.durationMs })
                        : '-'}
                    </TableCell>
                  </TableRow>
                  {expandedId === log.id && <DetailRow log={log} colSpan={7} />}
                </Fragment>
              ))}
              {logs?.length === 0 && (
                <TableStateRow colSpan={7}>
                  <EmptyState>{t('logs.noLogs')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}

interface WorkerJobLog {
  id: number;
  jobName: string;
  queue: string;
  status: string;
  durationMs: number | null;
  error: string | null;
  startedAt: string;
  completedAt: string | null;
}

function WorkerLogTab(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [filterQueue, setFilterQueue] = useUrlFilter('queue', WORKER_LOG_QUEUES);
  const [filterStatus, setFilterStatus] = useUrlFilter('status', WORKER_STATUSES);

  const listSort = useListSort(WORKER_LOG_SORT_KEYS, {
    status: stateTexts(t, ['started', 'completed', 'failed']),
  });
  const range = useUrlDateRange();
  const extraParams = useMemo(() => {
    const params: Record<string, string> = { ...range.apiParams, ...listSort.params };
    if (filterQueue) params['queue'] = filterQueue;
    if (filterStatus) params['status'] = filterStatus;
    return params;
  }, [filterQueue, filterStatus, range.apiParams, listSort.params]);

  const listSearch = useUrlSearch();
  const {
    resultCount,
    data: logs,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<WorkerJobLog>('worker-logs', '/v1/worker-logs', extraParams, {
    search: listSearch,
  });

  const filters = (
    <>
      <FormField id="field-logs-queue" label={t('logs.queue')} as="custom">
        <Select
          aria-label={t('logs.queue')}
          value={filterQueue}
          onChange={(e) => {
            setFilterQueue(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('logs.allQueues')}</option>
          {WORKER_LOG_QUEUES.map((q) => (
            <option key={q} value={q}>
              {q}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="field-logs-status" label={t('logs.status')} as="custom">
        <Select
          aria-label={t('logs.status')}
          value={filterStatus}
          onChange={(e) => {
            setFilterStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('logs.allStatuses')}</option>
          {WORKER_STATUSES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </Select>
      </FormField>
    </>
  );

  const activeFilterCount = (filterQueue !== '' ? 1 : 0) + (filterStatus !== '' ? 1 : 0);

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
        resultCount={resultCount}
        filters={filters}
        activeCount={activeFilterCount}
        onClearAll={() => {
          setFilterQueue('');
          setFilterStatus('');
          setPage(1);
        }}
        range={range}
        searchDays={null}
        placeholder={t('logs.workerSearchPlaceholder')}
        onRangeChange={() => {
          setPage(1);
        }}
      />

      <Card>
        <CardContent className="overflow-x-auto p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="startedAt" sort={listSort}>
                  {t('common.timestamp')}
                </SortableTableHead>
                <SortableTableHead sortKey="jobName" sort={listSort}>
                  {t('logs.jobName')}
                </SortableTableHead>
                <SortableTableHead sortKey="queue" sort={listSort}>
                  {t('logs.queue')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={listSort}>
                  {t('logs.status')}
                </SortableTableHead>
                <SortableTableHead sortKey="durationMs" sort={listSort}>
                  {t('logs.duration')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && (
                <TableStateRow colSpan={5}>
                  <LoadingLogo size="inline" />
                </TableStateRow>
              )}
              {isError && (
                <TableStateRow colSpan={5}>
                  <ErrorState onRetry={refetch} />
                </TableStateRow>
              )}
              {logs?.map((log) => (
                <Fragment key={log.id}>
                  <TableRow
                    className="cursor-pointer"
                    data-testid={`worker-log-row-${String(log.id)}`}
                    onClick={() => {
                      setExpandedId(expandedId === log.id ? null : log.id);
                    }}
                  >
                    <TableCell className="whitespace-nowrap" data-testid="row-click-target">
                      {formatDateTime(log.startedAt, timezone)}
                    </TableCell>
                    <TableCell>{log.jobName}</TableCell>
                    <TableCell>{log.queue}</TableCell>
                    <TableCell>
                      <Badge variant={workerStatusVariant(log.status)}>
                        {stateText(t, log.status)}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {log.durationMs != null
                        ? t('logs.durationMs', { value: log.durationMs })
                        : '-'}
                    </TableCell>
                  </TableRow>
                  {expandedId === log.id && log.error != null && (
                    <ExpandedTableRow colSpan={5}>
                      <p className="font-medium text-muted-foreground mb-1">
                        {t('logs.errorDetails')}
                      </p>
                      <p className="text-sm whitespace-pre-wrap">{log.error}</p>
                    </ExpandedTableRow>
                  )}
                </Fragment>
              ))}
              {logs?.length === 0 && (
                <TableStateRow colSpan={5}>
                  <EmptyState>{t('logs.noWorkerLogs')}</EmptyState>
                </TableStateRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}

export function AccessLogs(): React.JSX.Element {
  const { t } = useTranslation();
  const [tab, setTab] = useTab('csms', 'tab', TAB_FILTER_PARAMS);

  return (
    <div className="space-y-6">
      <ListPageHeader title={t('logs.title')} subtitle={t('logs.subtitle')} />

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="csms">{t('logs.csmsTab')}</TabsTrigger>
          <TabsTrigger value="portal">{t('logs.portalTab')}</TabsTrigger>
          <TabsTrigger value="api">{t('logs.apiTab')}</TabsTrigger>
          <TabsTrigger value="workers">{t('logs.workersTab')}</TabsTrigger>
        </TabsList>

        <TabsContent value="csms">
          <BrowserLogTab />
        </TabsContent>

        <TabsContent value="portal">
          <PortalLogTab />
        </TabsContent>

        <TabsContent value="api">
          <ApiLogTab />
        </TabsContent>

        <TabsContent value="workers">
          <WorkerLogTab />
        </TabsContent>
      </Tabs>
    </div>
  );
}
