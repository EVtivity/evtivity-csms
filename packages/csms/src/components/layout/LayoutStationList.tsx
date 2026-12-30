// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

// The site summary chip and the accessible station list of the 3D site
// layout. The chip counts the stations that need attention or are busy
// ("2 Faulted · 1 Offline · 5 Charging"); each count is a button that turns
// the view to the next station in that state. The list shows the same data
// as the scene (station, state, power, session) as plain buttons for the
// keyboard and screen readers; choosing one turns the view to the station
// and opens its popup.

import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatEnergy, formatNumber } from '@/lib/formatting';
import {
  stationDisplayState,
  stationStateCountKey,
  stationStateLabelKey,
  stationStateTextColor,
  type StationDisplayState,
} from '@evtivity/lib/charger-status';
import { cn } from '@/lib/utils';
import { SearchInput } from '@/components/search-input';
import { LAYOUT_CHIP_FRAME_CLASS, LAYOUT_CHIP_ITEM_CLASS } from './layout-chip';
import type { LayoutStation } from './StationCard';
import { layoutChargerName } from './site-layout-units';

/** The states the summary counts, in this order. */
export const SUMMARY_STATES = [
  'faulted',
  'offline',
  'charging',
] as const satisfies readonly StationDisplayState[];
export type SummaryState = (typeof SUMMARY_STATES)[number];

/** How many stations are in each summary state; states without one are left out. */
export function layoutSummary(
  stations: readonly LayoutStation[],
): Array<{ state: SummaryState; count: number }> {
  const counts = new Map<SummaryState, number>();
  for (const s of stations) {
    const state = stationDisplayState(s);
    if ((SUMMARY_STATES as readonly string[]).includes(state)) {
      counts.set(state as SummaryState, (counts.get(state as SummaryState) ?? 0) + 1);
    }
  }
  return SUMMARY_STATES.flatMap((state) => {
    const count = counts.get(state) ?? 0;
    return count > 0 ? [{ state, count }] : [];
  });
}

/** The station after `currentId` in `state` (in list order, wrapping), or the first one. */
export function nextStationInState(
  stations: readonly LayoutStation[],
  state: StationDisplayState,
  currentId: string | null,
): string | null {
  const ids = stations.filter((s) => stationDisplayState(s) === state).map((s) => s.id);
  if (ids.length === 0) return null;
  const at = currentId == null ? -1 : ids.indexOf(currentId);
  return ids[(at + 1) % ids.length] ?? null;
}

/** Energy of the station's active session(s), from the connectors, or null. */
function stationEnergyWh(station: LayoutStation): number | null {
  let total: number | null = null;
  for (const evse of station.evses) {
    for (const conn of evse.connectors) {
      if (conn.energyDeliveredWh != null) total = (total ?? 0) + conn.energyDeliveredWh;
    }
  }
  return total;
}

interface SummaryChipProps {
  stations: readonly LayoutStation[];
  onFocusState: (state: SummaryState) => void;
}

export function LayoutSummaryChip({
  stations,
  onFocusState,
}: SummaryChipProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const summary = layoutSummary(stations);
  if (summary.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={t('sites.layoutView.summaryLabel')}
      data-testid="site-layout-summary"
      className={cn(LAYOUT_CHIP_FRAME_CLASS, 'flex-wrap gap-x-1')}
    >
      {summary.map(({ state, count }, i) => (
        <span key={state} className="flex items-center">
          {i > 0 && (
            <span aria-hidden="true" className="px-0.5 text-muted-foreground">
              ·
            </span>
          )}
          <button
            type="button"
            data-testid={`site-layout-summary-${state}`}
            className={cn(
              LAYOUT_CHIP_ITEM_CLASS,
              'tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            )}
            style={{ color: stationStateTextColor(state) }}
            aria-label={t('sites.layoutView.summaryFocus', {
              stations: t(stationStateCountKey(state), { count }),
            })}
            onClick={() => {
              onFocusState(state);
            }}
          >
            {t(stationStateCountKey(state), { count })}
          </button>
        </span>
      ))}
    </div>
  );
}

interface StationListProps {
  stations: readonly LayoutStation[];
  currentDrawKw: (stationId: string) => number | undefined;
  selectedId: string | null;
  onSelect: (stationId: string) => void;
  /** After the station name (the designer's New mark). */
  badge?: ((station: LayoutStation) => React.ReactNode) | undefined;
  /** Beside the row, outside its button (the designer's style button). */
  action?: ((station: LayoutStation) => React.ReactNode) | undefined;
  className?: string | undefined;
}

/** From this many stations the list has a search field. */
const SEARCH_FROM = 8;

/**
 * The station list of the site layout (beside the 3D view, in the designer's
 * Browser, and in place of the view in a browser without 3D): one button per
 * station, Up and Down move between them, a search by name or state.
 */
export function LayoutStationList({
  stations,
  currentDrawKw,
  selectedId,
  onSelect,
  badge,
  action,
  className,
}: StationListProps): React.JSX.Element {
  const { t } = useTranslation();
  const listRef = useRef<HTMLUListElement>(null);
  const [search, setSearch] = useState('');
  const wanted = search.trim().toLowerCase();
  const shown =
    wanted === ''
      ? stations
      : stations.filter((s) =>
          [layoutChargerName(s, t), t(stationStateLabelKey(stationDisplayState(s)))].some((v) =>
            v.toLowerCase().includes(wanted),
          ),
        );

  function move(from: HTMLElement, step: number): void {
    const buttons = [
      ...(listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-station-row]') ?? []),
    ];
    const at = buttons.indexOf(from as HTMLButtonElement);
    const next = buttons[Math.min(buttons.length - 1, Math.max(0, at + step))];
    next?.focus();
  }

  return (
    <div className={cn('grid gap-2', className)}>
      {stations.length >= SEARCH_FROM && (
        <SearchInput
          value={search}
          onDebouncedChange={setSearch}
          placeholder={t('sites.layoutView.searchStations')}
          resultCount={shown.length}
          className="w-full"
        />
      )}
      {shown.length === 0 && (
        <p className="px-1 text-xs text-muted-foreground">
          {t(
            stations.length === 0 ? 'sites.noStationsAtSite' : 'sites.layoutView.noStationMatches',
          )}
        </p>
      )}
      <ul
        ref={listRef}
        aria-label={t('sites.layoutView.stationList')}
        data-testid="site-layout-station-list"
        className="grid gap-1"
      >
        {shown.map((s) => {
          const state = stationDisplayState(s);
          const stateLabel = t(stationStateLabelKey(state));
          const kw = currentDrawKw(s.id) ?? 0;
          const energy = s.session?.energyDeliveredWh ?? stationEnergyWh(s);
          const driver = s.session?.driver?.name ?? null;
          const sessionText =
            energy != null
              ? driver != null
                ? `${driver} · ${formatEnergy(energy)}`
                : formatEnergy(energy)
              : t('sites.layoutView.noSession');
          const power = `${formatNumber(kw, 1)} kW`;
          return (
            <li key={s.id} className="flex items-center gap-1">
              <button
                type="button"
                data-station-row
                data-testid={`site-layout-list-${s.id}`}
                aria-current={selectedId === s.id ? 'true' : undefined}
                aria-label={t('sites.layoutView.listItemLabel', {
                  id: layoutChargerName(s, t),
                  state: stateLabel,
                  power,
                  session: sessionText,
                })}
                className={cn(
                  'grid min-w-0 flex-1 gap-0.5 rounded-md pointer-coarse:min-h-11 border px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
                  selectedId === s.id ? 'border-primary bg-primary/5' : 'bg-card',
                )}
                onClick={() => {
                  onSelect(s.id);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    move(e.currentTarget, e.key === 'ArrowDown' ? 1 : -1);
                  }
                }}
              >
                <span className="flex min-w-0 items-baseline justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-semibold">{layoutChargerName(s, t)}</span>
                    {badge?.(s)}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{power}</span>
                </span>
                <span className="flex min-w-0 items-baseline justify-between gap-2">
                  <span className="shrink-0" style={{ color: stationStateTextColor(state) }}>
                    {stateLabel}
                  </span>
                  <span className="min-w-0 truncate text-muted-foreground">{sessionText}</span>
                </span>
              </button>
              {action?.(s)}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
