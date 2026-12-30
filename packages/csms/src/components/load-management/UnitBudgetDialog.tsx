// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { hasAtMostDecimals } from '@evtivity/lib/connector-power';
import { UNIT_BUDGET_MIN_AC_A } from '@evtivity/load-rules/load-allocation';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogForm,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Select } from '@/components/ui/select';
import { SaveButton } from '@/components/save-button';
import { RemoveButton } from '@/components/remove-button';
import { useSavedToast } from '@/components/saved-message';
import { api } from '@/lib/api';
import { FieldLabel } from './FieldHint';
import { getErrorMessage } from '@/lib/error-message';
import type { UnitBudgetUnit } from './unit-budget-types';
import { isUnitRatingMissing, UnitRatingError } from './UnitRatingNotice';
import { ContinuousLoadField } from './ContinuousLoadField';
import {
  continuousLoadError,
  continuousLoadInput,
  continuousLoadValue,
  useSiteContinuousLoadDefault,
} from './continuous-load';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

const CURRENT_MIN_A = UNIT_BUDGET_MIN_AC_A;
const CURRENT_MAX_A = 1000;
const POWER_MIN_KW = 0.01;
const POWER_MAX_KW = 5000;

type BudgetKind = 'ac' | 'dc';

/** The fields as typed. */
interface UnitBudgetValues {
  kind: BudgetKind;
  current: string;
  phases: string;
  power: string;
  continuousPercent: string;
}

/** The limit of a box of one kind, as the route takes it. Null phases: those of the circuit. */
function budgetBody(kind: BudgetKind, form: UnitBudgetValues) {
  const continuousLoadPercent = continuousLoadValue(form.continuousPercent);
  return kind === 'ac'
    ? {
        kind,
        maxCurrentA: Number(form.current),
        phases: form.phases === '' ? null : Number(form.phases),
        continuousLoadPercent,
      }
    : { kind, maxPowerKw: Number(form.power), phases: undefined, continuousLoadPercent };
}

/** Sets or removes the budget of one Station Unit (`PUT`, `DELETE .../units/:unitId/load-budget`). */
export function UnitBudgetDialog({
  siteId,
  stationId,
  unit,
  defaultPhases,
  open,
  onClose,
}: {
  siteId: string;
  stationId: string;
  unit: UnitBudgetUnit;
  /** The phases the API takes when none is sent (the station circuit); null on no circuit. */
  defaultPhases: number | null;
  open: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  const fixedKind: BudgetKind | null =
    unit.chargingKind === 'ac' || unit.chargingKind === 'dc' ? unit.chargingKind : null;
  // The connectors decide: a box whose AC budget is older than its DC connectors gets a DC one.
  // The tab reads its records again every 5 seconds: an edited field stays.
  const text = (value: number | null | undefined): string => (value == null ? '' : String(value));
  const [form, setForm, , base] = useLoadedValues<UnitBudgetValues>(
    {
      kind: unit.budget?.kind ?? 'ac',
      current: text(unit.budget?.maxCurrentA),
      phases: text(unit.budget?.phases),
      power: text(unit.budget?.maxPowerKw),
      continuousPercent: continuousLoadInput(unit.budget),
    },
    undefined,
    { recordId: open ? unit.unitId : 'closed' },
  );
  const { current, phases, power, continuousPercent } = form;
  const kind = fixedKind ?? form.kind;
  const set = fieldSetter(setForm);
  const setPickedKind = set('kind');
  const setCurrent = set('current');
  const setPhases = set('phases');
  const setPower = set('power');
  const setContinuousPercent = set('continuousPercent');
  const defaultPercent = useSiteContinuousLoadDefault(siteId);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [percentError, setPercentError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPercentError(null);
    setFieldError(null);
  }, [open, unit.unitId]);

  const url = `/v1/sites/${siteId}/stations/${stationId}/units/${unit.unitId}/load-budget`;
  function done(): void {
    void queryClient.invalidateQueries({ queryKey: ['sites', siteId, 'load-management'] });
    onClose();
  }
  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.put(url, body),
    onSuccess: () => {
      savedToast();
      done();
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(url),
    onSuccess: done,
  });

  // Without a circuit the API needs the phases, so the default is not offered.
  const phasesRequired = defaultPhases == null;

  function submit(): void {
    setFieldError(null);
    const percentProblem = continuousLoadError(continuousPercent, t);
    setPercentError(percentProblem);
    if (percentProblem != null) return;
    // A new limit, or one of the other kind, goes as a whole (without phases
    // the circuit decides). A stored one gets the edited fields only, so what
    // another person changed stays.
    const { phases: wiredPhases, ...rest } = budgetBody(kind, form);
    const body =
      unit.budget?.kind === kind
        ? changedFields(budgetBody(kind, form), budgetBody(kind, base))
        : { ...rest, ...(wiredPhases != null ? { phases: wiredPhases } : {}) };
    if (kind === 'ac') {
      const amps = Number(current);
      if (
        current.trim() === '' ||
        !Number.isFinite(amps) ||
        amps < CURRENT_MIN_A ||
        amps > CURRENT_MAX_A ||
        !hasAtMostDecimals(amps, 1)
      ) {
        setFieldError(t('loadManagement.unitBudgetCurrentRange'));
        return;
      }
      if (phasesRequired && phases === '') {
        setFieldError(t('loadManagement.unitBudgetPhasesRequired'));
        return;
      }
      save.mutate(body);
      return;
    }
    const kw = Number(power);
    if (
      power.trim() === '' ||
      !Number.isFinite(kw) ||
      kw < POWER_MIN_KW ||
      kw > POWER_MAX_KW ||
      !hasAtMostDecimals(kw, 2)
    ) {
      setFieldError(t('loadManagement.unitBudgetPowerRange'));
      return;
    }
    save.mutate(body);
  }

  const serverError = save.error ?? remove.error;

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) {
          save.reset();
          remove.reset();
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-md" scrollable>
        <DialogHeader>
          <DialogTitle>{t('loadManagement.unitBudgetTitle', { unit: unit.name })}</DialogTitle>
          <DialogDescription>
            {t(
              kind === 'dc'
                ? 'loadManagement.unitBudgetDescriptionPower'
                : 'loadManagement.unitBudgetDescription',
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogForm
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <DialogBody className="space-y-4">
            <FormField id="unit-budget-kind" label={t('loadManagement.unitBudgetKind')} compact>
              <Select
                id="unit-budget-kind"
                value={kind}
                disabled={fixedKind != null}
                onChange={(e) => {
                  setPickedKind(e.target.value === 'dc' ? 'dc' : 'ac');
                  setFieldError(null);
                }}
              >
                <option value="ac">{t('loadManagement.unitBudgetKindAc')}</option>
                <option value="dc">{t('loadManagement.unitBudgetKindDc')}</option>
              </Select>
            </FormField>
            {kind === 'ac' ? (
              <>
                <div className="space-y-1.5">
                  <FieldLabel
                    htmlFor="unit-budget-current"
                    label={t('loadManagement.unitBudgetMaxCurrent')}
                    hint={t('loadManagement.unitBudgetFuseHint')}
                  />
                  <DecimalInput
                    id="unit-budget-current"
                    value={current}
                    onChange={setCurrent}
                    decimalScale={1}
                    aria-describedby="unit-budget-current-hint"
                  />
                  <p id="unit-budget-current-hint" className="text-xs text-muted-foreground">
                    {t('loadManagement.unitBudgetFuseHint')}
                  </p>
                </div>
                <FormField
                  id="unit-budget-phases"
                  label={t('loadManagement.unitBudgetPhases')}
                  help={t('loadManagement.unitBudgetPhasesHint')}
                  compact
                >
                  <Select
                    id="unit-budget-phases"
                    value={phases}
                    onChange={(e) => {
                      setPhases(e.target.value);
                    }}
                  >
                    {phasesRequired ? (
                      <option value="">{t('loadManagement.unitBudgetPhasesPick')}</option>
                    ) : (
                      <option value="">
                        {t('loadManagement.unitBudgetPhasesDefault', { phases: defaultPhases })}
                      </option>
                    )}
                    <option value="1">{t('loadManagement.unitBudgetPhasesOne')}</option>
                    <option value="3">{t('loadManagement.unitBudgetPhasesThree')}</option>
                  </Select>
                </FormField>
              </>
            ) : (
              <div className="space-y-1.5">
                <FieldLabel
                  htmlFor="unit-budget-power"
                  label={t('loadManagement.unitBudgetMaxPower')}
                  hint={t('loadManagement.unitBudgetPowerHint')}
                />
                <DecimalInput
                  id="unit-budget-power"
                  value={power}
                  onChange={setPower}
                  decimalScale={2}
                  aria-describedby="unit-budget-power-hint"
                />
                <p id="unit-budget-power-hint" className="text-xs text-muted-foreground">
                  {t('loadManagement.unitBudgetPowerHint')}
                </p>
              </div>
            )}
            <ContinuousLoadField
              id="unit-budget-continuous-load"
              value={continuousPercent}
              onChange={(value) => {
                setContinuousPercent(value);
                setPercentError(null);
              }}
              defaultPercent={defaultPercent}
              error={percentError}
            />
            {fieldError == null && isUnitRatingMissing(serverError) ? (
              <UnitRatingError error={serverError} stationDbId={stationId} />
            ) : (
              (fieldError != null || serverError != null) && (
                <SaveError>
                  {fieldError ?? getErrorMessage(serverError, t, 'loadManagement.saveFailed')}
                </SaveError>
              )
            )}
          </DialogBody>
          <DialogFooter>
            {unit.budget != null && (
              <div className="sm:mr-auto [&>button]:w-full sm:[&>button]:w-auto">
                <RemoveButton
                  access="loadManagement:write"
                  label={t(
                    unit.budget.kind === 'dc'
                      ? 'loadManagement.unitBudgetRemovePower'
                      : 'loadManagement.unitBudgetRemove',
                  )}
                  disabled={remove.isPending || save.isPending}
                  onClick={() => {
                    remove.mutate();
                  }}
                />
              </div>
            )}
            <CancelButton onClick={onClose} />
            <SaveButton
              access="loadManagement:write"
              isPending={save.isPending}
              disabled={save.isPending || remove.isPending}
            />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
