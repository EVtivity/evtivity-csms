// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { ListFilterBar } from '@/components/FilterBar';
import { Table, TableBody, TableCell, TableHeader, TableRow } from '@/components/ui/table';
import { Pagination } from '@/components/ui/pagination';
import { SearchInput } from '@/components/search-input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
  formatRecipient,
  NOTIFICATION_SORT_KEYS,
  notificationSortTexts,
} from './shared';
import { StatusCell } from './StatusCell';
import { LoadingLogo } from '@/components/loading-logo';
import { useUserTimezone } from '@/lib/timezone';
import { emailPreviewDocument } from '@/lib/email-preview';
import { PlainName } from '@/components/ui/plain-name';
import { eventName } from '@/lib/plain-names';
import { EmptyState, ErrorState, TableStateRow } from '@/components/ui/content-state';

const EVENT_CATEGORIES: Record<string, readonly string[]> = {
  driver: DRIVER_EVENT_TYPES,
  system: OPERATOR_EVENT_TYPES,
  ocpp: OCPP_EVENT_TYPES,
};

export function EmailLogTab(): React.JSX.Element {
  const timezone = useUserTimezone();
  const { t } = useTranslation();
  const [selectedEmail, setSelectedEmail] = useState<NotificationRecord | null>(null);
  const [eventCategory, setEventCategory] = useState('');
  const [eventType, setEventType] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const listSort = useListSort(NOTIFICATION_SORT_KEYS, notificationSortTexts(t));
  const extraParams = useMemo(() => {
    const params: Record<string, string> = { channel: 'email', ...listSort.params };
    if (eventCategory) params.category = eventCategory;
    if (eventType) params.eventType = eventType;
    if (statusFilter) params.status = statusFilter;
    return params;
  }, [eventCategory, eventType, statusFilter, listSort.params]);

  const eventNames = eventCategory ? (EVENT_CATEGORIES[eventCategory] ?? []) : [];
  const activeFilterCount = (eventCategory ? 1 : 0) + (eventType ? 1 : 0) + (statusFilter ? 1 : 0);

  const listSearch = useUrlSearch();
  const {
    data: emails,
    resultCount,
    isLoading,
    isError,
    refetch,
    page,
    totalPages,
    setPage,
    search,
    setSearch,
  } = usePaginatedQuery<NotificationRecord>('email-logs', '/v1/notifications', extraParams, {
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
            resultCount={resultCount}
            placeholder={t('notifications.logSearchPlaceholder')}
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
              <SortableTableHead sortKey="subject" sort={listSort}>
                {t('logs.subject')}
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
              <TableStateRow colSpan={5}>
                <LoadingLogo size="inline" />
              </TableStateRow>
            )}
            {isError && (
              <TableStateRow colSpan={5}>
                <ErrorState onRetry={refetch} />
              </TableStateRow>
            )}
            {emails?.map((email) => (
              <TableRow
                key={email.id}
                className="cursor-pointer"
                data-testid={`email-log-row-${String(email.id)}`}
                onClick={() => {
                  setSelectedEmail(email);
                }}
              >
                <TableCell className="whitespace-nowrap" data-testid="row-click-target">
                  {formatTimestamp(email.sentAt, email.createdAt, timezone)}
                </TableCell>
                <TableCell>{formatRecipient(email.recipient)}</TableCell>
                <TableCell className="max-w-[300px] truncate">{email.subject ?? '-'}</TableCell>
                <TableCell>
                  {email.eventType != null ? (
                    <PlainName name={eventName(t, email.eventType)} code={email.eventType} />
                  ) : (
                    '-'
                  )}
                </TableCell>
                <TableCell>
                  <StatusCell status={email.status} metadata={email.metadata} />
                </TableCell>
              </TableRow>
            ))}
            {emails?.length === 0 && (
              <TableStateRow colSpan={5}>
                <EmptyState>{t('logs.noEmails')}</EmptyState>
              </TableStateRow>
            )}
          </TableBody>
        </Table>
      </div>

      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />

      <Dialog
        open={selectedEmail != null}
        onOpenChange={(open) => {
          if (!open) setSelectedEmail(null);
        }}
      >
        <DialogContent className="max-w-3xl max-h-[90vh] flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t('logs.emailPreview')}</DialogTitle>
            {selectedEmail != null && (
              <div className="text-sm text-muted-foreground space-y-1 pt-2">
                <p>
                  <span className="font-medium">{t('logs.recipient')}:</span>{' '}
                  {formatRecipient(selectedEmail.recipient)}
                </p>
                <p>
                  <span className="font-medium">{t('logs.subject')}:</span>{' '}
                  {selectedEmail.subject ?? '-'}
                </p>
                <p>
                  <span className="font-medium">{t('logs.eventType')}:</span>{' '}
                  {selectedEmail.eventType != null ? eventName(t, selectedEmail.eventType) : '-'}
                </p>
                <p>
                  <span className="font-medium">{t('logs.status')}:</span>{' '}
                  <Badge className={statusBadgeClass(selectedEmail.status)}>
                    {stateText(t, selectedEmail.status)}
                  </Badge>
                </p>
              </div>
            )}
          </DialogHeader>
          {selectedEmail != null && (
            <iframe
              title={t('logs.emailPreview')}
              srcDoc={emailPreviewDocument(selectedEmail.body)}
              className="w-full flex-1 min-h-[400px] bg-white border rounded-md"
              sandbox=""
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
