// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useMemo, useState } from 'react';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogForm,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { SaveButton } from '@/components/save-button';
import { api } from '@/lib/api';
import { wholeNumberError } from '@/lib/field-checks';
import { useFormErrors } from '@/hooks/use-form-errors';
import { formatNumber } from '@/lib/formatting';
import {
  PAD_MOUNT_TRANSFORMER_KVA,
  PANEL_VOLTAGES,
  STEP_DOWN_TRANSFORMER_KVA,
  TRANSFORMER_LOADING_LIMIT_RANGE,
  TRANSFORMER_PHASES,
  TRANSFORMER_POWER_FACTOR_RANGE,
  TRANSFORMER_RATED_KVA_RANGE,
  computeTransformerCapacityKw,
  isPanelVoltageAllowed,
  type TransformerKind,
} from '@evtivity/load-rules/load-allocation';
import { useSavedToast } from '@/components/saved-message';
import {
  flattenPanelNodes,
  formatKva,
  type TransformerItem,
  type TreeNode,
} from './load-management-types';
import { FormulaLabel } from './FormulaLabel';
import { safetyMarginHint, transformerCapacityFormula } from './infrastructure-formulas';
import { safetyMarginError } from './safety-margin';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

const CUSTOM = 'custom';
const UNRATED = '';

/** The standard kVA ratings the form offers for a kind of transformer. */
export function standardKvaRatings(kind: TransformerKind): readonly number[] {
  return kind === 'step_down' ? STEP_DOWN_TRANSFORMER_KVA : PAD_MOUNT_TRANSFORMER_KVA;
}

/** The kVA select value for a rating: a standard rating, CUSTOM, or UNRATED. */
export function kvaChoiceFor(kind: TransformerKind, ratedKva: number | null): string {
  if (ratedKva == null) return UNRATED;
  return standardKvaRatings(kind).includes(ratedKva) ? String(ratedKva) : CUSTOM;
}

interface TransformerFormProps {
  siteId: string;
  transformer?: TransformerItem;
  /** The site's hierarchy, for the panel that feeds a step-down transformer. */
  panels: TreeNode[];
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/** The fields as typed. */
interface TransformerValues {
  kind: TransformerKind;
  name: string;
  /** A standard rating, UNRATED, or a typed one behind CUSTOM_PREFIX: one field for a reload. */
  rating: string;
  phases: number;
  voltage: string;
  powerFactor: string;
  loadingLimit: string;
  safetyMargin: string;
  fedFromPanelId: string;
}

const CUSTOM_PREFIX = `${CUSTOM}:`;

/** The rating of the `rating` field in kVA, null when not rated. */
function ratedKvaOf(rating: string): number | null {
  if (rating === UNRATED) return null;
  return Number(rating.startsWith(CUSTOM_PREFIX) ? rating.slice(CUSTOM_PREFIX.length) : rating);
}

function transformerBody(values: TransformerValues) {
  return {
    kind: values.kind,
    name: values.name.trim(),
    ratedKva: ratedKvaOf(values.rating),
    phases: values.phases,
    secondaryVoltageV: values.voltage === '' ? null : Number(values.voltage),
    powerFactor: Number(values.powerFactor),
    loadingLimitPercent: Number(values.loadingLimit),
    safetyMarginKw: Number(values.safetyMargin),
    fedFromPanelId: values.kind === 'step_down' ? values.fedFromPanelId : null,
  };
}

function transformerValuesOf(transformer: TransformerItem | undefined): TransformerValues {
  const kind = transformer?.kind ?? 'service';
  const ratedKva = transformer?.ratedKva ?? null;
  const choice = kvaChoiceFor(kind, ratedKva);
  return {
    kind,
    name: transformer?.name ?? '',
    rating: choice === CUSTOM ? `${CUSTOM_PREFIX}${String(ratedKva ?? '')}` : choice,
    phases: transformer?.phases ?? 3,
    voltage: transformer?.secondaryVoltageV != null ? String(transformer.secondaryVoltageV) : '',
    powerFactor: String(transformer?.powerFactor ?? TRANSFORMER_POWER_FACTOR_RANGE.default),
    loadingLimit: String(
      transformer?.loadingLimitPercent ?? TRANSFORMER_LOADING_LIMIT_RANGE.default,
    ),
    safetyMargin: String(transformer?.safetyMarginKw ?? 0),
    fedFromPanelId: transformer?.fedFromPanelId ?? '',
  };
}

export function TransformerForm({
  siteId,
  transformer,
  panels,
  open,
  onClose,
  onSaved,
}: TransformerFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const isEdit = transformer != null;

  // The tab reads its records again every 5 seconds: an edited field stays.
  const [form, setForm, , base] = useLoadedValues<TransformerValues>(
    transformerValuesOf(transformer),
    undefined,
    { recordId: open ? (transformer?.id ?? 'new') : 'closed' },
  );
  const { kind, name, rating, phases, voltage, powerFactor, loadingLimit, safetyMargin } = form;
  const { fedFromPanelId } = form;
  const isCustom = rating.startsWith(CUSTOM_PREFIX);
  const kvaChoice = isCustom ? CUSTOM : rating;
  const customKva = isCustom ? rating.slice(CUSTOM_PREFIX.length) : '';
  const set = fieldSetter(setForm);
  const setKind = set('kind');
  const setName = set('name');
  const setKvaChoice = (choice: string): void => {
    set('rating')(choice === CUSTOM ? CUSTOM_PREFIX : choice);
  };
  const setCustomKva = (kva: string): void => {
    set('rating')(CUSTOM_PREFIX + kva);
  };
  const setPhases = set('phases');
  const setVoltage = set('voltage');
  const setPowerFactor = set('powerFactor');
  const setLoadingLimit = set('loadingLimit');
  const setSafetyMargin = set('safetyMargin');
  const setFedFromPanelId = set('fedFromPanelId');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  useEffect(() => {
    if (!open) return;
    setHasSubmitted(false);
    mutation.reset();
  }, [open, transformer?.id]);

  // A transformer that feeds panels keeps its type, its feeding panel and a rating
  // (the tree writer's rules), so the lists offer nothing else.
  const fedPanelIds = transformer?.panelIds;
  const feedsPanels = fedPanelIds != null && fedPanelIds.length > 0;
  const sitePanels = useMemo(() => flattenPanelNodes(panels), [panels]);
  // The chosen value stays in its list, also when another user linked a panel or changed the type
  // meanwhile: a select without it would show a value nobody chose.
  const panelOptions = feedsPanels
    ? sitePanels.filter((p) => p.id === transformer?.fedFromPanelId || p.id === fedFromPanelId)
    : sitePanels;
  const fedFromChoice = panelOptions.some((p) => p.id === fedFromPanelId) ? fedFromPanelId : '';
  const kindRatings = standardKvaRatings(kind);
  const kvaRatings =
    kvaChoice === UNRATED || kvaChoice === CUSTOM || kindRatings.includes(Number(kvaChoice))
      ? kindRatings
      : [...kindRatings, Number(kvaChoice)].sort((a, b) => a - b);

  function changeKind(next: TransformerKind): void {
    // A standard rating of the old kind that the new kind does not list stays
    // as a custom value, so the rating is never lost.
    if (kvaChoice !== UNRATED && kvaChoice !== CUSTOM) {
      if (!standardKvaRatings(next).includes(Number(kvaChoice))) {
        setCustomKva(kvaChoice);
      }
    }
    setKind(next);
  }

  const ratedKva = ratedKvaOf(rating);

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (name.trim() === '') errors.name = t('validation.required');
    else if (name.trim().length > 60) errors.name = t('validation.maxLength', { max: 60 });
    if (kvaChoice === CUSTOM) {
      const kva = Number(customKva);
      if (customKva.trim() === '') errors.ratedKva = t('validation.required');
      else if (!Number.isFinite(kva)) errors.ratedKva = t('validation.invalidNumber');
      else if (kva < TRANSFORMER_RATED_KVA_RANGE.min)
        errors.ratedKva = t('validation.min', { min: TRANSFORMER_RATED_KVA_RANGE.min });
      else if (kva > TRANSFORMER_RATED_KVA_RANGE.max)
        errors.ratedKva = t('validation.max', { max: TRANSFORMER_RATED_KVA_RANGE.max });
    }
    if (voltage !== '' && !isPanelVoltageAllowed(Number(voltage), phases)) {
      errors.secondaryVoltageV = t('loadManagement.threePhaseTransformerVoltageHint');
    }
    const pf = Number(powerFactor);
    if (powerFactor.trim() === '') errors.powerFactor = t('validation.required');
    else if (!Number.isFinite(pf)) errors.powerFactor = t('validation.invalidNumber');
    else if (pf < TRANSFORMER_POWER_FACTOR_RANGE.min)
      errors.powerFactor = t('validation.min', { min: TRANSFORMER_POWER_FACTOR_RANGE.min });
    else if (pf > TRANSFORMER_POWER_FACTOR_RANGE.max)
      errors.powerFactor = t('validation.max', { max: TRANSFORMER_POWER_FACTOR_RANGE.max });
    const limitError = wholeNumberError(
      t,
      loadingLimit,
      TRANSFORMER_LOADING_LIMIT_RANGE.min,
      TRANSFORMER_LOADING_LIMIT_RANGE.max,
    );
    if (limitError != null) errors.loadingLimitPercent = limitError;
    const marginError = safetyMarginError(
      t,
      safetyMargin,
      computeTransformerCapacityKw(ratedKva, Number(powerFactor), Number(loadingLimit)),
    );
    if (marginError != null) errors.safetyMarginKw = marginError;
    if (kind === 'step_down' && fedFromPanelId === '') {
      errors.fedFromPanelId = t('validation.selectRequired');
    }
    return errors;
  }

  const mutation = useMutation({
    mutationFn: async () => {
      const body = transformerBody(form);
      if (isEdit) {
        return api.patch(
          `/v1/sites/${siteId}/transformers/${transformer.id}`,
          changedFields(body, transformerBody(base)),
        );
      }
      return api.post(`/v1/sites/${siteId}/transformers`, body);
    },
    onSuccess: () => {
      savedToast();
      onSaved();
      onClose();
    },
  });

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(mutation, clientErrors, {
    kind,
    name,
    ratedKva,
    phases,
    secondaryVoltageV: voltage,
    powerFactor,
    loadingLimitPercent: loadingLimit,
    safetyMarginKw: safetyMargin,
    fedFromPanelId,
  });

  function fieldError(field: string): string | null {
    return hasSubmitted ? (errors[field] ?? null) : null;
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    mutation.mutate();
  }

  const capacityKw =
    ratedKva != null && Number.isFinite(ratedKva)
      ? computeTransformerCapacityKw(ratedKva, Number(powerFactor), Number(loadingLimit))
      : null;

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
            {isEdit ? t('loadManagement.editTransformer') : t('loadManagement.addTransformer')}
          </DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit} noValidate>
          <DialogBody className="grid grid-cols-1 gap-6">
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2 md:items-start">
              <FormField
                id="transformer-kind"
                label={t('loadManagement.transformerKind')}
                tip={
                  kind === 'service'
                    ? t('loadManagement.kindServiceHelp')
                    : t('loadManagement.kindStepDownHelp')
                }
                error={fieldError('kind')}
              >
                <Select
                  id="transformer-kind"
                  value={kind}
                  onChange={(e) => {
                    changeKind(e.target.value as TransformerKind);
                  }}
                >
                  {(!feedsPanels || kind === 'service') && (
                    <option value="service">{t('loadManagement.kindService')}</option>
                  )}
                  {(!feedsPanels || kind === 'step_down') && (
                    <option value="step_down">{t('loadManagement.kindStepDown')}</option>
                  )}
                </Select>
              </FormField>
              <FormField
                id="transformer-kva"
                label={t('loadManagement.ratedKva')}
                tip={t('loadManagement.ratedKvaHelp')}
                error={kvaChoice === CUSTOM ? null : fieldError('ratedKva')}
              >
                <Select
                  id="transformer-kva"
                  value={kvaChoice}
                  onChange={(e) => {
                    setKvaChoice(e.target.value);
                  }}
                >
                  {(!feedsPanels || kvaChoice === UNRATED) && (
                    <option value={UNRATED}>{t('loadManagement.ratedKvaUnknown')}</option>
                  )}
                  {kvaRatings.map((kva) => (
                    <option key={kva} value={String(kva)}>
                      {formatKva(kva)}
                    </option>
                  ))}
                  <option value={CUSTOM}>{t('loadManagement.ratedKvaCustom')}</option>
                </Select>
              </FormField>
              {kvaChoice === CUSTOM && (
                <FormField
                  id="transformer-custom-kva"
                  label={t('loadManagement.customRatedKva')}
                  error={fieldError('ratedKva')}
                  className="md:col-start-2"
                >
                  <DecimalInput
                    id="transformer-custom-kva"
                    value={customKva}
                    onChange={setCustomKva}
                  />
                </FormField>
              )}
            </div>

            {feedsPanels && (
              <p className="text-sm text-muted-foreground" data-testid="transformer-feeds">
                {t('loadManagement.transformerFeedsHint', {
                  panels: sitePanels
                    .filter((p) => fedPanelIds.includes(p.id))
                    .map((p) => p.name)
                    .join(', '),
                })}
              </p>
            )}

            <FormField
              id="transformer-name"
              label={t('loadManagement.transformerName')}
              error={fieldError('name')}
            >
              <Input
                id="transformer-name"
                value={name}
                maxLength={60}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="transformer-phases"
                label={t('loadManagement.phases')}
                error={fieldError('phases')}
              >
                <Select
                  id="transformer-phases"
                  value={phases}
                  onChange={(e) => {
                    setPhases(Number(e.target.value));
                  }}
                >
                  {TRANSFORMER_PHASES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </Select>
              </FormField>
              <FormField
                id="transformer-voltage"
                label={t('loadManagement.secondaryVoltage')}
                tip={
                  phases === 3 ? t('loadManagement.threePhaseTransformerVoltageHint') : undefined
                }
                error={fieldError('secondaryVoltageV')}
              >
                <Select
                  id="transformer-voltage"
                  value={voltage}
                  onChange={(e) => {
                    setVoltage(e.target.value);
                  }}
                >
                  <option value="">{t('loadManagement.voltageUnknown')}</option>
                  {PANEL_VOLTAGES.map((v) => (
                    <option key={v} value={String(v)}>
                      {v} V
                    </option>
                  ))}
                </Select>
              </FormField>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="transformer-power-factor"
                label={t('loadManagement.powerFactor')}
                tip={t('loadManagement.powerFactorHelp')}
                error={fieldError('powerFactor')}
              >
                <DecimalInput
                  id="transformer-power-factor"
                  value={powerFactor}
                  onChange={setPowerFactor}
                  decimalScale={2}
                />
              </FormField>
              <FormField
                id="transformer-loading-limit"
                label={t('loadManagement.loadingLimit')}
                tip={t('loadManagement.loadingLimitHelp')}
                error={fieldError('loadingLimitPercent')}
              >
                <Input
                  id="transformer-loading-limit"
                  type="number"
                  inputMode="numeric"
                  value={loadingLimit}
                  onChange={(e) => {
                    setLoadingLimit(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <FormField
              id="transformer-safety-margin"
              label={t('loadManagement.safetyMargin')}
              tip={safetyMarginHint(
                t,
                'transformer',
                isEdit ? { usableKw: capacityKw, marginKw: Number(safetyMargin), phases } : null,
              )}
              error={fieldError('safetyMarginKw')}
            >
              <DecimalInput
                id="transformer-safety-margin"
                value={safetyMargin}
                onChange={setSafetyMargin}
              />
            </FormField>

            {kind === 'step_down' && (
              <FormField
                id="transformer-fed-from"
                label={t('loadManagement.fedFromPanel')}
                tip={t('loadManagement.fedFromPanelHelp')}
                error={fieldError('fedFromPanelId')}
              >
                <Select
                  id="transformer-fed-from"
                  value={fedFromChoice}
                  onChange={(e) => {
                    setFedFromPanelId(e.target.value);
                  }}
                >
                  {(!feedsPanels || fedFromChoice === '') && (
                    <option value="">{t('loadManagement.selectPanel')}</option>
                  )}
                  {panelOptions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            <div className="rounded-md bg-muted p-3" data-testid="transformer-capacity">
              <p className="text-sm text-muted-foreground">
                <FormulaLabel
                  label={t('loadManagement.transformerCapacity')}
                  tip={
                    capacityKw != null && Number.isFinite(capacityKw)
                      ? transformerCapacityFormula(t, {
                          ratedKva,
                          powerFactor: Number(powerFactor),
                          loadingLimitPercent: Number(loadingLimit),
                        })
                      : null
                  }
                />
              </p>
              {capacityKw != null && Number.isFinite(capacityKw) ? (
                <>
                  <p className="text-lg font-semibold">{formatNumber(capacityKw, 1)} kW</p>
                  <p className="text-xs text-muted-foreground">
                    {t('loadManagement.transformerCapacityRule')}
                  </p>
                </>
              ) : (
                <p className="text-sm">{t('loadManagement.transformerCapacityUnrated')}</p>
              )}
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
