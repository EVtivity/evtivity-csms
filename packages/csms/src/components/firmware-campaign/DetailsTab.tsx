// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Play } from 'lucide-react';
import { CancelButton } from '@/components/cancel-button';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { SaveButton } from '@/components/save-button';
import { StartButton } from '@/components/start-button';
import { TargetFilterFields, type TargetFilterValue } from '@/components/TargetFilterFields';
import {
  FirmwareSignatureFields,
  getFirmwareSignatureErrors,
} from '@/components/FirmwareSignatureFields';
import {
  FirmwareDeliveryFields,
  firmwareDeliveryPayload,
  firmwareDeliveryValue,
  getFirmwareDeliveryErrors,
} from '@/components/FirmwareDeliveryFields';
import {
  LocalControllerServeFields,
  getLocalControllerServeErrors,
  localControllerServePayload,
  localControllerServeValue,
} from '@/components/firmware-campaign/LocalControllerServeFields';
import { useFeatureFlags } from '@/hooks/use-feature-flags';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasAllSiteAccess } from '@/lib/auth';
import { useSavedToast } from '@/components/saved-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FieldError, SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export interface CampaignDetail {
  id: string;
  name: string;
  firmwareUrl: string;
  version: string | null;
  signingCertificate: string | null;
  signature: string | null;
  retries: number | null;
  retryInterval: number | null;
  installDateTime: string | null;
  serveFromLocalController?: boolean;
  firmwareChecksum?: string | null;
  status: string;
  targetFilter: Record<string, string> | null;
  createdAt: string;
  updatedAt: string;
}

interface FilterOptions {
  sites: { id: string; name: string }[];
  vendors: { id: string; name: string }[];
  models: string[];
  stations: { id: string; stationId: string }[];
}

interface Props {
  campaign: CampaignDetail;
}

interface UpdateCampaignBody {
  name?: string;
  firmwareUrl?: string;
  version?: string | null;
  signingCertificate?: string | null;
  signature?: string | null;
  retries?: number | null;
  retryInterval?: number | null;
  installDateTime?: string | null;
  serveFromLocalController?: boolean;
  firmwareChecksum?: string;
  targetFilter?: TargetFilterValue | null;
}

function campaignForm(campaign: CampaignDetail, timezone: string) {
  return {
    editName: campaign.name,
    editFirmwareUrl: campaign.firmwareUrl,
    editVersion: campaign.version ?? '',
    editSigning: {
      signingCertificate: campaign.signingCertificate ?? '',
      signature: campaign.signature ?? '',
    },
    editDelivery: firmwareDeliveryValue(campaign, timezone),
    editServe: localControllerServeValue(campaign),
    editFilter: {
      ...(campaign.targetFilter?.siteId != null ? { siteId: campaign.targetFilter.siteId } : {}),
      ...(campaign.targetFilter?.vendorId != null
        ? { vendorId: campaign.targetFilter.vendorId }
        : {}),
      ...(campaign.targetFilter?.model != null ? { model: campaign.targetFilter.model } : {}),
      ...(campaign.targetFilter?.stationId != null
        ? { stationId: campaign.targetFilter.stationId }
        : {}),
    },
  };
}

export function FirmwareCampaignDetailsTab({ campaign }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const id = campaign.id;

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(campaignForm(campaign, timezone), undefined, {
    recordId: editing ? id : 'closed',
  });
  const {
    editName,
    editFirmwareUrl,
    editVersion,
    editSigning,
    editDelivery,
    editServe,
    editFilter,
  } = form;
  const setField = fieldSetter(setForm);
  const setEditName = setField('editName');
  const setEditFirmwareUrl = setField('editFirmwareUrl');
  const setEditVersion = setField('editVersion');
  const setEditSigning = setField('editSigning');
  const setEditDelivery = setField('editDelivery');
  const setEditServe = setField('editServe');
  const setEditFilter = setField('editFilter');
  const { localControllerEnabled } = useFeatureFlags().flags;
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const hasAllSiteAccess = useHasAllSiteAccess();

  // Lookup options for resolving filter ids -> display names in the read view.
  const { data: filterOptions } = useQuery({
    queryKey: ['firmware-campaign-filter-options'],
    queryFn: () => api.get<FilterOptions>('/v1/firmware-campaigns/filter-options'),
  });

  const updateMutation = useMutation({
    mutationFn: (body: UpdateCampaignBody) => api.patch(`/v1/firmware-campaigns/${id}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['firmware-campaigns', id] });
      setEditing(false);
    },
  });

  const startMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.post(`/v1/firmware-campaigns/${id}/start`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['firmware-campaigns', id] });
      setStartOpen(false);
      void navigate(`/firmware-campaigns/${id}/progress`);
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.delete(`/v1/firmware-campaigns/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['firmware-campaigns'] });
      void navigate('/settings?tab=firmware');
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!editName.trim()) errors.editName = t('validation.required');
    if (!editFirmwareUrl.trim()) {
      errors.editFirmwareUrl = t('validation.required');
    } else if (!URL.canParse(editFirmwareUrl)) {
      errors.editFirmwareUrl = t('validation.invalidUrl');
    }
    // A campaign without a site or station targets every site: only all-site
    // users give it that reach (the API answers others 404).
    if (!hasAllSiteAccess && editFilter.siteId == null && editFilter.stationId == null) {
      errors.editTargetFilter = t('validation.selectRequired');
    }
    return errors;
  }

  const signingErrors = getFirmwareSignatureErrors(editSigning, t);
  const deliveryErrors = getFirmwareDeliveryErrors(editDelivery, t, timezone);
  const serveErrors = localControllerEnabled ? getLocalControllerServeErrors(editServe, t) : {};
  const validationErrors: Record<string, string> = {
    ...getValidationErrors(),
    ...signingErrors,
    ...deliveryErrors,
    ...serveErrors,
  };

  function startEdit(): void {
    setHasSubmitted(false);
    updateMutation.reset();
    setEditing(true);
  }

  const campaignBody = (values: typeof form): UpdateCampaignBody => {
    const signingCertificate = values.editSigning.signingCertificate.trim();
    const signature = values.editSigning.signature.trim();
    return {
      name: values.editName,
      firmwareUrl: values.editFirmwareUrl,
      // Both empty clears them (an unsigned update).
      signingCertificate: signingCertificate !== '' ? signingCertificate : null,
      signature: signature !== '' ? signature : null,
      // An empty field clears the stored value.
      ...firmwareDeliveryPayload(values.editDelivery, true, timezone, campaign.installDateTime),
      // Sent only while the switch is on: the API refuses the option otherwise.
      ...(localControllerEnabled ? localControllerServePayload(values.editServe) : {}),
      version: values.editVersion !== '' ? values.editVersion : null,
      targetFilter: Object.keys(values.editFilter).length > 0 ? values.editFilter : null,
    };
  };

  function resolveSiteName(siteId: string): string {
    return filterOptions?.sites.find((s) => s.id === siteId)?.name ?? siteId;
  }

  function resolveVendorName(vendorId: string): string {
    return filterOptions?.vendors.find((v) => v.id === vendorId)?.name ?? vendorId;
  }

  function resolveStationName(stationId: string): string {
    return filterOptions?.stations.find((s) => s.id === stationId)?.stationId ?? stationId;
  }

  const hasFilter =
    campaign.targetFilter != null &&
    (campaign.targetFilter.siteId != null ||
      campaign.targetFilter.vendorId != null ||
      campaign.targetFilter.model != null ||
      campaign.targetFilter.stationId != null);
  // A campaign without a site or station targets every site: only all-site
  // users edit it (the API answers others 404).
  const canEditCampaign =
    hasAllSiteAccess ||
    campaign.targetFilter?.siteId != null ||
    campaign.targetFilter?.stationId != null;

  return (
    <>
      <TabPanel
        title={t('common.details')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {campaign.status === 'draft' && !editing && canEditCampaign && (
              <EditButton
                access="settings.firmware:write"
                label={t('common.edit')}
                onClick={startEdit}
              />
            )}
            {campaign.status === 'draft' && !editing && (
              <StartButton
                access="settings.firmware:write"
                label={t('firmwareCampaigns.startCampaign')}
                onClick={() => {
                  setStartOpen(true);
                }}
              />
            )}
            {campaign.status === 'draft' && !editing && (
              <RemoveButton
                access="settings.firmware:write"
                label={t('common.delete')}
                onClick={() => {
                  setDeleteOpen(true);
                }}
              />
            )}
          </div>
        }
      >
        {editing ? (
          <form
            className="grid gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setHasSubmitted(true);
              if (Object.keys(validationErrors).length > 0) return;
              // The shown URL can hold a masked password, which the stored URL keeps.
              updateMutation.mutate(changedFields(campaignBody(form), campaignBody(base)));
            }}
          >
            <FormField
              id="fcd-edit-name"
              label={t('common.name')}
              error={hasSubmitted && validationErrors.editName}
            >
              <Input
                id="fcd-edit-name"
                value={editName}
                onChange={(e) => {
                  setEditName(e.target.value);
                }}
              />
            </FormField>
            <div className="grid grid-cols-1 md:grid-cols-10 gap-4 items-start">
              <FormField
                id="fcd-edit-firmware-url"
                label={t('firmwareCampaigns.firmwareUrl')}
                error={hasSubmitted && validationErrors.editFirmwareUrl}
                className="md:col-span-7"
              >
                <Input
                  id="fcd-edit-firmware-url"
                  value={editFirmwareUrl}
                  onChange={(e) => {
                    setEditFirmwareUrl(e.target.value);
                  }}
                  invalid={hasSubmitted && validationErrors.editFirmwareUrl != null}
                />
              </FormField>
              <FormField
                id="fcd-edit-version"
                label={t('firmwareCampaigns.version')}
                className="md:col-span-3"
              >
                <Input
                  id="fcd-edit-version"
                  value={editVersion}
                  onChange={(e) => {
                    setEditVersion(e.target.value);
                  }}
                />
              </FormField>
            </div>

            <FirmwareDeliveryFields
              value={editDelivery}
              onChange={setEditDelivery}
              idPrefix="fcd-edit"
              errors={hasSubmitted ? deliveryErrors : {}}
            />

            {localControllerEnabled && (
              <LocalControllerServeFields
                value={editServe}
                onChange={setEditServe}
                idPrefix="fcd-edit"
                errors={hasSubmitted ? serveErrors : {}}
              />
            )}

            <FirmwareSignatureFields
              value={editSigning}
              onChange={setEditSigning}
              idPrefix="fcd-edit"
              errors={hasSubmitted ? signingErrors : {}}
            />

            <TargetFilterFields
              endpoint="/v1/firmware-campaigns/filter-options"
              queryKeyPrefix={['firmware-campaign-filter-options']}
              value={editFilter}
              onChange={setEditFilter}
              idPrefix="fw-edit-filter"
              helpText={t('firmwareCampaigns.targetFilterHelp')}
            />
            {hasSubmitted && validationErrors.editTargetFilter && (
              <FieldError>{validationErrors.editTargetFilter}</FieldError>
            )}

            {updateMutation.isError && <SaveError error={updateMutation.error} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                  setHasSubmitted(false);
                }}
              />
              <SaveButton access="settings.firmware:write" isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('firmwareCampaigns.firmwareUrl')}>
              {campaign.firmwareUrl}
            </DescriptionItem>
            <DescriptionItem label={t('firmwareCampaigns.version')}>
              {campaign.version ?? '-'}
            </DescriptionItem>
            <DescriptionItem label={t('firmwareCampaigns.signatureStatus')}>
              {campaign.signingCertificate != null && campaign.signature != null
                ? t('firmwareCampaigns.signed')
                : t('firmwareCampaigns.unsigned')}
            </DescriptionItem>
            <DescriptionItem label={t('firmwareCampaigns.retries')}>
              {campaign.retries ?? t('firmwareCampaigns.stationDecides')}
            </DescriptionItem>
            <DescriptionItem label={t('firmwareCampaigns.retryInterval')}>
              {campaign.retryInterval ?? t('firmwareCampaigns.stationDecides')}
            </DescriptionItem>
            <DescriptionItem label={t('firmwareCampaigns.installDateTime')}>
              {campaign.installDateTime != null
                ? formatDateTime(campaign.installDateTime, timezone)
                : t('firmwareCampaigns.afterDownload')}
            </DescriptionItem>
            {campaign.serveFromLocalController === true && (
              <DescriptionItem label={t('firmwareCampaigns.serveFromLocalController')}>
                {t('firmwareCampaigns.servedFromLocalControllers', {
                  checksum: campaign.firmwareChecksum ?? '',
                })}
              </DescriptionItem>
            )}
            <DescriptionItem label={t('common.created')}>
              {formatDateTime(campaign.createdAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('common.lastUpdated')}>
              {formatDateTime(campaign.updatedAt, timezone)}
            </DescriptionItem>
            {hasFilter && (
              <>
                {campaign.targetFilter?.siteId != null && (
                  <DescriptionItem label={t('firmwareCampaigns.site')}>
                    {resolveSiteName(campaign.targetFilter.siteId)}
                  </DescriptionItem>
                )}
                {campaign.targetFilter?.vendorId != null && (
                  <DescriptionItem label={t('firmwareCampaigns.vendor')}>
                    {resolveVendorName(campaign.targetFilter.vendorId)}
                  </DescriptionItem>
                )}
                {campaign.targetFilter?.model != null && (
                  <DescriptionItem label={t('firmwareCampaigns.model')}>
                    {campaign.targetFilter.model}
                  </DescriptionItem>
                )}
                {campaign.targetFilter?.stationId != null && (
                  <DescriptionItem label={t('configTemplates.station')}>
                    {resolveStationName(campaign.targetFilter.stationId)}
                  </DescriptionItem>
                )}
              </>
            )}
          </DescriptionList>
        )}
      </TabPanel>

      <ConfirmDialog
        open={startOpen}
        onOpenChange={setStartOpen}
        title={t('firmwareCampaigns.confirmStart')}
        description={t('firmwareCampaigns.confirmStartDescription')}
        confirmLabel={t('firmwareCampaigns.startCampaign')}
        confirmIcon={<Play className="h-4 w-4" />}
        variant="default"
        isPending={startMutation.isPending}
        onConfirm={() => {
          startMutation.mutate();
        }}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('firmwareCampaigns.confirmDelete')}
        description={t('firmwareCampaigns.confirmDeleteDescription')}
        confirmLabel={t('common.delete')}
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      />
    </>
  );
}
