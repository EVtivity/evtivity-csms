// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { SITE_WEB_PAYMENT_BATCH_MAX, type QrCodeQuality } from '@evtivity/lib/web-payment-settings';
import { ColumnVisibilityToggle } from '@/components/ColumnVisibilityToggle';
import { DisableButton } from '@/components/disable-button';
import { DisableIconButton } from '@/components/disable-icon-button';
import { EnableButton } from '@/components/enable-button';
import { EnableIconButton } from '@/components/enable-icon-button';
import { EntityLink } from '@/components/entity-link';
import { ListFilterBar } from '@/components/FilterBar';
import { SearchInput } from '@/components/search-input';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { FormField } from '@/components/ui/form-field';
import { InfoNote } from '@/components/ui/info-note';
import { Pagination } from '@/components/ui/pagination';
import { ProgressLine } from '@/components/ui/progress-line';
import { Select } from '@/components/ui/select';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TabPanel } from '@/components/ui/tab-panel';
import { useToast } from '@/components/ui/toast';
import { useColumnVisibility } from '@/hooks/use-column-visibility';
import { useListPage } from '@/hooks/use-list-page';
import { useListSort } from '@/hooks/use-list-sort';
import { onlineTexts } from '@/lib/sort-texts';
import { useUrlSearch } from '@/hooks/use-url-search';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import type { ColumnMeta } from '@/lib/column-visibility';
import { getErrorMessage } from '@/lib/error-message';
import { siteWebPaymentsKey } from '@/lib/list-query-keys';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { useCanOpenPath } from '@/navigation/route-access';

type ChangeAction = 'enable' | 'disable';

const COLUMNS: ColumnMeta[] = [
  {
    key: 'stationId',
    label: 'stations.id',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  {
    key: 'status',
    label: 'common.status',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  { key: 'online', label: 'status.online', defaultVisible: true, defaultVisibleMobile: false },
  {
    key: 'lastChange',
    label: 'sites.dynamicQr.lastChange',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
];

/** The sort keys of `GET /v1/sites/:id/web-payments` (`siteWebPaymentListSort` in the API). */
const SORT_KEYS = ['stationId', 'online'] as const;

const STATUS_BADGE = {
  on: { variant: 'success', label: 'stations.dynamicQrOn' },
  off: { variant: 'secondary', label: 'stations.dynamicQrOff' },
  not_supported: { variant: 'outline', label: 'stations.dynamicQrNotSupported' },
  unknown: { variant: 'outline', label: 'stations.dynamicQrSupportUnknown' },
} as const;

const STATUS_REASON = {
  ocpp_version: 'stations.dynamicQrOcpp21Only',
  not_available: 'sites.dynamicQr.firmwareNotSupported',
  not_supported: 'sites.dynamicQr.firmwareNotSupported',
  not_checked: 'sites.dynamicQr.notChecked',
} as const;

const BLOCKER_REASON = {
  already_on: 'sites.dynamicQr.reason.already_on',
  busy: 'sites.dynamicQr.busy',
  ocpp_version: 'stations.dynamicQrOcpp21Only',
  not_supported: 'sites.dynamicQr.firmwareNotSupported',
  offline: 'stations.dynamicQrOfflineHint',
} as const;

const CHANGE_REASON = {
  already_on: 'sites.dynamicQr.reason.already_on',
  already_off: 'sites.dynamicQr.reason.already_off',
  offline: 'sites.dynamicQr.reason.offline',
  ocpp_version: 'stations.dynamicQrOcpp21Only',
  not_supported: 'sites.dynamicQr.firmwareNotSupported',
  refused: 'sites.dynamicQr.reason.refused',
  no_answer: 'sites.dynamicQr.reason.no_answer',
  moved: 'sites.dynamicQr.reason.moved',
  interrupted: 'sites.dynamicQr.reason.interrupted',
  error: 'sites.dynamicQr.reason.error',
} as const;

/** A disable that did not finish leaves the station on, so it needs its own words. */
const DISABLE_REASON = {
  ...CHANGE_REASON,
  no_answer: 'sites.dynamicQr.disableReason.no_answer',
  interrupted: 'sites.dynamicQr.disableReason.interrupted',
} as const;

const WARNING = {
  unconfirmed: 'sites.dynamicQr.warning.unconfirmed',
  reported_off: 'sites.dynamicQr.warning.reported_off',
} as const;

const CHANGE_LABEL = {
  enable: {
    queued: 'sites.dynamicQr.change.queued',
    running: 'sites.dynamicQr.change.enabling',
    done: 'sites.dynamicQr.change.enabled',
    failed: 'sites.dynamicQr.change.enableFailed',
    skipped: 'sites.dynamicQr.change.skipped',
  },
  disable: {
    queued: 'sites.dynamicQr.change.queued',
    running: 'sites.dynamicQr.change.disabling',
    done: 'sites.dynamicQr.change.disabled',
    failed: 'sites.dynamicQr.change.disableFailed',
    skipped: 'sites.dynamicQr.change.skipped',
  },
} as const;

export interface SiteDynamicQrStation {
  id: string;
  stationId: string;
  isOnline: boolean;
  status: keyof typeof STATUS_BADGE;
  statusReason: keyof typeof STATUS_REASON | null;
  enabledAt: string | null;
  /** On, but its codes may not work; see WARNING. */
  warning: keyof typeof WARNING | null;
  enableBlocker: keyof typeof BLOCKER_REASON | null;
  canDisable: boolean;
  lastChange: {
    action: ChangeAction;
    status: 'queued' | 'running' | 'done' | 'failed' | 'skipped';
    reason: keyof typeof CHANGE_REASON | null;
    at: string;
  } | null;
}

export interface SiteDynamicQrView {
  data: SiteDynamicQrStation[];
  /** The stations the search and the filters match. */
  total: number;
  /** Of the whole site, whatever the filters. */
  enableStationIds: string[];
  disableStationIds: string[];
  latestBatch: {
    id: string;
    action: ChangeAction;
    running: boolean;
    total: number;
    done: number;
    failed: number;
    skipped: number;
    retryStationIds: string[];
  } | null;
  defaults: { validitySeconds: number; totpLength: number; qrCodeQuality: QrCodeQuality | null };
  portalUrlLoopback: boolean;
}

interface BatchReply {
  batchId: string;
  queued: number;
  skipped: { stationId: string; reason: string }[];
}

/** While a change runs the results come in every few seconds. */
const RUNNING_REFRESH_MS = 2_000;

function isRunning(view: SiteDynamicQrView | undefined): boolean {
  return (
    view?.latestBatch?.running === true ||
    (view?.data.some((s) => s.enableBlocker === 'busy') ?? false)
  );
}

/** The newest change of a station: its result, with the plain reason when it did not happen. */
function LastChange({ station }: { station: SiteDynamicQrStation }): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const change = station.lastChange;
  if (change == null) return null;
  const label = t(CHANGE_LABEL[change.action][change.status]);
  if (change.status === 'running') return <ProgressLine announce={false}>{label}</ProgressLine>;
  if (change.status === 'queued') return <div className="text-muted-foreground">{label}</div>;
  return (
    <div className="space-y-1">
      <div className={change.status === 'failed' ? 'text-destructive' : undefined}>{label}</div>
      {change.reason != null && (
        <div className="text-xs text-muted-foreground">
          {t((change.action === 'disable' ? DISABLE_REASON : CHANGE_REASON)[change.reason])}
        </div>
      )}
      <div className="text-xs text-muted-foreground">{formatDateTime(change.at, timezone)}</div>
    </div>
  );
}

/** The status, with the reason of a station that cannot be enabled in plain sight. */
function StatusCell({
  station,
  showChange,
}: {
  station: SiteDynamicQrStation;
  /** The Last Change column is hidden, so an open or failed change shows here. */
  showChange: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const badge = STATUS_BADGE[station.status];
  return (
    <div className="space-y-1">
      <Badge variant={station.warning == null ? badge.variant : 'warning'}>{t(badge.label)}</Badge>
      {station.enabledAt != null && (
        <div className="text-xs text-muted-foreground">
          {t('sites.dynamicQr.since', { time: formatDateTime(station.enabledAt, timezone) })}
        </div>
      )}
      {station.warning != null && (
        <InfoNote tone="warning">
          {t(WARNING[station.warning], { rotate: t('stations.dynamicQrRotate') })}
        </InfoNote>
      )}
      {station.statusReason != null && (
        <div className="text-xs text-muted-foreground">
          {t(STATUS_REASON[station.statusReason])}
        </div>
      )}
      {station.enableBlocker === 'offline' && (
        <div className="text-xs text-muted-foreground">{t(BLOCKER_REASON.offline)}</div>
      )}
      {showChange && station.lastChange != null && station.lastChange.status !== 'done' && (
        <LastChange station={station} />
      )}
    </div>
  );
}

function batchSummary(t: TFunction, batch: NonNullable<SiteDynamicQrView['latestBatch']>): string {
  const finished = batch.done + batch.failed + batch.skipped;
  if (batch.running) {
    return t(
      batch.action === 'enable'
        ? 'sites.dynamicQr.enablingProgress'
        : 'sites.dynamicQr.disablingProgress',
      { finished, count: batch.total },
    );
  }
  return t(
    batch.action === 'enable' ? 'sites.dynamicQr.enableResult' : 'sites.dynamicQr.disableResult',
    { done: batch.done, failed: batch.failed, skipped: batch.skipped },
  );
}

interface Confirming {
  action: ChangeAction;
  ids: string[];
  /** Set for the action of one row. */
  stationName?: string;
  /** Set for the selection: how many selected stations the action does not apply to. */
  leftAlone?: number;
}

/**
 * Dynamic QR codes of a site: the list of its stations with their status, and
 * Enable and Disable for one or many. The server does the work and keeps the
 * result of each station, so leaving the page changes nothing.
 */
export function SiteDynamicQrPanel({ siteId }: { siteId: string }): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('stations:write');
  const search = useUrlSearch();
  const listSort = useListSort(SORT_KEYS, { online: onlineTexts(t) });
  const [status, setStatus] = useState('');
  const [online, setOnline] = useState('');
  const { visibility, setVisibility } = useColumnVisibility('siteDynamicQr', COLUMNS);
  // The selection stays over pages and filters: the dialog names what is not on screen.
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<Confirming | null>(null);

  const filters = new URLSearchParams(listSort.params);
  if (search.value !== '') filters.set('search', search.value);
  if (status !== '') filters.set('status', status);
  if (online !== '') filters.set('isOnline', online);
  const { page, setPage, pageSize, pageCount } = useListPage(`${siteId}?${filters.toString()}`);
  const params = new URLSearchParams({ page: String(page), limit: String(pageSize) });
  for (const [key, value] of filters) params.set(key, value);
  const base = `/v1/sites/${encodeURIComponent(siteId)}/web-payments`;
  const url = `${base}?${params.toString()}`;
  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: [...siteWebPaymentsKey(siteId), url],
    queryFn: () => api.get<SiteDynamicQrView>(url),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => (isRunning(query.state.data) ? RUNNING_REFRESH_MS : false),
  });
  const totalPages = pageCount(data?.total ?? 0);

  // Stations that leave a filtered list can empty its last page.
  useEffect(() => {
    if (data != null && page > totalPages) setPage(totalPages);
  }, [data, page, totalPages, setPage]);

  const change = useMutation({
    mutationFn: ({ action, ids }: Confirming) =>
      api.post<BatchReply>(`${base}/batch`, { action, stationIds: ids }),
    onSuccess: (reply, { ids, leftAlone }) => {
      if (leftAlone == null) select(ids, false);
      else setSelected(new Set());
      if (reply.skipped.length > 0) {
        toast({ title: t('sites.dynamicQr.skippedNote', { count: reply.skipped.length }) });
      }
    },
    onError: (err: unknown) => {
      toast({
        title: t('stations.dynamicQrFailed'),
        description: getErrorMessage(err, t),
        variant: 'destructive',
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: siteWebPaymentsKey(siteId) }),
  });

  const stations = data?.data ?? [];
  const batch = data?.latestBatch ?? null;
  // Enable takes the selected stations that can be enabled now, Disable those that are on.
  // One request takes a limited number of stations.
  const max = SITE_WEB_PAYMENT_BATCH_MAX;
  const fitting = {
    enable: (data?.enableStationIds ?? []).filter((id) => selected.has(id)),
    disable: (data?.disableStationIds ?? []).filter((id) => selected.has(id)),
  };
  const overLimit = fitting.enable.length > max || fitting.disable.length > max;
  const onPage = stations.filter((s) => s.enableBlocker == null || s.canDisable);
  const pageSelected = onPage.filter((s) => selected.has(s.id)).length;
  const showLastChange = visibility['lastChange'] !== false;
  const showOnline = visibility['online'] !== false;
  const colSpan = 2 + (showOnline ? 1 : 0) + (showLastChange ? 1 : 0) + (canWrite ? 2 : 0);
  const activeFilters = (status === '' ? 0 : 1) + (online === '' ? 0 : 1);

  function select(ids: string[], on: boolean): void {
    const next = new Set(selected);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setSelected(next);
  }

  function batchButton(action: ChangeAction): React.JSX.Element {
    const ids = fitting[action].slice(0, max);
    const props = {
      access: 'stations:write',
      label:
        ids.length === 0
          ? t(action === 'enable' ? 'stations.dynamicQrEnable' : 'stations.dynamicQrDisable')
          : t(
              action === 'enable'
                ? 'sites.dynamicQr.enableSelected'
                : 'sites.dynamicQr.disableSelected',
              { count: ids.length },
            ),
      disabled: ids.length === 0 || change.isPending,
      onClick: () => {
        setConfirming({ action, ids, leftAlone: selected.size - ids.length });
      },
    } as const;
    return action === 'enable' ? <EnableButton {...props} /> : <DisableButton {...props} />;
  }

  function rowAction(s: SiteDynamicQrStation): React.JSX.Element {
    const enable = s.status !== 'on';
    const possible = enable ? s.enableBlocker == null : s.canDisable;
    const name = t(enable ? 'sites.dynamicQr.enableStation' : 'sites.dynamicQr.disableStation', {
      station: s.stationId,
    });
    const props = {
      access: 'stations:write',
      title:
        possible || s.enableBlocker == null
          ? name
          : `${name}: ${t(BLOCKER_REASON[s.enableBlocker])}`,
      disabled: !possible || change.isPending,
      onClick: () => {
        setConfirming({
          action: enable ? 'enable' : 'disable',
          ids: [s.id],
          stationName: s.stationId,
        });
      },
    } as const;
    return enable ? <EnableIconButton {...props} /> : <DisableIconButton {...props} />;
  }

  return (
    <>
      <TabPanel
        title={t('stations.dynamicQr')}
        description={t('sites.dynamicQr.description')}
        body="flush"
        actions={
          canWrite ? (
            <>
              {batchButton('enable')}
              {batchButton('disable')}
            </>
          ) : undefined
        }
      >
        <ListFilterBar
          className="px-6 pb-4"
          search={
            <SearchInput
              value={search.value}
              onDebouncedChange={search.set}
              resultCount={data?.total ?? null}
              placeholder={t('stations.searchPlaceholder')}
              className="w-full"
            />
          }
          searchLabel={t('stations.search')}
          filters={
            <>
              <FormField id="dynamic-qr-status" label={t('common.status')} as="custom">
                <Select
                  aria-label={t('common.status')}
                  value={status}
                  onChange={(e) => {
                    setStatus(e.target.value);
                  }}
                >
                  <option value="">{t('sessions.allStatuses')}</option>
                  {Object.entries(STATUS_BADGE).map(([value, { label }]) => (
                    <option key={value} value={value}>
                      {t(label)}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField id="dynamic-qr-online" label={t('stations.connectivity')} as="custom">
                <Select
                  aria-label={t('stations.connectivity')}
                  value={online}
                  onChange={(e) => {
                    setOnline(e.target.value);
                  }}
                >
                  <option value="">{t('stations.allOnline')}</option>
                  <option value="true">{t('status.online')}</option>
                  <option value="false">{t('status.offline')}</option>
                </Select>
              </FormField>
            </>
          }
          activeCount={activeFilters}
          onClearAll={() => {
            setStatus('');
            setOnline('');
          }}
          columns={
            <ColumnVisibilityToggle
              tableKey="siteDynamicQr"
              columns={COLUMNS}
              visibility={visibility}
              onChange={setVisibility}
            />
          }
        />
        {canWrite && overLimit && (
          <div className="px-6 pb-4">
            <InfoNote>{t('sites.dynamicQr.limitNote', { max })}</InfoNote>
          </div>
        )}
        <div className={batch == null ? 'sr-only' : 'flex flex-wrap items-center gap-2 px-6 pb-4'}>
          {/* Always on the page, so a screen reader hears the progress and the result. */}
          <div
            role="status"
            className="text-sm text-muted-foreground"
            data-testid="dynamic-qr-batch"
          >
            {batch?.running === true && (
              <ProgressLine announce={false}>{batchSummary(t, batch)}</ProgressLine>
            )}
            {batch?.running === false && batchSummary(t, batch)}
          </div>
          {canWrite && batch != null && !batch.running && batch.retryStationIds.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={change.isPending}
              onClick={() => {
                setConfirming({ action: batch.action, ids: batch.retryStationIds });
              }}
            >
              {t('sites.dynamicQr.retryFailed', { count: batch.retryStationIds.length })}
            </Button>
          )}
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              {canWrite && (
                <TableHead className="w-10 pr-0">
                  <Checkbox
                    aria-label={t('sites.dynamicQr.selectPage')}
                    checked={onPage.length > 0 && pageSelected === onPage.length}
                    indeterminate={pageSelected > 0 && pageSelected < onPage.length}
                    disabled={onPage.length === 0}
                    onChange={(e) => {
                      select(
                        onPage.map((s) => s.id),
                        e.target.checked,
                      );
                    }}
                  />
                </TableHead>
              )}
              <SortableTableHead sortKey="stationId" sort={listSort}>
                {t('stations.id')}
              </SortableTableHead>
              <TableHead>{t('common.status')}</TableHead>
              {showOnline && (
                <SortableTableHead sortKey="online" sort={listSort}>
                  {t('status.online')}
                </SortableTableHead>
              )}
              {showLastChange && <TableHead>{t('sites.dynamicQr.lastChange')}</TableHead>}
              {canWrite && <TableHead />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading && (
              <TableStateRow colSpan={colSpan}>
                <LoadingState />
              </TableStateRow>
            )}
            {isError && (
              <TableStateRow colSpan={colSpan}>
                <ErrorState
                  onRetry={() => {
                    void refetch();
                  }}
                />
              </TableStateRow>
            )}
            {!isLoading && !isError && stations.length === 0 && (
              <TableStateRow colSpan={colSpan}>
                <EmptyState>
                  {t(
                    search.value === '' && activeFilters === 0
                      ? 'sites.noStationsAtSite'
                      : 'sites.dynamicQr.noMatches',
                  )}
                </EmptyState>
              </TableStateRow>
            )}
            {!isError &&
              stations.map((s) => {
                const selectable = s.enableBlocker == null || s.canDisable;
                const path = `/stations/${s.id}?tab=qr`;
                return (
                  <TableRow
                    key={s.id}
                    data-testid={`dynamic-qr-row-${s.stationId}`}
                    className={canOpen(path) ? 'cursor-pointer' : undefined}
                    onClick={
                      canOpen(path)
                        ? () => {
                            void navigate(path);
                          }
                        : undefined
                    }
                  >
                    {canWrite && (
                      <TableCell
                        className="cursor-default pr-0"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        <DisabledWithReason
                          active={!selectable}
                          reason={s.enableBlocker == null ? '' : t(BLOCKER_REASON[s.enableBlocker])}
                        >
                          <Checkbox
                            aria-label={t('sites.dynamicQr.selectStation', {
                              station: s.stationId,
                            })}
                            checked={selected.has(s.id)}
                            disabled={!selectable && !selected.has(s.id)}
                            onChange={(e) => {
                              select([s.id], e.target.checked);
                            }}
                          />
                        </DisabledWithReason>
                      </TableCell>
                    )}
                    <TableCell
                      className="font-medium text-link whitespace-nowrap"
                      data-testid="row-click-target"
                    >
                      {s.stationId}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      <StatusCell station={s} showChange={!showLastChange} />
                    </TableCell>
                    {showOnline && (
                      <TableCell>
                        <StationOnlineBadge isOnline={s.isOnline} />
                      </TableCell>
                    )}
                    {showLastChange && (
                      <TableCell className="whitespace-normal">
                        {s.lastChange == null ? '-' : <LastChange station={s} />}
                      </TableCell>
                    )}
                    {canWrite && (
                      <TableCell
                        className="cursor-default pl-0 text-right"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {rowAction(s)}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
          </TableBody>
        </Table>
      </TabPanel>
      <Pagination page={page} totalPages={totalPages} onPageChange={setPage} />
      {confirming != null && data != null && (
        <ChangeDialog
          confirming={confirming}
          view={data}
          onClose={() => {
            setConfirming(null);
          }}
          onConfirm={() => {
            change.mutate(confirming);
          }}
        />
      )}
    </>
  );
}

/**
 * Names the number of stations, or the station. It says which selected stations stay as
 * they are and how many are not on screen. An enable shows the company defaults it sends.
 */
function ChangeDialog({
  confirming: { action, ids, stationName, leftAlone = 0 },
  view,
  onClose,
  onConfirm,
}: {
  confirming: Confirming;
  view: SiteDynamicQrView;
  onClose: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { defaults } = view;
  const count = ids.length;
  const single = stationName != null;
  const notShown = single ? 0 : ids.filter((id) => !view.data.some((s) => s.id === id)).length;
  const enable = action === 'enable';
  return (
    <ConfirmDialog
      open
      onOpenChange={onClose}
      variant={enable ? 'default' : 'destructive'}
      title={t(enable ? 'sites.dynamicQr.enableTitle' : 'sites.dynamicQr.disableTitle')}
      description={t(enable ? 'sites.dynamicQr.enableConfirm' : 'sites.dynamicQr.disableConfirm', {
        count,
      })}
      confirmLabel={t(
        enable ? 'sites.dynamicQr.enableSelected' : 'sites.dynamicQr.disableSelected',
        { count },
      )}
      onConfirm={onConfirm}
    >
      {single && (
        <DescriptionList layout="rows">
          <DescriptionItem label={t('sites.dynamicQr.station')}>{stationName}</DescriptionItem>
        </DescriptionList>
      )}
      {(leftAlone > 0 || notShown > 0) && (
        <div className="space-y-1 text-sm">
          {leftAlone > 0 && <p>{t('sites.dynamicQr.leftAlone', { count: leftAlone })}</p>}
          {notShown > 0 && (
            <p className="font-medium">{t('sites.dynamicQr.notShown', { count: notShown })}</p>
          )}
        </div>
      )}
      {enable ? (
        <>
          {view.portalUrlLoopback && (
            <Alert variant="warning">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{t('stations.dynamicQrPortalLoopback')}</AlertDescription>
            </Alert>
          )}
          <DescriptionList layout="rows">
            <DescriptionItem label={t('stations.dynamicQrValidity')}>
              {defaults.validitySeconds}
            </DescriptionItem>
            <DescriptionItem label={t('stations.dynamicQrLength')}>
              {defaults.totpLength}
            </DescriptionItem>
            <DescriptionItem label={t('stations.dynamicQrQuality')}>
              {defaults.qrCodeQuality == null
                ? t('settings.webPayments.qualityStationDefault')
                : t(`settings.webPayments.quality${defaults.qrCodeQuality}`)}
            </DescriptionItem>
          </DescriptionList>
          <p className="text-sm text-muted-foreground">
            {t('sites.dynamicQr.defaultsNote')}{' '}
            <EntityLink
              to="/settings?tab=payment&sub=dynamicQr"
              className="text-link hover:underline"
            >
              {t('sites.dynamicQr.defaultsLink')}
            </EntityLink>
          </p>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">{t('sites.dynamicQr.disableOffline')}</p>
      )}
    </ConfirmDialog>
  );
}
