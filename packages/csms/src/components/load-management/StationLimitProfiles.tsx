// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { stationOnEvseDefaults, type CircuitStationStatus } from './CircuitStationTable';
import { unitDefaultsSummary, type EvseLimitsSummaryValue } from './evse-limit-text';
import { EvseLimitsTable, type EvseLimitsUnitGroup } from './EvseLimitsTable';
import { StationLimitTable } from './StationLimitTable';
import { useStationUnits } from './use-station-units';

/** The Total / Max card of a station's EVSE table: the limits' sum over the bound load management holds it to. */
function stationEvseSummary(station: CircuitStationStatus): EvseLimitsSummaryValue | null {
  const limits = station.evseLimits ?? [];
  const max = station.allocatedLimitKw ?? station.maxPowerKw;
  if (limits.length === 0 || max <= 0) return null;
  return {
    total: limits.reduce((sum, l) => sum + l.limitKw, 0),
    max,
    unit: 'kW',
    maxHint: 'loadManagement.evseLimitsMaxStationHint',
  };
}

/** The note under an EVSE table without limits, by the station's state. */
function emptyEvseLimitsNote(station: CircuitStationStatus, t: TFunction): string {
  if (station.allocatedLimitKw != null || station.limitReserved === true) {
    return t('loadManagement.evseLimitsNoneYet');
  }
  return t('loadManagement.evseLimitsEmpty');
}

/**
 * The limit profiles of a station: its station limit, then every EVSE limit,
 * grouped by unit when the station has units, each unit with its Total / Max.
 */
export function StationLimitProfiles({
  siteId,
  station,
}: {
  siteId: string;
  station: CircuitStationStatus;
}): React.JSX.Element {
  const { t } = useTranslation();
  const unitsQuery = useStationUnits(siteId, station);
  const limits = station.evseLimits ?? [];
  const evseDefaults = stationOnEvseDefaults(station);
  const units: EvseLimitsUnitGroup[] | null =
    station.usesUnits === true
      ? (unitsQuery.data?.units ?? []).map((unit) => ({
          unitId: unit.unitId,
          name: unit.name,
          summary:
            evseDefaults && unit.chargingKind !== 'mixed'
              ? unitDefaultsSummary(
                  limits.filter((l) => l.unitId === unit.unitId),
                  unit.budget,
                )
              : null,
        }))
      : null;
  return (
    <>
      {station.stationLimit != null && <StationLimitTable limit={station.stationLimit} />}
      {station.usesUnits === true && unitsQuery.isError && (
        <p className="text-sm text-destructive">{t('loadManagement.unitsLoadFailed')}</p>
      )}
      <EvseLimitsTable
        limits={limits}
        summary={stationEvseSummary(station)}
        emptyNote={station.stationLimit != null ? null : emptyEvseLimitsNote(station, t)}
        units={units}
      />
    </>
  );
}
