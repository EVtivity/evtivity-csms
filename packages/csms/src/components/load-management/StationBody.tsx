// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type LoadAllocationStrategy } from '@evtivity/load-rules/load-allocation';
import { Select } from '@/components/ui/select';
import { HintedLabel } from './FieldHint';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { type CircuitStationStatus } from './CircuitStationTable';
import { StationLimitSettingsForm } from './StationLimitSettingsForm';
import { AllocationBar } from './AllocationBar';
import { PowerBar } from './PowerBar';
import { FactPair } from './FactPair';
import { FactRow } from './FactRow';
import { StationLimitProfiles } from './StationLimitProfiles';
import { CapacityValue } from './CapacityValue';
import { type StationPath } from './infrastructure-detail-tree';
import { allocatedFormula, maxPowerFormula } from './station-formulas';
import { useStationUnits } from './use-station-units';
import { useLimitSendWait } from './use-limit-send-wait';
import { formatNumber } from '@/lib/formatting';
import { SaveError } from '@/components/ui/field-error';

const PRIORITIES = Array.from({ length: 10 }, (_, i) => i + 1);

const DEFAULT_PRIORITY = 5;

/**
 * The station detail: the allocation bar, the control rows and the unit or
 * EVSE limit rows. Remove sits in the card header; the check opens from the
 * third column of the Balancing and Limit Method row. A station on no circuit is not load
 * managed: it shows its facts, the check and a limit it may still hold.
 */
export function StationBody({
  siteId,
  station,
  path,
  strategy,
  canWrite,
  initialCheckOpen,
}: {
  siteId: string;
  station: CircuitStationStatus;
  /** The station's circuit and the panels and transformers above it, for the Allocated calculation; null on no circuit. */
  path: StationPath | null;
  strategy: LoadAllocationStrategy | undefined;
  canWrite: boolean;
  initialCheckOpen: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
  }

  const priorityMutation = useMutation({
    mutationFn: (loadPriority: number) =>
      api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-priority`, { loadPriority }),
    onSuccess: invalidate,
  });
  const priority = station.loadPriority ?? DEFAULT_PRIORITY;
  const maxKw = station.stationMaxKw ?? station.maxPowerKw;
  const allocatedKw = station.allocatedLimitKw;
  const barLimitKw = allocatedKw ?? maxKw;
  const priorityEditable = canWrite && strategy === 'priority_based';
  const writeError = priorityMutation.error;
  const unitsQuery = useStationUnits(siteId, station);
  const unitNames = new Map((unitsQuery.data?.units ?? []).map((u) => [u.unitId, u.name]));
  const maxTip = maxPowerFormula(t, station.maxPowerParts, unitNames);
  const allocatedTip = allocatedFormula(t, station, path, unitNames);
  const limitSend = useLimitSendWait(siteId, station);
  const onCircuit = path != null;
  const holdsLimit = station.stationLimit != null || (station.evseLimits ?? []).length > 0;

  return (
    <div className="space-y-4">
      <div
        className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2"
        data-testid="station-type-row"
      >
        <FactPair label={t('loadManagement.type')}>
          {station.chargingKind === 'dc'
            ? t('sites.levelDcFast')
            : station.chargingKind === 'ac'
              ? t('sites.levelL2')
              : t('common.na')}
        </FactPair>
        <FactPair label={t('loadManagement.stationMaxPower')} tip={maxTip}>
          {maxKw > 0 ? (
            allocatedKw == null ? (
              <CapacityValue capacityKw={maxKw} drawKw={station.currentDrawKw} drawTip={null} />
            ) : (
              `${formatNumber(maxKw, 1)} kW`
            )
          ) : (
            t('stations.maxPowerUnknown')
          )}
        </FactPair>
      </div>
      {allocatedKw != null && (
        <FactRow label={t('loadManagement.allocated')} tip={allocatedTip}>
          <span className="tabular-nums" data-testid="station-allocated-value">
            {`${formatNumber(allocatedKw, 1)} kW`}
          </span>
        </FactRow>
      )}
      {allocatedKw != null ? (
        <div className="w-full" data-testid="station-allocation-row">
          <PowerBar currentKw={station.currentDrawKw} limitKw={allocatedKw} maxKw={maxKw} />
        </div>
      ) : (
        barLimitKw > 0 && (
          <AllocationBar value={station.currentDrawKw} limit={barLimitKw} limitTip={maxTip} />
        )
      )}
      {!onCircuit && (
        <p className="text-sm text-muted-foreground">
          {canWrite
            ? t('loadManagement.stationNotOnCircuit')
            : t('loadManagement.stationNotOnCircuitView')}
        </p>
      )}
      {onCircuit && strategy === 'priority_based' && (
        <div className="grid gap-2">
          <HintedLabel
            label={t('loadManagement.priority')}
            hint={t('loadManagement.priorityHint')}
          />
          {priorityEditable ? (
            <Select
              aria-label={t('loadManagement.priorityFor', { stationId: station.stationId })}
              value={priority}
              onChange={(e) => {
                priorityMutation.mutate(Number(e.target.value));
              }}
              className="w-full"
            >
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </Select>
          ) : (
            <span className="text-sm">{priority}</span>
          )}
        </div>
      )}
      {writeError != null && (
        <SaveError>{getErrorMessage(writeError, t, 'loadManagement.saveFailed')}</SaveError>
      )}
      <StationLimitSettingsForm
        siteId={siteId}
        station={station}
        canWrite={canWrite}
        onCircuit={onCircuit}
        initialCheckOpen={initialCheckOpen}
        onLimitsSaved={limitSend.start}
      />
      {(onCircuit || holdsLimit) && (
        <StationLimitProfiles siteId={siteId} station={station} sendState={limitSend.state} />
      )}
    </div>
  );
}
