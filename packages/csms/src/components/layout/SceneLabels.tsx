// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// Everything written over the 3D site: the state marker and driver avatar of each
// station, the labels of the power equipment and signs (hover or tap) and the
// station tooltip. The frame loop puts each one at its place (`placeOverhead`).

import { useTranslation } from 'react-i18next';
import { EntityLink } from '@/components/entity-link';
import { type SiteRegion } from '@evtivity/lib/site-region';
import { Sparkles, User } from 'lucide-react';
import {
  stationDisplayState,
  stationStateLabelKey,
  stationStateTextColor,
} from '@/lib/station-display-state';
import { formatNumber } from '@/lib/formatting';
import { PowerBar } from '@/components/load-management/PowerBar';
import type { LayoutStation } from './StationCard';
import { virtualSignOf } from './site-layout-grid';
import { evsePlateLabel } from './site-layout-evse-lamp';
import { loadPercent, loadLevel, type FlowLoad } from './site-layout-links';
import { AccountAvatar } from '@/components/AccountAvatar';
import type { LayoutInsight } from './site-layout-data';
import { splitDriverName } from './SessionLayoutPopup';
import { otherStallSessions, stallAvatarKey } from './site-layout-stall-avatars';
import { departureLabel } from './layout-departure';
import { unitPlateEvseList } from './regions/generic/site-layout-model-unit-plate';
import { layoutChargerName } from './site-layout-units';
import { cn } from '@/lib/utils';
import { ConnectionBadge, StationStateIcon } from './StationStateIcon';
import type { SiteSceneView } from './use-site-scene-view';
import {
  OVERHEAD_BADGE_BACKGROUND,
  OVERHEAD_HIT_AREA,
  OVERHEAD_ICON_SHADOW,
  keepElement,
  linkLabelText,
  virtualSignTooltip,
  type Overhead,
} from './site-layout-overhead';

/** The live draw of a panel against its limit in its label: the shared load bar. */
function PanelLoadBar({ load }: { load: FlowLoad }): React.JSX.Element {
  const { t } = useTranslation();
  const level = loadLevel(load.drawKw, load.limitKw);
  const limitKw = load.limitKw ?? 0;
  const pct = limitKw > 0 ? Math.min(100, Math.round((load.drawKw / limitKw) * 100)) : 0;
  return (
    <div
      className="mt-1 w-44"
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
      aria-label={t('sites.layoutView.panelLoad', {
        draw: formatNumber(load.drawKw, 1),
        limit: load.limitKw != null ? formatNumber(load.limitKw, 1) : '-',
      })}
      data-level={level}
      data-testid="panel-load-bar"
    >
      <PowerBar currentKw={load.drawKw} limitKw={limitKw} maxKw={limitKw} showFigures={false} />
    </div>
  );
}

/** One avatar over a car: its key, the station and the session it stands for. */
export interface SceneAvatar {
  key: string;
  station: LayoutStation;
  session: LayoutStation['session'] | null;
  /** The station's own session, not another stall's. */
  own: boolean;
}

/**
 * One avatar per charging driver: the station's session, and on a charger
 * serving two or more stalls each other stall's own session (case A).
 */
export function sceneAvatars(stations: readonly LayoutStation[]): SceneAvatar[] {
  return stations
    .filter((s) => stationDisplayState(s) === 'charging')
    .flatMap((s) => [
      { key: s.id, station: s, session: s.session ?? null, own: true },
      ...otherStallSessions(s).map(({ stall, session }) => ({
        key: stallAvatarKey(s.id, stall),
        station: s,
        session,
        own: false,
      })),
    ]);
}

interface SceneLabelsProps {
  /** Where the elements are kept for the frame loop. */
  overhead: Overhead;
  view: SiteSceneView;
  region: SiteRegion;
  loadManaged: boolean;
  stationMarkers: boolean;
  /** The open AI insights by station; absent while replaying (they are today's only). */
  insights: ReadonlyMap<string, readonly LayoutInsight[]> | undefined;
  avatars: readonly SceneAvatar[];
  hoveredId: string | null;
  selectedId: string | null;
  onHover: (stationId: string | null) => void;
  /** A click on a state marker. */
  onStation: (stationId: string) => void;
  /** Enter or Space on a focused marker: the view centers the station. */
  onCenter: (stationId: string) => void;
  /** A click on a driver avatar, by its key. */
  onSession: (avatarKey: string) => void;
}

export function SceneLabels({
  overhead,
  view,
  region,
  loadManaged,
  stationMarkers,
  insights,
  avatars,
  hoveredId,
  selectedId,
  onHover,
  onStation,
  onCenter,
  onSession,
}: SceneLabelsProps): React.JSX.Element {
  const { t, i18n } = useTranslation();
  const {
    stations,
    links,
    flows,
    energyAssets,
    transformers,
    transformerLoadsById,
    connections,
    depot,
  } = view;
  return (
    <div className="pointer-events-none absolute inset-0">
      {links.labels.map((label) => (
        <div
          key={label.id}
          ref={keepElement(overhead.links, label.id)}
          data-testid={`site-layout-3d-link-${label.id}`}
          className={cn(
            'absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border px-1.5 py-0.5 text-[11px] font-medium tabular-nums shadow-xs',
            label.kind === 'station'
              ? 'border-primary/30 bg-card/85 text-muted-foreground'
              : 'border-primary/50 bg-card/90 text-foreground',
          )}
          style={{ left: 0, top: 0, visibility: 'hidden' }}
        >
          {linkLabelText(label)}
          {loadManaged &&
            label.kva !== undefined &&
            (() => {
              // A step-down transformer: its load against its capacity.
              const load = transformerLoadsById.get(label.id.slice('panel:'.length));
              const percent = load != null ? loadPercent(load.drawKw, load.capacityKw) : null;
              return percent != null ? (
                <span className="ml-1">· {t('sites.layoutView.transformerLoad', { percent })}</span>
              ) : null;
            })()}
          {label.kind === 'panel' &&
            (() => {
              const load = flows?.loads.get(label.id.slice('panel:'.length));
              return load != null ? <PanelLoadBar load={load} /> : null;
            })()}
        </div>
      ))}
      {energyAssets.map((a) => (
        <div
          key={a.id}
          ref={keepElement(overhead.energy, a.id)}
          data-testid={`site-layout-3d-energy-${a.id}`}
          className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border bg-card px-2 py-0.5 text-xs font-semibold shadow-xs"
          style={{ left: 0, top: 0, visibility: 'hidden' }}
        >
          {a.name}
          {a.type === 'battery' && a.capacityKwh != null && (
            <span className="ml-1 font-normal text-muted-foreground tabular-nums">
              · {formatNumber(a.capacityKwh, 0)} kWh
            </span>
          )}
          {a.type === 'solar' && a.capacityKwp != null && (
            <span className="ml-1 font-normal text-muted-foreground tabular-nums">
              · {formatNumber(a.capacityKwp, 0)} kWp
            </span>
          )}
          {loadManaged &&
            (() => {
              // The supply it counts as now: its credit with a fresh reading, none otherwise.
              const conn = connections.get(a.id);
              if (conn == null) return null;
              return (
                <span
                  className="ml-1 font-normal text-muted-foreground tabular-nums"
                  data-testid={`site-layout-3d-energy-credit-${a.id}`}
                >
                  ·{' '}
                  {conn.state === 'fresh'
                    ? t('sites.layoutView.supplyCredit', { kw: formatNumber(conn.creditKw, 1) })
                    : t('sites.layoutView.supplyNoReading')}
                </span>
              );
            })()}
        </div>
      ))}
      {stations.flatMap((s) =>
        s.evses.length < 2
          ? []
          : [...s.evses]
              .sort((a, b) => a.evseId - b.evseId)
              .map((e, index) => {
                const key = `${s.id}:${String(index)}`;
                return (
                  <div
                    key={`evse-${key}`}
                    ref={keepElement(overhead.evsePlates, key)}
                    role="tooltip"
                    data-testid={`site-layout-3d-evse-plate-${key}`}
                    className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border bg-card px-2 py-0.5 text-xs font-semibold shadow-xs"
                    style={{ left: 0, top: 0, visibility: 'hidden' }}
                  >
                    {evsePlateLabel(t, i18n.language, e)}
                  </div>
                );
              }),
      )}
      {stations.flatMap((s) => {
        const unit = s.unitCharger;
        if (unit?.number == null || unit.name == null) return [];
        return [
          <div
            key={`unit-plate-${s.id}`}
            ref={keepElement(overhead.unitPlates, s.id)}
            role="tooltip"
            data-testid={`site-layout-3d-unit-plate-${s.id}`}
            className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border bg-card px-2 py-0.5 text-xs font-semibold shadow-xs"
            style={{ left: 0, top: 0, visibility: 'hidden' }}
          >
            {t('layout.units.plateLabel', {
              unit: unit.name,
              evses: unitPlateEvseList(
                s.evses.map((e) => e.evseId),
                t('layout.units.and'),
              ),
            })}
          </div>,
        ];
      })}
      {region === 'de' &&
        stations.map((s) => (
          <div
            key={`parking-sign-${s.id}`}
            ref={keepElement(overhead.parkingSigns, s.id)}
            role="tooltip"
            data-testid={`site-layout-3d-parking-sign-${s.id}`}
            className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border bg-card px-2 py-0.5 text-xs font-semibold shadow-xs"
            style={{ left: 0, top: 0, visibility: 'hidden' }}
          >
            {t('sites.layoutSigns.de.parkingWhileCharging')}
          </div>
        ))}
      {stations.map((s) => {
        const sign = virtualSignOf(stationDisplayState(s));
        if (sign == null) return null;
        return (
          <div
            key={`virtual-${s.id}`}
            ref={keepElement(overhead.virtualSigns, s.id)}
            role="tooltip"
            data-testid={`site-layout-3d-virtual-sign-${s.id}`}
            className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border bg-card px-2 py-0.5 text-xs font-semibold shadow-xs"
            style={{ left: 0, top: 0, visibility: 'hidden' }}
          >
            {virtualSignTooltip(
              t,
              sign,
              layoutChargerName(s, t),
              sign === 'reserved' ? s.reservation : s.maintenanceWindow,
              i18n.language,
            )}
          </div>
        );
      })}
      {transformers.map((tr) => (
        <div
          key={tr.id}
          ref={keepElement(overhead.transformers, tr.id)}
          data-testid={`site-layout-3d-transformer-${tr.id}`}
          className="absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-md border bg-card px-2 py-0.5 text-xs font-semibold shadow-xs"
          style={{ left: 0, top: 0, visibility: 'hidden' }}
        >
          {tr.name}
          {tr.ratedKva != null && (
            <span className="ml-1 font-normal text-muted-foreground tabular-nums">
              · {formatNumber(tr.ratedKva, Number.isInteger(tr.ratedKva) ? 0 : 1)} kVA
            </span>
          )}
          {loadManaged &&
            (() => {
              // Its load against its capacity (kVA times power factor and loading limit).
              const load = transformerLoadsById.get(tr.id);
              const percent =
                load != null
                  ? loadPercent(load.drawKw, tr.maxContinuousKw ?? load.capacityKw)
                  : null;
              return percent != null ? (
                <span
                  className="ml-1 font-normal text-muted-foreground tabular-nums"
                  data-testid={`site-layout-3d-transformer-load-${tr.id}`}
                >
                  · {t('sites.layoutView.transformerLoad', { percent })}
                </span>
              ) : null;
            })()}
        </div>
      ))}
      {(stationMarkers ? stations : []).map((s) => {
        const state = stationDisplayState(s);
        const stateLabel = t(stationStateLabelKey(state));
        return (
          <div
            key={s.id}
            ref={keepElement(overhead.markers, s.id)}
            data-testid={`site-layout-3d-station-${s.id}`}
            className="absolute flex -translate-x-1/2 -translate-y-full items-center gap-1 whitespace-nowrap text-xs font-semibold"
            style={{ left: 0, top: 0, visibility: 'hidden' }}
          >
            {/* The state marker opens the details: keyboard access to every station. */}
            <button
              type="button"
              ref={keepElement(overhead.chips, s.id)}
              data-testid={`site-layout-3d-marker-${s.id}`}
              data-state={state}
              // The icon in its state color on a solid white round background, no
              // border or ring (OVERHEAD_BADGE_BACKGROUND); 24 px up close, scaled
              // with the camera distance down to 14 px (OVERHEAD_BADGE).
              className={cn(
                'flex h-6 w-6 items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                OVERHEAD_BADGE_BACKGROUND,
                OVERHEAD_ICON_SHADOW,
                OVERHEAD_HIT_AREA,
                'pointer-events-auto',
              )}
              aria-label={t('sites.layoutView.stateDetailsLabel', {
                id: layoutChargerName(s, t),
                state: stateLabel,
              })}
              onPointerEnter={(e) => {
                if (e.pointerType === 'touch') return;
                onHover(s.id);
              }}
              onPointerLeave={() => {
                if (overhead.hovered === s.id) onHover(null);
              }}
              onClick={(e) => {
                onStation(s.id);
                // Enter or Space on the focused marker (a click with no pointer) centers the station.
                if (e.detail === 0) onCenter(s.id);
              }}
            >
              <StationStateIcon state={state} decorative className="h-5 w-5" />
            </button>
            {(insights?.get(s.id) ?? []).slice(0, 1).map((insight) => (
              <EntityLink
                fallback={null}
                key={insight.id}
                to={insight.path}
                data-testid={`site-layout-3d-insight-${s.id}`}
                title={insight.headline}
                aria-label={t('sites.layoutView.insightMarker', {
                  id: layoutChargerName(s, t),
                  headline: insight.headline,
                })}
                className="pointer-events-auto inline-flex h-5 w-5 items-center justify-center rounded-full border border-link/40 bg-card text-link shadow-xs"
              >
                <Sparkles className="h-3 w-3" aria-hidden="true" />
              </EntityLink>
            ))}
          </div>
        );
      })}
      {(() => {
        // The tooltip of the station under a mouse or pen pointer: its ID and state.
        const hovered = hoveredId != null ? stations.find((s) => s.id === hoveredId) : undefined;
        if (hovered == null || hovered.id === selectedId) return null;
        const state = stationDisplayState(hovered);
        return (
          <div
            ref={(el) => {
              overhead.tooltip = el;
            }}
            role="tooltip"
            data-testid="site-layout-3d-tooltip"
            className="absolute z-10 flex -translate-x-1/2 -translate-y-full items-center gap-1 whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-xs font-semibold text-popover-foreground shadow-md"
            style={{ left: 0, top: 0, visibility: 'hidden' }}
          >
            <span>{layoutChargerName(hovered, t)}</span>
            <span aria-hidden="true" className="text-muted-foreground">
              ·
            </span>
            <span data-state={state} style={{ color: stationStateTextColor(state) }}>
              {t(stationStateLabelKey(state))}
            </span>
            <ConnectionBadge station={hovered} />
          </div>
        );
      })()}
      {avatars.map(({ key, station: s, session, own }) => {
        const driver = session?.driver ?? null;
        const names = splitDriverName(driver?.name ?? null);
        // A depot shows the departure the parked vehicle charges for above it.
        const departure = own && depot && s.session?.departure != null ? s.session.departure : null;
        const label = departure != null ? departureLabel(departure, t) : null;
        return (
          <div
            key={`avatar-${key}`}
            ref={keepElement(overhead.avatars, key)}
            data-testid={`site-layout-3d-avatar-${key}`}
            className="absolute flex -translate-x-1/2 -translate-y-full flex-col items-center gap-1"
            style={{ left: 0, top: 0, visibility: 'hidden' }}
          >
            {label != null && (
              <span
                data-testid={`site-layout-3d-departure-${s.id}`}
                className="flex flex-col items-center whitespace-nowrap rounded-md border bg-card px-2 py-0.5 text-xs leading-tight text-card-foreground shadow-xs"
              >
                <span className="font-medium">{label.departs}</span>
                {label.state != null && label.color != null && (
                  <span
                    className="font-medium"
                    style={{ color: label.color }}
                    data-testid={`site-layout-3d-departure-state-${s.id}`}
                  >
                    {label.state}
                  </span>
                )}
              </span>
            )}
            {session == null ? (
              // Without sessions:read: a plain marker, no session or driver data.
              <span
                aria-hidden="true"
                className={cn(
                  'flex h-7 w-7 items-center justify-center text-neutral-500',
                  OVERHEAD_BADGE_BACKGROUND,
                  OVERHEAD_ICON_SHADOW,
                )}
              >
                <User className="h-5 w-5" />
              </span>
            ) : (
              <button
                type="button"
                // The round picture on a solid white round background, no border or
                // ring; 28 px up close, scaled down to 16 px (OVERHEAD_BADGE).
                className={cn(
                  'flex h-7 w-7 items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  OVERHEAD_BADGE_BACKGROUND,
                  OVERHEAD_ICON_SHADOW,
                  OVERHEAD_HIT_AREA,
                  'pointer-events-auto',
                )}
                aria-label={
                  driver?.name != null
                    ? t('sites.layoutView.sessionOfDriver', {
                        id: layoutChargerName(s, t),
                        name: driver.name,
                      })
                    : t('sites.layoutView.sessionDetailsLabel', { id: layoutChargerName(s, t) })
                }
                onClick={() => {
                  onSession(key);
                }}
              >
                {driver != null ? (
                  <AccountAvatar
                    avatar={driver.avatar}
                    firstName={names.first}
                    lastName={names.last}
                    size="sm"
                    className="h-6 w-6"
                  />
                ) : (
                  <span className="flex h-6 w-6 items-center justify-center text-neutral-500">
                    <User className="h-5 w-5" aria-hidden="true" />
                  </span>
                )}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
