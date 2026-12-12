// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useMemo, Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { useTab } from '@/hooks/use-tab';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Pagination } from '@/components/ui/pagination';
import { Select } from '@/components/ui/select';
import { SearchInput } from '@/components/search-input';
import { FilterPopover } from '@/components/FilterBar';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort } from '@/hooks/use-list-sort';
import { useUrlDateRange, type UrlDateRange } from '@/hooks/use-url-date-range';
import { DateRangeControl } from '@/components/DateRangeControl';
import { httpMethodVariant, httpStatusVariant, workerStatusVariant } from '@/lib/status-variants';
import { LoadingLogo } from '@/components/loading-logo';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';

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
    <TableRow>
      <TableCell colSpan={colSpan} className="bg-muted/30 p-4">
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
      </TableCell>
    </TableRow>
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
  filters,
  activeCount,
  onClearAll,
  range,
  onRangeChange,
}: {
  search: string;
  setSearch: (value: string) => void;
  filters?: React.ReactNode;
  activeCount: number;
  onClearAll: () => void;
  range: UrlDateRange;
  onRangeChange: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const searchInput = (
    <SearchInput
      value={search}
      onDebouncedChange={setSearch}
      placeholder={t('logs.searchPlaceholder')}
      className="w-full"
    />
  );
  const allFilters = (
    <>
      {filters}
      <DateRangeControl
        layout="fields"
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
        <div className="flex items-center gap-2 md:hidden">
          <div className="flex-1">{searchInput}</div>
          <FilterPopover
            activeCount={activeCount + rangeCount}
            onClearAll={() => {
              onClearAll();
              range.clear();
              onRangeChange();
            }}
          >
            {allFilters}
          </FilterPopover>
        </div>
        <div className="hidden items-end gap-4 md:flex">
          <div
            className={`grid flex-1 grid-cols-1 gap-4 ${filters != null ? 'md:grid-cols-3 lg:grid-cols-5' : 'md:grid-cols-3'}`}
          >
            <div className="space-y-2">
              <Label className="leading-6">{t('logs.search')}</Label>
              {searchInput}
            </div>
            {allFilters}
          </div>
        </div>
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

function BrowserLogTab(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const listSort = useListSort(ACCESS_LOG_UI_SORT_KEYS);
  const range = useUrlDateRange();
  const extraParams = useMemo(
    () => ({ category: 'csms', ...range.apiParams, ...listSort.params }),
    [range.apiParams, listSort.params],
  );

  const {
    data: logs,
    isLoading,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<AccessLog>('access-logs-csms', '/v1/access-logs', extraParams);

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
        activeCount={0}
        onClearAll={() => undefined}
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
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground">
                    <LoadingLogo size="inline" />
                  </TableCell>
                </TableRow>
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
                    <TableCell>{log.action}</TableCell>
                    <TableCell>{log.remoteAddress ?? '-'}</TableCell>
                  </TableRow>
                  {expandedId === log.id && <DetailRow log={log} colSpan={4} />}
                </Fragment>
              ))}
              {logs?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground">
                    {t('logs.noLogs')}
                  </TableCell>
                </TableRow>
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

  const listSort = useListSort(ACCESS_LOG_UI_SORT_KEYS);
  const range = useUrlDateRange();
  const extraParams = useMemo(
    () => ({ category: 'portal', ...range.apiParams, ...listSort.params }),
    [range.apiParams, listSort.params],
  );

  const {
    data: logs,
    isLoading,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<AccessLog>('access-logs-portal', '/v1/access-logs', extraParams);

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
        activeCount={0}
        onClearAll={() => undefined}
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
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground">
                    <LoadingLogo size="inline" />
                  </TableCell>
                </TableRow>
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
                    <TableCell>{log.action}</TableCell>
                    <TableCell>{log.remoteAddress ?? '-'}</TableCell>
                  </TableRow>
                  {expandedId === log.id && <DetailRow log={log} colSpan={4} />}
                </Fragment>
              ))}
              {logs?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground">
                    {t('logs.noLogs')}
                  </TableCell>
                </TableRow>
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
  const [filterMethod, setFilterMethod] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  const listSort = useListSort(ACCESS_LOG_API_SORT_KEYS);
  const range = useUrlDateRange();
  const extraParams = useMemo(() => {
    const params: Record<string, string> = {
      category: 'api',
      ...range.apiParams,
      ...listSort.params,
    };
    if (filterMethod) params['method'] = filterMethod;
    return params;
  }, [filterMethod, range.apiParams, listSort.params]);

  const {
    data: logs,
    isLoading,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<AccessLog>('access-logs-api', '/v1/access-logs', extraParams);

  const filteredLogs = useMemo(() => {
    if (!filterStatus || !logs) return logs;
    return logs.filter((log) => {
      if (log.statusCode == null) return false;
      if (filterStatus === '2xx') return log.statusCode >= 200 && log.statusCode < 300;
      if (filterStatus === '4xx') return log.statusCode >= 400 && log.statusCode < 500;
      if (filterStatus === '5xx') return log.statusCode >= 500;
      return true;
    });
  }, [logs, filterStatus]);

  const filters = (
    <>
      <div className="space-y-2">
        <Label className="leading-6">{t('logs.method')}</Label>
        <Select
          aria-label={t('logs.method')}
          value={filterMethod}
          onChange={(e) => {
            setFilterMethod(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('logs.allMethods')}</option>
          <option value="GET">GET</option>
          <option value="POST">POST</option>
          <option value="PATCH">PATCH</option>
          <option value="PUT">PUT</option>
          <option value="DELETE">DELETE</option>
        </Select>
      </div>
      <div className="space-y-2">
        <Label className="leading-6">{t('logs.status')}</Label>
        <Select
          aria-label={t('logs.status')}
          value={filterStatus}
          onChange={(e) => {
            setFilterStatus(e.target.value);
          }}
        >
          <option value="">{t('logs.allStatuses')}</option>
          <option value="2xx">2xx</option>
          <option value="4xx">4xx</option>
          <option value="5xx">5xx</option>
        </Select>
      </div>
    </>
  );

  const activeFilterCount = (filterMethod !== '' ? 1 : 0) + (filterStatus !== '' ? 1 : 0);

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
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
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground">
                    <LoadingLogo size="inline" />
                  </TableCell>
                </TableRow>
              )}
              {filteredLogs?.map((log) => (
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
                    <TableCell>{log.apiKeyName ?? 'n/a'}</TableCell>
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
              {filteredLogs?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground">
                    {t('logs.noLogs')}
                  </TableCell>
                </TableRow>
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
  const [filterQueue, setFilterQueue] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  const listSort = useListSort(WORKER_LOG_SORT_KEYS);
  const range = useUrlDateRange();
  const extraParams = useMemo(() => {
    const params: Record<string, string> = { ...range.apiParams, ...listSort.params };
    if (filterQueue) params['queue'] = filterQueue;
    if (filterStatus) params['status'] = filterStatus;
    return params;
  }, [filterQueue, filterStatus, range.apiParams, listSort.params]);

  const {
    data: logs,
    isLoading,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<WorkerJobLog>('worker-logs', '/v1/worker-logs', extraParams);

  const filters = (
    <>
      <div className="space-y-2">
        <Label className="leading-6">{t('logs.queue')}</Label>
        <Select
          aria-label={t('logs.queue')}
          value={filterQueue}
          onChange={(e) => {
            setFilterQueue(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('logs.allQueues')}</option>
          <option value="cron-jobs">cron-jobs</option>
          <option value="load-management">load-management</option>
          <option value="guest-session-events">guest-session-events</option>
        </Select>
      </div>
      <div className="space-y-2">
        <Label className="leading-6">{t('logs.status')}</Label>
        <Select
          aria-label={t('logs.status')}
          value={filterStatus}
          onChange={(e) => {
            setFilterStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">{t('logs.allStatuses')}</option>
          <option value="started">started</option>
          <option value="completed">completed</option>
          <option value="failed">failed</option>
        </Select>
      </div>
    </>
  );

  const activeFilterCount = (filterQueue !== '' ? 1 : 0) + (filterStatus !== '' ? 1 : 0);

  return (
    <div className="space-y-4">
      <LogFilterCard
        search={search}
        setSearch={setSearch}
        filters={filters}
        activeCount={activeFilterCount}
        onClearAll={() => {
          setFilterQueue('');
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
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    <LoadingLogo size="inline" />
                  </TableCell>
                </TableRow>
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
                      <Badge variant={workerStatusVariant(log.status)}>{log.status}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {log.durationMs != null
                        ? t('logs.durationMs', { value: log.durationMs })
                        : '-'}
                    </TableCell>
                  </TableRow>
                  {expandedId === log.id && log.error != null && (
                    <TableRow>
                      <TableCell colSpan={5} className="bg-muted/30 p-4">
                        <p className="font-medium text-muted-foreground mb-1">
                          {t('logs.errorDetails')}
                        </p>
                        <p className="text-sm whitespace-pre-wrap">{log.error}</p>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))}
              {logs?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    {t('logs.noWorkerLogs')}
                  </TableCell>
                </TableRow>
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
  const [tab, setTab] = useTab('csms');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl md:text-3xl font-bold">{t('logs.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('logs.subtitle')}</p>
      </div>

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
