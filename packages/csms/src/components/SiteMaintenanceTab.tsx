// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useMemo, useRef, useState } from 'react';
import { fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useListSort } from '@/hooks/use-list-sort';
import { textsOf } from '@/lib/sort-texts';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { api, ApiError, getApiErrorCode } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { fromZonedInput, isoOrNull, toZonedInput, zonedInputToIso } from '@evtivity/lib/timezone';
import { maintenanceWindowEnd } from '@/lib/maintenance-window-end';
import { formatDateTime } from '@/lib/timezone';
import { useHasPermission } from '@/lib/auth';
import { stoppedByUnreadableDate } from '@/lib/unreadable-date';
import { Checkbox } from '@/components/ui/checkbox';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { CloseIconButton } from '@/components/close-icon-button';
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
  startedAt: string | null;
  endedAt: string | null;
  affectedStationIds: string[] | null;
  activeSessionPolicy: 'ignore' | 'stop_graceful';
  customMessage: string | null;
  /** `customMessage` with its values filled in, as the stations show it. */
  displayMessage?: string | null;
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
  activeSessionCount: number;
  activeSession: { id: string; transactionId: string | null; driverName: string | null } | null;
  upcomingReservationCount: number;
  upcomingReservations: Array<{
    id: string;
    startsAt: string | null;
    endsAt: string | null;
    driverName: string | null;
  }>;
}

/** What a save does to drivers: the sessions it stops and the reservations it cancels. */
interface Impact {
  sessions: number;
  reservations: number;
}

function impactOf(stations: StationPreviewRow[], stopsSessions: boolean): Impact {
  return {
    sessions: stopsSessions ? stations.reduce((sum, s) => sum + s.activeSessionCount, 0) : 0,
    reservations: stations.reduce((sum, s) => sum + s.upcomingReservationCount, 0),
  };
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

const NO_STATIONS: StationPreviewRow[] = [];

type StationFilter = 'all' | 'charging' | 'reserved' | 'idle' | 'offline';

function minutesFromNow(minutes: number, timezone: string): string {
  return toZonedInput(new Date(Date.now() + minutes * 60_000), timezone);
}

interface SiteStation {
  id: string;
  stationId: string;
}

/** Every station of the site: a window for all stations names and counts each one. */
async function readSiteStations(siteId: string): Promise<SiteStation[]> {
  const stations: SiteStation[] = [];
  for (let page = 1; ; page += 1) {
    const reply = await api.get<{ data: SiteStation[]; total: number }>(
      `/v1/stations?siteId=${siteId}&page=${String(page)}&limit=100`,
    );
    stations.push(...reply.data);
    if (reply.data.length === 0 || stations.length >= reply.total) return stations;
  }
}

/**
 * What a window with these times would meet at the stations. The stations of the times before stay
 * on screen until the answer; `ready` only with the answer for exactly these times. The server
 * refuses a save that meets more than was shown, so a newer read holds nothing back.
 */
function useStationPreview(
  siteId: string,
  startIso: string | null,
  endIso: string | null,
  enabled: boolean,
): {
  stations: StationPreviewRow[];
  isLoading: boolean;
  isFailed: boolean;
  ready: boolean;
  retry: () => void;
} {
  const { data, isLoading, isPlaceholderData, isLoadingError, isRefetchError, refetch } = useQuery({
    queryKey: ['maintenance', 'station-preview', siteId, startIso, endIso],
    queryFn: () =>
      api.get<StationPreviewRow[]>(
        `/v1/sites/${siteId}/maintenance/station-preview?startAt=${encodeURIComponent(startIso ?? '')}&endAt=${encodeURIComponent(endIso ?? '')}`,
      ),
    enabled,
    placeholderData: keepPreviousData,
  });
  const isFailed = isLoadingError || isRefetchError;
  return {
    stations: data ?? NO_STATIONS,
    isLoading,
    isFailed,
    ready: enabled && data != null && !isPlaceholderData && !isFailed,
    retry: () => {
      void refetch();
    },
  };
}

/**
 * The acknowledgement of what a window does. It holds for the numbers it was given for: more
 * sessions or reservations ask again, also when only the server saw them (`refusals` grows with
 * each save it refuses for that).
 */
function useAcknowledgement(
  { sessions, reservations }: Impact,
  refusals: number,
): { acknowledged: boolean; setAcknowledged: (on: boolean) => void } {
  const [given, setGiven] = useState<(Impact & { refusals: number }) | null>(null);
  return {
    acknowledged:
      given != null &&
      given.refusals === refusals &&
      sessions <= given.sessions &&
      reservations <= given.reservations,
    setAcknowledged: (on) => {
      setGiven(on ? { sessions, reservations, refusals } : null);
    },
  };
}

export function SiteMaintenanceTab({ siteId, timezone }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('maintenance:write');

  const [createOpen, setCreateOpen] = useState(false);
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  // The window being edited as last read, so the form outlives a change of the live status.
  const [editing, setEditing] = useState<MaintenanceEvent | null>(null);
  // The edited window ended: its note stays until the user closes it or opens a form.
  const [editedEnded, setEditedEnded] = useState(false);

  // Saves the server refused because more sessions or reservations are affected than shown.
  const [refusals, setRefusals] = useState(0);
  /** Reads the new numbers and asks for the acknowledgement again. */
  function askAgainWhenImpactGrew(err: unknown): void {
    if (getApiErrorCode(err) !== 'MAINTENANCE_IMPACT_CHANGED') return;
    setRefusals((n) => n + 1);
    void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
  }

  const [mode, setMode] = useState<'immediate' | 'one_off'>('immediate');
  const [startsAt, setStartsAt] = useState<string>(() => minutesFromNow(15, timezone));
  const [endsAt, setEndsAt] = useState<string>(() => minutesFromNow(75, timezone));
  const [policy, setPolicy] = useState<'ignore' | 'stop_graceful'>('ignore');
  const [customMessage, setCustomMessage] = useState('');
  const [reason, setReason] = useState('');
  const [selectAllStations, setSelectAllStations] = useState(true);
  const [selectedStationIds, setSelectedStationIds] = useState<Set<string>>(new Set());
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

  const preview = useStationPreview(
    siteId,
    previewStartIso,
    previewEndIso,
    createOpen && previewRangeValid,
  );
  const previewStations = preview.stations;

  const effectiveSelected = selectAllStations
    ? new Set(previewStations.map((s) => s.id))
    : selectedStationIds;
  const impactedStations = previewStations.filter((s) => effectiveSelected.has(s.id));
  const totalSessions = impactOf(impactedStations, true).sessions;
  const stopsSessions = policy === 'stop_graceful';
  const impact = impactOf(impactedStations, stopsSessions);
  const totalReservations = impact.reservations;
  const requiresAck = impact.sessions > 0 || impact.reservations > 0;
  const { acknowledged, setAcknowledged } = useAcknowledgement(impact, refusals);

  const {
    data: status,
    isLoading: statusLoading,
    isLoadingError: statusError,
    refetch: refetchStatus,
  } = useQuery({
    queryKey: ['maintenance', 'status', siteId],
    queryFn: () => api.get<StatusSummary>(`/v1/sites/${siteId}/maintenance/status`),
  });

  // The status lists a window neither between its planned start and the run that starts it, nor
  // after its planned end, so only the window itself says whether it is over.
  const listed = [status?.current, ...(status?.upcoming ?? [])].find((e) => e?.id === editing?.id);
  const { data: unlisted, error: unlistedError } = useQuery({
    queryKey: ['maintenance', 'event', siteId, editing?.id],
    queryFn: () =>
      api.get<MaintenanceEvent>(`/v1/sites/${siteId}/maintenance/events/${editing?.id ?? ''}`),
    enabled: editing != null && status != null && listed == null,
    refetchInterval: 10_000,
  });
  const live = listed ?? (unlisted?.id === editing?.id ? unlisted : undefined);
  const editedIsOver =
    editing != null &&
    listed == null &&
    (live?.status === 'completed' ||
      live?.status === 'cancelled' ||
      (unlistedError instanceof ApiError && unlistedError.status === 404));
  useEffect(() => {
    if (editedIsOver) {
      setEditing(null);
      setEditedEnded(true);
    } else if (live != null) {
      setEditing((shown) => (shown?.id === live.id ? live : shown));
    }
  }, [editedIsOver, live]);

  const {
    page: historyPage,
    setPage: setHistoryPage,
    pageSize: historyPageSize,
    pageCount: historyPageCount,
  } = useListPage();
  const listSort = useListSort(MAINTENANCE_EVENT_SORT_KEYS, {
    status: textsOf(Object.keys(STATUS_I18N_KEY), (status) =>
      t(STATUS_I18N_KEY[status as keyof typeof STATUS_I18N_KEY]),
    ),
    eventType: { immediate: t('maintenance.typeImmediate'), one_off: t('maintenance.typeOneOff') },
    reason: null,
  });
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
    isLoadingError: listError,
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
    setStartsAt(minutesFromNow(15, timezone));
    setEndsAt(minutesFromNow(75, timezone));
    setPolicy('ignore');
    setCustomMessage('');
    setReason('');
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
        expectedImpact: impact,
      }),
    onSuccess: () => {
      toast({ title: t('maintenance.createdToast'), variant: 'success' });
      setCreateOpen(false);
      resetForm();
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    },
    onError: (err: unknown) => {
      askAgainWhenImpactGrew(err);
      toast({
        title: t('maintenance.createFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  // The same request ends the active window and cancels a scheduled one.
  const endsActive = confirmCancelId != null && confirmCancelId === status?.current?.id;

  const cancelMutation = useMutation({
    mutationFn: ({ id }: { id: string; active: boolean }) =>
      api.post(`/v1/sites/${siteId}/maintenance/events/${id}/cancel`, {}),
    onSuccess: (_data, { active }) => {
      toast({
        title: t(active ? 'maintenance.endedToast' : 'maintenance.cancelledToast'),
        variant: 'success',
      });
      setConfirmCancelId(null);
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    },
    onError: (err: unknown, { active }) => {
      toast({
        title: t(active ? 'maintenance.endFailed' : 'maintenance.cancelFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
  });

  // Whether the last edit saved one of its requests before another was refused.
  const editPartlySaved = useRef(false);
  const editEventMutation = useMutation({
    mutationFn: async ({
      eventId,
      metadata,
      stationsToAdd,
      addImpact,
      stationsToRemove,
    }: EditPayload & { eventId: string }) => {
      // Order matters: metadata first (the added stations then meet the new
      // window), then add (Inoperative the new stations), then remove
      // (Operative the released stations). Sequential to surface a single
      // error if any leg fails.
      editPartlySaved.current = false;
      if (Object.keys(metadata).length > 0) {
        await api.patch(`/v1/sites/${siteId}/maintenance/events/${eventId}`, metadata);
        editPartlySaved.current = true;
      }
      if (stationsToAdd.length > 0) {
        await api.post(`/v1/sites/${siteId}/maintenance/events/${eventId}/add-stations`, {
          stationIds: stationsToAdd,
          expectedImpact: addImpact,
        });
        editPartlySaved.current = true;
      }
      if (stationsToRemove.length > 0) {
        await api.post(`/v1/sites/${siteId}/maintenance/events/${eventId}/remove-stations`, {
          stationIds: stationsToRemove,
        });
      }
    },
    onSuccess: () => {
      toast({ title: t('maintenance.updatedToast'), variant: 'success' });
      setEditing(null);
      void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
    },
    onError: (err: unknown) => {
      askAgainWhenImpactGrew(err);
      // The form follows the stored window, so the next save sends only what is left.
      if (editPartlySaved.current) {
        void queryClient.invalidateQueries({ queryKey: ['maintenance'] });
      }
      toast({
        title: t(
          editPartlySaved.current ? 'maintenance.updatePartlySaved' : 'maintenance.updateFailed',
        ),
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
    !preview.ready ||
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
                setEditedEnded(false);
                // The times count from now, not from when the tab was opened.
                resetForm();
                setCreateOpen(true);
              }}
            >
              {t('maintenance.schedule')}
            </Button>
          ) : undefined
        }
      >
        {editedEnded && (
          <Alert variant="destructive" className="pr-10">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{t('maintenance.endedWhileEditing')}</AlertDescription>
            <CloseIconButton
              title={t('common.dismiss')}
              size="sm"
              className="absolute right-1 top-1"
              onClick={() => {
                setEditedEnded(false);
              }}
            />
          </Alert>
        )}
        {editing != null && (
          <EditEventForm
            key={editing.id}
            event={editing}
            siteId={siteId}
            timezone={timezone}
            isPending={editEventMutation.isPending}
            refusals={refusals}
            onCancel={() => {
              setEditing(null);
            }}
            onSave={(payload) => {
              editEventMutation.mutate({ eventId: editing.id, ...payload });
            }}
          />
        )}
        {status?.current != null ? (
          (() => {
            const cur = status.current;
            if (editing?.id === cur.id) return null;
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
                            setEditedEnded(false);
                            setEditing(cur);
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
                      {cur.displayMessage ?? cur.customMessage}
                    </p>
                  )}
                  <EventStationList siteId={siteId} stationIds={cur.affectedStationIds} />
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
                if (editing?.id === u.id) return null;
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
                              setEditedEnded(false);
                              setEditing(u);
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
                        {u.displayMessage ?? u.customMessage}
                      </p>
                    )}
                    <EventStationList siteId={siteId} stationIds={u.affectedStationIds} />
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </TabPanel>

      {canWrite && createOpen && (
        <TabPanel title={t('maintenance.schedule')} data-date-fields>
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
                errors={
                  mode === 'immediate' &&
                  previewStartIso != null &&
                  previewEndIso != null &&
                  !previewRangeValid
                    ? { to: t('validation.endAfterStart') }
                    : undefined
                }
              />

              <FormField
                id="m-policy"
                label={t('maintenance.sessionPolicy')}
                help={t(
                  mode === 'immediate'
                    ? 'maintenance.reservationsCancelledNow'
                    : 'maintenance.reservationsCancelledAtStart',
                )}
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
              preview={preview}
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
                atStart: mode === 'one_off',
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
              onClick={(e) => {
                if (!stoppedByUnreadableDate(e.currentTarget)) createMutation.mutate();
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
                    <TableCell>{formatDateTime(maintenanceWindowEnd(e), timezone)}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{t(STATUS_I18N_KEY[e.status])}</Badge>
                    </TableCell>
                    <TableCell>
                      {e.eventType === 'immediate'
                        ? t('maintenance.typeImmediate')
                        : t('maintenance.typeOneOff')}
                    </TableCell>
                    <TableCell>
                      {e.rollout?.offline != null && e.rollout.offline.total > 0 ? (
                        <Badge
                          variant={
                            e.rollout.offline.accepted === e.rollout.offline.total
                              ? 'success'
                              : 'warning'
                          }
                          className="whitespace-nowrap"
                        >
                          {t('maintenance.nOfM', {
                            n: e.rollout.offline.accepted,
                            m: e.rollout.offline.total,
                          })}
                        </Badge>
                      ) : e.rollout?.offline == null &&
                        (e.status === 'active' || e.status === 'scheduled') ? (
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
                          className="whitespace-nowrap"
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
                          className="whitespace-nowrap"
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
                    <TableCell className="min-w-48 max-w-md whitespace-normal wrap-anywhere">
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
        title={t(endsActive ? 'maintenance.confirmEndTitle' : 'maintenance.confirmCancelTitle')}
        description={t(
          endsActive ? 'maintenance.confirmEndDescription' : 'maintenance.confirmCancelDescription',
        )}
        confirmLabel={t(endsActive ? 'maintenance.endNow' : 'common.confirm')}
        cancelLabel={t('maintenance.keep')}
        variant="destructive"
        onConfirm={() => {
          if (confirmCancelId != null) {
            cancelMutation.mutate({ id: confirmCancelId, active: endsActive });
          }
        }}
      />
    </div>
  );
}

interface EventStationListProps {
  siteId: string;
  /** Null or empty: every station of the site. */
  stationIds: string[] | null;
}

function EventStationList({ siteId, stationIds }: EventStationListProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  // The names, read only for an open list.
  const siteStations = useQuery({
    queryKey: ['sites', siteId, 'stations-for-maintenance'],
    queryFn: () => readSiteStations(siteId),
    enabled: expanded,
  });
  const ids = stationIds == null || stationIds.length === 0 ? null : stationIds;
  const { data: siteTotal } = useQuery({
    queryKey: ['sites', siteId, 'stations-for-maintenance', 'total'],
    queryFn: async () =>
      (await api.get<{ total: number }>(`/v1/stations?siteId=${siteId}&limit=1`)).total,
    enabled: ids == null,
  });
  const count = ids?.length ?? siteStations.data?.length ?? siteTotal;
  const names = new Map(siteStations.data?.map((s) => [s.id, s.stationId]));
  const stations =
    ids == null
      ? (siteStations.data ?? [])
      : ids.map((id) => ({ id, stationId: names.get(id) ?? id }));
  if (count === 0) return null;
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
          : count == null
            ? t('maintenance.showAllStations')
            : t('maintenance.showStations', { count })}
      </Button>
      {expanded && siteStations.isLoading && <LoadingState />}
      {expanded && siteStations.isLoadingError && (
        <ErrorState
          onRetry={() => {
            void siteStations.refetch();
          }}
        />
      )}
      {expanded && siteStations.data != null && (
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

interface EditPayload {
  /** Fields to change, with the impact of new times. */
  metadata: Record<string, unknown>;
  stationsToAdd: string[];
  /** The impact shown for the added stations. */
  addImpact: Impact;
  stationsToRemove: string[];
}

interface EditEventFormProps {
  event: MaintenanceEvent;
  siteId: string;
  timezone: string;
  isPending: boolean;
  onCancel: () => void;
  /** Saves refused because the impact grew. */
  refusals: number;
  onSave: (payload: EditPayload) => void;
}

function EditEventForm({
  event,
  siteId,
  timezone,
  isPending,
  refusals,
  onCancel,
  onSave,
}: EditEventFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const isActive = event.status === 'active';

  // The window is read again while it is edited: Save compares with the window as it is now, so an
  // untouched field follows it and the stations picked here apply to its current stations.
  const [form, setForm] = useLoadedValues(
    {
      reason: event.reason ?? '',
      customMessage: event.customMessage ?? '',
      startsAt: toZonedInput(event.plannedStartAt, timezone),
      endsAt: toZonedInput(event.plannedEndAt, timezone),
      selectAllStations: event.affectedStationIds == null || event.affectedStationIds.length === 0,
      stationIds: event.affectedStationIds ?? [],
    },
    undefined,
    { recordId: event.id },
  );
  const { reason, customMessage, startsAt, endsAt, selectAllStations, stationIds } = form;
  const set = fieldSetter(setForm);
  const setReason = set('reason');
  const setCustomMessage = set('customMessage');
  const setStartsAt = set('startsAt');
  const setEndsAt = set('endsAt');
  const setSelectAllStations = set('selectAllStations');
  const selectedStationIds = useMemo(() => new Set(stationIds), [stationIds]);
  const setSelectedStationIds = (ids: Set<string>): void => {
    set('stationIds')([...ids]);
  };
  const [stationSearch, setStationSearch] = useState('');
  const [stationFilter, setStationFilter] = useState<StationFilter>('all');

  const start = isActive
    ? new Date(event.plannedStartAt)
    : fromZonedInput(startsAt, timezone, event.plannedStartAt);
  const end = fromZonedInput(endsAt, timezone, event.plannedEndAt);
  // Null while a field is empty.
  const startIso = isoOrNull(start);
  const endIso = isoOrNull(end);
  // A running window needs an end in the future: End Now ends it at once. An end that has passed
  // and is not touched holds back no other change.
  const endPassed =
    isActive &&
    endIso != null &&
    endIso !== new Date(event.plannedEndAt).toISOString() &&
    end.getTime() <= Date.now();
  const rangeValid =
    startIso != null && endIso != null && end.getTime() > start.getTime() && !endPassed;

  const preview = useStationPreview(siteId, startIso, endIso, rangeValid);
  const previewStations = preview.stations;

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

  // The reservations of a planned window are cancelled when it starts, those of an active one at
  // once. New times, also a new end of an active window, meet the reservations inside it at every
  // station of it, also at one that leaves with the same save (the times are saved first).
  // Otherwise only a station that joins counts: the others were shown before.
  const timesCancel =
    startIso !== new Date(event.plannedStartAt).toISOString() ||
    endIso !== new Date(event.plannedEndAt).toISOString();
  const joins = (s: StationPreviewRow): boolean =>
    !originalAffectedIds.has(s.id) && effectiveSelected.has(s.id);
  const isOriginal = (s: StationPreviewRow): boolean => originalAffectedIds.has(s.id);
  // The policy of a window is set when it is created.
  const stopsSessions = event.activeSessionPolicy === 'stop_graceful';
  const joining = previewStations.filter(joins);
  const originals = timesCancel ? previewStations.filter(isOriginal) : [];
  // An active window stops no session for a new end: it stopped them when it started.
  const totalSessions = impactOf([...joining, ...(isActive ? [] : originals)], true).sessions;
  const addImpact = impactOf(joining, stopsSessions);
  const timesImpact = impactOf(originals, stopsSessions && !isActive);
  const totalReservations = addImpact.reservations + timesImpact.reservations;
  const requiresAck = (stopsSessions && totalSessions > 0) || totalReservations > 0;
  const { acknowledged, setAcknowledged } = useAcknowledgement(
    { sessions: stopsSessions ? totalSessions : 0, reservations: totalReservations },
    refusals,
  );

  function buildPayload(): EditPayload {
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
    if (timesCancel) metadata['expectedImpact'] = timesImpact;
    const stationsToAdd: string[] = [];
    const stationsToRemove: string[] = [];
    for (const id of effectiveSelected) {
      if (!originalAffectedIds.has(id)) stationsToAdd.push(id);
    }
    for (const id of originalAffectedIds) {
      if (!effectiveSelected.has(id)) stationsToRemove.push(id);
    }
    return { metadata, stationsToAdd, addImpact, stationsToRemove };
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
    !preview.ready ||
    effectiveSelected.size === 0 ||
    (requiresAck && !acknowledged) ||
    removesAllStations;

  return (
    <div
      className="space-y-4 rounded-md border border-primary/40 bg-primary/5 p-3"
      data-date-fields
    >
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
            errors={
              // The start is not in the form of a running window, so nothing there compares them.
              isActive && startIso != null && endIso != null && !rangeValid
                ? { to: t('validation.endAfterStart') }
                : undefined
            }
          />

          <FormField
            id="edit-policy"
            label={t('maintenance.sessionPolicy')}
            help={t(
              isActive
                ? 'maintenance.reservationsCancelledNow'
                : 'maintenance.reservationsCancelledAtStart',
            )}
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
          preview={preview}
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
            atStart: !isActive,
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
          onClick={(e) => {
            if (stoppedByUnreadableDate(e.currentTarget)) return;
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
}

function MaintenanceStationFilterToolbar({
  search,
  onSearchChange,
  filter,
  onFilterChange,
}: MaintenanceStationFilterToolbarProps): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2">
      <SearchInput
        value={search}
        onDebouncedChange={onSearchChange}
        placeholder={t('maintenance.stationSearchPlaceholder')}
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
  preview: ReturnType<typeof useStationPreview>;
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
  impactPreview: {
    /** A planned window: its reservations are cancelled when it starts, not with the save. */
    atStart: boolean;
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
  preview,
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
  const previewStations = preview.stations;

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
            // A chosen station that left the site meanwhile is not listed any more.
            count: previewStations.filter((s) => effectiveSelected.has(s.id)).length,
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
          ) : preview.isFailed ? (
            <ErrorState message={t('maintenance.previewFailed')} onRetry={preview.retry} />
          ) : preview.isLoading ? (
            <p className="p-3 text-sm text-muted-foreground">{t('maintenance.previewLoading')}</p>
          ) : visibleStations.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">{t('maintenance.previewEmpty')}</p>
          ) : (
            <ul className="text-sm divide-y">
              {visibleStations.map((s) => (
                <li key={s.id}>
                  <MaintenanceStationRow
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

      {previewRangeValid && (impactPreview.requiresAck || impactPreview.totalSessions > 0) && (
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
                {t(
                  impactPreview.atStart
                    ? 'maintenance.impactReservationsAtStart'
                    : 'maintenance.impactReservations',
                  { count: impactPreview.totalReservations },
                )}
              </p>
            )}
            {impactPreview.requiresAck && (
              <CheckboxField
                id="maintenance-acknowledge"
                label={t('maintenance.acknowledge')}
                labelClassName="font-normal leading-5 text-foreground"
                checked={impactPreview.acknowledged}
                onChange={(e) => {
                  impactPreview.onAcknowledgeChange(e.target.checked);
                }}
              />
            )}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
