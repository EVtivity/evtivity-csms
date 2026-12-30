// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { CopyButton } from '@/components/ui/copy-button';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { useCreatedToast } from '@/components/saved-message';
import { CheckboxField } from '@/components/ui/checkbox-field';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Partner {
  id: string;
  name: string;
  countryCode: string;
  partyId: string;
}

interface CreateResult {
  partner: Partner;
  registrationToken: string;
}

export function RoamingPartnerCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [countryCode, setCountryCode] = useState('');
  const [partyId, setPartyId] = useState('');
  const [versionUrl, setVersionUrl] = useState('');
  const [partnerRegistrationToken, setPartnerRegistrationToken] = useState('');
  const [allowPrivateNetwork, setAllowPrivateNetwork] = useState(false);
  const [allowRawToken, setAllowRawToken] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: (data: {
      name: string;
      countryCode: string;
      partyId: string;
      versionUrl?: string;
      partnerRegistrationToken?: string;
      allowPrivateNetwork: boolean;
      allowRawToken: boolean;
    }) => api.post<CreateResult>('/v1/ocpi/partners', data),
    onSuccess: (result) => {
      createdToast();
      setCreatedToken(result.registrationToken);
      setCreatedId(result.partner.id);
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = t('validation.required');
    if (!/^[A-Z]{2}$/.test(countryCode))
      errors.countryCode = t('roaming.partners.countryCodeLength');
    if (!partyId.trim()) errors.partyId = t('validation.required');
    if (versionUrl.trim() !== '' && !URL.canParse(versionUrl.trim())) {
      errors.versionUrl = t('validation.invalidUrl');
    }
    return errors;
  }

  const clientErrors = getValidationErrors();
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    name,
    countryCode,
    partyId,
    versionUrl,
    partnerRegistrationToken,
    allowPrivateNetwork,
    allowRawToken,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const data: {
      name: string;
      countryCode: string;
      partyId: string;
      versionUrl?: string;
      partnerRegistrationToken?: string;
      allowPrivateNetwork: boolean;
      allowRawToken: boolean;
    } = {
      name: name.trim(),
      countryCode,
      partyId: partyId.trim().toUpperCase(),
      allowPrivateNetwork,
      allowRawToken,
    };
    if (versionUrl.trim() !== '') {
      data.versionUrl = versionUrl.trim();
    }
    if (partnerRegistrationToken.trim() !== '') {
      data.partnerRegistrationToken = partnerRegistrationToken.trim();
    }
    createMutation.mutate(data);
  }

  return (
    <DetailPage backTo="/roaming/partners" title={t('roaming.partners.createPartner')}>
      <Card>
        <CardContent className="pt-6">
          {createdToken != null ? (
            <div className="space-y-4">
              <p className="text-sm">{t('roaming.partners.tokenCreated')}</p>
              <div className="flex items-center gap-2 rounded-sm bg-muted p-3 text-xs">
                <span className="break-all select-all">{createdToken}</span>
                <CopyButton value={createdToken} />
              </div>
              <p className="text-xs text-muted-foreground">{t('roaming.partners.tokenWarning')}</p>
              <div className="flex justify-end">
                <Button
                  onClick={() => {
                    void navigate(`/roaming/partners/${createdId ?? ''}`);
                  }}
                >
                  {t('common.done')}
                </Button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <FormField
                id="partner-name"
                label={t('common.name')}
                error={hasSubmitted && errors.name}
              >
                <Input
                  id="partner-name"
                  value={name}
                  maxLength={255}
                  onChange={(e) => {
                    setName(e.target.value);
                  }}
                  invalid={hasSubmitted && errors.name != null}
                />
              </FormField>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-start">
                <FormField
                  id="partner-country"
                  label={t('roaming.partners.countryCode')}
                  error={hasSubmitted && errors.countryCode}
                >
                  <Input
                    id="partner-country"
                    value={countryCode}
                    onChange={(e) => {
                      setCountryCode(e.target.value.slice(0, 2).toUpperCase());
                    }}
                    placeholder="US"
                    maxLength={2}
                    invalid={hasSubmitted && errors.countryCode != null}
                  />
                </FormField>
                <FormField
                  id="partner-party"
                  label={t('roaming.partners.partyIdLabel')}
                  error={hasSubmitted && errors.partyId}
                >
                  <Input
                    id="partner-party"
                    value={partyId}
                    onChange={(e) => {
                      setPartyId(e.target.value.slice(0, 3).toUpperCase());
                    }}
                    placeholder="ABC"
                    maxLength={3}
                    invalid={hasSubmitted && errors.partyId != null}
                  />
                </FormField>
              </div>
              <FormField
                id="partner-version-url"
                label={t('roaming.partners.versionsUrl')}
                error={hasSubmitted && errors.versionUrl}
              >
                <Input
                  id="partner-version-url"
                  value={versionUrl}
                  maxLength={2048}
                  invalid={hasSubmitted && errors.versionUrl != null}
                  onChange={(e) => {
                    setVersionUrl(e.target.value);
                  }}
                  placeholder="https://partner.example.com/ocpi/versions"
                />
              </FormField>
              <FormField
                id="partner-registration-token"
                label={t('roaming.partners.partnerRegistrationToken')}
                help={t('roaming.partners.partnerRegistrationTokenHint')}
                error={hasSubmitted && errors.partnerRegistrationToken}
              >
                <Input
                  id="partner-registration-token"
                  type="password"
                  autoComplete="off"
                  value={partnerRegistrationToken}
                  maxLength={255}
                  invalid={hasSubmitted && errors.partnerRegistrationToken != null}
                  onChange={(e) => {
                    setPartnerRegistrationToken(e.target.value);
                  }}
                  placeholder={t('roaming.partners.partnerRegistrationTokenPlaceholder')}
                />
              </FormField>
              <div className="space-y-1">
                <CheckboxField
                  id="partner-allow-private-network"
                  label={t('roaming.partners.allowPrivateNetwork')}
                  checked={allowPrivateNetwork}
                  onChange={(e) => {
                    setAllowPrivateNetwork(e.target.checked);
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  {t('roaming.partners.allowPrivateNetworkHint')}
                </p>
              </div>
              <div className="space-y-1">
                <CheckboxField
                  id="partner-allow-raw-token"
                  label={t('roaming.partners.allowRawToken')}
                  checked={allowRawToken}
                  onChange={(e) => {
                    setAllowRawToken(e.target.checked);
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  {t('roaming.partners.allowRawTokenHint')}
                </p>
              </div>
              {createMutation.isError && <SaveError error={saveError} />}
              <div className="flex justify-end gap-2">
                <CancelButton
                  onClick={() => {
                    void navigate('/roaming/partners');
                  }}
                />
                <CreateButton
                  access="roaming:write"
                  label={t('common.create')}
                  type="submit"
                  disabled={createMutation.isPending}
                />
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </DetailPage>
  );
}
