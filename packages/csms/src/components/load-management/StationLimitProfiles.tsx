// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { stationOnEvseDefaults, type CircuitStationStatus } from './CircuitStationTable';
import { unitDefaultsSummary } from './evse-limit-text';
import { EvseLimitsTable, type EvseLimitsUnitGroup } from './EvseLimitsTable';
import { StationLimitTable } from './StationLimitTable';
import { useStationUnits } from './use-station-units';
import { LoadingLogo } from '@/components/loading-logo';
import { type LimitSendState } from './use-limit-send-wait';
import { SaveError } from '@/components/ui/field-error';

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
  sendState = 'idle',
}: {
  siteId: string;
  station: CircuitStationStatus;
  /** After a Save of the limit method: waiting for the station to answer the new limits, or still waiting after 60 s. */
  sendState?: LimitSendState;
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
  if (sendState === 'waiting') {
    return (
      <div data-testid="limit-send-waiting" className="space-y-1">
        <LoadingLogo size="inline" label={t('loadManagement.sendingLimits')} />
        <p className="text-center text-sm text-muted-foreground">
          {t('loadManagement.sendingLimits')}
        </p>
      </div>
    );
  }
  return (
    <>
      {sendState === 'timed_out' && (
        <p className="text-sm text-muted-foreground" data-testid="limit-send-timed-out">
          {t('loadManagement.limitsStillSending')}
        </p>
      )}
      {station.stationLimit != null && <StationLimitTable limit={station.stationLimit} />}
      {station.usesUnits === true && unitsQuery.isLoadingError && (
        <SaveError>{t('loadManagement.unitsLoadFailed')}</SaveError>
      )}
      <EvseLimitsTable
        limits={limits}
        emptyNote={station.stationLimit != null ? null : emptyEvseLimitsNote(station, t)}
        units={units}
      />
    </>
  );
}
