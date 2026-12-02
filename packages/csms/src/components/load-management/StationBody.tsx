// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type LoadAllocationStrategy } from '@evtivity/lib/load-allocation';
import { Select } from '@/components/ui/select';
import { HintedLabel } from './FieldHint';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { type CircuitStationStatus } from './CircuitStationTable';
import { StationLimitSettingsForm } from './StationLimitSettingsForm';
import { AllocationBar } from './AllocationBar';
import { FactRow } from './FactRow';
import { StationLimitProfiles } from './StationLimitProfiles';
import { capacityValue } from './infrastructure-detail-format';
import { formatNumber } from '@/lib/formatting';

const PRIORITIES = Array.from({ length: 10 }, (_, i) => i + 1);

const DEFAULT_PRIORITY = 5;

/**
 * The station detail: the allocation bar, the control rows and the unit or
 * EVSE limit rows. Remove sits in the card header; the check opens from the
 * third column of the Balancing and Limit Method row.
 */
export function StationBody({
  siteId,
  station,
  strategy,
  canWrite,
  initialCheckOpen,
}: {
  siteId: string;
  station: CircuitStationStatus;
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

  return (
    <div className="space-y-4">
      <FactRow label={t('loadManagement.type')}>
        {station.chargingKind === 'dc'
          ? t('sites.levelDcFast')
          : station.chargingKind === 'ac'
            ? t('sites.levelL2')
            : t('common.na')}
      </FactRow>
      <FactRow label={t('loadManagement.stationMaxPower')}>
        {maxKw > 0
          ? allocatedKw == null
            ? capacityValue(t, { currentDrawKw: station.currentDrawKw, maxContinuousKw: maxKw })
            : `${formatNumber(maxKw, 1)} kW`
          : t('stations.maxPowerUnknown')}
      </FactRow>
      {allocatedKw != null && (
        <FactRow label={t('loadManagement.allocated')}>
          {capacityValue(t, { currentDrawKw: station.currentDrawKw, maxContinuousKw: allocatedKw })}
        </FactRow>
      )}
      {barLimitKw > 0 && <AllocationBar currentKw={station.currentDrawKw} limitKw={barLimitKw} />}
      {strategy === 'priority_based' && (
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
        <p className="text-sm text-destructive">
          {getErrorMessage(writeError, t, 'loadManagement.saveFailed')}
        </p>
      )}
      <StationLimitSettingsForm
        siteId={siteId}
        station={station}
        canWrite={canWrite}
        initialCheckOpen={initialCheckOpen}
      />
      <StationLimitProfiles siteId={siteId} station={station} />
    </div>
  );
}
