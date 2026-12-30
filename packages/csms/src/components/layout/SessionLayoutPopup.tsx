// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The active session of a charging station on the 3D site layout, opened from
// the driver avatar above the car. Same frame and focus rules as the station
// popup (StationLayoutPopup.tsx); the view places it beside the avatar
// (layout-popup-position.ts). The layout query refreshes on every session and
// meter value event, so energy and cost follow live; the duration ticks here.

import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { EntityLink } from '@/components/entity-link';
import { useTranslation } from 'react-i18next';
import { buttonVariants } from '@/components/ui/button';
import { AccountAvatar } from '@/components/AccountAvatar';
import { cn } from '@/lib/utils';
import {
  formatCents,
  formatDuration,
  formatEnergy,
  formatNumber,
  formatPercentFixed,
} from '@/lib/formatting';
import type { LayoutSession } from './StationCard';
import type { DepartureReadinessReason } from '../fleet/departure-types';
import { departureLabel } from './layout-departure';
import { formatDepotDateTime, formatDepotTime } from '@/lib/depot-time';
import { CloseIconButton } from '@/components/close-icon-button';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';

/** "First Last" split for the initials of an avatar without a picture. */
export function splitDriverName(name: string | null): {
  first: string | null;
  last: string | null;
} {
  if (name == null || name.trim() === '') return { first: null, last: null };
  const parts = name.trim().split(/\s+/);
  return {
    first: parts[0] ?? null,
    last: parts.length > 1 ? (parts[parts.length - 1] ?? null) : null,
  };
}

/** The current time, refreshed every 30 seconds while the popup shows. */
function useNow(intervalMs: number): string {
  const [now, setNow] = useState(() => new Date().toISOString());
  useEffect(() => {
    const id = window.setInterval(() => {
      setNow(new Date().toISOString());
    }, intervalMs);
    return () => {
      window.clearInterval(id);
    };
  }, [intervalMs]);
  return now;
}

interface SessionLayoutPopupProps {
  session: LayoutSession;
  /** The OCPP station id shown on the popup. */
  stationLabel: string;
  /** Internal station id, for the station link. */
  stationId: string;
  /** The replayed moment (ISO 8601); absent live. */
  replayedAt?: string | undefined;
  onClose: () => void;
}

export const SessionLayoutPopup = forwardRef<HTMLDivElement, SessionLayoutPopupProps>(
  function SessionLayoutPopup({ session, stationLabel, stationId, replayedAt, onClose }, ref) {
    const { t } = useTranslation();
    const closeRef = useRef<HTMLButtonElement>(null);
    const onCloseRef = useRef(onClose);
    const clock = useNow(30_000);
    // On a replayed day the session has run up to the moment shown, not up to today.
    const now = replayedAt ?? clock;
    // Before the browser paints: an Escape right after the window shows already closes it.
    useLayoutEffect(() => {
      onCloseRef.current = onClose;
    }, [onClose]);
    useLayoutEffect(() => {
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') onCloseRef.current();
      };
      window.addEventListener('keydown', onKey);
      return () => {
        window.removeEventListener('keydown', onKey);
      };
    }, []);

    useEffect(() => {
      const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      closeRef.current?.focus({ preventScroll: true });
      return () => {
        if (opener?.isConnected === true) opener.focus({ preventScroll: true });
      };
    }, []);

    const driver = session.driver;
    const names = splitDriverName(driver?.name ?? null);
    const departure = session.departure ?? null;
    // Predicted Ready and Reason show only while the depot plan runs.
    const planned = departure?.readiness != null;
    const label = departure != null ? departureLabel(departure, t) : null;
    const title = driver?.name ?? t('sites.layoutView.sessionTitle');
    return (
      <div
        ref={ref}
        role="dialog"
        aria-label={t('sites.layoutView.sessionDetailsLabel', { id: stationLabel })}
        data-testid="session-layout-popup"
        className="absolute z-[1000] max-h-[calc(100%-24px)] w-[280px] max-w-[calc(100%-24px)] overflow-y-auto overscroll-contain rounded-lg border bg-card p-4 text-card-foreground shadow-lg"
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {driver != null && (
              <AccountAvatar
                avatar={driver.avatar}
                firstName={names.first}
                lastName={names.last}
                size="md"
              />
            )}
            <div className="min-w-0">
              <h3 className="truncate text-base font-semibold">{title}</h3>
              <p className="text-xs text-muted-foreground">
                {t(
                  replayedAt != null
                    ? 'sites.layoutView.sessionActiveReplay'
                    : 'sites.layoutView.sessionActive',
                )}
              </p>
            </div>
          </div>
          <CloseIconButton ref={closeRef} title={t('common.close')} size="sm" onClick={onClose} />
        </div>
        <DescriptionList layout="rows" className="my-3">
          <DescriptionItem
            label={t('sites.layoutView.sessionEnergy')}
            align="end"
            valueTestId="session-popup-energy"
          >
            {formatEnergy(session.energyDeliveredWh)}
          </DescriptionItem>
          <DescriptionItem
            label={t('sites.layoutView.sessionCost')}
            align="end"
            valueTestId="session-popup-cost"
          >
            {session.currentCostCents != null
              ? formatCents(session.currentCostCents, session.currency)
              : '-'}
          </DescriptionItem>
          <DescriptionItem label={t('sites.layoutView.sessionDuration')} align="end">
            {formatDuration(session.startedAt, now)}
          </DescriptionItem>
          <DescriptionItem label={t('sites.layoutView.sessionStation')} align="end">
            <EntityLink to={`/stations/${stationId}`} className="text-link hover:underline">
              {stationLabel}
            </EntityLink>
          </DescriptionItem>
          {departure != null && (
            <>
              <DescriptionItem
                label={t('fleets.departures.departure')}
                align="end"
                valueTestId="session-popup-departure"
              >
                {departure.departureAt == null
                  ? t('fleets.departures.asSoonAsPossible')
                  : formatDepotDateTime(departure.departureAt, departure.timezone)}
              </DescriptionItem>
              <DescriptionItem label={t('fleets.departures.target')} align="end">
                {departure.targetKwh != null
                  ? `${formatNumber(departure.targetKwh, 1)} kWh`
                  : formatPercentFixed(departure.targetSocPercent ?? 0, 0)}
              </DescriptionItem>
              <DescriptionItem label={t('fleets.departures.delivered')} align="end">
                {`${formatNumber(departure.deliveredKwh ?? 0, 1)} kWh`}
              </DescriptionItem>
              {planned && (
                <>
                  <DescriptionItem
                    label={t('fleets.departures.predictedReady')}
                    align="end"
                    valueTestId="session-popup-predicted-ready"
                  >
                    {departure.predictedReadyAt != null
                      ? formatDepotTime(departure.predictedReadyAt, departure.timezone)
                      : '-'}
                  </DescriptionItem>
                  <DescriptionItem
                    label={t('fleets.departures.state')}
                    align="end"
                    valueTestId="session-popup-state"
                  >
                    <span style={label?.color != null ? { color: label.color } : undefined}>
                      {label?.state ?? '-'}
                    </span>
                  </DescriptionItem>
                  <DescriptionItem
                    label={t('fleets.departures.reason')}
                    align="end"
                    valueTestId="session-popup-reason"
                  >
                    {departure.reason != null
                      ? t(
                          `fleets.departures.reasons.${departure.reason as DepartureReadinessReason}`,
                        )
                      : '-'}
                  </DescriptionItem>
                </>
              )}
            </>
          )}
        </DescriptionList>
        <div className="grid gap-2">
          <EntityLink
            fallback={null}
            to={`/sessions/${session.id}`}
            className={cn(buttonVariants({ variant: 'outline' }), 'w-full')}
          >
            {t('sites.layoutView.openSession')}
          </EntityLink>
          {driver != null && (
            <EntityLink
              fallback={null}
              to={`/drivers/${driver.id}`}
              className={cn(buttonVariants({ variant: 'outline' }), 'w-full')}
            >
              {t('sites.layoutView.openDriver')}
            </EntityLink>
          )}
        </div>
      </div>
    );
  },
);
