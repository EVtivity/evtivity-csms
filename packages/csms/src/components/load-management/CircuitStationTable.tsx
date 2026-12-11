// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { TreeNodeIcon } from './TreeNodeIcon';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { InfrastructureSelection } from './load-management-types';
import {
  evseDefaultsOnly,
  isEvseDefaultsMethod,
  type LoadLimitMethod,
} from '@evtivity/lib/load-allocation';
import type { StationLimitView } from './evse-limit-text';
import { Badge } from '@/components/ui/badge';
import { StationOnlineBadge } from '@/components/StationOnlineBadge';
import { StationStatusBadge } from '@/components/StationStatusBadge';
import {
  unitBudgetsQueryKey,
  type EvseLimitView,
  type UnitBudgetUnit,
} from './StationUnitBudgetRows';
import type { MaxPowerParts } from './station-formulas';
import type { StationLimitIssue } from '@evtivity/lib/station-limit-status';
import { stationLimitStatusLabel } from './StationLimitStatusBadge';
import {
  STATION_LIMIT_TONE_ICON_CLASS,
  STATION_LIMIT_TONE_SHAPE,
  stationLimitTone,
} from './station-limit-colors';

/** A station of the load management reply, as the circuit station rows show it. */
export interface CircuitStationStatus {
  id: string;
  stationId: string;
  currentDrawKw: number;
  allocatedLimitKw: number | null;
  /** The allocated value is power kept for the station as a fixed load, not a limit sent to it. */
  limitReserved?: boolean;
  maxPowerKw: number;
  /** The most the station can draw as load management counts it (unit budgets included). */
  stationMaxKw?: number;
  /** The parts `stationMaxKw` adds up, for its calculation tooltip. */
  maxPowerParts?: MaxPowerParts | null;
  /** What held `allocatedLimitKw` (a `LOAD_ALLOCATION_REASONS` value); null when not known. */
  allocationLimitedBy?: string | null;
  loadPriority?: number;
  loadMinPowerKw?: number | null;
  /** The station has a DC EVSE: only then can a minimum power be set. */
  minPowerApplies?: boolean;
  rateUnit?: 'A' | 'W';
  isOnline: boolean;
  hasActiveSession: boolean;
  balancingMode?: BalancingMode;
  /** How load management holds the station to its allocation; null: no pick, the Whole-Station Limit. */
  loadLimitMethod?: LoadLimitMethod | null;
  /** A unit of the station has a load budget: balanced per EVSE, it takes EVSE Default Limits only. */
  unitBoxBudgets?: boolean;
  /** The Charging Limit Check status of the method. */
  limitCheckStatus?: 'confirmed' | 'not_confirmed' | 'not_checked' | 'out_of_date' | 'failed';
  /** The method the newest check on the current firmware passed, so its option reads Confirmed. */
  limitCheckPassedMethod?: LoadLimitMethod;
  /** The station refused its station limit and waits for the refusal backoff. */
  limitRefusalBackoff?: boolean;
  /** The OCPP protocol the station speaks; null while not known (labels then use the 2.x names). */
  ocppProtocol?: string | null;
  /** The station groups its EVSEs in units: a sub-row per unit shows its budget. */
  usesUnits?: boolean;
  /** Charging kind of the station, from its in-service connectors. */
  chargingKind?: 'ac' | 'dc';
  /** When the applied limits were last sent to the station (ISO 8601). */
  limitAppliedAt?: string | null;
  /** The station limit, when load management holds the station by one station limit. */
  stationLimit?: StationLimitView | null;
  evseLimits?: EvseLimitView[];
  /** The status of the station limit, most severe first; empty while every limit is in force. */
  limitStatus?: StationLimitIssue[];
  /** The limit records load management holds for the station and their reply states. */
  limitRecords?: LimitRecordsView | null;
}

/** The limit records of a station: one station limit, or one default per EVSE, each with its reply state. */
export interface LimitRecordsView {
  kind: 'station_limit' | 'evse_defaults';
  records: Array<{
    evseNumber: number;
    status: 'accepted' | 'awaiting' | 'refused' | 'lost' | 'unknown';
  }>;
}

export type BalancingMode = 'station' | 'evse';

/** The station is held by EVSE Default Limits: its pick, or a box station balanced per EVSE. */
export function stationOnEvseDefaults(station: CircuitStationStatus): boolean {
  return (
    isEvseDefaultsMethod(station.loadLimitMethod) ||
    evseDefaultsOnly({
      unitBoxBudgets: station.unitBoxBudgets === true,
      balancingMode: station.balancingMode ?? 'station',
    })
  );
}

interface UnitBudgetsReply {
  stationId: string;
  defaultPhases: number | null;
  units: UnitBudgetUnit[];
}

/** One station row of the thread: its glyphs, chevron, name, status and its units. */
function CircuitStationRow({
  siteId,
  station,
  filter,
  selected,
  selectedUnitId,
  onSelect,
}: {
  siteId: string;
  station: CircuitStationStatus;
  filter: string;
  selected: boolean;
  selectedUnitId: string | null;
  onSelect: (selection: InfrastructureSelection) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(true);
  const filtering = filter.trim() !== '';
  const unitsQuery = useQuery({
    queryKey: unitBudgetsQueryKey(siteId, station.id),
    queryFn: () =>
      api.get<UnitBudgetsReply>(`/v1/sites/${siteId}/stations/${station.id}/unit-budgets`),
    staleTime: 30_000,
    enabled: station.usesUnits === true,
  });
  const units = unitsQuery.data?.units ?? [];
  const unitMatches = (name: string): boolean =>
    filter.trim() === '' || name.toLowerCase().includes(filter.trim().toLowerCase());
  const visible =
    !filtering || unitMatches(station.stationId) || units.some((u) => unitMatches(u.name));
  if (!visible) return <></>;

  return (
    <li>
      <div
        className={`flex w-full min-w-0 items-center gap-1 rounded-sm px-2 py-1 text-left text-sm transition-colors ${
          selected ? 'bg-accent' : 'hover:bg-muted'
        }`}
      >
        {units.length > 0 ? (
          <button
            type="button"
            aria-label={expanded ? t('loadManagement.collapse') : t('loadManagement.expand')}
            aria-expanded={expanded || filtering}
            onClick={() => {
              setExpanded(!expanded);
            }}
            className="rounded-sm p-1 transition-colors hover:bg-muted"
          >
            {expanded || filtering ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>
        ) : (
          <span className="w-5" aria-hidden="true" />
        )}
        <button
          type="button"
          id={`lm-station-${station.id}`}
          data-testid={`circuit-station-${station.stationId}`}
          onClick={() => {
            onSelect({ kind: 'station', id: station.id });
          }}
          aria-current={selected ? 'true' : undefined}
          className="min-w-0 flex-1 text-left"
        >
          <span className="flex min-w-0 items-center gap-2">
            <TreeNodeIcon
              kind="station"
              colorClass={STATION_LIMIT_TONE_ICON_CLASS[stationLimitTone(station.limitStatus)]}
              Shape={STATION_LIMIT_TONE_SHAPE[stationLimitTone(station.limitStatus)]}
              label={
                station.limitStatus?.[0] != null
                  ? stationLimitStatusLabel(t, station.limitStatus[0])
                  : t('loadManagement.limitStatus.inForce')
              }
            />
            <span className="min-w-0 truncate font-medium">{station.stationId}</span>
            <Badge variant={station.isOnline ? 'success' : 'outline'} className="shrink-0 text-xs">
              {station.isOnline ? t('status.online') : t('status.offline')}
            </Badge>
          </span>
        </button>
      </div>
      {unitsQuery.isError && (
        <p
          className="ml-7 text-xs text-destructive"
          data-testid={`circuit-station-units-error-${station.stationId}`}
        >
          {t('loadManagement.unitsLoadFailed')}
        </p>
      )}
      {(expanded || filtering) && units.length > 0 && (
        <ul className="ml-4" data-testid={`circuit-station-units-${station.stationId}`}>
          {units
            .filter((unit) => unitMatches(unit.name))
            .map((unit) => (
              <li key={unit.unitId}>
                <button
                  type="button"
                  data-testid={`circuit-station-unit-${unit.unitId}`}
                  onClick={() => {
                    onSelect({ kind: 'unit', id: unit.unitId, stationId: station.id });
                  }}
                  aria-current={selectedUnitId === unit.unitId ? 'true' : undefined}
                  className={`flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left text-sm transition-colors ${
                    selectedUnitId === unit.unitId
                      ? 'bg-accent text-foreground'
                      : 'text-muted-foreground hover:bg-muted'
                  }`}
                >
                  <TreeNodeIcon kind="unit" />
                  <span className="min-w-0 truncate">{unit.name}</span>
                  {station.isOnline ? (
                    <StationStatusBadge status={unit.status ?? 'unknown'} size="sm" />
                  ) : (
                    <StationOnlineBadge isOnline={false} size="sm" />
                  )}
                </button>
              </li>
            ))}
        </ul>
      )}
    </li>
  );
}

/**
 * The stations of one circuit in the left thread: a selectable row each,
 * expanded by default to its units. A row or a unit selects; the details and
 * the controls live in the right pane.
 */
export function CircuitStationTable({
  siteId,
  stations,
  filter = '',
  selectedId,
  selectedUnitId = null,
  onSelect,
}: {
  siteId: string;
  stations: CircuitStationStatus[];
  filter?: string;
  selectedId: string | null;
  selectedUnitId?: string | null;
  onSelect: (selection: InfrastructureSelection) => void;
}): React.JSX.Element {
  return (
    <ul className="min-w-0 space-y-1">
      {stations.map((station) => (
        <CircuitStationRow
          key={station.id}
          siteId={siteId}
          station={station}
          filter={filter}
          selected={selectedId === station.id}
          selectedUnitId={selectedUnitId}
          onSelect={onSelect}
        />
      ))}
    </ul>
  );
}
