// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { operatorSessionTone } from '@evtivity/lib/record-status';
import { operatorSessionLabel } from '@/lib/session-status-label';
import { memo } from 'react';
import { useNavigate } from 'react-router';
import { useCanOpenPath } from '@/navigation/route-access';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDuration, formatNumber, formatCents } from '@/lib/formatting';
import { cn } from '@/lib/utils';
import { formatDateTime } from '@/lib/timezone';
import type { ColumnMeta, ColumnVisibility } from '@/lib/column-visibility';
import { EmptyState, ErrorState, LoadingState, TableStateRow } from '@/components/ui/content-state';
import { SortableTableHead } from '@/components/ui/sortable-table-head';
import type { ListSort } from '@/hooks/use-list-sort';
import { formatVehicleId } from '@evtivity/lib/vehicle-id';
import { sessionDisplayCostCents } from '@evtivity/lib/session-cost';
import { useChargingPointPath } from '@/hooks/use-charging-point-path';
import { Tooltip } from '@/components/ui/tooltip';

/** The state, energy and cost of a session first: they show at 1440 px without scrolling. */
export const SESSIONS_COLUMNS: ColumnMeta[] = [
  {
    key: 'sessionId',
    label: 'sessions.sessionId',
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
  {
    key: 'stationName',
    label: 'sessions.stationName',
    defaultVisible: true,
    defaultVisibleMobile: true,
    alwaysVisible: true,
  },
  {
    key: 'driverName',
    label: 'sessions.driverName',
    defaultVisible: true,
    defaultVisibleMobile: true,
  },
  { key: 'energy', label: 'sessions.energy', defaultVisible: true, defaultVisibleMobile: true },
  { key: 'cost', label: 'payments.cost', defaultVisible: true, defaultVisibleMobile: true },
  { key: 'started', label: 'sessions.started', defaultVisible: true, defaultVisibleMobile: false },
  {
    key: 'duration',
    label: 'sessions.duration',
    defaultVisible: true,
    defaultVisibleMobile: false,
  },
  {
    key: 'vehicle',
    label: 'vehicles.vehicle',
    defaultVisible: false,
    defaultVisibleMobile: false,
  },
  {
    key: 'guestSession',
    label: 'sessions.guestSession',
    defaultVisible: false,
    defaultVisibleMobile: false,
  },
  {
    key: 'co2Avoided',
    label: 'sessions.co2Avoided',
    defaultVisible: false,
    defaultVisibleMobile: false,
  },
];

/**
 * The sort keys of the session lists of one station, site, token or driver
 * (`sessionListSort` in the API, `lib/sorts/session-list-sort.ts`).
 */
export const SESSION_SORT_KEYS = [
  'sessionId',
  'station',
  'driver',
  'status',
  'startedAt',
  'duration',
  'energy',
  'cost',
] as const;

/** The sort keys of `GET /v1/sessions` (`allSessionsListSort` in the API). */
export const ALL_SESSIONS_SORT_KEYS = [
  'sessionId',
  'station',
  'driver',
  'vehicle',
  'status',
  'startedAt',
  'duration',
  'energy',
  'co2Avoided',
  'cost',
] as const;

/** The sort keys of `GET /v1/fleets/:id/sessions` (`fleetSessionListSort` in the API). */
export const FLEET_SESSION_SORT_KEYS = [
  'sessionId',
  'station',
  'status',
  'startedAt',
  'duration',
  'energy',
  'cost',
] as const;

export type SessionSortKey = (typeof ALL_SESSIONS_SORT_KEYS)[number];

export interface Session {
  id: string;
  stationId: string;
  stationName: string | null;
  siteName: string | null;
  /** IANA time zone of the site. */
  siteTimezone?: string | null;
  /** The unit (physical box) the session's EVSE belongs to, null when it has none. */
  unitName?: string | null;
  /** OCPP EVSE and connector numbers and the connector type, null when unknown. */
  evseId?: number | null;
  connectorId?: number | null;
  connectorType?: string | null;
  driverId: string | null;
  driverName: string | null;
  transactionId: string | null;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  idleStartedAt: string | null;
  energyDeliveredWh: number | null;
  currentCostCents: number | null;
  finalCostCents: number | null;
  currency: string;
  freeVend: boolean | null;
  isGuestSession?: boolean;
  co2AvoidedKg: number | null;
  /** Operator re-bill of a session the CSMS could not end; 'manual' waits for billing outside the platform. */
  rebillStatus?: 'in_progress' | 'billed' | 'manual' | null;
  /** Waits for billing outside the platform: left to manual billing and on no invoice. */
  manualBilling?: boolean;
  /** The station sent values that cannot be right, and nobody checked the billing yet. */
  checkBilling?: boolean;
  vehicleId?: string | null;
  vehicleName?: string | null;
  vehicleCapture?: { value: string; type: string; source: string } | null;
  autocharge?: boolean;
}

/**
 * The vehicle of a session row: the linked vehicle (with Autocharge when it
 * started the session), else the id the charger sent, marked as captured.
 */
function SessionVehicleCell({ session }: { session: Session }): React.JSX.Element {
  const { t } = useTranslation();
  if (session.vehicleName != null && session.vehicleName !== '') {
    return (
      <span className="inline-flex items-center gap-2">
        {session.vehicleName}
        {session.autocharge === true && <Badge variant="info">{t('vehicles.autocharge')}</Badge>}
      </span>
    );
  }
  if (session.vehicleCapture != null) {
    return (
      <Tooltip content={t('sessions.capturedFromCharger')}>
        <span>
          <span className="font-mono">{formatVehicleId(session.vehicleCapture.value)}</span>{' '}
          <span className="text-xs text-muted-foreground">{t('sessions.captured')}</span>
        </span>
      </Tooltip>
    );
  }
  return <span className="text-muted-foreground">-</span>;
}

/**
 * The charging point of a session on one line, Site / Station / Unit / EVSE /
 * Connector type, cut with an ellipsis when the cell is narrow; the full path
 * is the title and the accessible name.
 */
function SessionChargingPointCell({
  session,
  hideSiteName,
  hideStationName,
  linkStation,
  compact,
}: {
  session: Session;
  hideSiteName: boolean;
  hideStationName: boolean;
  linkStation: boolean;
  compact: boolean;
}): React.JSX.Element {
  const chargingPointPath = useChargingPointPath();
  const width = compact ? 'max-w-60' : 'max-w-md';
  const path = chargingPointPath(session, {
    hideSite: hideSiteName,
    hideStation: hideStationName,
  });
  if (hideStationName || !linkStation) {
    return path === '' ? (
      <span className="text-muted-foreground">-</span>
    ) : (
      <div className={width}>
        <span className="block truncate" title={path} data-testid="session-charging-point">
          {path}
        </span>
      </div>
    );
  }
  return (
    <div className={width}>
      <EntityLink
        to={`/stations/${session.stationId}`}
        className="block truncate text-link hover:underline"
        title={path}
        aria-label={path}
        data-testid="session-charging-point"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        {path === '' ? '-' : path}
      </EntityLink>
    </div>
  );
}

function formatCost(session: Session, t: TFunction): string {
  if (session.freeVend === true) return t('sessions.free');
  const cents = sessionDisplayCostCents(session);
  if (cents == null) return '-';
  return formatCents(cents, session.currency);
}

interface SessionsTableProps {
  sessions: Session[] | undefined;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  timezone: string;
  isLoading?: boolean;
  /** The list failed to load: shows the load error with a Retry button. */
  isError?: boolean;
  onRetry?: () => void;
  emptyMessage?: string;
  /** One station's sessions: the column shows the unit, EVSE and connector only. */
  hideStationName?: boolean;
  /** One site's sessions: the path starts at the station. */
  hideSiteName?: boolean;
  hideDriverName?: boolean;
  visibility?: ColumnVisibility;
  /** The list's sort; without it the headers do not sort. */
  sort?: ListSort<SessionSortKey> | undefined;
  /** The keys the list's endpoint sorts by; other headers stay plain. */
  sortKeys?: readonly SessionSortKey[];
  /** What a row click does; by default it opens the session page. */
  onRowClick?: (session: Session) => void;
  /** Station and driver as links; false for readers without those pages (fleet users). */
  linkEntities?: boolean;
  /** Narrower cells and charging points, for a card of the Dashboard: more columns fit. */
  compact?: boolean;
}

export const SessionsTable = memo(function SessionsTable({
  sessions,
  timezone,
  isLoading,
  isError = false,
  onRetry,
  emptyMessage,
  hideStationName = false,
  hideSiteName = false,
  hideDriverName = false,
  visibility,
  sort,
  sortKeys = SESSION_SORT_KEYS,
  onRowClick,
  linkEntities = true,
  compact = false,
}: SessionsTableProps): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const canOpen = useCanOpenPath();
  const isOpenable = (session: Session): boolean =>
    onRowClick != null || canOpen(`/sessions/${session.id}`);
  const sortOf = (key: SessionSortKey): ListSort<SessionSortKey> | undefined =>
    sortKeys.includes(key) ? sort : undefined;
  const isVisible = (key: string): boolean => visibility == null || visibility[key] !== false;
  const colCount = SESSIONS_COLUMNS.filter((c) => {
    if (c.key === 'driverName' && hideDriverName) return false;
    return isVisible(c.key);
  }).length;

  return (
    <>
      <div className="overflow-x-auto">
        <Table className={compact ? '[&_td]:px-2 [&_th]:px-2' : undefined}>
          <TableHeader>
            <TableRow>
              {isVisible('sessionId') && (
                <SortableTableHead sortKey="sessionId" sort={sortOf('sessionId')}>
                  {t('sessions.sessionId')}
                </SortableTableHead>
              )}
              {isVisible('status') && (
                <SortableTableHead sortKey="status" sort={sortOf('status')}>
                  {t('common.status')}
                </SortableTableHead>
              )}
              {isVisible('stationName') &&
                (hideStationName ? (
                  <TableHead>{t('sessions.chargingPoint')}</TableHead>
                ) : (
                  <SortableTableHead sortKey="station" sort={sortOf('station')}>
                    {t('sessions.stationName')}
                  </SortableTableHead>
                ))}
              {!hideDriverName && isVisible('driverName') && (
                <SortableTableHead sortKey="driver" sort={sortOf('driver')}>
                  {t('sessions.driverName')}
                </SortableTableHead>
              )}
              {isVisible('energy') && (
                <SortableTableHead sortKey="energy" sort={sortOf('energy')} className="text-right">
                  {t('sessions.energy')}
                </SortableTableHead>
              )}
              {isVisible('cost') && (
                <SortableTableHead sortKey="cost" sort={sortOf('cost')} className="text-right">
                  {t('payments.cost')}
                </SortableTableHead>
              )}
              {isVisible('started') && (
                <SortableTableHead sortKey="startedAt" sort={sortOf('startedAt')}>
                  {t('sessions.started')}
                </SortableTableHead>
              )}
              {isVisible('duration') && (
                <SortableTableHead sortKey="duration" sort={sortOf('duration')}>
                  {t('sessions.duration')}
                </SortableTableHead>
              )}
              {isVisible('vehicle') && (
                <SortableTableHead sortKey="vehicle" sort={sortOf('vehicle')}>
                  {t('vehicles.vehicle')}
                </SortableTableHead>
              )}
              {isVisible('guestSession') && <TableHead>{t('sessions.guestSession')}</TableHead>}
              {isVisible('co2Avoided') && (
                <SortableTableHead
                  sortKey="co2Avoided"
                  sort={sortOf('co2Avoided')}
                  className="text-right"
                >
                  {t('sessions.co2Avoided')}
                </SortableTableHead>
              )}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading === true && (
              <TableStateRow colSpan={colCount}>
                <LoadingState />
              </TableStateRow>
            )}
            {isError && isLoading !== true && (
              <TableStateRow colSpan={colCount}>
                <ErrorState onRetry={onRetry} />
              </TableStateRow>
            )}
            {sessions?.map((session) => (
              <TableRow
                key={session.id}
                className={isOpenable(session) ? 'cursor-pointer' : undefined}
                data-testid={`session-row-${session.id}`}
                onClick={() => {
                  if (onRowClick != null) onRowClick(session);
                  else if (canOpen(`/sessions/${session.id}`))
                    void navigate(`/sessions/${session.id}`);
                }}
              >
                {isVisible('sessionId') && (
                  <TableCell
                    className={cn(
                      'whitespace-nowrap font-medium',
                      isOpenable(session) && 'text-link',
                    )}
                  >
                    {session.id}
                  </TableCell>
                )}
                {isVisible('status') && (
                  <TableCell data-testid="row-click-target">
                    <Badge variant={operatorSessionTone(session)}>
                      {operatorSessionLabel(t, session)}
                    </Badge>
                    {session.manualBilling === true && (
                      <Badge variant="warning" className="ml-2">
                        {t('sessions.manualBilling')}
                      </Badge>
                    )}
                    {session.checkBilling === true && (
                      <Badge variant="warning" className="ml-2">
                        {t('sessions.checkBilling.badge')}
                      </Badge>
                    )}
                  </TableCell>
                )}
                {isVisible('stationName') && (
                  <TableCell className="whitespace-nowrap">
                    <SessionChargingPointCell
                      session={session}
                      hideSiteName={hideSiteName}
                      hideStationName={hideStationName}
                      linkStation={linkEntities}
                      compact={compact}
                    />
                  </TableCell>
                )}
                {!hideDriverName && isVisible('driverName') && (
                  <TableCell className="whitespace-nowrap">
                    {session.freeVend === true ? (
                      <span className="text-muted-foreground">{t('sessions.freeVend')}</span>
                    ) : session.driverName != null &&
                      (!linkEntities || session.driverId == null) ? (
                      session.driverName
                    ) : session.driverName != null ? (
                      <EntityLink
                        to={`/drivers/${session.driverId ?? ''}`}
                        className="text-link hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                        }}
                      >
                        {session.driverName}
                      </EntityLink>
                    ) : (
                      t('common.na')
                    )}
                  </TableCell>
                )}
                {isVisible('energy') && (
                  <TableCell className="text-right">
                    {session.energyDeliveredWh != null
                      ? t('sessions.energyKwh', {
                          value: formatNumber(session.energyDeliveredWh / 1000, 2),
                        })
                      : '-'}
                  </TableCell>
                )}
                {isVisible('cost') && (
                  <TableCell className="text-right">{formatCost(session, t)}</TableCell>
                )}
                {isVisible('started') && (
                  <TableCell>
                    {session.startedAt != null
                      ? formatDateTime(session.startedAt, session.siteTimezone ?? timezone)
                      : '-'}
                  </TableCell>
                )}
                {isVisible('duration') && (
                  <TableCell>{formatDuration(session.startedAt, session.endedAt)}</TableCell>
                )}
                {isVisible('vehicle') && (
                  <TableCell className="whitespace-nowrap">
                    <SessionVehicleCell session={session} />
                  </TableCell>
                )}
                {isVisible('guestSession') && (
                  <TableCell>
                    {session.isGuestSession === true ? (
                      <Badge variant="info">{t('common.yes')}</Badge>
                    ) : (
                      <span className="text-muted-foreground">{t('common.no')}</span>
                    )}
                  </TableCell>
                )}
                {isVisible('co2Avoided') && (
                  <TableCell className="text-right">
                    {session.co2AvoidedKg != null ? (
                      <span className="text-success">
                        {t('sessions.co2Kg', {
                          value: formatNumber(parseFloat(String(session.co2AvoidedKg)), 2),
                        })}
                      </span>
                    ) : (
                      t('common.na')
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
            {!isLoading && !isError && sessions?.length === 0 && (
              <TableStateRow colSpan={colCount}>
                <EmptyState>{emptyMessage ?? t('sessions.noSessionsFound')}</EmptyState>
              </TableStateRow>
            )}
          </TableBody>
        </Table>
      </div>
    </>
  );
});
