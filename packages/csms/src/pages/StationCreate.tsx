// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { STATION_IDENTITY } from '@evtivity/lib/station-identity';
import { useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { GoogleMapPicker } from '@/components/GoogleMapPicker';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { StationUsesUnitsField } from '@/components/station/StationUsesUnitsField';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { Card, CardContent } from '@/components/ui/card';
import { useFormErrors } from '@/hooks/use-form-errors';
import { positionErrors } from '@/lib/position-errors';
import { api, getApiErrorCode } from '@/lib/api';
import { stationPasswordRules, validateStationPassword } from '@evtivity/lib/station-password';
import { useCreatedToast } from '@/components/saved-message';
import type { OcppProtocol } from '@evtivity/lib/ocpp-version';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Station {
  id: string;
  stationId: string;
}

export function StationCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();

  const fromLayout = searchParams.get('from') === 'layout';

  const [stationId, setStationId] = useState('');
  const [model, setModel] = useState('');
  const [siteId, setSiteId] = useState(searchParams.get('siteId') ?? '');
  const [ocppProtocol, setOcppProtocol] = useState<OcppProtocol>('ocpp1.6');
  const [securityProfile, setSecurityProfile] = useState('1');
  const [password, setPassword] = useState('');
  const [isSimulator, setIsSimulator] = useState(false);
  const [usesUnits, setUsesUnits] = useState(false);
  // The switch shows only while Enable Station Units is on.
  const { stationUnitsEnabled } = useFeatureFlags().flags;
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const passwordRules = stationPasswordRules(ocppProtocol);

  // Set by Save and Create Another: the form stays open for the next station.
  const another = useRef(false);

  const createMutation = useCreateMutation({
    mutationFn: (body: {
      stationId: string;
      model?: string;
      siteId?: string;
      ocppProtocol?: OcppProtocol;
      securityProfile?: number;
      password?: string;
      isSimulator?: boolean;
      usesUnits?: boolean;
    }) => api.post<Station>('/v1/stations', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['stations'] });
      void queryClient.invalidateQueries({ queryKey: ['sites'] });
      createdToast();
      if (!another.current) {
        // Started from a site's layout, the last station goes back to it.
        void navigate(
          fromLayout && siteId !== ''
            ? `/sites/${encodeURIComponent(siteId)}?tab=layout`
            : `/stations/${created.id}`,
        );
        return true;
      }
      // The next station of the same kind: only what belongs to one station is empty again.
      setStationId('');
      setLatitude('');
      setLongitude('');
      setHasSubmitted(false);
      document.getElementById('stationId')?.focus();
      return false;
    },
    onError: (err) => {
      // The name is taken: ready to type another one.
      if (getApiErrorCode(err) !== 'STATION_ID_EXISTS') return;
      const field = document.getElementById('stationId');
      if (!(field instanceof HTMLInputElement)) return;
      field.focus();
      field.select();
    },
  });

  const errorBody =
    createMutation.error != null &&
    typeof createMutation.error === 'object' &&
    'body' in createMutation.error
      ? (createMutation.error as { body: { code?: string } }).body
      : null;
  const stationIdExistsError = errorBody?.code === 'STATION_ID_EXISTS';

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = { ...positionErrors(t, latitude, longitude) };
    if (!stationId.trim()) errors.stationId = t('validation.required');
    else if (!STATION_IDENTITY.test(stationId.trim()))
      errors.stationId = t('stations.stationIdInvalid');
    if (siteId === '') errors.siteId = t('validation.selectRequired');
    if (securityProfile !== '0') {
      const passwordError = validateStationPassword(password, ocppProtocol);
      if (!password.trim()) {
        errors.password = t('validation.required');
      } else if (passwordError === 'tooShort') {
        errors.password = t('validation.minLength', { min: passwordRules.min });
      } else if (passwordError === 'tooLong') {
        errors.password = t('validation.maxLength', { max: passwordRules.max });
      } else if (passwordError === 'invalidCharacters') {
        errors.password = t('stations.passwordInvalidCharacters');
      }
    }
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    stationId,
    model,
    siteId,
    ocppProtocol,
    securityProfile,
    password,
    isSimulator,
    usesUnits,
    latitude,
    longitude,
  });

  function submit(stay: boolean): void {
    another.current = stay;
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    createMutation.mutate({
      stationId: stationId.trim(),
      ...(model.trim() !== '' ? { model } : {}),
      ...(siteId !== '' ? { siteId } : {}),
      ocppProtocol,
      securityProfile: Number(securityProfile),
      ...(password.trim() !== '' ? { password } : {}),
      isSimulator,
      ...(stationUnitsEnabled ? { usesUnits } : {}),
      ...(latitude.trim() !== '' ? { latitude } : {}),
      ...(longitude.trim() !== '' ? { longitude } : {}),
    });
  }

  return (
    <DetailPage backTo="/stations" title={t('stations.createStation')}>
      <Card>
        <CardContent className="pt-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit(false);
            }}
            noValidate
            className="space-y-4"
          >
            <FormField
              id="stationId"
              label={t('stations.stationId')}
              help={t('stations.stationIdHelp')}
              error={
                hasSubmitted && errors.stationId
                  ? errors.stationId
                  : stationIdExistsError
                    ? t('errors.STATION_ID_EXISTS')
                    : undefined
              }
            >
              <Input
                id="stationId"
                value={stationId}
                onChange={(e) => {
                  setStationId(e.target.value);
                }}
              />
            </FormField>
            <FormField id="model" label={t('stations.model')} error={hasSubmitted && errors.model}>
              <Input
                id="model"
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                }}
              />
            </FormField>
            <FormField id="siteId" label={t('stations.site')} error={hasSubmitted && errors.siteId}>
              <SiteCombobox
                id="siteId"
                value={siteId}
                onChange={(id) => {
                  setSiteId(id);
                }}
                invalid={hasSubmitted && errors.siteId != null}
              />
            </FormField>
            <FormField
              id="ocppProtocol"
              label={t('stations.ocppProtocol')}
              error={hasSubmitted && errors.ocppProtocol}
            >
              <Select
                id="ocppProtocol"
                value={ocppProtocol}
                onChange={(e) => {
                  setOcppProtocol(e.target.value as OcppProtocol);
                }}
              >
                <option value="ocpp1.6">OCPP 1.6</option>
                <option value="ocpp2.0.1">OCPP 2.0.1</option>
                <option value="ocpp2.1">OCPP 2.1</option>
              </Select>
            </FormField>
            <FormField
              id="securityProfile"
              label={t('stations.securityProfile')}
              error={hasSubmitted && errors.securityProfile}
            >
              <Select
                id="securityProfile"
                value={securityProfile}
                onChange={(e) => {
                  setSecurityProfile(e.target.value);
                }}
              >
                <option value="0">{t('stations.sp0')}</option>
                <option value="1">{t('stations.sp1')}</option>
                <option value="2">{t('stations.sp2')}</option>
              </Select>
            </FormField>
            <div className="space-y-1">
              <CheckboxField
                id="isSimulator"
                label={t('stations.isSimulator')}
                help={t('stations.isSimulatorHelp')}
                checked={isSimulator}
                onChange={(e) => {
                  setIsSimulator(e.target.checked);
                }}
              />
            </div>
            {stationUnitsEnabled && (
              <StationUsesUnitsField
                id="usesUnits"
                checked={usesUnits}
                onCheckedChange={setUsesUnits}
              />
            )}
            {securityProfile !== '0' && (
              <FormField
                id="password"
                label={t('stations.password')}
                error={hasSubmitted && errors.password}
              >
                <PasswordInput
                  id="password"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                  }}
                  placeholder={t('stations.passwordPlaceholder', passwordRules)}
                />
              </FormField>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
              <FormField
                id="latitude"
                label={t('stations.latitude')}
                error={hasSubmitted && errors.latitude}
              >
                <DecimalInput
                  id="latitude"
                  grouping={false}
                  value={latitude}
                  onChange={setLatitude}
                  placeholder="43.338131"
                  allowNegative
                />
              </FormField>
              <FormField
                id="longitude"
                label={t('stations.longitude')}
                error={hasSubmitted && errors.longitude}
              >
                <DecimalInput
                  id="longitude"
                  grouping={false}
                  value={longitude}
                  onChange={setLongitude}
                  placeholder="-73.695849"
                  allowNegative
                />
              </FormField>
            </div>
            <GoogleMapPicker
              latitude={latitude}
              longitude={longitude}
              onLocationChange={(lat, lng) => {
                setLatitude(lat);
                setLongitude(lng);
              }}
            />
            {createMutation.isError && !stationIdExistsError && <SaveError error={saveError} />}
            <div className="flex flex-wrap justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/stations');
                }}
              />
              <CreateButton
                access="stations:write"
                variant="outline"
                label={t('common.createAnother')}
                disabled={createMutation.isPending}
                onClick={() => {
                  submit(true);
                }}
              />
              <CreateButton
                access="stations:write"
                label={t('common.create')}
                type="submit"
                disabled={createMutation.isPending}
              />
            </div>
          </form>
        </CardContent>
      </Card>
    </DetailPage>
  );
}
