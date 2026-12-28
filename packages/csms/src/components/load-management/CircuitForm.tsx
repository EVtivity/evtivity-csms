// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { BREAKER_RATING_MAX_AMPS } from '@evtivity/lib/electrical-limits';
import { useState, useEffect } from 'react';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogForm,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { SaveButton } from '@/components/save-button';
import { requiredError, wholeNumberError } from '@/lib/field-checks';
import { api } from '@/lib/api';
import { useFormErrors } from '@/hooks/use-form-errors';
import {
  PANEL_VOLTAGES,
  circuitConductorPhases,
  computeMaxContinuousKw,
  effectiveCircuitVoltageV,
  type ContinuousLoad as ContinuousLoadValue,
} from '@evtivity/load-rules/load-allocation';
import { ContinuousLoadField } from './ContinuousLoadField';
import {
  continuousLoadError,
  continuousLoadInput,
  continuousLoadOfInput,
  continuousLoadSourceText,
  continuousLoadValue,
  useSiteContinuousLoadDefault,
} from './continuous-load';
import { PHASE_ROTATIONS } from '@evtivity/load-rules/phase-rotation';
import { useSavedToast } from '@/components/saved-message';
import { formatNumber } from '@/lib/formatting';
import { circuitMinimumKwMissed } from './circuit-minimum';
import { CircuitMinimumWarning } from './CircuitMinimumWarning';
import { FormulaLabel } from './FormulaLabel';
import { circuitCapacityFormula } from './infrastructure-formulas';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface CircuitStatus {
  id: string;
  name: string;
  breakerRatingAmps: number;
  maxContinuousKw: number;
  currentDrawKw: number;
  availableKw: number;
  phaseConnections?: string | null;
  voltageV?: number | null;
  phaseRotation?: string | null;
  continuousLoadPercent?: number | null;
  continuousLoad?: ContinuousLoadValue | null;
  stations: { chargingKind?: 'ac' | 'dc' | null }[];
  unmanagedLoads: unknown[];
}

const ROTATION_LETTER_PHASE: Record<string, string> = { R: 'L1', S: 'L2', T: 'L3' };

/** The panel phase that station phase `index` (0 for L1) is wired to. */
// Nominal line to line voltage of each three-phase phase to neutral panel
// voltage (208Y/120, 380Y/220, 400Y/230, 415Y/240, 480Y/277).
const LINE_TO_LINE_V: Readonly<Record<number, number>> = {
  120: 208,
  220: 380,
  230: 400,
  240: 415,
  277: 480,
};

/**
 * Voltage and phase count of a circuit as its label shows them: one conductor
 * phase is single phase at the phase to neutral voltage, two are single phase
 * at the line to line voltage, three are three phase at both.
 */
export function circuitSupplyLabel(
  usedVoltageV: number,
  conductorPhases: number,
): { voltage: string; threePhase: boolean } {
  if (conductorPhases <= 1) return { voltage: String(usedVoltageV), threePhase: false };
  const lineV = LINE_TO_LINE_V[usedVoltageV] ?? Math.round(usedVoltageV * Math.sqrt(3));
  if (conductorPhases === 2) return { voltage: String(lineV), threePhase: false };
  return { voltage: `${String(usedVoltageV)}/${String(lineV)}`, threePhase: true };
}

function panelPhaseOf(rotation: string, index: number): string {
  return ROTATION_LETTER_PHASE[rotation.charAt(index)] ?? '';
}

interface CircuitFormProps {
  siteId: string;
  panelId: string;
  panelVoltageV: number;
  panelPhases: number;
  circuit?: CircuitStatus;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/** The fields as typed. */
interface CircuitValues {
  name: string;
  breakerRatingAmps: string;
  phaseConnections: string | null;
  voltageV: number | null;
  phaseRotation: string | null;
  continuousPercent: string;
}

export function CircuitForm({
  siteId,
  panelId,
  panelVoltageV,
  panelPhases,
  circuit,
  open,
  onClose,
  onSaved,
}: CircuitFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const isEdit = circuit != null;

  // The tab reads its records again every 5 seconds: an edited field stays.
  const [form, setForm, , base] = useLoadedValues<CircuitValues>(
    {
      name: circuit?.name ?? '',
      breakerRatingAmps: String(circuit?.breakerRatingAmps ?? 40),
      phaseConnections: circuit?.phaseConnections ?? null,
      voltageV: circuit?.voltageV ?? null,
      phaseRotation: circuit?.phaseRotation ?? null,
      continuousPercent: circuit != null ? continuousLoadInput(circuit) : '',
    },
    undefined,
    { recordId: open ? (circuit?.id ?? 'new') : 'closed' },
  );
  const { name, breakerRatingAmps, phaseConnections, voltageV, phaseRotation, continuousPercent } =
    form;
  const set = fieldSetter(setForm);
  const setName = set('name');
  const setBreakerRatingAmps = set('breakerRatingAmps');
  const setPhaseConnections = set('phaseConnections');
  const setVoltageV = set('voltageV');
  const setPhaseRotation = set('phaseRotation');
  const setContinuousPercent = set('continuousPercent');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const defaultPercent = useSiteContinuousLoadDefault(siteId);

  useEffect(() => {
    if (!open) return;
    setHasSubmitted(false);
    mutation.reset();
  }, [open, circuit?.id]);

  // A circuit of a single-phase panel can run below the panel voltage (a
  // 120 V branch of a 240 V split-phase panel).
  const circuitVoltages: number[] =
    panelPhases === 3 ? [] : PANEL_VOLTAGES.filter((v) => v < panelVoltageV);
  const usedVoltageV = effectiveCircuitVoltageV(voltageV, panelVoltageV, panelPhases);

  const conductorPhases = circuitConductorPhases(phaseConnections, panelPhases);
  const continuousLoad = continuousLoadOfInput(continuousPercent, defaultPercent);
  // A text that is no number counts as empty here, so the capacity below never shows NaN.
  const breakerAmps = Number(breakerRatingAmps) || 0;
  const maxContinuousKw = computeMaxContinuousKw(
    breakerAmps,
    usedVoltageV,
    conductorPhases,
    continuousLoad.percent,
  );
  const missedMinimumKw = circuitMinimumKwMissed({
    breakerRatingAmps: breakerAmps,
    continuousLoadPercent: continuousLoad.percent,
    usedVoltageV,
    conductorPhases,
    stations: circuit?.stations ?? [],
  });
  const supply = circuitSupplyLabel(usedVoltageV, conductorPhases);
  // A rotation names three phases, so a circuit on fewer has none.
  const sentPhaseRotation = conductorPhases === 3 ? phaseRotation : null;

  const circuitBody = (values: CircuitValues) => {
    const phasesUsed = circuitConductorPhases(values.phaseConnections, panelPhases);
    const usedV = effectiveCircuitVoltageV(values.voltageV, panelVoltageV, panelPhases);
    const sentVoltageV = usedV === panelVoltageV ? null : usedV;
    const rotation = phasesUsed === 3 ? values.phaseRotation : null;
    return {
      name: values.name,
      breakerRatingAmps: Number(values.breakerRatingAmps),
      continuousLoadPercent: continuousLoadValue(values.continuousPercent),
      // On edit, Auto (null) puts the circuit back on every panel phase.
      ...(values.phaseConnections != null || isEdit
        ? { phaseConnections: values.phaseConnections }
        : {}),
      // On edit, null puts the circuit back on the panel voltage.
      ...(sentVoltageV != null || isEdit ? { voltageV: sentVoltageV } : {}),
      ...(rotation != null || isEdit ? { phaseRotation: rotation } : {}),
    };
  };

  const mutation = useMutation({
    mutationFn: async () => {
      const body = circuitBody(form);
      if (isEdit) {
        return api.patch(
          `/v1/sites/${siteId}/panels/${panelId}/circuits/${circuit.id}`,
          changedFields(body, circuitBody(base)),
        );
      }
      return api.post(`/v1/sites/${siteId}/panels/${panelId}/circuits`, body);
    },
    onSuccess: () => {
      savedToast();
      onSaved();
      onClose();
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    const nameError = requiredError(t, name);
    if (nameError != null) errors.name = nameError;
    const breakerError = wholeNumberError(t, breakerRatingAmps, 1, BREAKER_RATING_MAX_AMPS);
    if (breakerError != null) errors.breakerRatingAmps = breakerError;
    const percentError = continuousLoadError(continuousPercent, t);
    if (percentError != null) errors.continuousLoadPercent = percentError;
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(mutation, clientErrors, {
    name,
    breakerRatingAmps,
    continuousLoadPercent: continuousPercent,
    phaseConnections,
    voltageV,
    phaseRotation: sentPhaseRotation,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    mutation.mutate();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v) onClose();
      }}
    >
      <DialogContent scrollable className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t('loadManagement.editCircuit') : t('loadManagement.addCircuit')}
          </DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit}>
          <DialogBody className="grid grid-cols-1 gap-6">
            <FormField
              id="circuit-name"
              label={t('loadManagement.circuitName')}
              error={hasSubmitted && errors.name}
            >
              <Input
                id="circuit-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>

            <FormField
              id="circuit-breaker"
              label={t('loadManagement.breakerRating')}
              error={hasSubmitted && errors.breakerRatingAmps}
            >
              <Input
                id="circuit-breaker"
                type="number"
                min={1}
                value={breakerRatingAmps}
                onChange={(e) => {
                  setBreakerRatingAmps(e.target.value);
                }}
              />
            </FormField>

            <ContinuousLoadField
              id="circuit-continuous-load"
              value={continuousPercent}
              onChange={setContinuousPercent}
              defaultPercent={defaultPercent}
              error={hasSubmitted ? (errors.continuousLoadPercent ?? null) : null}
            />

            {circuitVoltages.length > 0 && (
              <FormField
                id="circuit-voltage"
                label={t('loadManagement.circuitVoltage')}
                tip={t('loadManagement.circuitVoltageHint')}
                error={hasSubmitted && errors.voltageV}
              >
                <Select
                  id="circuit-voltage"
                  value={voltageV ?? ''}
                  onChange={(e) => {
                    setVoltageV(e.target.value === '' ? null : Number(e.target.value));
                  }}
                >
                  <option value="">
                    {t('loadManagement.circuitVoltagePanel', { voltage: panelVoltageV })}
                  </option>
                  {circuitVoltages.map((v) => (
                    <option key={v} value={v}>
                      {v} V
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            {panelPhases === 3 && (
              <FormField
                id="phase-connections"
                label={t('loadManagement.phaseConnections')}
                error={hasSubmitted && errors.phaseConnections}
              >
                <Select
                  id="phase-connections"
                  value={phaseConnections ?? ''}
                  onChange={(e) => {
                    setPhaseConnections(e.target.value || null);
                  }}
                >
                  <option value="">{t('loadManagement.phaseAuto')}</option>
                  <option value="L1">L1</option>
                  <option value="L2">L2</option>
                  <option value="L3">L3</option>
                  <option value="L1L2">L1+L2</option>
                  <option value="L1L3">L1+L3</option>
                  <option value="L2L3">L2+L3</option>
                  <option value="L1L2L3">L1+L2+L3</option>
                </Select>
              </FormField>
            )}

            {conductorPhases === 3 && (
              <FormField
                id="phase-rotation"
                label={t('loadManagement.phaseRotation')}
                tip={t('loadManagement.phaseRotationHint')}
                error={hasSubmitted && errors.phaseRotation}
              >
                <Select
                  id="phase-rotation"
                  value={phaseRotation ?? ''}
                  onChange={(e) => {
                    setPhaseRotation(e.target.value || null);
                  }}
                >
                  <option value="">{t('loadManagement.phaseRotationReported')}</option>
                  {PHASE_ROTATIONS.map((rotation) => (
                    <option key={rotation} value={rotation}>
                      {t('loadManagement.phaseRotationOption', {
                        rotation,
                        l1: panelPhaseOf(rotation, 0),
                        l2: panelPhaseOf(rotation, 1),
                        l3: panelPhaseOf(rotation, 2),
                      })}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            <div className="rounded-md bg-muted p-3">
              <p className="text-sm text-muted-foreground">
                <FormulaLabel
                  label={t('loadManagement.maxContinuousPower')}
                  tip={circuitCapacityFormula(
                    t,
                    {
                      breakerRatingAmps: breakerAmps,
                      voltageV,
                      phaseConnections,
                      continuousLoad,
                    },
                    { voltageV: panelVoltageV, phases: panelPhases },
                  )}
                />
              </p>
              <p className="text-lg font-semibold">{formatNumber(maxContinuousKw, 1)} kW</p>
              <p className="text-xs text-muted-foreground">
                {t(
                  supply.threePhase
                    ? 'loadManagement.continuousLoadAppliedThreePhases'
                    : 'loadManagement.continuousLoadAppliedOnePhase',
                  {
                    voltage: supply.voltage,
                    percent: continuousLoad.percent,
                    source: continuousLoadSourceText(t, continuousLoad),
                  },
                )}
              </p>
            </div>
            {missedMinimumKw != null && (
              <CircuitMinimumWarning capacityKw={maxContinuousKw} minimumKw={missedMinimumKw} />
            )}
          </DialogBody>

          {mutation.isError && <SaveError error={saveError} />}

          <DialogFooter>
            <CancelButton onClick={onClose} />
            <SaveButton access="loadManagement:write" isPending={mutation.isPending} />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
