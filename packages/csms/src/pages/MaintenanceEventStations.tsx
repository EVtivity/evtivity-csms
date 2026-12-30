// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { stateText } from '@/lib/state-text';
import { useState } from 'react';
import { useParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useListSort } from '@/hooks/use-list-sort';
import { stateTexts, textsOf } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { DetailPage } from '@/components/ui/detail-page';
import { CopyableId } from '@/components/copyable-id';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { Pagination } from '@/components/ui/pagination';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { maintenanceWindowEnd } from '@/lib/maintenance-window-end';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { StationStatusBadge } from '@/components/StationStatusBadge';
import { useListPage } from '@/hooks/use-list-page';

/** The sort keys of `GET /v1/sites/:siteId/maintenance/events/:id/stations` (the API list sort definition in `lib/sorts/`). */
const FANOUT_STATION_SORT_KEYS = [
  'station',
  'phase',
  'command',
  'commandStatus',
  'createdAt',
] as const;

interface MaintenanceEventDetail {
  id: string;
  siteId: string;
  status: 'scheduled' | 'active' | 'completed' | 'cancelled';
  plannedStartAt: string;
  plannedEndAt: string;
  startedAt: string | null;
  endedAt: string | null;
  reason: string | null;
}

interface FanoutStationRow {
  id: number;
  stationId: string | null;
  stationIdSnapshot: string;
  stationOcppId: string;
  phase: string;
  command: string;
  commandStatus: string;
  error: string | null;
  statusBefore: string | null;
  statusAfter: string | null;
  currentStatus: string | null;
  createdAt: string;
}

const STATUS_I18N_KEY = {
  scheduled: 'maintenance.statusScheduled',
  active: 'maintenance.statusActive',
  completed: 'maintenance.statusCompleted',
  cancelled: 'maintenance.statusCancelled',
} as const;

const PHASE_I18N_KEY = {
  enter: 'maintenance.phaseEnter',
  exit: 'maintenance.phaseExit',
  cancel: 'maintenance.phaseCancel',
  release: 'maintenance.phaseRelease',
  add: 'maintenance.phaseAdd',
  'remove-stations': 'maintenance.phaseRemoveStations',
  reassert: 'maintenance.phaseReassert',
} as const;

function phaseI18nKey(phase: string): (typeof PHASE_I18N_KEY)[keyof typeof PHASE_I18N_KEY] {
  return PHASE_I18N_KEY[(phase in PHASE_I18N_KEY ? phase : 'enter') as keyof typeof PHASE_I18N_KEY];
}

const COMMAND_STATUS_VARIANT: Record<string, 'success' | 'warning' | 'destructive' | 'outline'> = {
  accepted: 'success',
  scheduled: 'warning',
  rejected: 'destructive',
  failed: 'destructive',
  offline: 'outline',
};

export function MaintenanceEventStations(): React.JSX.Element {
  const { siteId, eventId } = useParams<{ siteId: string; eventId: string }>();
  const { t } = useTranslation();
  const { page, setPage, pageSize, pageCount } = useListPage();
  const listSort = useListSort(FANOUT_STATION_SORT_KEYS, {
    phase: textsOf(Object.keys(PHASE_I18N_KEY), (phase) => t(phaseI18nKey(phase))),
    command: null,
    commandStatus: stateTexts(t, ['accepted', 'rejected', 'scheduled', 'failed', 'offline']),
  });
  // A new sort starts again at page 1.
  const sort = {
    ...listSort,
    toggle: (key: (typeof FANOUT_STATION_SORT_KEYS)[number]) => {
      setPage(1);
      listSort.toggle(key);
    },
  };
  const [phaseFilter, setPhaseFilter] = useState('');

  const { data: site } = useQuery({
    queryKey: ['sites', siteId],
    queryFn: () =>
      api.get<{ id: string; name: string; timezone: string }>(`/v1/sites/${siteId ?? ''}`),
    enabled: siteId != null,
  });
  const userTimezone = useUserTimezone();
  const timezone = site?.timezone ?? userTimezone;

  const { data: event } = useQuery({
    queryKey: ['maintenance', 'event', siteId, eventId],
    queryFn: () =>
      api.get<MaintenanceEventDetail>(
        `/v1/sites/${siteId ?? ''}/maintenance/events/${eventId ?? ''}`,
      ),
    enabled: siteId != null && eventId != null,
  });

  const params = new URLSearchParams({ page: String(page), limit: String(pageSize) });
  if (phaseFilter !== '') params.set('phase', phaseFilter);
  for (const [key, value] of Object.entries(listSort.params)) params.set(key, value);

  const {
    data,
    isLoading,
    error: listError,
    isLoadingError: listFailed,
    refetch: refetchList,
  } = useQuery({
    queryKey: [
      'maintenance',
      'event-stations',
      eventId,
      page,
      pageSize,
      phaseFilter,
      listSort.params,
    ],
    queryFn: () =>
      api.get<{ data: FanoutStationRow[]; total: number }>(
        `/v1/sites/${siteId ?? ''}/maintenance/events/${eventId ?? ''}/stations?${params.toString()}`,
      ),
    enabled: siteId != null && eventId != null,
  });

  const rows = data?.data ?? [];
  const totalPages = pageCount(data?.total ?? 0);

  return (
    <DetailPage
      backTo={`/sites/${siteId ?? ''}?tab=maintenance`}
      title={t('maintenance.stationResults')}
      subtitle={eventId != null && <CopyableId id={eventId} />}
      badges={event != null && <Badge variant="outline">{t(STATUS_I18N_KEY[event.status])}</Badge>}
    >
      {event != null && (
        <p className="text-sm text-muted-foreground">
          {formatDateTime(event.plannedStartAt, timezone)} —{' '}
          {formatDateTime(maintenanceWindowEnd(event), timezone)}
          {event.reason != null && event.reason.length > 0 ? ` · ${event.reason}` : ''}
        </p>
      )}

      <Card>
        <CardHeader
          variant="actions"
          actionsPosition="inline"
          title={t('maintenance.stationResults')}
          actions={
            <Select
              aria-label={t('maintenance.filterByPhase')}
              className="w-auto"
              value={phaseFilter}
              onChange={(ev) => {
                setPhaseFilter(ev.target.value);
                setPage(1);
              }}
            >
              <option value="">{t('maintenance.allPhases')}</option>
              {Object.entries(PHASE_I18N_KEY).map(([phase, key]) => (
                <option key={phase} value={phase}>
                  {t(key)}
                </option>
              ))}
            </Select>
          }
        />
        <CardContent>
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableTableHead sortKey="station" sort={sort}>
                    {t('maintenance.colStation')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="phase" sort={sort}>
                    {t('maintenance.colPhase')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="command" sort={sort}>
                    {t('maintenance.colCommand')}
                  </SortableTableHead>
                  <SortableTableHead sortKey="commandStatus" sort={sort}>
                    {t('maintenance.colResult')}
                  </SortableTableHead>
                  <TableHead>{t('maintenance.colError')}</TableHead>
                  <TableHead>{t('maintenance.colStatusChange')}</TableHead>
                  <TableHead>{t('maintenance.colCurrentStatus')}</TableHead>
                  <SortableTableHead sortKey="createdAt" sort={sort}>
                    {t('maintenance.colTime')}
                  </SortableTableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableStateRow colSpan={8}>
                    <LoadingState />
                  </TableStateRow>
                ) : listFailed ? (
                  <TableStateRow colSpan={8}>
                    <ErrorState
                      error={listError}
                      onRetry={() => {
                        void refetchList();
                      }}
                    />
                  </TableStateRow>
                ) : rows.length === 0 ? (
                  <TableStateRow colSpan={8}>
                    <EmptyState>{t('maintenance.noStationResults')}</EmptyState>
                  </TableStateRow>
                ) : (
                  rows.map((r) => (
                    <TableRow key={r.id} data-testid={`maintenance-station-row-${String(r.id)}`}>
                      <TableCell className="font-medium">{r.stationOcppId}</TableCell>
                      <TableCell>{t(phaseI18nKey(r.phase))}</TableCell>
                      <TableCell>{r.command}</TableCell>
                      <TableCell>
                        <Badge variant={COMMAND_STATUS_VARIANT[r.commandStatus] ?? 'outline'}>
                          {stateText(t, r.commandStatus)}
                        </Badge>
                      </TableCell>
                      <TableCell className="min-w-48 max-w-md whitespace-normal wrap-anywhere text-sm">
                        {r.error != null && r.error.length > 0 ? (
                          r.error
                        ) : (
                          <span className="text-muted-foreground">{t('common.na')}</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        {r.statusBefore ?? t('common.na')} → {r.statusAfter ?? t('common.na')}
                      </TableCell>
                      <TableCell>
                        {r.currentStatus != null ? (
                          <StationStatusBadge status={r.currentStatus} />
                        ) : (
                          <span className="text-muted-foreground">{t('common.na')}</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm whitespace-nowrap">
                        {formatDateTime(r.createdAt, timezone)}
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
          <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
        </CardContent>
      </Card>
    </DetailPage>
  );
}
