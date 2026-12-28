// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import type { LoadAllocationStrategy } from '@evtivity/load-rules/load-allocation';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatNumber } from '@/lib/formatting';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { PowerBar } from './PowerBar';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import { CardSection } from '@/components/ui/card-section';

export interface LiveSession {
  sessionId: string;
  evseNumber: number;
  startedAt: string;
  drawKw: number | null;
  paused: boolean;
  /** At 0 A until the stations on its supply confirm their limits. */
  waiting?: boolean;
  /** Until when the pause holds even with room again; null once it may lift. */
  pauseHeldUntil?: string | null;
  /** Only with pricing:read. */
  tariff?: { id: string; name: string; loadPriority: number; maxCurrentA: number | null } | null;
  /** Only with drivers:read. */
  driver?: { id: string; name: string | null } | null;
}

export interface LiveStation {
  id: string;
  stationId: string;
  isOnline: boolean;
  hasActiveSession: boolean;
  currentDrawKw: number;
  allocatedLimitKw: number | null;
  maxPowerKw: number;
  /** The station maximum with each unit box held to its budget, as the station pane shows it. */
  stationMaxKw?: number | null;
  loadPriority: number;
  allocationLimitedBy?: string | null;
  evseLimits?: ReadonlyArray<{
    evseNumber: number;
    limitA: number | null;
    limitKw: number | null;
    reason?: string | null;
  }>;
  /** Only with sessions:read. */
  sessions?: LiveSession[];
}

const STRATEGY_LABELS = {
  equal_share: 'loadManagement.equalShare',
  priority_based: 'loadManagement.priorityBased',
  departure_aware: 'loadManagement.departureAware',
} as const satisfies Record<LoadAllocationStrategy, string>;

/**
 * The Station Live View tab: one card per station with a charging session, read
 * only; the Electrical Infrastructure tab stays the place that edits a station.
 */
export function StationLiveView({
  stations,
  strategy,
}: {
  stations: readonly LiveStation[];
  strategy: LoadAllocationStrategy | null;
}): React.JSX.Element {
  const { t } = useTranslation();
  const active = stations
    .filter((s) => s.hasActiveSession)
    .sort((a, b) => a.stationId.localeCompare(b.stationId, undefined, { numeric: true }));
  return (
    <TabPanel
      title={t('loadManagement.tabs.live')}
      data-testid="station-live-view"
      isEmpty={active.length === 0}
      emptyMessage={t('loadManagement.live.noActive')}
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t('loadManagement.live.description')}
          {strategy != null && (
            <>
              {' '}
              <Badge variant="outline">{t(STRATEGY_LABELS[strategy])}</Badge>
            </>
          )}
        </p>
        {active.map((station) => (
          <StationLiveCard
            key={station.id}
            station={station}
            showPriority={strategy === 'priority_based'}
          />
        ))}
      </div>
    </TabPanel>
  );
}

function StationLiveCard({
  station,
  showPriority,
}: {
  station: LiveStation;
  showPriority: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const limits = new Map((station.evseLimits ?? []).map((l) => [l.evseNumber, l]));
  const sessions = station.sessions ?? [];
  const showTariff = sessions.some((s) => s.tariff !== undefined);
  const showDriver = sessions.some((s) => s.driver !== undefined);
  return (
    <CardSection
      as="section"
      className="space-y-3"
      data-testid={`live-station-${station.stationId}`}
      aria-label={station.stationId}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold">{station.stationId}</h3>
        <StationOnlineBadge isOnline={station.isOnline} />
        {showPriority && (
          <Badge variant="secondary">
            {t('loadManagement.live.stationPriority', { priority: station.loadPriority })}
          </Badge>
        )}
        {station.allocationLimitedBy != null && (
          <span className="text-sm text-muted-foreground">
            {t('loadManagement.live.heldBy', {
              reason: t(`loadManagement.reasons.${station.allocationLimitedBy}`, {
                defaultValue: station.allocationLimitedBy,
              }),
            })}
          </span>
        )}
      </div>
      <PowerBar
        currentKw={station.currentDrawKw}
        limitKw={station.allocatedLimitKw}
        maxKw={station.stationMaxKw ?? station.maxPowerKw}
      />
      {sessions.length > 0 && (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('loadManagement.live.evse')}</TableHead>
                <TableHead className="text-right">{t('loadManagement.live.draw')}</TableHead>
                <TableHead className="text-right">{t('loadManagement.live.limit')}</TableHead>
                <TableHead>{t('loadManagement.live.reason')}</TableHead>
                {showTariff && <TableHead>{t('loadManagement.live.tariff')}</TableHead>}
                {showDriver && <TableHead>{t('loadManagement.live.driver')}</TableHead>}
                <TableHead>{t('loadManagement.live.started')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.map((s) => {
                const limit = limits.get(s.evseNumber);
                return (
                  <TableRow key={s.sessionId} data-testid={`live-session-${s.sessionId}`}>
                    <TableCell>
                      <span className="flex flex-wrap items-center gap-2">
                        {s.evseNumber}
                        {s.paused && (
                          <Badge variant="warning">{t('loadManagement.live.paused')}</Badge>
                        )}
                        {s.waiting === true && (
                          <Badge variant="secondary">{t('loadManagement.live.waiting')}</Badge>
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      {s.drawKw != null ? `${formatNumber(s.drawKw, 1)} kW` : t('common.na')}
                    </TableCell>
                    <TableCell className="text-right">
                      {limit == null
                        ? t('common.na')
                        : limit.limitA != null
                          ? `${formatNumber(limit.limitA, 1)} A`
                          : limit.limitKw != null
                            ? `${formatNumber(limit.limitKw, 1)} kW`
                            : t('common.na')}
                    </TableCell>
                    <TableCell>
                      {limit?.reason != null
                        ? t(`loadManagement.reasons.${limit.reason}`, {
                            defaultValue: limit.reason,
                          })
                        : t('common.na')}
                    </TableCell>
                    {showTariff && (
                      <TableCell>
                        {s.tariff == null ? (
                          t('common.na')
                        ) : (
                          <span className="flex flex-col">
                            <span>{s.tariff.name}</span>
                            <span className="text-xs text-muted-foreground">
                              {t('loadManagement.live.tariffPriority', {
                                priority: s.tariff.loadPriority,
                              })}
                              {s.tariff.maxCurrentA != null &&
                                ` · ${t('loadManagement.live.tariffMaxCurrent', {
                                  current: formatNumber(s.tariff.maxCurrentA, 1),
                                })}`}
                            </span>
                          </span>
                        )}
                      </TableCell>
                    )}
                    {showDriver && (
                      <TableCell>
                        {s.driver == null ? (
                          t('common.na')
                        ) : (
                          <EntityLink
                            to={`/drivers/${s.driver.id}`}
                            className="text-link hover:underline"
                          >
                            {s.driver.name ?? t('common.unnamedDriver')}
                          </EntityLink>
                        )}
                      </TableCell>
                    )}
                    <TableCell>{formatDateTime(s.startedAt, timezone)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      {sessions
        .filter((s) => s.paused || s.waiting === true)
        .map((s) => (
          <p
            key={s.sessionId}
            className="text-sm text-muted-foreground"
            data-testid={`live-pause-${s.sessionId}`}
          >
            {t('loadManagement.live.pausedEvse', { evse: s.evseNumber })}{' '}
            {!s.paused
              ? t('loadManagement.live.waitingForLimits')
              : s.pauseHeldUntil != null
                ? t('loadManagement.live.pausedUntil', {
                    time: formatDateTime(s.pauseHeldUntil, timezone),
                  })
                : t('loadManagement.live.pausedForRoom')}
          </p>
        ))}
    </CardSection>
  );
}
