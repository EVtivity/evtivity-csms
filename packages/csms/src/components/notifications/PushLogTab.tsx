// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState, useMemo, Fragment } from 'react';
import { useTranslation } from 'react-i18next';
import { tryParseJson } from '@evtivity/lib/safe-json';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { ListFilterBar } from '@/components/FilterBar';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { SearchInput } from '@/components/search-input';
import { usePaginatedQuery } from '@/hooks/use-paginated-query';
import { useUrlSearch } from '@/hooks/use-url-search';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useListSort } from '@/hooks/use-list-sort';
import {
  OCPP_EVENT_TYPES,
  DRIVER_EVENT_TYPES,
  OPERATOR_EVENT_TYPES,
} from '@/lib/template-variables';
import {
  type NotificationRecord,
  statusBadgeClass,
  formatTimestamp,
  NOTIFICATION_SORT_KEYS_NO_SUBJECT,
} from './shared';
import { LoadingLogo } from '@/components/loading-logo';
import { useUserTimezone } from '@/lib/timezone';
import { PlainName } from '@/components/ui/plain-name';
import { eventName } from '@/lib/plain-names';
import { EmptyState, ErrorState, TableStateRow } from '@/components/ui/content-state';

const EVENT_CATEGORIES: Record<string, readonly string[]> = {
  driver: DRIVER_EVENT_TYPES,
  system: OPERATOR_EVENT_TYPES,
  ocpp: OCPP_EVENT_TYPES,
};

function parsePushBody(body: string): { title: string; message: string } | null {
  // Legacy push records stored HTML, not JSON
  const parsed = tryParseJson(body);
  if (parsed == null || typeof parsed !== 'object') return null;
  const { title, message } = parsed as Record<string, unknown>;
  if (typeof title === 'string' && typeof message === 'string') {
    return { title, message };
  }
  return null;
}

export function PushLogTab(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [eventCategory, setEventCategory] = useState('');
  const [eventType, setEventType] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const listSort = useListSort(NOTIFICATION_SORT_KEYS_NO_SUBJECT);
  const extraParams = useMemo(() => {
    const params: Record<string, string> = { channel: 'push', ...listSort.params };
    if (eventType) params.eventType = eventType;
    if (statusFilter) params.status = statusFilter;
    return params;
  }, [eventType, statusFilter, listSort.params]);

  const eventNames = eventCategory ? (EVENT_CATEGORIES[eventCategory] ?? []) : [];
  const activeFilterCount = (eventCategory ? 1 : 0) + (eventType ? 1 : 0) + (statusFilter ? 1 : 0);

  const listSearch = useUrlSearch();
  const {
    data: messages,
    total,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<NotificationRecord>('push-logs', '/v1/notifications', extraParams, {
    search: listSearch,
  });

  return (
    <div className="space-y-4">
      <ListFilterBar
        search={
          <SearchInput
            className="flex-1 md:max-w-xs"
            value={search}
            onDebouncedChange={setSearch}
            resultCount={total}
            placeholder={t('logs.searchPlaceholder')}
          />
        }
        layout="inline"
        filters={
          <>
            <Select
              aria-label={t('common.filterByEventCategory')}
              value={eventCategory}
              onChange={(e) => {
                setEventCategory(e.target.value);
                setEventType('');
              }}
              className="w-auto"
            >
              <option value="">{t('notifications.allCategories')}</option>
              <option value="driver">{t('notifications.driverEvents')}</option>
              <option value="system">{t('notifications.systemEvents')}</option>
              <option value="ocpp">{t('notifications.ocppEvents')}</option>
            </Select>
            {eventCategory && (
              <Select
                aria-label={t('common.filterByEventType')}
                value={eventType}
                onChange={(e) => {
                  setEventType(e.target.value);
                }}
                className="w-auto"
              >
                <option value="">{t('notifications.allEvents')}</option>
                {eventNames.map((et) => (
                  <option key={et} value={et}>
                    {eventName(t, et)}
                  </option>
                ))}
              </Select>
            )}
            <Select
              aria-label={t('common.filterByStatus')}
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
              }}
              className="w-auto"
            >
              <option value="">{t('notifications.allStatuses')}</option>
              <option value="sent">{t('notifications.statusSent')}</option>
              <option value="failed">{t('status.failed')}</option>
            </Select>
          </>
        }
        activeCount={activeFilterCount}
      />

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableTableHead sortKey="timestamp" sort={listSort}>
                {t('common.timestamp')}
              </SortableTableHead>
              <SortableTableHead sortKey="recipient" sort={listSort}>
                {t('logs.recipient')}
              </SortableTableHead>
              <SortableTableHead sortKey="eventType" sort={listSort}>
                {t('logs.eventType')}
              </SortableTableHead>
              <SortableTableHead sortKey="status" sort={listSort}>
                {t('logs.status')}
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
            {isError && (
              <TableStateRow colSpan={4}>
                <ErrorState onRetry={refetch} />
              </TableStateRow>
            )}
            {messages?.map((msg) => {
              const push = parsePushBody(msg.body);
              return (
                <Fragment key={msg.id}>
                  <TableRow
                    className="cursor-pointer"
                    data-testid={`push-log-row-${String(msg.id)}`}
                    onClick={() => {
                      setExpandedId(expandedId === msg.id ? null : msg.id);
                    }}
                  >
                    <TableCell className="whitespace-nowrap" data-testid="row-click-target">
                      {formatTimestamp(msg.sentAt, msg.createdAt, timezone)}
                    </TableCell>
                    <TableCell>{msg.recipient}</TableCell>
                    <TableCell>
                      {msg.eventType != null ? (
                        <PlainName name={eventName(t, msg.eventType)} code={msg.eventType} />
                      ) : (
                        '-'
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge className={statusBadgeClass(msg.status)}>
                        {stateText(t, msg.status)}
                      </Badge>
                    </TableCell>
                  </TableRow>
                  {expandedId === msg.id && (
                    <TableRow>
                      <TableCell colSpan={4} className="bg-muted/30 p-4">
                        {push != null ? (
                          <div className="space-y-1">
                            <p className="text-sm font-medium">{push.title}</p>
                            <p className="text-sm text-muted-foreground">{push.message}</p>
                          </div>
                        ) : (
                          <p className="text-sm whitespace-pre-wrap">{msg.body}</p>
                        )}
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
            {messages?.length === 0 && (
              <TableStateRow colSpan={4}>
                <EmptyState>{t('notifications.noPush')}</EmptyState>
              </TableStateRow>
            )}
          </TableBody>
        </Table>
      </div>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
    </div>
  );
}
