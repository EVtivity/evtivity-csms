// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { STATION_IDENTITY } from '@evtivity/lib/station-identity';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { FeatureGate } from '@/components/FeatureGate';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Select } from '@/components/ui/select';
import { SiteCombobox } from '@/components/site-combobox';
import { FormField } from '@/components/ui/form-field';
import { InfoNote } from '@/components/ui/info-note';
import { SaveError } from '@/components/ui/field-error';
import { useCreatedToast } from '@/components/saved-message';
import { LOCAL_CONTROLLERS_KEY } from '@/components/local-controllers/local-controller-types';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';

const DNS_NAME =
  /^(?=.{1,253}$)(?!\d+\.\d+\.\d+\.\d+$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PASSWORD = /^[A-Za-z0-9*\-_=:+|@.]{16,40}$/;

/**
 * Registers a Local Controller before its first connection: its OCPP
 * identity, site, the unique DNS name of its station-side certificate and the
 * security profile of its own connection.
 */
export function LocalControllerNew(): React.JSX.Element {
  return (
    <FeatureGate feature="localControllers">
      <LocalControllerForm />
    </FeatureGate>
  );
}

function LocalControllerForm(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const createdToast = useCreatedToast();
  const [stationId, setStationId] = useState('');
  const [siteId, setSiteId] = useState('');
  const [dnsName, setDnsName] = useState('');
  const [securityProfile, setSecurityProfile] = useState<2 | 3>(2);
  const [password, setPassword] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const create = useCreateMutation({
    mutationFn: (body: Record<string, unknown>) =>
      api.post<{ id: string }>('/v1/local-controllers', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
      createdToast();
      void navigate(`/local-controllers/${created.id}`);
    },
  });

  const clientErrors: Record<string, string> = {};
  if (!STATION_IDENTITY.test(stationId.trim()))
    clientErrors.stationId = t('localControllers.new.identityInvalid');
  if (siteId === '') clientErrors.siteId = t('validation.selectRequired');
  if (!DNS_NAME.test(dnsName.trim().toLowerCase()))
    clientErrors.dnsName = t('localControllers.new.dnsInvalid');
  if (securityProfile === 2 && !PASSWORD.test(password)) {
    clientErrors.password = t('localControllers.new.passwordInvalid');
  }
  // An identity or DNS name the server refuses (taken, a public suffix) shows at its field.
  const { errors, saveError } = useFormErrors(create, clientErrors, {
    stationId,
    siteId,
    dnsName,
    securityProfile,
    password,
  });
  const shown = hasSubmitted ? errors : {};

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    create.mutate({
      stationId: stationId.trim(),
      siteId,
      dnsName: dnsName.trim().toLowerCase(),
      securityProfile,
      ...(securityProfile === 2 ? { password } : {}),
    });
  }

  return (
    <DetailPage backTo="/local-controllers" title={t('localControllers.new.title')}>
      <form onSubmit={handleSubmit} noValidate className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>{t('localControllers.new.controllerTitle')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <InfoNote>{t('localControllers.new.modeHelp')}</InfoNote>
            <div className="grid gap-4 sm:grid-cols-2 items-start">
              <FormField
                id="lc-identity"
                label={t('localControllers.fields.identity')}
                help={t('localControllers.new.identityHelp')}
                error={shown.stationId}
              >
                <Input
                  id="lc-identity"
                  value={stationId}
                  autoComplete="off"
                  invalid={shown.stationId != null}
                  onChange={(e) => {
                    setStationId(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="lc-site"
                label={t('localControllers.fields.site')}
                error={shown.siteId}
              >
                <SiteCombobox
                  id="lc-site"
                  value={siteId}
                  invalid={shown.siteId != null}
                  placeholder={t('localControllers.new.selectSite')}
                  onChange={(id) => {
                    setSiteId(id);
                  }}
                />
              </FormField>
              <FormField
                id="lc-dns"
                label={t('localControllers.fields.dnsName')}
                help={t('localControllers.new.dnsHelp')}
                error={shown.dnsName}
              >
                <Input
                  id="lc-dns"
                  value={dnsName}
                  autoComplete="off"
                  placeholder="lc01.site.example"
                  invalid={shown.dnsName != null}
                  onChange={(e) => {
                    setDnsName(e.target.value);
                  }}
                />
              </FormField>
              <FormField
                id="lc-profile"
                label={t('localControllers.fields.securityProfile')}
                as="custom"
              >
                <Select
                  id="lc-profile"
                  value={String(securityProfile)}
                  onChange={(e) => {
                    setSecurityProfile(e.target.value === '3' ? 3 : 2);
                  }}
                >
                  <option value="2">{t('localControllers.new.profile2')}</option>
                  <option value="3">{t('localControllers.new.profile3')}</option>
                </Select>
              </FormField>
              {securityProfile === 2 ? (
                <FormField
                  id="lc-password"
                  label={t('localControllers.fields.password')}
                  help={t('localControllers.new.passwordHelp')}
                  error={shown.password}
                >
                  <PasswordInput
                    id="lc-password"
                    value={password}
                    autoComplete="new-password"
                    invalid={shown.password != null}
                    onChange={(e) => {
                      setPassword(e.target.value);
                    }}
                  />
                </FormField>
              ) : (
                <p className="text-sm text-muted-foreground sm:col-span-2">
                  {t('localControllers.new.profile3Help')}
                </p>
              )}
            </div>
          </CardContent>
        </Card>

        {saveError != null && <SaveError error={saveError} />}
        <div className="flex justify-end gap-2">
          <CancelButton
            onClick={() => {
              void navigate('/local-controllers');
            }}
          />
          <CreateButton
            access="stations:write"
            label={t('localControllers.new.submit')}
            type="submit"
            disabled={create.isPending}
          />
        </div>
      </form>
    </DetailPage>
  );
}
