// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState, useEffect } from 'react';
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
import { api } from '@/lib/api';
import { FieldLabel } from './FieldHint';
import { getErrorMessage } from '@/lib/error-message';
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
  stations: { chargingKind?: 'ac' | 'dc' }[];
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

  const [name, setName] = useState('');
  const [breakerRatingAmps, setBreakerRatingAmps] = useState(40);
  const [phaseConnections, setPhaseConnections] = useState<string | null>(null);
  const [voltageV, setVoltageV] = useState<number | null>(null);
  const [phaseRotation, setPhaseRotation] = useState<string | null>(null);
  const [continuousPercent, setContinuousPercent] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const defaultPercent = useSiteContinuousLoadDefault(siteId);

  useEffect(() => {
    if (open) {
      if (circuit != null) {
        setName(circuit.name);
        setBreakerRatingAmps(circuit.breakerRatingAmps);
        setPhaseConnections(circuit.phaseConnections ?? null);
        setVoltageV(circuit.voltageV ?? null);
        setPhaseRotation(circuit.phaseRotation ?? null);
        setContinuousPercent(continuousLoadInput(circuit));
      } else {
        setName('');
        setBreakerRatingAmps(40);
        setPhaseConnections(null);
        setVoltageV(null);
        setPhaseRotation(null);
        setContinuousPercent('');
      }
      setHasSubmitted(false);
    }
  }, [open, circuit]);

  // A circuit of a single-phase panel can run below the panel voltage (a
  // 120 V branch of a 240 V split-phase panel).
  const circuitVoltages: number[] =
    panelPhases === 3 ? [] : PANEL_VOLTAGES.filter((v) => v < panelVoltageV);
  const usedVoltageV = effectiveCircuitVoltageV(voltageV, panelVoltageV, panelPhases);

  const conductorPhases = circuitConductorPhases(phaseConnections, panelPhases);
  const continuousLoad = continuousLoadOfInput(continuousPercent, defaultPercent);
  const maxContinuousKw = computeMaxContinuousKw(
    breakerRatingAmps,
    usedVoltageV,
    conductorPhases,
    continuousLoad.percent,
  );
  const missedMinimumKw = circuitMinimumKwMissed({
    breakerRatingAmps,
    continuousLoadPercent: continuousLoad.percent,
    usedVoltageV,
    conductorPhases,
    stations: circuit?.stations ?? [],
  });
  const percentError = continuousLoadError(continuousPercent, t);
  const supply = circuitSupplyLabel(usedVoltageV, conductorPhases);
  // A rotation names three phases, so a circuit on fewer has none.
  const sentPhaseRotation = conductorPhases === 3 ? phaseRotation : null;

  const mutation = useMutation({
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        name,
        breakerRatingAmps,
        continuousLoadPercent: continuousLoadValue(continuousPercent),
      };
      // On edit, Auto (null) puts the circuit back on every panel phase.
      if (phaseConnections != null || isEdit) body.phaseConnections = phaseConnections;
      // On edit, null puts the circuit back on the panel voltage.
      const sentVoltageV = usedVoltageV === panelVoltageV ? null : usedVoltageV;
      if (sentVoltageV != null || isEdit) body.voltageV = sentVoltageV;
      if (sentPhaseRotation != null || isEdit) body.phaseRotation = sentPhaseRotation;
      if (isEdit) {
        return api.patch(`/v1/sites/${siteId}/panels/${panelId}/circuits/${circuit.id}`, body);
      }
      return api.post(`/v1/sites/${siteId}/panels/${panelId}/circuits`, body);
    },
    onSuccess: () => {
      savedToast();
      onSaved();
      onClose();
    },
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (percentError != null) return;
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
            <FormField id="circuit-name" label={t('loadManagement.circuitName')}>
              <Input
                id="circuit-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
                required
              />
            </FormField>

            <FormField id="circuit-breaker" label={t('loadManagement.breakerRating')}>
              <Input
                id="circuit-breaker"
                type="number"
                min={1}
                value={breakerRatingAmps}
                onChange={(e) => {
                  setBreakerRatingAmps(Number(e.target.value));
                }}
                required
              />
            </FormField>

            <ContinuousLoadField
              id="circuit-continuous-load"
              value={continuousPercent}
              onChange={setContinuousPercent}
              defaultPercent={defaultPercent}
              error={hasSubmitted ? percentError : null}
            />

            {circuitVoltages.length > 0 && (
              <div className="grid gap-2">
                <FieldLabel
                  htmlFor="circuit-voltage"
                  label={t('loadManagement.circuitVoltage')}
                  hint={t('loadManagement.circuitVoltageHint')}
                />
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
                      {v}V
                    </option>
                  ))}
                </Select>
              </div>
            )}

            {panelPhases === 3 && (
              <FormField id="phase-connections" label={t('loadManagement.phaseConnections')}>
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
              <div className="grid gap-2">
                <FieldLabel
                  htmlFor="phase-rotation"
                  label={t('loadManagement.phaseRotation')}
                  hint={t('loadManagement.phaseRotationHint')}
                />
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
              </div>
            )}

            <div className="rounded-md bg-muted p-3">
              <p className="text-sm text-muted-foreground">
                <FormulaLabel
                  label={t('loadManagement.maxContinuousPower')}
                  tip={circuitCapacityFormula(
                    t,
                    { breakerRatingAmps, voltageV, phaseConnections, continuousLoad },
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

          {mutation.isError && (
            <SaveError>{getErrorMessage(mutation.error, t, 'loadManagement.saveFailed')}</SaveError>
          )}

          <DialogFooter>
            <CancelButton onClick={onClose} />
            <SaveButton access="loadManagement:write" isPending={mutation.isPending} />
          </DialogFooter>
        </DialogForm>
      </DialogContent>
    </Dialog>
  );
}
