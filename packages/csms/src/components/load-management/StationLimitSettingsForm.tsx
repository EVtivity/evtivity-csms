// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { lazy, Suspense, useState } from 'react';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  evseDefaultsOnly,
  isEvseDefaultsMethod,
  isLoadLimitMethod,
  type LoadLimitMethod,
} from '@evtivity/load-rules/load-allocation';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { DecimalInput } from '@/components/ui/decimal-input';
import { SaveButton } from '@/components/save-button';
import { StartButton } from '@/components/start-button';
import { HintedLabel } from './FieldHint';
import { Separator } from '@/components/ui/separator';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { UNREADABLE_NUMBER } from '@/lib/typed-decimal';
import { limitMethodLabel, limitMethodScheduleHint } from './limit-method-label';
import { METHOD_STATUS_VARIANT } from '@/components/station/limit-check/limit-check-types';
import type { BalancingMode, CircuitStationStatus } from './CircuitStationTable';
import { StatusMessage } from '@/components/saved-message';
import { FieldError, SaveError } from '@/components/ui/field-error';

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
  refusal,
  onSave,
  onEdited,
}: {
  station: CircuitStationStatus;
  /** Why the server refused the last value, shown until it changes. */
  refusal: string | null;
  onSave: (kw: number | null) => void;
  onEdited: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const saved = station.loadMinPowerKw != null ? String(station.loadMinPowerKw) : '';
  const [ownError, setError] = useState<string | null>(null);
  // Another person's change shows, unless this one is typing.
  const [{ kw: value }, setForm, takeNextLoad] = useLoadedValues(
    { kw: saved },
    () => {
      setError(null);
    },
    { recordId: station.id },
  );
  function setValue(kw: string): void {
    setForm({ kw });
  }
  const error = ownError ?? refusal;
  const errorId = `min-power-error-${station.id}`;
  function commit(): void {
    // A text that is no clear number stays as typed, the field says why, and nothing is sent.
    if (value === saved || value === UNREADABLE_NUMBER) return;
    const kw = value === '' ? null : Number(value);
    if (kw != null && kw > MIN_POWER_MAX_KW) {
      setError(t('validation.max', { max: MIN_POWER_MAX_KW }));
    } else {
      // 0 is no minimum: the field shows it as it is stored, empty.
      if (kw === 0) setValue('');
      if (kw === 0 && saved === '') return;
      takeNextLoad({ kw: value });
      onSave(kw === 0 ? null : kw);
    }
  }

  return (
    <>
      <DecimalInput
        aria-label={t('loadManagement.minPowerFor', { stationId: station.stationId })}
        aria-describedby={error != null ? errorId : undefined}
        invalid={error != null}
        value={value}
        onChange={(kw) => {
          setValue(kw);
          setError(null);
          onEdited();
        }}
        onBlur={commit}
        className="w-full"
      />
      {error != null && <FieldError id={errorId}>{error}</FieldError>}
    </>
  );
}

/**
 * The Balancing and Limit Method picks of one station on its detail pane.
 * The selects change nothing until Save, which sends the edited picks in one request.
 */
export function StationLimitSettingsForm({
  siteId,
  station,
  canWrite,
  onCircuit,
  initialCheckOpen,
  onLimitsSaved,
}: {
  siteId: string;
  station: CircuitStationStatus;
  canWrite: boolean;
  /** False for a station on no circuit: only the check, which runs before it is added. */
  onCircuit: boolean;
  initialCheckOpen: boolean;
  /** Called after a saved Balancing and Limit Method pick with the records the new limits go out as. */
  onLimitsSaved?: (kind: 'station_limit' | 'evse_defaults') => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
  }

  const limitMethod = station.loadLimitMethod ?? null;
  // The picks follow the station until the user changes them, and stay until
  // the reload after a save lands, so the selects never flash the old values.
  const [picks, setPicks, takeNextLoad, base] = useLoadedValues<{
    mode: BalancingMode;
    method: LoadLimitMethod | null;
  }>({ mode: station.balancingMode ?? 'station', method: limitMethod }, undefined, {
    recordId: station.id,
  });
  const balancingMethodMutation = useMutation({
    // Only the edited picks go. Without one the save sends the limits again.
    mutationFn: () =>
      api.put(`/v1/sites/${siteId}/stations/${station.id}/load-limit-settings`, picksToSave),
    onSuccess: () => {
      takeNextLoad(picks);
      onLimitsSaved?.(isEvseDefaultsMethod(methodValue) ? 'evse_defaults' : 'station_limit');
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

  const balancingMode = picks.mode;
  // Station balancing has one method, so a pick made for per-EVSE balancing
  // does not count while the mode is Station, whoever set it.
  const pickedMethod =
    balancingMode === 'station' || picks.method === base.method ? null : picks.method;
  // A station with unit box budgets balanced per EVSE takes EVSE Default Limits only.
  const defaultsOnly = evseDefaultsOnly({
    unitBoxBudgets: station.unitBoxBudgets === true,
    balancingMode,
  });
  const methodOptions: LoadLimitMethod[] =
    balancingMode === 'station'
      ? ['station_max']
      : defaultsOnly
        ? ['evse_defaults_l1', 'evse_defaults_l0']
        : ['station_max', 'evse_defaults_l1', 'evse_defaults_l0'];
  const storedForMode: LoadLimitMethod | null =
    defaultsOnly && !isEvseDefaultsMethod(limitMethod) ? 'evse_defaults_l1' : limitMethod;
  const methodValue: LoadLimitMethod =
    balancingMode === 'station' ? 'station_max' : (pickedMethod ?? storedForMode ?? 'station_max');
  // The method the form shows although the station stores none that fits it.
  const editedMethod =
    pickedMethod ??
    (balancingMode === 'evse' && storedForMode !== limitMethod ? storedForMode : null);
  // EVSE Default Limits are picked for per-EVSE balancing: the two go together.
  const picksToSave = {
    ...(balancingMode !== base.mode || isEvseDefaultsMethod(editedMethod)
      ? { mode: balancingMode }
      : {}),
    ...(editedMethod != null ? { method: editedMethod } : {}),
  };
  const confirmedMethod = station.limitCheckPassedMethod ?? null;
  const ocpp16 = station.ocppProtocol === 'ocpp1.6';
  const labelContext = { ocpp16, perEvse: balancingMode === 'evse' };
  const methodHintId = `limit-method-hint-${station.id}`;
  const methodLabel = (m: LoadLimitMethod): string => {
    const label = limitMethodLabel(t, m, labelContext);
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
        {onCircuit && (
          <>
            <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
              {station.minPowerApplies === true && (
                <div className="grid gap-2" data-testid="min-power-field">
                  <div className="flex items-center gap-2">
                    <HintedLabel
                      label={t('loadManagement.minPower')}
                      hint={t('loadManagement.minPowerHint')}
                    />
                    {minPowerAutoSaved && (
                      <StatusMessage
                        tone="success"
                        className="text-xs"
                        data-testid="min-power-auto-saved"
                      >
                        {t('loadManagement.autoSaved')}
                      </StatusMessage>
                    )}
                  </div>
                  {canWrite ? (
                    <MinPowerInput
                      station={station}
                      refusal={
                        minPowerMutation.error != null
                          ? getErrorMessage(minPowerMutation.error, t, 'loadManagement.saveFailed')
                          : null
                      }
                      onSave={(kw) => {
                        minPowerMutation.mutate(kw);
                      }}
                      onEdited={() => {
                        setMinPowerAutoSaved(false);
                        minPowerMutation.reset();
                      }}
                    />
                  ) : (
                    <span className="text-sm">{station.loadMinPowerKw ?? t('common.na')}</span>
                  )}
                </div>
              )}
              <div className="grid gap-2">
                <HintedLabel
                  label={t('loadManagement.limitUnit')}
                  hint={t('loadManagement.limitUnitHint')}
                />
                <span className="text-sm" data-testid="circuit-station-rate-unit">
                  {station.rateUnit ?? t('common.na')}
                </span>
              </div>
            </div>
            <div
              className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2"
              data-testid="balancing-method-row"
            >
              <div className="grid content-start gap-2" data-testid="circuit-station-balancing">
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
                      const mode = e.target.value;
                      setPicks((current) => ({
                        mode,
                        method: mode === 'station' ? base.method : current.method,
                      }));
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
              </div>
              <div className="grid content-start gap-2" data-testid="circuit-station-limit-method">
                <div className="flex items-center gap-2">
                  <HintedLabel
                    label={t('loadManagement.limitMethod')}
                    hint={t('loadManagement.limitMethodHint')}
                  />
                  {station.limitCheckStatus != null && (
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
                    aria-label={t('loadManagement.limitMethodFor', {
                      stationId: station.stationId,
                    })}
                    aria-describedby={methodHintId}
                    value={methodValue}
                    disabled={balancingMethodMutation.isPending}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (isLoadLimitMethod(value)) {
                        setPicks((current) => ({ ...current, method: value }));
                      }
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
                  <span className="text-sm" aria-describedby={methodHintId}>
                    {methodLabel(methodValue)}
                  </span>
                )}
                <p id={methodHintId} className="text-xs text-muted-foreground">
                  {limitMethodScheduleHint(t, methodValue, balancingMode === 'evse')}
                </p>
              </div>
            </div>
          </>
        )}
        {balancingMethodMutation.error != null && (
          <SaveError data-testid="limit-settings-save-error">
            {getErrorMessage(balancingMethodMutation.error, t, 'loadManagement.saveFailed')}
          </SaveError>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <StartButton
            access="loadManagement:read"
            label={canWrite ? t('loadManagement.runCheck') : t('loadManagement.viewCheck')}
            onClick={() => {
              setCheckOpen(true);
            }}
            testId="circuit-station-run-limit-check"
            ariaLabel={t('loadManagement.limitCheckFor', { stationId: station.stationId })}
          />
          {canWrite && onCircuit && (
            <SaveButton access={canWrite} isPending={balancingMethodMutation.isPending} />
          )}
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
            ocppProtocol={station.ocppProtocol ?? null}
            perEvse={(station.balancingMode ?? 'station') === 'evse'}
            defaultsOnly={evseDefaultsOnly({
              unitBoxBudgets: station.unitBoxBudgets === true,
              balancingMode: station.balancingMode ?? 'station',
            })}
          />
        </Suspense>
      )}
    </>
  );
}
