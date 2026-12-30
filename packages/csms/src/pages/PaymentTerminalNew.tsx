// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { LoadingLogo } from '@/components/loading-logo';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { PairingFields, type PairingValue } from '@/components/payment-terminals/PairingFields';
import {
  PAYMENT_TERMINALS_KEY,
  terminalProviderName,
  usePaymentTerminalFeature,
  type PaymentTerminal,
} from '@/components/payment-terminals/payment-terminal-types';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { useCreatedToast } from '@/components/saved-message';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface ProviderDevice {
  providerDeviceId: string;
  vendor: string | null;
  serialNumber: string | null;
  model: string | null;
  online: boolean | null;
  registered: boolean;
}

const DEVICE_ID = /^[\x21-\x7e]{1,128}$/;

/**
 * Registers a cloud payment terminal by its provider device ID. Users with
 * access to every site pick the device from the provider account; others type
 * the device ID. The terminal can be paired to a station right away
 * (`stations:write`), else it belongs to a site.
 */
export function PaymentTerminalNew(): React.JSX.Element {
  const { feature, isLoading } = usePaymentTerminalFeature();
  const canWrite = useHasPermission('paymentTerminals:write');
  if (!canWrite) return <Navigate to="/payment-terminals" replace />;
  if (isLoading) return <LoadingLogo />;
  const providers = feature?.providers ?? [];
  return <PaymentTerminalNewForm providers={providers} />;
}

function PaymentTerminalNewForm({ providers }: { providers: string[] }): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const allSites = useHasAllSiteAccess();
  const canPair = useHasPermission('stations:write');

  const [provider, setProvider] = useState(providers[0] ?? '');
  const [deviceId, setDeviceId] = useState('');
  const [label, setLabel] = useState('');
  const [vendor, setVendor] = useState('');
  const [model, setModel] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [pairing, setPairing] = useState<PairingValue>({
    stationId: canPair ? (searchParams.get('stationId') ?? '') : '',
    evseId: '',
  });
  const [siteId, setSiteId] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const devices = useQuery({
    queryKey: [...PAYMENT_TERMINALS_KEY, 'provider-devices', provider],
    queryFn: () =>
      api.get<{ devices: ProviderDevice[] }>(
        `/v1/payment-terminals/provider-devices?provider=${encodeURIComponent(provider)}`,
      ),
    enabled: allSites && provider !== '',
    retry: false,
  });
  const freeDevices = (devices.data?.devices ?? []).filter((d) => !d.registered);

  const create = useCreateMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<PaymentTerminal>('/v1/payment-terminals', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: PAYMENT_TERMINALS_KEY });
      createdToast();
      void navigate(`/payment-terminals/${created.id}`);
    },
  });

  const paired = pairing.stationId !== '';

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (provider === '') errors.provider = t('validation.selectRequired');
    if (deviceId.trim() === '') errors.deviceId = t('validation.required');
    else if (!DEVICE_ID.test(deviceId.trim()))
      errors.deviceId = t('paymentTerminals.new.deviceIdInvalid');
    if (label.trim().length > 100) errors.label = t('validation.maxLength', { max: 100 });
    for (const [field, value] of Object.entries({ vendor, model, serialNumber })) {
      if (value.trim().length > 255) errors[field] = t('validation.maxLength', { max: 255 });
    }
    // A site-restricted user names one of their sites for an unpaired terminal.
    if (!paired && !allSites && siteId === '') errors.siteId = t('validation.selectRequired');
    return errors;
  }
  const errors = getValidationErrors();
  const shown = hasSubmitted ? errors : {};

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    const body: Record<string, unknown> = { provider, providerDeviceId: deviceId.trim() };
    if (label.trim() !== '') body.label = label.trim();
    if (vendor.trim() !== '') body.vendor = vendor.trim();
    if (model.trim() !== '') body.model = model.trim();
    if (serialNumber.trim() !== '') body.serialNumber = serialNumber.trim();
    if (paired) {
      body.stationId = pairing.stationId;
      body.evseId = pairing.evseId === '' ? null : pairing.evseId;
    } else if (siteId !== '') {
      body.siteId = siteId;
    }
    create.mutate(body);
  }

  function pickDevice(id: string): void {
    setDeviceId(id);
    const device = freeDevices.find((d) => d.providerDeviceId === id);
    if (device != null) {
      setVendor(device.vendor ?? '');
      setModel(device.model ?? '');
      setSerialNumber(device.serialNumber ?? '');
    }
    create.reset();
  }

  return (
    <DetailPage backTo="/payment-terminals" title={t('paymentTerminals.new.title')}>
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('paymentTerminals.new.deviceTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField
              id="terminal-provider"
              label={t('paymentTerminals.new.provider')}
              as="custom"
            >
              <Select
                id="terminal-provider"
                value={provider}
                invalid={shown.provider != null}
                onChange={(e) => {
                  setProvider(e.target.value);
                  setDeviceId('');
                  create.reset();
                }}
              >
                {providers.length === 0 && (
                  <option value="">{t('paymentTerminals.new.noProvider')}</option>
                )}
                {providers.map((p) => (
                  <option key={p} value={p}>
                    {terminalProviderName(t, p)}
                  </option>
                ))}
              </Select>
              {shown.provider != null && <FieldError>{shown.provider}</FieldError>}
              {providers.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('paymentTerminals.new.noProviderHint')}
                </p>
              )}
            </FormField>
            <FormField id="terminal-device" label={t('paymentTerminals.new.device')} as="custom">
              {allSites ? (
                <Select
                  id="terminal-device"
                  value={deviceId}
                  invalid={shown.deviceId != null}
                  onChange={(e) => {
                    pickDevice(e.target.value);
                  }}
                >
                  <option value="">
                    {devices.isLoading
                      ? t('paymentTerminals.new.loadingDevices')
                      : t('paymentTerminals.new.selectDevice')}
                  </option>
                  {freeDevices.map((d) => (
                    <option key={d.providerDeviceId} value={d.providerDeviceId}>
                      {[d.providerDeviceId, d.model, d.serialNumber]
                        .filter((v) => v != null)
                        .join(' · ')}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  id="terminal-device"
                  value={deviceId}
                  autoComplete="off"
                  invalid={shown.deviceId != null}
                  onChange={(e) => {
                    setDeviceId(e.target.value);
                    create.reset();
                  }}
                />
              )}
              {shown.deviceId != null && <FieldError>{shown.deviceId}</FieldError>}
              {devices.isLoadingError && <SaveError error={devices.error} />}
              <p className="text-xs text-muted-foreground">
                {allSites
                  ? t('paymentTerminals.new.deviceHintPicker')
                  : t('paymentTerminals.new.deviceHintTyped')}
              </p>
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2 items-start">
              <FormField
                id="terminal-label"
                label={t('paymentTerminals.fields.label')}
                error={shown.label != null ? shown.label : undefined}
              >
                <Input
                  id="terminal-label"
                  value={label}
                  onChange={(e) => {
                    setLabel(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="terminal-vendor"
                label={t('paymentTerminals.fields.vendor')}
                error={shown.vendor}
              >
                <Input
                  id="terminal-vendor"
                  value={vendor}
                  onChange={(e) => {
                    setVendor(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="terminal-model"
                label={t('paymentTerminals.fields.model')}
                error={shown.model}
              >
                <Input
                  id="terminal-model"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="terminal-serial"
                label={t('paymentTerminals.fields.serialNumber')}
                error={shown.serialNumber}
              >
                <Input
                  id="terminal-serial"
                  value={serialNumber}
                  onChange={(e) => {
                    setSerialNumber(e.target.value);
                  }}
                />
              </FormField>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t('paymentTerminals.new.pairingTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {canPair ? (
              <PairingFields
                idPrefix="terminal-new"
                value={pairing}
                onChange={(next) => {
                  setPairing(next);
                  create.reset();
                }}
              />
            ) : (
              <p className="text-sm text-muted-foreground">
                {t('paymentTerminals.new.pairingNeedsPermission')}
              </p>
            )}
            {!paired && (
              <FormField
                id="terminal-site"
                label={t('paymentTerminals.fields.site')}
                help={t('paymentTerminals.new.siteHint')}
                error={shown.siteId != null ? shown.siteId : undefined}
              >
                <SiteCombobox
                  id="terminal-site"
                  value={siteId}
                  invalid={shown.siteId != null}
                  placeholder={
                    allSites
                      ? t('paymentTerminals.new.noSite')
                      : t('paymentTerminals.new.selectSite')
                  }
                  onChange={(id) => {
                    setSiteId(id);
                  }}
                />
              </FormField>
            )}
          </CardContent>
        </Card>

        {create.isError && <SaveError error={create.error} />}
        <div className="flex justify-end gap-2">
          <CancelButton
            onClick={() => {
              void navigate('/payment-terminals');
            }}
          />
          <CreateButton
            access="paymentTerminals:write"
            label={t('paymentTerminals.new.submit')}
            type="submit"
            disabled={create.isPending}
          />
        </div>
      </form>
    </DetailPage>
  );
}
