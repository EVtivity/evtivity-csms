// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { BREAKER_RATING_MAX_AMPS } from '@evtivity/lib/electrical-limits';
import { useState, useEffect, useMemo } from 'react';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogForm,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { SaveButton } from '@/components/save-button';
import { requiredError, wholeNumberError } from '@/lib/field-checks';
import { api } from '@/lib/api';
import {
  PANEL_VOLTAGES,
  SUB_PANEL_PHASE_CONNECTIONS,
  computeMaxContinuousKw,
  isPanelVoltageAllowed,
  isSubPanelPhaseConnectionAllowed,
  type ContinuousLoad,
} from '@evtivity/load-rules/load-allocation';
import { formatNumber } from '@/lib/formatting';
import { useFormErrors } from '@/hooks/use-form-errors';
import { useSavedToast } from '@/components/saved-message';
import {
  flattenPanelNodes,
  parentPanelIds,
  type TransformerItem,
  type TreeNode,
} from './load-management-types';
import { FormulaLabel } from './FormulaLabel';
import { panelCapacityFormula, safetyMarginHint } from './infrastructure-formulas';
import { safetyMarginError } from './safety-margin';
import { ContinuousLoadField } from './ContinuousLoadField';
import {
  continuousLoadError,
  continuousLoadInput,
  continuousLoadOfInput,
  continuousLoadSourceText,
  continuousLoadValue,
  useSiteContinuousLoadDefault,
} from './continuous-load';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface PanelStatus {
  type?: 'panel' | 'circuit' | 'transformer';
  id: string;
  name: string;
  breakerRatingAmps: number;
  voltageV: number;
  phases: number;
  maxContinuousKw: number;
  continuousLoadPercent?: number | null;
  continuousLoad?: ContinuousLoad | null;
  safetyMarginKw: number;
  oversubscriptionRatio: number;
  phaseConnections?: string | null;
  currentDrawKw: number;
  availableKw: number;
  utilization: number;
  circuits: unknown[];
  childPanels: PanelStatus[];
  unmanagedLoads: unknown[];
}

interface PanelFormProps {
  siteId: string;
  panel?: PanelStatus;
  panels: PanelStatus[];
  /** The site's transformers, for Fed by Transformer. */
  transformers?: TransformerItem[];
  /** The parent of a new panel (Add Sub-Panel). */
  defaultParentPanelId?: string;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * The transformers that may feed a panel: a top-level panel takes a rated
 * service transformer, a sub-panel a rated step-down transformer fed from
 * its parent (the tree writer's rules).
 */
export function transformerOptionsFor(
  transformers: TransformerItem[],
  parentPanelId: string | null,
): TransformerItem[] {
  return transformers.filter((tx) => {
    if (tx.ratedKva == null) return false;
    if (parentPanelId == null) return tx.kind === 'service';
    return tx.kind === 'step_down' && tx.fedFromPanelId === parentPanelId;
  });
}

/** The fields as typed. */
interface PanelValues {
  name: string;
  parentPanelId: string | null;
  breakerRatingAmps: string;
  voltageV: number;
  phases: number;
  safetyMarginKw: string;
  oversubscriptionRatio: string;
  phaseConnections: string | null;
  continuousPercent: string;
}

export function PanelForm({
  siteId,
  panel,
  panels,
  open,
  transformers = [],
  defaultParentPanelId,
  onClose,
  onSaved,
}: PanelFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const isEdit = panel != null;

  // The tab reads its records again every 5 seconds: an edited field stays.
  const [form, setForm, , base] = useLoadedValues<PanelValues>(
    {
      name: panel?.name ?? '',
      parentPanelId: panel == null ? (defaultParentPanelId ?? null) : null,
      breakerRatingAmps: String(panel?.breakerRatingAmps ?? 200),
      voltageV: panel?.voltageV ?? 240,
      phases: panel?.phases ?? 1,
      safetyMarginKw: String(panel?.safetyMarginKw ?? 0),
      oversubscriptionRatio: String(panel?.oversubscriptionRatio ?? 1),
      phaseConnections: panel?.phaseConnections ?? null,
      continuousPercent: panel != null ? continuousLoadInput(panel) : '',
    },
    undefined,
    { recordId: open ? (panel?.id ?? 'new') : 'closed' },
  );
  const {
    name,
    parentPanelId,
    breakerRatingAmps,
    voltageV,
    phases,
    safetyMarginKw,
    oversubscriptionRatio,
    phaseConnections,
    continuousPercent,
  } = form;
  const set = fieldSetter(setForm);
  const setName = set('name');
  const setParentPanelId = set('parentPanelId');
  const setBreakerRatingAmps = set('breakerRatingAmps');
  const setVoltageV = set('voltageV');
  const setPhases = set('phases');
  const setSafetyMarginKw = set('safetyMarginKw');
  const setOversubscriptionRatio = set('oversubscriptionRatio');
  const setPhaseConnections = set('phaseConnections');
  const setContinuousPercent = set('continuousPercent');
  // Undefined until the user picks one: the stored link shows, also when the
  // transformers load after the form opened.
  const [pickedTransformerId, setPickedTransformerId] = useState<string | null | undefined>();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const defaultPercent = useSiteContinuousLoadDefault(siteId);

  useEffect(() => {
    if (!open) return;
    setPickedTransformerId(undefined);
    setHasSubmitted(false);
    mutation.reset();
  }, [open, panel?.id]);

  // A new panel picks its parent; an existing one keeps it (the panel PATCH
  // does not move a panel), so its form shows no parent select.
  const availableParents = useMemo(
    () => (isEdit ? [] : flattenPanelNodes(panels)),
    [panels, isEdit],
  );

  const effectiveParentId = useMemo(
    () => (isEdit ? (parentPanelIds(panels as TreeNode[]).get(panel.id) ?? null) : parentPanelId),
    [panels, isEdit, panel, parentPanelId],
  );

  // The parent decides whether the feeding phases apply.
  const parentPhases = useMemo(
    () => flattenPanelNodes(panels).find((p) => p.id === effectiveParentId)?.phases ?? null,
    [panels, effectiveParentId],
  );

  const transformerOptions = useMemo(
    () => transformerOptionsFor(transformers, effectiveParentId),
    [transformers, effectiveParentId],
  );
  const transformerId =
    pickedTransformerId !== undefined
      ? pickedTransformerId
      : isEdit
        ? (transformers.find((tx) => tx.panelIds.includes(panel.id))?.id ?? null)
        : null;
  // A link the options no longer offer (a new parent) is dropped.
  const selectedTransformerId =
    transformerId != null && transformerOptions.some((tx) => tx.id === transformerId)
      ? transformerId
      : null;
  const showPhaseConnections = isSubPanelPhaseConnectionAllowed(phases, parentPhases);

  const continuousLoad = continuousLoadOfInput(continuousPercent, defaultPercent);
  // A text that is no number counts as empty here, so the capacity below never shows NaN.
  const breakerAmps = Number(breakerRatingAmps) || 0;
  const maxContinuousKw = computeMaxContinuousKw(
    breakerAmps,
    voltageV,
    phases,
    continuousLoad.percent,
  );

  const panelBody = (values: PanelValues) => ({
    name: values.name,
    breakerRatingAmps: Number(values.breakerRatingAmps),
    voltageV: values.voltageV,
    phases: values.phases,
    continuousLoadPercent: continuousLoadValue(values.continuousPercent),
    safetyMarginKw: Number(values.safetyMarginKw),
    oversubscriptionRatio: Number(values.oversubscriptionRatio),
    // On edit, null clears the feeding phases (the load counts on every
    // parent phase).
    ...(isSubPanelPhaseConnectionAllowed(values.phases, parentPhases) &&
    values.phaseConnections != null
      ? { phaseConnections: values.phaseConnections }
      : isEdit
        ? { phaseConnections: null }
        : {}),
  });

  const mutation = useMutation({
    mutationFn: async () => {
      if (isEdit) {
        return api.patch(`/v1/sites/${siteId}/panels/${panel.id}`, {
          ...changedFields(panelBody(form), panelBody(base)),
          // Null clears the link; an untouched field sends nothing: the
          // transformers may not be loaded, or another user linked it meanwhile.
          ...(pickedTransformerId !== undefined ? { transformerId: selectedTransformerId } : {}),
        });
      }
      const body = {
        ...panelBody(form),
        parentPanelId,
        ...(selectedTransformerId != null ? { transformerId: selectedTransformerId } : {}),
      };
      return api.post(`/v1/sites/${siteId}/panels`, body);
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
    if (!isPanelVoltageAllowed(voltageV, phases)) {
      errors.voltageV = t('loadManagement.threePhaseVoltageHint');
    }
    const percentError = continuousLoadError(continuousPercent, t);
    if (percentError != null) errors.continuousLoadPercent = percentError;
    const marginError = safetyMarginError(
      t,
      safetyMarginKw,
      // Without a valid breaker rating there is no capacity to compare with.
      breakerError == null ? maxContinuousKw : null,
    );
    if (marginError != null) errors.safetyMarginKw = marginError;
    const ratio = Number(oversubscriptionRatio);
    if (oversubscriptionRatio.trim() === '') {
      errors.oversubscriptionRatio = t('validation.required');
    } else if (!Number.isFinite(ratio)) {
      errors.oversubscriptionRatio = t('validation.invalidNumber');
    } else if (ratio < 1) {
      errors.oversubscriptionRatio = t('validation.min', { min: 1 });
    } else if (ratio > 3) {
      errors.oversubscriptionRatio = t('validation.max', { max: 3 });
    }
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(mutation, clientErrors, {
    name,
    parentPanelId,
    breakerRatingAmps,
    voltageV,
    phases,
    continuousLoadPercent: continuousPercent,
    safetyMarginKw,
    oversubscriptionRatio,
    phaseConnections,
    transformerId: selectedTransformerId,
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
            {isEdit ? t('loadManagement.editPanel') : t('loadManagement.addPanel')}
          </DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit}>
          <DialogBody className="grid grid-cols-1 gap-6">
            <FormField
              id="panel-name"
              label={t('loadManagement.panelName')}
              error={hasSubmitted && errors.name}
            >
              <Input
                id="panel-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>

            {availableParents.length > 0 && (
              <FormField
                id="parent-panel"
                label={t('loadManagement.parentPanel')}
                error={hasSubmitted && errors.parentPanelId}
              >
                <Select
                  id="parent-panel"
                  value={parentPanelId ?? ''}
                  onChange={(e) => {
                    setParentPanelId(e.target.value || null);
                  }}
                >
                  <option value="">{t('loadManagement.noParent')}</option>
                  {availableParents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="breaker-rating"
                label={t('loadManagement.breakerRating')}
                error={hasSubmitted && errors.breakerRatingAmps}
              >
                <Input
                  id="breaker-rating"
                  type="number"
                  min={1}
                  value={breakerRatingAmps}
                  onChange={(e) => {
                    setBreakerRatingAmps(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="voltage"
                label={t('loadManagement.voltage')}
                tip={phases === 3 ? t('loadManagement.threePhaseVoltageHint') : undefined}
                error={hasSubmitted && errors.voltageV}
              >
                <Select
                  id="voltage"
                  value={voltageV}
                  onChange={(e) => {
                    setVoltageV(Number(e.target.value));
                  }}
                >
                  {PANEL_VOLTAGES.map((v) => (
                    <option key={v} value={v}>
                      {v} V
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <ContinuousLoadField
              id="panel-continuous-load"
              value={continuousPercent}
              onChange={setContinuousPercent}
              defaultPercent={defaultPercent}
              error={hasSubmitted ? (errors.continuousLoadPercent ?? null) : null}
            />

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="phases"
                label={t('loadManagement.phases')}
                error={hasSubmitted && errors.phases}
              >
                <Select
                  id="phases"
                  value={phases}
                  onChange={(e) => {
                    setPhases(Number(e.target.value));
                  }}
                >
                  <option value={1}>1</option>
                  <option value={3}>3</option>
                </Select>
              </FormField>
              <FormField
                id="safety-margin"
                label={t('loadManagement.safetyMargin')}
                tip={safetyMarginHint(
                  t,
                  'panel',
                  isEdit
                    ? { usableKw: maxContinuousKw, marginKw: Number(safetyMarginKw), phases }
                    : null,
                )}
                error={hasSubmitted ? errors.safetyMarginKw : undefined}
              >
                <DecimalInput
                  id="safety-margin"
                  value={safetyMarginKw}
                  onChange={setSafetyMarginKw}
                  invalid={hasSubmitted && errors.safetyMarginKw != null}
                />
              </FormField>
            </div>

            {showPhaseConnections && (
              <FormField
                id="panel-phase-connections"
                label={t('loadManagement.subPanelPhaseConnections')}
                tip={t('loadManagement.subPanelPhaseConnectionsHint')}
                error={hasSubmitted && errors.phaseConnections}
              >
                <Select
                  id="panel-phase-connections"
                  value={phaseConnections ?? ''}
                  onChange={(e) => {
                    setPhaseConnections(e.target.value || null);
                  }}
                >
                  <option value="">{t('loadManagement.subPanelPhaseUnknown')}</option>
                  {SUB_PANEL_PHASE_CONNECTIONS.map((value) => (
                    <option key={value} value={value}>
                      {value.replace(/(L\d)(?=L)/g, '$1+')}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            <FormField
              id="panel-transformer"
              label={t('loadManagement.fedByTransformer')}
              tip={
                effectiveParentId == null
                  ? t('loadManagement.fedByTransformerHelpTop')
                  : t('loadManagement.fedByTransformerHelpSub')
              }
              error={hasSubmitted && errors.transformerId}
            >
              <Select
                id="panel-transformer"
                value={selectedTransformerId ?? ''}
                onChange={(e) => {
                  setPickedTransformerId(e.target.value || null);
                }}
              >
                <option value="">{t('loadManagement.fedByTransformerNone')}</option>
                {transformerOptions.map((tx) => (
                  <option key={tx.id} value={tx.id}>
                    {tx.name}
                  </option>
                ))}
              </Select>
            </FormField>

            <FormField
              id="oversubscription-ratio"
              label={t('loadManagement.oversubscriptionRatio')}
              tip={t('loadManagement.oversubscriptionWarning')}
              error={hasSubmitted ? errors.oversubscriptionRatio : undefined}
            >
              <DecimalInput
                id="oversubscription-ratio"
                value={oversubscriptionRatio}
                onChange={setOversubscriptionRatio}
                invalid={hasSubmitted && errors.oversubscriptionRatio != null}
              />
            </FormField>

            <div className="rounded-md bg-muted p-3">
              <p className="text-sm text-muted-foreground">
                <FormulaLabel
                  label={t('loadManagement.maxContinuousPower')}
                  tip={panelCapacityFormula(t, {
                    breakerRatingAmps: breakerAmps,
                    voltageV,
                    phases,
                    continuousLoad,
                  })}
                />
              </p>
              <p className="text-lg font-semibold">{formatNumber(maxContinuousKw, 1)} kW</p>
              <p className="text-xs text-muted-foreground">
                {t('loadManagement.continuousLoadApplied', {
                  percent: continuousLoad.percent,
                  source: continuousLoadSourceText(t, continuousLoad),
                })}
              </p>
            </div>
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
