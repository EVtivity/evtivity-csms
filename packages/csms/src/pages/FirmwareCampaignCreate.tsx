// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { TargetFilterFields, type TargetFilterValue } from '@/components/TargetFilterFields';
import {
  FirmwareSignatureFields,
  firmwareSignaturePayload,
  getFirmwareSignatureErrors,
  type FirmwareSignatureValue,
} from '@/components/FirmwareSignatureFields';
import {
  EMPTY_FIRMWARE_DELIVERY,
  FirmwareDeliveryFields,
  firmwareDeliveryPayload,
  getFirmwareDeliveryErrors,
  type FirmwareDeliveryValue,
} from '@/components/FirmwareDeliveryFields';
import {
  EMPTY_LOCAL_CONTROLLER_SERVE,
  LocalControllerServeFields,
  getLocalControllerServeErrors,
  localControllerServePayload,
  type LocalControllerServeValue,
} from '@/components/firmware-campaign/LocalControllerServeFields';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { DetailPage } from '@/components/ui/detail-page';
import { useFormErrors } from '@/hooks/use-form-errors';
import { api } from '@/lib/api';
import { useCreatedToast } from '@/components/saved-message';
import { useHasAllSiteAccess } from '@/lib/auth';
import { useUserTimezone } from '@/lib/timezone';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface Campaign {
  id: string;
  name: string;
  firmwareUrl: string;
  version: string | null;
  status: string;
  createdAt: string;
}

interface CreateCampaignBody {
  name: string;
  firmwareUrl: string;
  version?: string;
  signingCertificate?: string;
  signature?: string;
  retries?: number | null;
  retryInterval?: number | null;
  installDateTime?: string | null;
  serveFromLocalController?: boolean;
  firmwareChecksum?: string;
  targetFilter?: TargetFilterValue;
}

export function FirmwareCampaignCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const createdToast = useCreatedToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [firmwareUrl, setFirmwareUrl] = useState('');
  const [version, setVersion] = useState('');
  const [signing, setSigning] = useState<FirmwareSignatureValue>({
    signingCertificate: '',
    signature: '',
  });
  const [delivery, setDelivery] = useState<FirmwareDeliveryValue>(EMPTY_FIRMWARE_DELIVERY);
  const [serve, setServe] = useState<LocalControllerServeValue>(EMPTY_LOCAL_CONTROLLER_SERVE);
  const { localControllerEnabled } = useFeatureFlags().flags;
  const [filter, setFilter] = useState<TargetFilterValue>({});
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const hasAllSiteAccess = useHasAllSiteAccess();

  const createMutation = useMutation({
    mutationFn: (body: CreateCampaignBody) => api.post<Campaign>('/v1/firmware-campaigns', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['firmware-campaigns'] });
      createdToast();
      void navigate(`/firmware-campaigns/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = t('validation.required');
    if (!firmwareUrl.trim()) {
      errors.firmwareUrl = t('validation.required');
    } else if (!URL.canParse(firmwareUrl)) {
      errors.firmwareUrl = t('validation.invalidUrl');
    }
    // A campaign without a site or station targets every site: only all-site
    // users create one (the API answers others 404).
    if (!hasAllSiteAccess && filter.siteId == null && filter.stationId == null) {
      errors.targetFilter = t('validation.selectRequired');
    }
    return errors;
  }

  const signingErrors = getFirmwareSignatureErrors(signing, t);
  const deliveryErrors = getFirmwareDeliveryErrors(delivery, t, timezone);
  const serveErrors = localControllerEnabled ? getLocalControllerServeErrors(serve, t) : {};
  const clientErrors: Record<string, string> = {
    ...getValidationErrors(),
    ...signingErrors,
    ...deliveryErrors,
    ...serveErrors,
  };
  const { errors, saveError } = useFormErrors(createMutation, clientErrors, {
    name,
    firmwareUrl,
    version,
    targetFilter: filter,
    ...signing,
    ...delivery,
    ...serve,
  });

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const body: CreateCampaignBody = {
      name,
      firmwareUrl,
      ...firmwareSignaturePayload(signing),
      ...firmwareDeliveryPayload(delivery, false, timezone),
      ...(localControllerEnabled && serve.serve ? localControllerServePayload(serve) : {}),
    };
    if (version.trim() !== '') body.version = version;
    if (Object.keys(filter).length > 0) body.targetFilter = filter;
    createMutation.mutate(body);
  }

  return (
    <DetailPage backTo="/settings?tab=firmware" title={t('firmwareCampaigns.createTitle')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField
              id="campaign-name"
              label={t('common.name')}
              error={hasSubmitted && errors.name}
            >
              <Input
                id="campaign-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-10 gap-4 items-start">
              <FormField
                id="campaign-firmware-url"
                label={t('firmwareCampaigns.firmwareUrl')}
                error={hasSubmitted && errors.firmwareUrl}
                className="md:col-span-7"
              >
                <Input
                  id="campaign-firmware-url"
                  placeholder="https://example.com/firmware-v2.bin"
                  value={firmwareUrl}
                  onChange={(e) => {
                    setFirmwareUrl(e.target.value);
                  }}
                  invalid={hasSubmitted && errors.firmwareUrl != null}
                />
              </FormField>
              <FormField
                id="campaign-version"
                label={t('firmwareCampaigns.version')}
                className="md:col-span-3"
                error={hasSubmitted && errors.version}
              >
                <Input
                  id="campaign-version"
                  value={version}
                  onChange={(e) => {
                    setVersion(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <FirmwareDeliveryFields
              value={delivery}
              onChange={setDelivery}
              idPrefix="campaign"
              errors={hasSubmitted ? errors : {}}
            />

            {localControllerEnabled && (
              <LocalControllerServeFields
                value={serve}
                onChange={setServe}
                idPrefix="campaign"
                errors={hasSubmitted ? errors : {}}
              />
            )}

            <FirmwareSignatureFields
              value={signing}
              onChange={setSigning}
              idPrefix="campaign"
              errors={hasSubmitted ? errors : {}}
            />

            <TargetFilterFields
              endpoint="/v1/firmware-campaigns/filter-options"
              queryKeyPrefix={['firmware-campaign-filter-options']}
              value={filter}
              onChange={setFilter}
              idPrefix="fw-create-filter"
              helpText={t('firmwareCampaigns.targetFilterHelp')}
            />
            {hasSubmitted && errors.targetFilter && <FieldError>{errors.targetFilter}</FieldError>}

            {createMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/settings?tab=firmware');
                }}
              />
              <CreateButton
                label={t('common.create')}
                access="settings.firmware:write"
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
