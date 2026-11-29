// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { isLoadLimitMethod, type LoadLimitMethod } from '@evtivity/lib/load-allocation';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { SaveButton } from '@/components/save-button';
import { StartButton } from '@/components/start-button';
import { HintedLabel } from './FieldHint';
import { Separator } from '@/components/ui/separator';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { METHOD_STATUS_VARIANT } from '@/components/station/limit-check/limit-check-types';
import type { BalancingMode, CircuitStationStatus } from './CircuitStationTable';

const LimitCheckDialog = lazy(async () => {
  const m = await import('@/components/station/limit-check/LimitCheckDialog');
  return { default: m.LimitCheckDialog };
});

function isBalancingMode(value: string): value is BalancingMode {
  return value === 'station' || value === 'evse';
}

const MIN_POWER_MAX_KW = 1000;

function MinPowerInput({
  station,
  onSave,
  onEdited,
}: {
  station: CircuitStationStatus;
  onSave: (kw: number | null) => void;
  onEdited: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const saved = station.loadMinPowerKw != null ? String(station.loadMinPowerKw) : '';
  const [value, setValue] = useState(saved);
  useEffect(() => {
    setValue(saved);
  }, [saved]);

  function commit(): void {
    if (value === saved) return;
    const kw = value.trim() === '' ? null : Number(value);
    if (kw != null && (!Number.isFinite(kw) || kw < 0 || kw > MIN_POWER_MAX_KW)) {
      setValue(saved);
      return;
    }
    onSave(kw);
  }

  return (
    <Input
      type="number"
      min={0}
      max={MIN_POWER_MAX_KW}
      step="0.1"
      aria-label={t('loadManagement.minPowerFor', { stationId: station.stationId })}
      value={value}
      onChange={(e) => {
        setValue(e.target.value);
        onEdited();
      }}
      onBlur={commit}
      className="w-full"
    />
  );
}

/**
 * The Balancing and Limit Method picks of one station, shared by the station
 * detail and the unit box detail. The selects change the pending values only;
 * Save sends the balancing mode first, then the method.
 */
export function StationLimitSettingsForm({
  siteId,
  station,
  canWrite,
  initialCheckOpen,
}: {
  siteId: string;
  station: CircuitStationStatus;
  canWrite: boolean;
  initialCheckOpen: boolean;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
  }

  const [pendingBalancing, setPendingBalancing] = useState<BalancingMode | null>(null);
  const [pendingMethod, setPendingMethod] = useState<LoadLimitMethod | null>(null);
  const balancingMethodMutation = useMutation({
    mutationFn: async () => {
      // Save always sends both picks, so it answers even when nothing changed.
      const mode = pendingBalancing ?? station.balancingMode ?? 'station';
      await api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-balancing-mode`, { mode });
      await api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-limit-method`, {
        method: pendingMethod != null ? pendingMethod : mode === 'station' ? null : limitMethod,
      });
    },
    onSuccess: () => {
      invalidate();
    },
  });
  const [minPowerAutoSaved, setMinPowerAutoSaved] = useState(false);
  const minPowerMutation = useMutation({
    mutationFn: (loadMinPowerKw: number | null) =>
      api.patch(`/v1/sites/${siteId}/stations/${station.id}/load-min-power`, { loadMinPowerKw }),
    onSuccess: () => {
      invalidate();
      setMinPowerAutoSaved(true);
    },
  });
  const [checkOpen, setCheckOpen] = useState(initialCheckOpen);
  // Keep the saved picks showing until the refetch lands the stored values,
  // so the selects never flash the old values after Save.
  useEffect(() => {
    if (pendingBalancing != null && (station.balancingMode ?? 'station') === pendingBalancing) {
      setPendingBalancing(null);
    }
  }, [station.balancingMode, pendingBalancing]);
  useEffect(() => {
    if (pendingMethod != null && station.loadLimitMethod === pendingMethod) {
      setPendingMethod(null);
    }
  }, [station.loadLimitMethod, pendingMethod]);

  const limitMethod = station.loadLimitMethod ?? null;
  const balancingMode = pendingBalancing ?? station.balancingMode ?? 'station';
  const methodOptions: LoadLimitMethod[] =
    balancingMode === 'station'
      ? ['station_max']
      : ['station_max', 'evse_defaults_l1', 'evse_defaults_l0'];
  const methodValue =
    balancingMode === 'station' ? 'station_max' : (pendingMethod ?? limitMethod ?? 'station_max');
  const confirmedMethod = station.limitCheckPassedMethod ?? null;
  const methodLabel = (m: LoadLimitMethod): string => {
    const label = t(`loadManagement.limitMethods.${m}`);
    return confirmedMethod === m
      ? t('loadManagement.limitMethodConfirmed', { method: label })
      : label;
  };

  return (
    <>
      <Separator className="mb-4" />
      <form
        noValidate
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          balancingMethodMutation.mutate();
        }}
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <div className="flex items-center gap-2">
              <HintedLabel
                label={t('loadManagement.minPower')}
                hint={t('loadManagement.minPowerHint')}
              />
              {minPowerAutoSaved && (
                <span className="text-xs text-success" data-testid="min-power-auto-saved">
                  {t('loadManagement.autoSaved')}
                </span>
              )}
            </div>
            {canWrite ? (
              <MinPowerInput
                station={station}
                onSave={(kw) => {
                  minPowerMutation.mutate(kw);
                }}
                onEdited={() => {
                  setMinPowerAutoSaved(false);
                }}
              />
            ) : (
              <span className="text-sm">{station.loadMinPowerKw ?? t('common.na')}</span>
            )}
          </div>
          <div className="grid gap-2">
            <HintedLabel
              label={t('loadManagement.limitUnit')}
              hint={t('loadManagement.limitUnitHint')}
            />
            <span className="text-sm" data-testid="circuit-station-rate-unit">
              {station.rateUnit ?? 'W'}
            </span>
          </div>
          <div className="grid gap-2" data-testid="circuit-station-balancing">
            <HintedLabel
              label={t('loadManagement.balancingMode')}
              hint={t('loadManagement.balancingModeHint')}
            />
            {canWrite ? (
              <Select
                aria-label={t('loadManagement.balancingModeFor', {
                  stationId: station.stationId,
                })}
                value={balancingMode}
                disabled={balancingMethodMutation.isPending}
                onChange={(e) => {
                  if (!isBalancingMode(e.target.value)) return;
                  setPendingBalancing(e.target.value);
                  if (e.target.value === 'station') setPendingMethod(null);
                }}
                className="w-full"
              >
                <option value="station">{t('loadManagement.balancingModeStation')}</option>
                <option value="evse">{t('loadManagement.balancingModeEvse')}</option>
              </Select>
            ) : (
              <span className="text-sm">
                {balancingMode === 'evse'
                  ? t('loadManagement.balancingModeEvse')
                  : t('loadManagement.balancingModeStation')}
              </span>
            )}
            {station.evseLimitsRefusedAt != null && (
              <Badge
                variant="warning"
                title={t('loadManagement.evseLimitsRefusedNote')}
                data-testid="circuit-station-evse-refused"
              >
                {t('loadManagement.evseLimitsRefused')}
              </Badge>
            )}
          </div>
          <div className="grid gap-2" data-testid="circuit-station-limit-method">
            <div className="flex items-center gap-2">
              <HintedLabel
                label={t('loadManagement.limitMethod')}
                hint={t('loadManagement.limitMethodHint')}
              />
              {station.limitCheckStatus === 'out_of_date' && (
                <Badge
                  variant={METHOD_STATUS_VARIANT[station.limitCheckStatus]}
                  data-testid="circuit-station-limit-check"
                >
                  {t(`limitCheck.methodStatuses.${station.limitCheckStatus}` as const)}
                </Badge>
              )}
            </div>
            {canWrite ? (
              <Select
                aria-label={t('loadManagement.limitMethodFor', { stationId: station.stationId })}
                value={methodValue}
                disabled={balancingMethodMutation.isPending}
                onChange={(e) => {
                  const value = e.target.value;
                  if (isLoadLimitMethod(value)) setPendingMethod(value);
                }}
                className="w-full"
              >
                {methodOptions.map((m) => (
                  <option key={m} value={m}>
                    {methodLabel(m)}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="text-sm">{methodLabel(methodValue)}</span>
            )}
          </div>
        </div>
        {(balancingMethodMutation.error ?? minPowerMutation.error) != null && (
          <p className="text-sm text-destructive">
            {getErrorMessage(
              balancingMethodMutation.error ?? minPowerMutation.error,
              t,
              'loadManagement.saveFailed',
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <StartButton
            label={canWrite ? t('loadManagement.runCheck') : t('loadManagement.viewCheck')}
            onClick={() => {
              setCheckOpen(true);
            }}
            testId="circuit-station-run-limit-check"
            ariaLabel={t('loadManagement.limitCheckFor', { stationId: station.stationId })}
          />
          {canWrite && <SaveButton isPending={balancingMethodMutation.isPending} />}
        </div>
      </form>
      {checkOpen && (
        <Suspense fallback={null}>
          <LimitCheckDialog
            open={checkOpen}
            onOpenChange={setCheckOpen}
            stationId={station.id}
            stationOcppId={station.stationId}
            isOnline={station.isOnline}
          />
        </Suspense>
      )}
    </>
  );
}
