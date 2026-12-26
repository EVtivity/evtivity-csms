// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useListSort } from '@/hooks/use-list-sort';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { TabPanel } from '@/components/ui/tab-panel';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SearchInput } from '@/components/search-input';
import { Select } from '@/components/ui/select';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Pagination } from '@/components/ui/pagination';
import { useToast } from '@/components/ui/toast';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { fromZonedInput, isoOrNull, toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { formatDateTime } from '@/lib/timezone';
import { useHasPermission } from '@/lib/auth';
import { Checkbox } from '@/components/ui/checkbox';
import { AlertTriangle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { DateTimeRangeControl } from '@/components/ui/date-time-range-control';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { ProgressLine } from '@/components/ui/progress-line';
import { HelpTip } from '@/components/ui/help-tip';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import { StationStatusBadge } from '@/components/StationStatusBadge';
import { CancelButton } from '@/components/cancel-button';
import { FieldError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { RadioField } from '@/components/ui/radio-field';
import { useListPage } from '@/hooks/use-list-page';

/** The sort keys of `GET /v1/sites/:siteId/maintenance/events` (the API list sort definition in `lib/sorts/`). */
const MAINTENANCE_EVENT_SORT_KEYS = [
  'plannedStartAt',
  'plannedEndAt',
  'status',
  'eventType',
  'reason',
  'sessionsStopped',
  'reservationsCancelled',
] as const;

interface MaintenanceEvent {
  id: string;
  siteId: string;
  eventType: 'immediate' | 'one_off';
  status: 'scheduled' | 'active' | 'completed' | 'cancelled';
  plannedStartAt: string;
  plannedEndAt: string;
  affectedStationIds: string[] | null;
  activeSessionPolicy: 'ignore' | 'stop_graceful';
  customMessage: string | null;
  reason: string | null;
  reservationsCancelledCount: number;
  sessionsStoppedCount: number;
  rollout?: {
    offline: { accepted: number; total: number } | null;
    reasserted: { accepted: number; total: number } | null;
    restored: { accepted: number; total: number } | null;
  };
}

interface StationPreviewRow {
  id: string;
  stationId: string;
  model: string | null;
  status: string;
  isOnline: boolean;
  hasActiveSession: boolean;
  activeSession: { id: string; transactionId: string | null; driverName: string | null } | null;
  upcomingReservationCount: number;
  upcomingReservations: Array<{
    id: string;
    startsAt: string | null;
    endsAt: string | null;
    driverName: string | null;
  }>;
}

interface StatusSummary {
  current: MaintenanceEvent | null;
  upcoming: MaintenanceEvent[];
}

interface Props {
  siteId: string;
  timezone: string;
}

const STATUS_I18N_KEY = {
  scheduled: 'maintenance.statusScheduled',
  active: 'maintenance.statusActive',
  completed: 'maintenance.statusCompleted',
  cancelled: 'maintenance.statusCancelled',
} as const;

type StationFilter = 'all' | 'charging' | 'reserved' | 'idle' | 'offline';

export function SiteMaintenanceTab({ siteId, timezone }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('maintenance:write');

  const [createOpen, setCreateOpen] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);

  const [mode, setMode] = useState<'immediate' | 'one_off'>('immediate');
  const [startsAt, setStartsAt] = useState<string>(() => {
    const d = new Date(Date.now() + 15 * 60 * 1000);
    return toZonedInput(d, timezone);
  });
  const [endsAt, setEndsAt] = useState<string>(() => {
    const d = new Date(Date.now() + 75 * 60 * 1000);
    return toZonedInput(d, timezone);
  });
  const [policy, setPolicy] = useState<'ignore' | 'stop_graceful'>('ignore');
  const [customMessage, setCustomMessage] = useState('');
  const [reason, setReason] = useState('');
  const [selectAllStations, setSelectAllStations] = useState(true);
  const [selectedStationIds, setSelectedStationIds] = useState<Set<string>>(new Set());
  const [acknowledged, setAcknowledged] = useState(false);
  const [stationSearch, setStationSearch] = useState('');
  const [stationFilter, setStationFilter] = useState<StationFilter>('all');
  // Stable timestamp for the "immediate" mode preview so the React Query key
  // doesn't change on every render and re-fire the network request forever.
  // Captured when the form opens and refreshed once per minute while open.
  const [immediateNow, setImmediateNow] = useState(() => new Date());

  useEffect(() => {
    if (!createOpen || mode !== 'immediate') return;
    setImmediateNow(new Date());
    const interval = setInterval(() => {
      setImmediateNow(new Date());
    }, 60_000);
    return () => {
      clearInterval(interval);
    };
  }, [createOpen, mode]);

  const previewStart = mode === 'immediate' ? immediateNow : fromZonedInput(startsAt, timezone);
  const previewEnd = fromZonedInput(endsAt, timezone);
  // Null while a field is empty.
  const previewStartIso = isoOrNull(previewStart);
  const previewEndIso = isoOrNull(previewEnd);
  const previewRangeValid =
    previewStartIso != null &&
    previewEndIso != null &&
    previewEnd.getTime() > previewStart.getTime();

  const { data: previewData, isLoading: previewLoading } = useQuery({
    queryKey: ['maintenance', 'station-preview', siteId, previewStartIso, previewEndIso],
    queryFn: () =>
      api.get<StationPreviewRow[]>(
        `/v1/sites/${siteId}/maintenance/station-preview?startAt=${encodeURIComponent(previewStartIso ?? '')}&endAt=${encodeURIComponent(previewEndIso ?? '')}`,
      ),
    enabled: createOpen && previewRangeValid,
  });
  const previewStations: StationPreviewRow[] = previewData ?? [];

  const effectiveSelected = selectAllStations
    ? new Set(previewStations.map((s) => s.id))
    : selectedStationIds;
  const impactedStations = previewStations.filter((s) => effectiveSelected.has(s.id));
  const totalSessions = impactedStations.filter((s) => s.hasActiveSession).length;
  const totalReservations = impactedStations.reduce(
    (sum, s) => sum + s.upcomingReservationCount,
    0,
  );
  const stopsSessions = policy === 'stop_graceful';
  const requiresAck = (stopsSessions && totalSessions > 0) || totalReservations > 0;

  const { data: allSiteStationsData } = useQuery({
    queryKey: ['sites', siteId, 'stations-for-maintenance'],
    queryFn: () =>
      api.get<{ data: Array<{ id: string; stationId: string }>; total: number }>(
        `/v1/stations?siteId=${siteId}&limit=100`,
      ),
  });
  const allSiteStations = useMemo(() => allSiteStationsData?.data ?? [], [allSiteStationsData]);
  const stationIdLookup = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of allSiteStations) m.set(s.id, s.stationId);
    return m;
  }, [allSiteStations]);

  function resolveEventStations(event: MaintenanceEvent): Array<{ id: string; stationId: string }> {
    if (event.affectedStationIds == null || event.affectedStationIds.length === 0) {
      return allSiteStations;
    }
    return event.affectedStationIds.map((id) => ({ id, stationId: stationIdLookup.get(id) ?? id }));
  }

  const {
    data: status,
    isLoading: statusLoading,
    isError: statusError,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ['maintenance', 'status', siteId],
    queryFn: () => api.get<StatusSummary>(`/v1/sites/${siteId}/maintenance/status`),
  });

  const {
    page: historyPage,
    setPage: setHistoryPage,
    pageSize: historyPageSize,
    pageCount: historyPageCount,
  } = useListPage();
  const listSort = useListSort(MAINTENANCE_EVENT_SORT_KEYS);
  // A new sort starts again at page 1.
  const historySort = {
    ...listSort,
    toggle: (key: (typeof MAINTENANCE_EVENT_SORT_KEYS)[number]) => {
      setHistoryPage(1);
      listSort.toggle(key);
    },
  };
  const sortQuery = new URLSearchParams(listSort.params).toString();

  const {
    data: listData,
    isLoading: listLoading,
    isError: listError,
    refetch: refetchList,
  } = useQuery({
    queryKey: ['maintenance', 'site-events', siteId, historyPage, historyPageSize, listSort.params],
    queryFn: () =>
      api.get<{ data: MaintenanceEvent[]; total: number }>(
        `/v1/sites/${siteId}/maintenance/events?page=${String(historyPage)}&limit=${String(historyPageSize)}${sortQuery ? `&${sortQuery}` : ''}`,
      ),
  });

  function resetForm(): void {
    setMode('immediate');
    setSelectAllStations(true);
    setSelectedStationIds(new Set());
    setAcknowledged(false);
    setStationSearch('');
    setStationFilter('all');
  }

  const createMutation = useMutation({
    mutationFn: () =>
      api.post(`/v1/sites/${siteId}/maintenance/events`, {
        eventType: mode,
        plannedStartAt:
          mode === 'immediate' ? new Date().toISOString() : zonedInputToIso(startsAt, timezone),
        plannedEndAt: zonedInputToIso(endsAt, timezone),
        affectedStationIds: selectAllStations ? null : Array.from(selectedStationIds),
        activeSessionPolicy: policy,
        customMessage: customMessage.length > 0 ? customMessage : null,
        reason: reason.length > 0 ? reason : null,
      }),
    onSuccess: () => {
      toast({ title: t('maintenance.createdToast'), variant: 'success' });
      setCreateOpen(false);
      resetForm();
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    },
    onError: (err: unknown) => {
      toast({
        title: t('maintenance.createFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) => api.post(`/v1/sites/${siteId}/maintenance/events/${id}/cancel`, {}),
    onSuccess: () => {
      toast({ title: t('maintenance.cancelledToast'), variant: 'success' });
      setConfirmCancelId(null);
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    },
    onError: (err: unknown) => {
      toast({
        title: t('maintenance.cancelFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  const editEventMutation = useMutation({
    mutationFn: async ({
      eventId,
      metadata,
      stationsToAdd,
      stationsToRemove,
    }: {
      eventId: string;
      metadata: Record<string, unknown>;
      stationsToAdd: string[];
      stationsToRemove: string[];
    }) => {
      // Order matters: metadata first (so a window-extension's eager-cancel
      // sees the new window), then add (Inoperative the new stations), then
      // remove (Operative the released stations). Sequential to surface a
      // single error if any leg fails.
      if (Object.keys(metadata).length > 0) {
        await api.patch(`/v1/sites/${siteId}/maintenance/events/${eventId}`, metadata);
      }
      if (stationsToAdd.length > 0) {
        await api.post(`/v1/sites/${siteId}/maintenance/events/${eventId}/add-stations`, {
          stationIds: stationsToAdd,
        });
      }
      if (stationsToRemove.length > 0) {
        await api.post(`/v1/sites/${siteId}/maintenance/events/${eventId}/remove-stations`, {
          stationIds: stationsToRemove,
        });
      }
    },
    onSuccess: () => {
      toast({ title: t('maintenance.updatedToast'), variant: 'success' });
      setEditingEventId(null);
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    },
    onError: (err: unknown) => {
      toast({
        title: t('maintenance.updateFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  const events = listData?.data ?? [];
  const historyTotal = listData?.total ?? 0;
  const historyTotalPages = historyPageCount(historyTotal);
  const saveDisabled =
    createMutation.isPending ||
    !previewRangeValid ||
    (!selectAllStations && selectedStationIds.size === 0) ||
    (requiresAck && !acknowledged);

  return (
    <div className="space-y-6">
      <TabPanel
        title={t('nav.maintenance')}
        bodyClassName="space-y-3"
        isLoading={statusLoading}
        isError={statusError}
        onRetry={() => {
          void refetchStatus();
        }}
        actions={
          canWrite && !createOpen ? (
            <Button
              onClick={() => {
                setCreateOpen(true);
              }}
            >
              {t('maintenance.schedule')}
            </Button>
          ) : undefined
        }
      >
        {status?.current != null ? (
          (() => {
            const cur = status.current;
            if (editingEventId === cur.id) {
              return (
                <EditEventForm
                  event={cur}
                  siteId={siteId}
                  timezone={timezone}
                  isPending={editEventMutation.isPending}
                  onCancel={() => {
                    setEditingEventId(null);
                  }}
                  onSave={(payload) => {
                    editEventMutation.mutate({ eventId: cur.id, ...payload });
                  }}
                />
              );
            }
            const stationCount = cur.affectedStationIds?.length ?? 0;
            const isAllStations = cur.affectedStationIds == null || stationCount === 0;
            return (
              <Alert variant="warning" className="items-start">
                <AlertTriangle className="mt-0.5" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1">
                      <AlertTitle>{t('maintenance.activeNow')}</AlertTitle>
                      {cur.rollout?.offline == null && (
                        <ProgressLine>{t('maintenance.rollingOut')}</ProgressLine>
                      )}
                      <p className="text-sm">
                        {t('maintenance.endsAt', {
                          time: formatDateTime(cur.plannedEndAt, timezone),
                        })}
                      </p>
                    </div>
                    {canWrite && (
                      <div className="flex items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setEditingEventId(cur.id);
                          }}
                        >
                          {t('common.edit')}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setConfirmCancelId(cur.id);
                          }}
                        >
                          {t('maintenance.endNow')}
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
                    <div>
                      <span className="font-medium">{t('maintenance.scopeLabel')}:</span>{' '}
                      {isAllStations
                        ? t('maintenance.allStations')
                        : t('maintenance.nStations', { count: stationCount })}
                    </div>
                    <div>
                      <span className="font-medium">{t('maintenance.sessionPolicy')}:</span>{' '}
                      {cur.activeSessionPolicy === 'stop_graceful'
                        ? t('maintenance.policyStop')
                        : t('maintenance.policyIgnore')}
                    </div>
                    {cur.sessionsStoppedCount > 0 && (
                      <div>
                        <span className="font-medium">{t('maintenance.colSessionsStopped')}:</span>{' '}
                        {cur.sessionsStoppedCount}
                      </div>
                    )}
                    {cur.reservationsCancelledCount > 0 && (
                      <div>
                        <span className="font-medium">
                          {t('maintenance.colReservationsCancelled')}:
                        </span>{' '}
                        {cur.reservationsCancelledCount}
                      </div>
                    )}
                  </div>
                  {cur.reason != null && cur.reason.length > 0 && (
                    <p className="text-sm">
                      <span className="font-medium">{t('maintenance.reason')}:</span> {cur.reason}
                    </p>
                  )}
                  {cur.customMessage != null && cur.customMessage.length > 0 && (
                    <p className="text-sm text-muted-foreground line-clamp-2">
                      {cur.customMessage}
                    </p>
                  )}
                  <EventStationList event={cur} stations={resolveEventStations(cur)} />
                </div>
              </Alert>
            );
          })()
        ) : (
          <p className="text-sm text-muted-foreground">{t('maintenance.noneActive')}</p>
        )}

        {(status?.upcoming.length ?? 0) > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('maintenance.upcoming')}</p>
            <ul className="space-y-2">
              {status?.upcoming.map((u) => {
                if (editingEventId === u.id) {
                  return (
                    <li key={u.id} className="rounded-md border p-3">
                      <EditEventForm
                        event={u}
                        siteId={siteId}
                        timezone={timezone}
                        isPending={editEventMutation.isPending}
                        onCancel={() => {
                          setEditingEventId(null);
                        }}
                        onSave={(payload) => {
                          editEventMutation.mutate({ eventId: u.id, ...payload });
                        }}
                      />
                    </li>
                  );
                }
                const stationCount = u.affectedStationIds?.length ?? 0;
                const isAllStations = u.affectedStationIds == null || stationCount === 0;
                const durationMinutes = Math.max(
                  0,
                  Math.round(
                    (new Date(u.plannedEndAt).getTime() - new Date(u.plannedStartAt).getTime()) /
                      60_000,
                  ),
                );
                return (
                  <li key={u.id} className="rounded-md border p-3 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="text-sm font-medium">
                          {formatDateTime(u.plannedStartAt, timezone)} →{' '}
                          {formatDateTime(u.plannedEndAt, timezone)}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {t('maintenance.durationLabel', { minutes: durationMinutes })}
                        </div>
                      </div>
                      {canWrite && (
                        <div className="flex items-center gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              setEditingEventId(u.id);
                            }}
                          >
                            {t('common.edit')}
                          </Button>
                          <CancelButton
                            onClick={() => {
                              setConfirmCancelId(u.id);
                            }}
                            size="sm"
                          />
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
                      <div>
                        <span className="font-medium">{t('maintenance.scopeLabel')}:</span>{' '}
                        {isAllStations
                          ? t('maintenance.allStations')
                          : t('maintenance.nStations', { count: stationCount })}
                      </div>
                      <div>
                        <span className="font-medium">{t('maintenance.sessionPolicy')}:</span>{' '}
                        {u.activeSessionPolicy === 'stop_graceful'
                          ? t('maintenance.policyStop')
                          : t('maintenance.policyIgnore')}
                      </div>
                      <div>
                        <span className="font-medium">{t('maintenance.colType')}:</span>{' '}
                        {u.eventType === 'immediate'
                          ? t('maintenance.typeImmediate')
                          : t('maintenance.typeOneOff')}
                      </div>
                    </div>
                    {u.reason != null && u.reason.length > 0 && (
                      <p className="text-sm">
                        <span className="font-medium">{t('maintenance.reason')}:</span> {u.reason}
                      </p>
                    )}
                    {u.customMessage != null && u.customMessage.length > 0 && (
                      <p className="text-sm text-muted-foreground line-clamp-2">
                        {u.customMessage}
                      </p>
                    )}
                    <EventStationList event={u} stations={resolveEventStations(u)} />
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </TabPanel>

      {canWrite && createOpen && (
        <TabPanel title={t('maintenance.schedule')}>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-4">
              <FormField id="field-maintenance-mode" label={t('maintenance.mode')} as="group">
                <div className="flex items-center gap-4 text-sm">
                  <RadioField
                    id="maintenance-mode-now"
                    label={t('maintenance.modeNow')}
                    labelClassName="font-normal leading-5"
                    name="m-mode"
                    checked={mode === 'immediate'}
                    onChange={() => {
                      setMode('immediate');
                    }}
                  />
                  <RadioField
                    id="maintenance-mode-scheduled"
                    label={t('maintenance.modeScheduled')}
                    labelClassName="font-normal leading-5"
                    name="m-mode"
                    checked={mode === 'one_off'}
                    onChange={() => {
                      setMode('one_off');
                    }}
                  />
                </div>
              </FormField>

              <DateTimeRangeControl
                id="m-window"
                className="sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-3"
                startHidden={mode !== 'one_off'}
                from={startsAt}
                to={endsAt}
                onFromChange={setStartsAt}
                onToChange={setEndsAt}
                labels={{ from: t('maintenance.start'), to: t('maintenance.end') }}
              />

              <FormField
                id="m-policy"
                label={t('maintenance.sessionPolicy')}
                help={t('maintenance.reservationsAlwaysCancelled')}
              >
                <Select
                  id="m-policy"
                  value={policy}
                  onChange={(e) => {
                    setPolicy(e.target.value as 'ignore' | 'stop_graceful');
                  }}
                >
                  <option value="ignore">{t('maintenance.policyIgnore')}</option>
                  <option value="stop_graceful">{t('maintenance.policyStop')}</option>
                </Select>
              </FormField>

              <FormField
                id="m-message"
                label={t('maintenance.customMessage')}
                help={t('maintenance.driversSeeText')}
              >
                <Textarea
                  id="m-message"
                  value={customMessage}
                  onChange={(e) => {
                    setCustomMessage(e.target.value);
                  }}
                  placeholder={t('maintenance.customMessagePlaceholder')}
                />
              </FormField>

              <FormField
                id="m-reason"
                label={t('maintenance.reason')}
                help={t('maintenance.driversSeeText')}
              >
                <Input
                  id="m-reason"
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <MaintenanceStationSelector
              previewStations={previewStations}
              previewLoading={previewLoading}
              previewRangeValid={previewRangeValid}
              selectAllStations={selectAllStations}
              onSelectAllChange={setSelectAllStations}
              selectedStationIds={selectedStationIds}
              onSelectedChange={setSelectedStationIds}
              effectiveSelected={effectiveSelected}
              stationSearch={stationSearch}
              onSearchChange={setStationSearch}
              stationFilter={stationFilter}
              onFilterChange={setStationFilter}
              inputIdPrefix="create-station"
              impactPreview={{
                stopsSessions,
                totalSessions,
                totalReservations,
                acknowledged,
                onAcknowledgeChange: setAcknowledged,
                requiresAck,
              }}
            />
          </div>

          <div className="flex justify-end gap-2 pt-4 mt-4 border-t">
            <CancelButton
              onClick={() => {
                setCreateOpen(false);
                resetForm();
              }}
            />
            <Button
              className="relative"
              onClick={() => {
                createMutation.mutate();
              }}
              disabled={saveDisabled}
            >
              <ButtonPendingLabel pending={createMutation.isPending}>
                {t('common.save')}
              </ButtonPendingLabel>
            </Button>
          </div>
        </TabPanel>
      )}

      <TabPanel title={t('maintenance.windows')}>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortableTableHead sortKey="plannedStartAt" sort={historySort}>
                  {t('maintenance.colStart')}
                </SortableTableHead>
                <SortableTableHead sortKey="plannedEndAt" sort={historySort}>
                  {t('maintenance.colEnd')}
                </SortableTableHead>
                <SortableTableHead sortKey="status" sort={historySort}>
                  {t('maintenance.colStatus')}
                </SortableTableHead>
                <SortableTableHead sortKey="eventType" sort={historySort}>
                  {t('maintenance.colType')}
                </SortableTableHead>
                <TableHead>
                  <span className="inline-flex items-center gap-1">
                    {t('maintenance.colTakenOffline')}
                    <HelpTip content={t('maintenance.takenOfflineHint')} />
                  </span>
                </TableHead>
                <TableHead>
                  <span className="inline-flex items-center gap-1">
                    {t('maintenance.colReasserted')}
                    <HelpTip content={t('maintenance.reassertedHint')} />
                  </span>
                </TableHead>
                <TableHead>
                  <span className="inline-flex items-center gap-1">
                    {t('maintenance.colRestored')}
                    <HelpTip content={t('maintenance.restoredHint')} />
                  </span>
                </TableHead>
                <SortableTableHead sortKey="reason" sort={historySort}>
                  {t('maintenance.reason')}
                </SortableTableHead>
                <SortableTableHead
                  sortKey="sessionsStopped"
                  sort={historySort}
                  className="text-right"
                >
                  {t('maintenance.colSessionsStopped')}
                </SortableTableHead>
                <SortableTableHead
                  sortKey="reservationsCancelled"
                  sort={historySort}
                  className="text-right"
                >
                  {t('maintenance.colReservationsCancelled')}
                </SortableTableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listLoading ? (
                <TableStateRow colSpan={10}>
                  <LoadingState />
                </TableStateRow>
              ) : listError ? (
                <TableStateRow colSpan={10}>
                  <ErrorState
                    onRetry={() => {
                      void refetchList();
                    }}
                  />
                </TableStateRow>
              ) : events.length === 0 ? (
                <TableStateRow colSpan={10}>
                  <EmptyState>{t('maintenance.empty')}</EmptyState>
                </TableStateRow>
              ) : (
                events.map((e) => (
                  <TableRow
                    key={e.id}
                    className="cursor-pointer"
                    data-testid={`maintenance-row-${e.id}`}
                    onClick={() => {
                      void navigate(`/sites/${siteId}/maintenance/${e.id}`);
                    }}
                  >
                    <TableCell data-testid="row-click-target">
                      {formatDateTime(e.plannedStartAt, timezone)}
                    </TableCell>
                    <TableCell>{formatDateTime(e.plannedEndAt, timezone)}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{t(STATUS_I18N_KEY[e.status])}</Badge>
                    </TableCell>
                    <TableCell>
                      {e.eventType === 'immediate'
                        ? t('maintenance.typeImmediate')
                        : t('maintenance.typeOneOff')}
                    </TableCell>
                    <TableCell>
                      {e.rollout?.offline != null ? (
                        <Badge
                          variant={
                            e.rollout.offline.accepted === e.rollout.offline.total
                              ? 'success'
                              : 'warning'
                          }
                          className="whitespace-nowrap normal-case"
                        >
                          {t('maintenance.nOfM', {
                            n: e.rollout.offline.accepted,
                            m: e.rollout.offline.total,
                          })}
                        </Badge>
                      ) : e.status === 'active' || e.status === 'scheduled' ? (
                        <span className="text-muted-foreground text-sm">
                          {t('maintenance.rolloutPending')}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">{t('common.na')}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {e.rollout?.reasserted != null ? (
                        <Badge
                          variant={
                            e.rollout.reasserted.accepted === e.rollout.reasserted.total
                              ? 'success'
                              : 'warning'
                          }
                          className="whitespace-nowrap normal-case"
                        >
                          {t('maintenance.nOfM', {
                            n: e.rollout.reasserted.accepted,
                            m: e.rollout.reasserted.total,
                          })}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">{t('common.na')}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {e.rollout?.restored != null ? (
                        <Badge
                          variant={
                            e.rollout.restored.accepted === e.rollout.restored.total
                              ? 'success'
                              : 'warning'
                          }
                          className="whitespace-nowrap normal-case"
                        >
                          {t('maintenance.nOfM', {
                            n: e.rollout.restored.accepted,
                            m: e.rollout.restored.total,
                          })}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">{t('common.na')}</span>
                      )}
                    </TableCell>
                    <TableCell className="max-w-xs truncate" title={e.reason ?? ''}>
                      {e.reason != null && e.reason.length > 0 ? (
                        e.reason
                      ) : (
                        <span className="text-muted-foreground">{t('common.na')}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">{e.sessionsStoppedCount}</TableCell>
                    <TableCell className="text-right">{e.reservationsCancelledCount}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
        <Pagination
          page={historyPage}
          totalPages={historyTotalPages}
          onPageChange={setHistoryPage}
        />
      </TabPanel>

      <ConfirmDialog
        open={confirmCancelId != null}
        onOpenChange={(open) => {
          if (!open) setConfirmCancelId(null);
        }}
        title={t('maintenance.confirmCancelTitle')}
        description={t('maintenance.confirmCancelDescription')}
        confirmLabel={t('common.confirm')}
        variant="destructive"
        onConfirm={() => {
          if (confirmCancelId != null) cancelMutation.mutate(confirmCancelId);
        }}
      />
    </div>
  );
}

interface EventStationListProps {
  event: MaintenanceEvent;
  stations: Array<{ id: string; stationId: string }>;
}

function EventStationList({ stations }: EventStationListProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  if (stations.length === 0) return null;
  return (
    <div className="space-y-1">
      <Button
        type="button"
        variant="link"
        size="text"
        onClick={() => {
          setExpanded((v) => !v);
        }}
      >
        {expanded
          ? t('maintenance.hideStations')
          : t('maintenance.showStations', { count: stations.length })}
      </Button>
      {expanded && (
        <ul className="max-h-40 overflow-y-auto rounded-sm border bg-muted/30 text-sm divide-y">
          {stations.map((s) => (
            <li key={s.id} className="px-2 py-1.5 font-medium">
              {s.stationId}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface EditEventFormProps {
  event: MaintenanceEvent;
  siteId: string;
  timezone: string;
  isPending: boolean;
  onCancel: () => void;
  onSave: (payload: {
    metadata: Record<string, unknown>;
    stationsToAdd: string[];
    stationsToRemove: string[];
  }) => void;
}

function EditEventForm({
  event,
  siteId,
  timezone,
  isPending,
  onCancel,
  onSave,
}: EditEventFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const isActive = event.status === 'active';

  const [reason, setReason] = useState(event.reason ?? '');
  const [customMessage, setCustomMessage] = useState(event.customMessage ?? '');
  const [endsAt, setEndsAt] = useState(() => toZonedInput(event.plannedEndAt, timezone));
  const [startsAt, setStartsAt] = useState(() => toZonedInput(event.plannedStartAt, timezone));
  const [acknowledged, setAcknowledged] = useState(false);
  const [stationSearch, setStationSearch] = useState('');
  const [stationFilter, setStationFilter] = useState<StationFilter>('all');
  const [selectAllStations, setSelectAllStations] = useState(
    event.affectedStationIds == null || event.affectedStationIds.length === 0,
  );
  const [selectedStationIds, setSelectedStationIds] = useState<Set<string>>(
    () => new Set(event.affectedStationIds ?? []),
  );

  const start = isActive
    ? new Date(event.plannedStartAt)
    : fromZonedInput(startsAt, timezone, event.plannedStartAt);
  const end = fromZonedInput(endsAt, timezone, event.plannedEndAt);
  // Null while a field is empty.
  const startIso = isoOrNull(start);
  const endIso = isoOrNull(end);
  const rangeValid = startIso != null && endIso != null && end.getTime() > start.getTime();

  const { data: previewData, isLoading: previewLoading } = useQuery({
    queryKey: ['maintenance', 'station-preview', siteId, startIso, endIso],
    queryFn: () =>
      api.get<StationPreviewRow[]>(
        `/v1/sites/${siteId}/maintenance/station-preview?startAt=${encodeURIComponent(startIso ?? '')}&endAt=${encodeURIComponent(endIso ?? '')}`,
      ),
    enabled: rangeValid,
  });
  const previewStations: StationPreviewRow[] = previewData ?? [];

  const effectiveSelected = selectAllStations
    ? new Set(previewStations.map((s) => s.id))
    : selectedStationIds;

  // Original affected set, materialized when the event was created with
  // "all stations" scope. Used to compute the add/remove diff on save.
  const originalAffectedIds = useMemo(() => {
    if (event.affectedStationIds != null && event.affectedStationIds.length > 0) {
      return new Set(event.affectedStationIds);
    }
    return new Set(previewStations.map((s) => s.id));
  }, [event.affectedStationIds, previewStations]);

  // Newly checked stations contribute to impact (sessions stopped /
  // reservations cancelled at save time). Already-affected stations had
  // their impact applied at activation, so don't double-count.
  const newlyAdded = useMemo(() => {
    const next = new Set<string>();
    for (const id of effectiveSelected) {
      if (!originalAffectedIds.has(id)) next.add(id);
    }
    return next;
  }, [effectiveSelected, originalAffectedIds]);

  const newImpactStations = previewStations.filter((s) => newlyAdded.has(s.id));
  const totalSessions = newImpactStations.filter((s) => s.hasActiveSession).length;
  const totalReservations = newImpactStations.reduce(
    (sum, s) => sum + s.upcomingReservationCount,
    0,
  );
  // The policy of a window is set when it is created.
  const stopsSessions = event.activeSessionPolicy === 'stop_graceful';
  const requiresAck = (stopsSessions && totalSessions > 0) || totalReservations > 0;

  function buildPayload(): {
    metadata: Record<string, unknown>;
    stationsToAdd: string[];
    stationsToRemove: string[];
  } {
    const metadata: Record<string, unknown> = {};
    const trimmedReason = reason.trim();
    const trimmedMessage = customMessage.trim();
    if ((event.reason ?? '') !== trimmedReason) {
      metadata['reason'] = trimmedReason.length > 0 ? trimmedReason : null;
    }
    if ((event.customMessage ?? '') !== trimmedMessage) {
      metadata['customMessage'] = trimmedMessage.length > 0 ? trimmedMessage : null;
    }
    if (endIso !== new Date(event.plannedEndAt).toISOString()) {
      metadata['plannedEndAt'] = endIso;
    }
    if (!isActive) {
      if (startIso !== new Date(event.plannedStartAt).toISOString()) {
        metadata['plannedStartAt'] = startIso;
      }
    }
    const stationsToAdd: string[] = [];
    const stationsToRemove: string[] = [];
    for (const id of effectiveSelected) {
      if (!originalAffectedIds.has(id)) stationsToAdd.push(id);
    }
    for (const id of originalAffectedIds) {
      if (!effectiveSelected.has(id)) stationsToRemove.push(id);
    }
    return { metadata, stationsToAdd, stationsToRemove };
  }

  const stationsRemainingAfter = effectiveSelected.size;
  const stationsRemoved =
    originalAffectedIds.size -
    [...originalAffectedIds].filter((id) => effectiveSelected.has(id)).length;
  const removesAllStations =
    originalAffectedIds.size > 0 && stationsRemainingAfter === 0 && stationsRemoved > 0;

  const saveDisabled =
    isPending ||
    !rangeValid ||
    effectiveSelected.size === 0 ||
    (requiresAck && !acknowledged) ||
    removesAllStations;

  return (
    <div className="space-y-4 rounded-md border border-primary/40 bg-primary/5 p-3">
      <div className="flex items-center justify-between">
        <p className="font-semibold text-sm">
          {isActive ? t('maintenance.editingActive') : t('maintenance.editingScheduled')}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('maintenance.editTimezoneHint', { timezone })}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="space-y-4">
          <DateTimeRangeControl
            id="edit-window"
            className="sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2 gap-3"
            startHidden={isActive}
            from={startsAt}
            to={endsAt}
            onFromChange={setStartsAt}
            onToChange={setEndsAt}
            labels={{ from: t('maintenance.start'), to: t('maintenance.endsAtLabel') }}
          />

          <FormField
            id="edit-policy"
            label={t('maintenance.sessionPolicy')}
            help={t('maintenance.reservationsAlwaysCancelled')}
          >
            <Select
              id="edit-policy"
              value={event.activeSessionPolicy}
              disabled
              onChange={() => {
                /* read-only after creation */
              }}
            >
              <option value="ignore">{t('maintenance.policyIgnore')}</option>
              <option value="stop_graceful">{t('maintenance.policyStop')}</option>
            </Select>
          </FormField>

          <FormField
            id="edit-message"
            label={t('maintenance.customMessage')}
            help={t('maintenance.driversSeeText')}
          >
            <Textarea
              id="edit-message"
              value={customMessage}
              onChange={(e) => {
                setCustomMessage(e.target.value);
              }}
              placeholder={t('maintenance.customMessagePlaceholder')}
            />
          </FormField>

          <FormField
            id="edit-reason"
            label={t('maintenance.reason')}
            help={t('maintenance.driversSeeText')}
          >
            <Input
              id="edit-reason"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          </FormField>
        </div>

        <MaintenanceStationSelector
          previewStations={previewStations}
          previewLoading={previewLoading}
          previewRangeValid={rangeValid}
          selectAllStations={selectAllStations}
          onSelectAllChange={setSelectAllStations}
          selectedStationIds={selectedStationIds}
          onSelectedChange={setSelectedStationIds}
          effectiveSelected={effectiveSelected}
          stationSearch={stationSearch}
          onSearchChange={setStationSearch}
          stationFilter={stationFilter}
          onFilterChange={setStationFilter}
          inputIdPrefix={`edit-station-${event.id}`}
          impactPreview={{
            stopsSessions,
            totalSessions,
            totalReservations,
            acknowledged,
            onAcknowledgeChange: setAcknowledged,
            requiresAck,
          }}
        />
      </div>

      {removesAllStations && <FieldError>{t('maintenance.removesAllStationsHint')}</FieldError>}

      <div className="flex justify-end gap-2 pt-2 border-t">
        <CancelButton onClick={onCancel} />
        <Button
          className="relative"
          disabled={saveDisabled}
          onClick={() => {
            const payload = buildPayload();
            if (
              Object.keys(payload.metadata).length === 0 &&
              payload.stationsToAdd.length === 0 &&
              payload.stationsToRemove.length === 0
            ) {
              onCancel();
              return;
            }
            onSave(payload);
          }}
        >
          <ButtonPendingLabel pending={isPending}>{t('common.save')}</ButtonPendingLabel>
        </Button>
      </div>
    </div>
  );
}

interface MaintenanceStationFilterToolbarProps {
  search: string;
  onSearchChange: (v: string) => void;
  filter: StationFilter;
  onFilterChange: (v: StationFilter) => void;
  searchPlaceholder?: string;
}

function MaintenanceStationFilterToolbar({
  search,
  onSearchChange,
  filter,
  onFilterChange,
  searchPlaceholder,
}: MaintenanceStationFilterToolbarProps): React.JSX.Element {
  const { t } = useTranslation();
  const placeholder = searchPlaceholder ?? t('maintenance.searchStations');
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
      <SearchInput
        value={search}
        onDebouncedChange={onSearchChange}
        placeholder={placeholder}
        className="w-full"
      />
      <Select
        className="w-auto"
        aria-label={t('maintenance.stationFilterLabel')}
        value={filter}
        onChange={(e) => {
          onFilterChange(e.target.value as StationFilter);
        }}
      >
        <option value="all">{t('common.all')}</option>
        <option value="charging">{t('maintenance.filterCharging')}</option>
        <option value="reserved">{t('maintenance.filterReserved')}</option>
        <option value="idle">{t('maintenance.filterIdle')}</option>
        <option value="offline">{t('maintenance.filterOffline')}</option>
      </Select>
    </div>
  );
}

interface MaintenanceStationStatusBadgesProps {
  status: string;
  isOnline?: boolean | undefined;
  upcomingReservationCount?: number | undefined;
}

function MaintenanceStationStatusBadges({
  status,
  isOnline,
  upcomingReservationCount,
}: MaintenanceStationStatusBadgesProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap justify-end gap-1">
      {isOnline != null && <StationOnlineBadge isOnline={isOnline} />}
      <StationStatusBadge status={status} />
      {upcomingReservationCount != null && upcomingReservationCount > 0 && (
        <Badge variant="outline">
          {t('maintenance.reservationsBadge', { count: upcomingReservationCount })}
        </Badge>
      )}
    </div>
  );
}

interface MaintenanceStationRowProps {
  id: string;
  stationId: string;
  model: string | null;
  status: string;
  checked: boolean;
  disabled?: boolean;
  onToggle: (checked: boolean) => void;
  inputId: string;
  isOnline?: boolean | undefined;
  upcomingReservationCount?: number | undefined;
}

function MaintenanceStationRow({
  stationId,
  model,
  status,
  checked,
  disabled,
  onToggle,
  inputId,
  isOnline,
  upcomingReservationCount,
}: MaintenanceStationRowProps): React.JSX.Element {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2">
      <CheckboxField
        id={inputId}
        label={
          <div className="min-w-0">
            <div className="font-medium truncate">{stationId}</div>
            {model != null && <div className="text-xs text-muted-foreground truncate">{model}</div>}
          </div>
        }
        labelClassName="font-normal leading-5 cursor-pointer"
        rowClassName="flex-1 min-w-0"
        checked={checked}
        disabled={disabled}
        onChange={(e) => {
          onToggle(e.target.checked);
        }}
      />
      <MaintenanceStationStatusBadges
        status={status}
        isOnline={isOnline}
        upcomingReservationCount={upcomingReservationCount}
      />
    </div>
  );
}

interface MaintenanceStationSelectorProps {
  previewStations: StationPreviewRow[];
  previewLoading: boolean;
  previewRangeValid: boolean;
  selectAllStations: boolean;
  onSelectAllChange: (v: boolean) => void;
  selectedStationIds: Set<string>;
  onSelectedChange: (next: Set<string>) => void;
  effectiveSelected: Set<string>;
  stationSearch: string;
  onSearchChange: (v: string) => void;
  stationFilter: StationFilter;
  onFilterChange: (v: StationFilter) => void;
  inputIdPrefix: string;
  impactPreview?: {
    /** Whether the window stops the running sessions, else they go on. */
    stopsSessions: boolean;
    totalSessions: number;
    totalReservations: number;
    acknowledged: boolean;
    onAcknowledgeChange: (v: boolean) => void;
    requiresAck: boolean;
  };
}

function MaintenanceStationSelector({
  previewStations,
  previewLoading,
  previewRangeValid,
  selectAllStations,
  onSelectAllChange,
  selectedStationIds,
  onSelectedChange,
  effectiveSelected,
  stationSearch,
  onSearchChange,
  stationFilter,
  onFilterChange,
  inputIdPrefix,
  impactPreview,
}: MaintenanceStationSelectorProps): React.JSX.Element {
  const { t } = useTranslation();

  const visibleStations = useMemo(() => {
    const needle = stationSearch.trim().toLowerCase();
    return previewStations.filter((s) => {
      if (needle.length > 0) {
        const haystack = `${s.stationId} ${s.model ?? ''}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      switch (stationFilter) {
        case 'charging':
          return s.hasActiveSession;
        case 'reserved':
          return s.upcomingReservationCount > 0;
        case 'idle':
          return !s.hasActiveSession && s.upcomingReservationCount === 0 && s.isOnline;
        case 'offline':
          return !s.isOnline;
        default:
          return true;
      }
    });
  }, [previewStations, stationSearch, stationFilter]);

  const visibleIds = visibleStations.map((s) => s.id);
  const visibleSelectedCount = visibleIds.filter((id) => effectiveSelected.has(id)).length;
  const allVisibleSelected = visibleIds.length > 0 && visibleSelectedCount === visibleIds.length;

  function toggleVisible(checked: boolean): void {
    if (selectAllStations) onSelectAllChange(false);
    const next = new Set(selectedStationIds);
    if (checked) {
      if (selectAllStations) {
        for (const s of previewStations) next.add(s.id);
      }
      for (const id of visibleIds) next.add(id);
    } else {
      for (const id of visibleIds) next.delete(id);
    }
    onSelectedChange(next);
  }

  function toggleOne(id: string, checked: boolean): void {
    if (selectAllStations) onSelectAllChange(false);
    const next = new Set(selectAllStations ? previewStations.map((s) => s.id) : selectedStationIds);
    if (checked) next.add(id);
    else next.delete(id);
    onSelectedChange(next);
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <Label>{t('maintenance.affectedStations')}</Label>
        <span className="text-xs text-muted-foreground">
          {t('maintenance.selectedCount', {
            count: effectiveSelected.size,
            total: previewStations.length,
          })}
        </span>
      </div>

      <CheckboxField
        id="maintenance-all-stations"
        label={<span className="font-medium">{t('maintenance.allStations')}</span>}
        labelClassName="font-normal leading-5"
        checked={selectAllStations}
        onChange={(e) => {
          onSelectAllChange(e.target.checked);
          if (e.target.checked) onSelectedChange(new Set());
        }}
      />

      <MaintenanceStationFilterToolbar
        search={stationSearch}
        onSearchChange={onSearchChange}
        filter={stationFilter}
        onFilterChange={onFilterChange}
        searchPlaceholder={t('maintenance.stationSearchPlaceholder')}
      />

      <div className="rounded-md border">
        <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2 text-xs">
          <Checkbox
            checked={allVisibleSelected}
            disabled={selectAllStations || visibleIds.length === 0}
            onChange={(e) => {
              toggleVisible(e.target.checked);
            }}
            aria-label={t('maintenance.toggleVisible')}
          />
          <span className="text-muted-foreground">
            {t('maintenance.toggleVisibleHint', {
              visible: visibleIds.length,
              selected: visibleSelectedCount,
            })}
          </span>
        </div>
        <div className="h-72 overflow-y-auto">
          {!previewRangeValid ? (
            <p className="p-3 text-sm text-muted-foreground">
              {t('maintenance.previewRangeInvalid')}
            </p>
          ) : previewLoading ? (
            <p className="p-3 text-sm text-muted-foreground">{t('maintenance.previewLoading')}</p>
          ) : visibleStations.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{t('maintenance.previewEmpty')}</p>
          ) : (
            <ul className="text-sm divide-y">
              {visibleStations.map((s) => (
                <li key={s.id}>
                  <MaintenanceStationRow
                    id={s.id}
                    stationId={s.stationId}
                    model={s.model}
                    status={s.status}
                    checked={effectiveSelected.has(s.id)}
                    disabled={selectAllStations}
                    inputId={`${inputIdPrefix}-${s.id}`}
                    onToggle={(checked) => {
                      toggleOne(s.id, checked);
                    }}
                    isOnline={s.isOnline}
                    upcomingReservationCount={s.upcomingReservationCount}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {impactPreview != null && previewRangeValid && impactPreview.requiresAck && (
        <Alert variant="warning" className="items-start" data-testid="maintenance-impact-preview">
          <AlertTriangle className="mt-0.5 h-4 w-4" />
          <AlertDescription className="space-y-1">
            {impactPreview.totalSessions > 0 && (
              <p>
                {t(
                  impactPreview.stopsSessions
                    ? 'maintenance.impactSessionsStop'
                    : 'maintenance.impactSessionsRun',
                  { count: impactPreview.totalSessions },
                )}
              </p>
            )}
            {impactPreview.totalReservations > 0 && (
              <p>
                {t('maintenance.impactReservations', { count: impactPreview.totalReservations })}
              </p>
            )}
            <CheckboxField
              id="maintenance-acknowledge"
              label={t('maintenance.acknowledge')}
              labelClassName="font-normal leading-5 text-foreground"
              checked={impactPreview.acknowledged}
              onChange={(e) => {
                impactPreview.onAcknowledgeChange(e.target.checked);
              }}
            />
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
