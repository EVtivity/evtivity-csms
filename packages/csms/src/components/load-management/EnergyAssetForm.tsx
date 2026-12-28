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
import {
  ENERGY_ASSET_RATING_RANGE,
  ENERGY_ASSET_READING_TTL_RANGE,
  ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS,
  ENERGY_ASSET_RESERVE_RANGE,
} from '@evtivity/load-rules/energy-supply';
import {
  flattenPanelNodes,
  type EnergyAssetItem,
  type TransformerItem,
  type TreeNode,
  readingTtlGivesNoCredit,
} from './load-management-types';
import { useSavedToast } from '@/components/saved-message';
import { useSolarCarportRow } from './use-solar-carport-row';
import { InfoNote } from '@/components/ui/info-note';
import { CancelButton } from '@/components/cancel-button';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

type AssetType = EnergyAssetItem['type'];
type Telemetry = EnergyAssetItem['telemetry'];

/** Connection select value: `transformer:<id>`, `panel:<id>`, or '' for none. */
export function connectionValue(
  asset: Pick<EnergyAssetItem, 'connectionTransformerId' | 'connectionPanelId'>,
): string {
  if (asset.connectionTransformerId != null) return `transformer:${asset.connectionTransformerId}`;
  if (asset.connectionPanelId != null) return `panel:${asset.connectionPanelId}`;
  return '';
}

/** The two connection fields of the API body for a connection select value. */
export function connectionFields(value: string): {
  connectionTransformerId: string | null;
  connectionPanelId: string | null;
} {
  if (value.startsWith('transformer:')) {
    return { connectionTransformerId: value.slice('transformer:'.length), connectionPanelId: null };
  }
  if (value.startsWith('panel:')) {
    return { connectionTransformerId: null, connectionPanelId: value.slice('panel:'.length) };
  }
  return { connectionTransformerId: null, connectionPanelId: null };
}

interface EnergyAssetFormProps {
  siteId: string;
  asset?: EnergyAssetItem | undefined;
  transformers: TransformerItem[];
  panels: TreeNode[];
  /** The installation accepts simulated readings (`simulatedEnergyAssetsAllowed`). */
  simulatedAllowed: boolean;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

const text = (value: number | null | undefined): string => (value == null ? '' : String(value));

/** The fields as typed. */
interface EnergyAssetValues {
  type: AssetType;
  name: string;
  capacityKwh: string;
  peakKwp: string;
  inverterKw: string;
  maxDischargeKw: string;
  maxChargeKw: string;
  phases: number;
  connection: string;
  gridCharging: 'never' | 'possible';
  reservePercent: string;
  telemetry: Telemetry;
  ttl: string;
}

function assetBody(values: EnergyAssetValues) {
  const num = (value: string): number | null => (value.trim() === '' ? null : Number(value));
  return {
    name: values.name.trim(),
    inverterKw: num(values.inverterKw),
    phases: values.phases,
    ...connectionFields(values.connection),
    telemetry: values.telemetry,
    ...(values.telemetry !== 'none' ? { readingTtlSeconds: Number(values.ttl) } : {}),
    ...(values.type === 'battery'
      ? {
          capacityKwh: num(values.capacityKwh),
          maxDischargeKw: num(values.maxDischargeKw),
          maxChargeKw: num(values.maxChargeKw),
          gridCharging: values.gridCharging,
          reservePercent: Number(values.reservePercent),
        }
      : { peakKwp: num(values.peakKwp) }),
  };
}

export function EnergyAssetForm({
  siteId,
  asset,
  transformers,
  panels,
  simulatedAllowed,
  open,
  onClose,
  onSaved,
}: EnergyAssetFormProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const isEdit = asset != null;

  // The tab reads its records again every 5 seconds: an edited field stays.
  const [form, setForm, , base] = useLoadedValues<EnergyAssetValues>(
    {
      type: asset?.type ?? 'battery',
      name: asset?.name ?? '',
      capacityKwh: text(asset?.capacityKwh),
      peakKwp: text(asset?.peakKwp),
      inverterKw: text(asset?.inverterKw),
      maxDischargeKw: text(asset?.maxDischargeKw),
      maxChargeKw: text(asset?.maxChargeKw),
      phases: asset?.phases ?? 3,
      connection: asset != null ? connectionValue(asset) : '',
      gridCharging: asset?.gridCharging ?? 'possible',
      reservePercent: String(asset?.reservePercent ?? ENERGY_ASSET_RESERVE_RANGE.default),
      telemetry: asset?.telemetry ?? 'none',
      ttl: String(asset?.readingTtlSeconds ?? ENERGY_ASSET_READING_TTL_RANGE.default),
    },
    undefined,
    { recordId: open ? (asset?.id ?? 'new') : 'closed' },
  );
  const { type, name, capacityKwh, peakKwp, inverterKw, maxDischargeKw, maxChargeKw } = form;
  const { phases, connection, gridCharging, reservePercent, telemetry, ttl } = form;
  const set = fieldSetter(setForm);
  const setType = set('type');
  const setName = set('name');
  const setCapacityKwh = set('capacityKwh');
  const setPeakKwp = set('peakKwp');
  const setInverterKw = set('inverterKw');
  const setMaxDischargeKw = set('maxDischargeKw');
  const setMaxChargeKw = set('maxChargeKw');
  const setPhases = set('phases');
  const setConnection = set('connection');
  const setGridCharging = set('gridCharging');
  const setReservePercent = set('reservePercent');
  const setTelemetry = set('telemetry');
  const setTtl = set('ttl');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // The lot row a solar carport covers (a parking lot without a saved layout).
  const carport = useSolarCarportRow(siteId, open);
  const [pickedSolarRow, setPickedSolarRow] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    setPickedSolarRow(null);
    setHasSubmitted(false);
    mutation.reset();
  }, [open, asset?.id]);

  // The canopy's row until the user picks one; the layout may load after the
  // form opened.
  const solarRow = pickedSolarRow ?? carport.rowOf(asset?.id);
  const showsCarportRow = type === 'solar' && carport.available;

  const panelOptions = useMemo(() => flattenPanelNodes(panels), [panels]);
  // Simulated readings are offered where the installation allows them, and
  // kept on an asset that already has them.
  const showSimulated = simulatedAllowed || asset?.telemetry === 'simulated';

  function ratingError(value: string, integer: boolean): string | null {
    if (value.trim() === '') return null;
    const { min, max } = ENERGY_ASSET_RATING_RANGE;
    if (integer) return wholeNumberError(t, value, min, max) ?? null;
    const n = Number(value);
    if (!Number.isFinite(n)) return t('validation.invalidNumber');
    if (n < 0.1) return t('validation.min', { min: 0.1 });
    if (n > max) return t('validation.max', { max });
    return null;
  }

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    const put = (field: string, message: string | null | undefined): void => {
      if (message != null) errors[field] = message;
    };
    if (name.trim() === '') errors.name = t('validation.required');
    else if (name.trim().length > 60) errors.name = t('validation.maxLength', { max: 60 });
    put('inverterKw', ratingError(inverterKw, false));
    if (type === 'battery') {
      put('capacityKwh', ratingError(capacityKwh, true));
      put('maxDischargeKw', ratingError(maxDischargeKw, false));
      put('maxChargeKw', ratingError(maxChargeKw, false));
      const { min, max } = ENERGY_ASSET_RESERVE_RANGE;
      put('reservePercent', wholeNumberError(t, reservePercent, min, max));
    } else {
      put('peakKwp', ratingError(peakKwp, true));
    }
    if (telemetry !== 'none') {
      const { min, max } = ENERGY_ASSET_READING_TTL_RANGE;
      put('readingTtlSeconds', wholeNumberError(t, ttl, min, max));
    }
    return errors;
  }

  const mutation = useMutation({
    mutationFn: async () => {
      const carportRow =
        showsCarportRow && (asset == null || solarRow !== carport.rowOf(asset.id))
          ? { carportRow: solarRow }
          : {};
      if (asset != null) {
        const { connectionPanelId, connectionTransformerId, ...edited } = changedFields(
          assetBody(form),
          assetBody(base),
        );
        await api.patch(`/v1/sites/${siteId}/energy-assets/${asset.id}`, {
          ...edited,
          // The connection is one choice: both of its fields go together.
          ...(connectionPanelId !== undefined || connectionTransformerId !== undefined
            ? connectionFields(connection)
            : {}),
          ...carportRow,
        });
      } else {
        await api.post(`/v1/sites/${siteId}/energy-assets`, {
          type,
          ...assetBody(form),
          ...carportRow,
        });
      }
    },
    onSuccess: () => {
      savedToast();
      onSaved();
      onClose();
    },
  });

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(mutation, clientErrors, {
    type,
    name,
    inverterKw,
    phases,
    connectionTransformerId: connection,
    connectionPanelId: connection,
    telemetry,
    readingTtlSeconds: ttl,
    capacityKwh,
    maxDischargeKw,
    maxChargeKw,
    gridCharging,
    reservePercent,
    peakKwp,
    carportRow: solarRow,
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

  function decimalField(
    id: string,
    field: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    help?: string,
  ): React.JSX.Element {
    const error = fieldError(field);
    return (
      <FormField id={id} label={label} error={error} help={error == null ? help : undefined}>
        <DecimalInput id={id} value={value} onChange={onChange} />
      </FormField>
    );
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
            {isEdit ? t('loadManagement.editEnergyAsset') : t('loadManagement.addEnergyAsset')}
          </DialogTitle>
        </DialogHeader>
        <DialogForm onSubmit={handleSubmit} noValidate>
          <DialogBody className="grid grid-cols-1 gap-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="asset-type"
                label={t('loadManagement.assetType')}
                error={fieldError('type')}
              >
                <Select
                  id="asset-type"
                  value={type}
                  disabled={isEdit}
                  onChange={(e) => {
                    setType(e.target.value as AssetType);
                  }}
                >
                  <option value="battery">{t('loadManagement.assetTypeBattery')}</option>
                  <option value="solar">{t('loadManagement.assetTypeSolar')}</option>
                </Select>
              </FormField>
              <FormField
                id="asset-name"
                label={t('loadManagement.assetName')}
                error={fieldError('name')}
              >
                <Input
                  id="asset-name"
                  value={name}
                  maxLength={60}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {type === 'battery'
                ? decimalField(
                    'asset-capacity',
                    'capacityKwh',
                    t('loadManagement.capacityKwh'),
                    capacityKwh,
                    setCapacityKwh,
                  )
                : decimalField(
                    'asset-peak',
                    'peakKwp',
                    t('loadManagement.peakKwp'),
                    peakKwp,
                    setPeakKwp,
                  )}
              {decimalField(
                'asset-inverter',
                'inverterKw',
                t('loadManagement.inverterKw'),
                inverterKw,
                setInverterKw,
                t('loadManagement.inverterKwHelp'),
              )}
            </div>

            {showsCarportRow && (
              <FormField
                id="asset-solar-row"
                label={t('sites.layoutSettings.solarRow')}
                help={t('loadManagement.solarRowHelp')}
                error={fieldError('carportRow')}
              >
                <Select
                  id="asset-solar-row"
                  value={String(solarRow)}
                  onChange={(e) => {
                    setPickedSolarRow(Number(e.target.value));
                  }}
                >
                  {Array.from({ length: carport.rows }, (_, r) => (
                    <option key={r} value={r}>
                      {t('sites.layoutSettings.rowNumber', { n: r + 1 })}
                    </option>
                  ))}
                </Select>
              </FormField>
            )}

            {type === 'battery' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {decimalField(
                  'asset-discharge',
                  'maxDischargeKw',
                  t('loadManagement.maxDischargeKw'),
                  maxDischargeKw,
                  setMaxDischargeKw,
                )}
                {decimalField(
                  'asset-charge',
                  'maxChargeKw',
                  t('loadManagement.maxChargeKw'),
                  maxChargeKw,
                  setMaxChargeKw,
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="asset-phases"
                label={t('loadManagement.phases')}
                error={fieldError('phases')}
              >
                <Select
                  id="asset-phases"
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
                id="asset-connection"
                label={t('loadManagement.connectionPoint')}
                error={fieldError('connectionTransformerId') ?? fieldError('connectionPanelId')}
              >
                <Select
                  id="asset-connection"
                  value={connection}
                  onChange={(e) => {
                    setConnection(e.target.value);
                  }}
                >
                  <option value="">{t('loadManagement.connectionNone')}</option>
                  {transformers.length > 0 && (
                    <optgroup label={t('loadManagement.connectionTransformers')}>
                      {transformers.map((tx) => (
                        <option key={tx.id} value={`transformer:${tx.id}`}>
                          {tx.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {panelOptions.length > 0 && (
                    <optgroup label={t('loadManagement.connectionPanels')}>
                      {panelOptions.map((p) => (
                        <option key={p.id} value={`panel:${p.id}`}>
                          {p.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </Select>
              </FormField>
            </div>
            <p className="-mt-4 text-xs text-muted-foreground">
              {t('loadManagement.connectionHelp')}
            </p>

            {type === 'battery' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <FormField
                  id="asset-grid-charging"
                  label={t('loadManagement.gridCharging')}
                  help={t('loadManagement.gridChargingHelp')}
                  error={fieldError('gridCharging')}
                >
                  <Select
                    id="asset-grid-charging"
                    value={gridCharging}
                    onChange={(e) => {
                      setGridCharging(e.target.value as 'never' | 'possible');
                    }}
                  >
                    <option value="possible">{t('loadManagement.gridChargingPossible')}</option>
                    <option value="never">{t('loadManagement.gridChargingNever')}</option>
                  </Select>
                </FormField>
                <FormField
                  id="asset-reserve"
                  label={t('loadManagement.reservePercent')}
                  help={
                    fieldError('reservePercent') == null
                      ? t('loadManagement.reserveHelp')
                      : undefined
                  }
                  error={fieldError('reservePercent')}
                >
                  <Input
                    id="asset-reserve"
                    type="number"
                    inputMode="numeric"
                    value={reservePercent}
                    onChange={(e) => {
                      setReservePercent(e.target.value);
                    }}
                  />
                </FormField>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="asset-telemetry"
                label={t('loadManagement.telemetry')}
                help={t('loadManagement.telemetryHelp')}
                error={fieldError('telemetry')}
              >
                <Select
                  id="asset-telemetry"
                  value={telemetry}
                  onChange={(e) => {
                    setTelemetry(e.target.value as Telemetry);
                  }}
                >
                  <option value="none">{t('loadManagement.telemetryNone')}</option>
                  <option value="api">{t('loadManagement.telemetryApi')}</option>
                  {showSimulated && (
                    <option value="simulated">{t('loadManagement.telemetrySimulated')}</option>
                  )}
                </Select>
              </FormField>
              {telemetry !== 'none' && (
                <div className="space-y-2">
                  <FormField
                    id="asset-ttl"
                    label={t('loadManagement.readingTtl')}
                    help={t('loadManagement.readingTtlHelp')}
                    error={fieldError('readingTtlSeconds')}
                  >
                    <Input
                      id="asset-ttl"
                      type="number"
                      inputMode="numeric"
                      value={ttl}
                      onChange={(e) => {
                        setTtl(e.target.value);
                      }}
                    />
                  </FormField>
                  {readingTtlGivesNoCredit(telemetry, Number(ttl)) && (
                    <InfoNote tone="warning">
                      {t('loadManagement.readingTtlNoCredit', {
                        seconds: ENERGY_ASSET_CREDIT_MIN_TTL_SECONDS,
                      })}
                    </InfoNote>
                  )}
                </div>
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
