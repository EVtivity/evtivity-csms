// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useParams, useNavigate } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { DetailPage } from '@/components/ui/detail-page';
import { Trash2 } from 'lucide-react';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CopyableId } from '@/components/copyable-id';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import {
  TariffMappingFields,
  tariffMappingBody,
  tariffMappingErrors,
  tariffMappingValues,
  EMPTY_TARIFF_MAPPING,
} from '@/components/roaming/TariffMappingFields';
import type {
  TariffMappingBody,
  TariffMappingValues,
} from '@/components/roaming/TariffMappingFields';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { api, getApiErrorFieldDetails } from '@/lib/api';
import { LoadingLogo } from '@/components/loading-logo';
import { useSavedToast } from '@/components/saved-message';
import { useHasPermission } from '@/lib/auth';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FieldError, SaveError } from '@/components/ui/field-error';

interface TariffMapping {
  id: number;
  tariffId: string | null;
  pricingGroupId: string | null;
  partnerId: string | null;
  ocpiTariffId: string;
  createdAt: string;
  updatedAt: string;
  tariffName: string | null;
  pricingGroupName: string | null;
  partnerName: string | null;
}

export function RoamingTariffMappingDetail(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const canWrite = useHasPermission('roaming:write');

  const [editing, setEditing] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const { data: mapping, isLoading } = useQuery({
    queryKey: ['ocpi-tariff-mappings', id],
    queryFn: () => api.get<TariffMapping>(`/v1/ocpi/tariff-mappings/${id ?? ''}`),
    enabled: id != null,
  });

  const [values, setValues, , base] = useLoadedValues<TariffMappingValues>(
    mapping != null ? tariffMappingValues(mapping) : EMPTY_TARIFF_MAPPING,
    undefined,
    { recordId: editing ? (id ?? '') : 'closed' },
  );

  const updateMutation = useMutation({
    mutationFn: (body: Partial<TariffMappingBody>) =>
      api.patch<TariffMapping>(`/v1/ocpi/tariff-mappings/${id ?? ''}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['ocpi-tariff-mappings'] });
      setEditing(false);
      setHasSubmitted(false);
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.delete<undefined>(`/v1/ocpi/tariff-mappings/${id ?? ''}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ocpi-tariff-mappings'] });
      void navigate('/roaming/tariffs');
    },
  });

  function startEdit(): void {
    if (mapping == null) return;
    updateMutation.reset();
    setHasSubmitted(false);
    setEditing(true);
  }

  const validationErrors = tariffMappingErrors(values, updateMutation.error, t);
  // Field errors from the API show next to their field.
  const fieldError = Object.keys(getApiErrorFieldDetails(updateMutation.error)).length > 0;

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(tariffMappingErrors(values, null, t)).length > 0) return;
    updateMutation.mutate(changedFields(tariffMappingBody(values), tariffMappingBody(base)));
  }

  if (isLoading) {
    return <LoadingLogo />;
  }

  if (mapping == null) {
    return <FieldError>{t('roaming.tariffs.mappingDetails')}</FieldError>;
  }

  const displayName = mapping.ocpiTariffId;
  const sourceName = mapping.pricingGroupName ?? mapping.tariffName ?? '-';

  return (
    <DetailPage
      backTo="/roaming/tariffs"
      title={displayName}
      subtitle={<CopyableId id={String(mapping.id)} />}
    >
      <Card>
        <CardHeader
          variant="actions"
          title={t('common.details')}
          actionsClassName="*:grow sm:*:grow-0"
          actions={
            canWrite && (
              <>
                {!editing && (
                  <EditButton access="roaming:write" label={t('common.edit')} onClick={startEdit} />
                )}
                <RemoveButton
                  access="roaming:write"
                  label={t('common.delete')}
                  onClick={() => {
                    setDeleteOpen(true);
                  }}
                />
              </>
            )
          }
        />
        <CardContent>
          {editing ? (
            <form onSubmit={handleSave} noValidate className="space-y-4">
              <TariffMappingFields
                idPrefix="edit-mapping"
                values={values}
                onChange={(next) => {
                  updateMutation.reset();
                  setValues(next);
                }}
                errors={hasSubmitted ? validationErrors : {}}
              />
              {updateMutation.isError && !fieldError && <SaveError error={updateMutation.error} />}
              <div className="flex justify-end gap-2">
                <CancelButton
                  onClick={() => {
                    setEditing(false);
                    setHasSubmitted(false);
                  }}
                />
                <SaveButton access="roaming:write" isPending={updateMutation.isPending} />
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <DescriptionList layout="grid">
                <DescriptionItem label={t('roaming.tariffs.publishedFrom')}>
                  {mapping.pricingGroupId != null
                    ? t('roaming.tariffs.sourcePricingGroup')
                    : t('roaming.tariffs.sourceTariff')}
                </DescriptionItem>
                <DescriptionItem
                  label={
                    mapping.pricingGroupId != null
                      ? t('roaming.tariffs.pricingGroup')
                      : t('roaming.tariffs.internalTariff')
                  }
                >
                  {sourceName}
                </DescriptionItem>
                <DescriptionItem label={t('roaming.tariffs.ocpiTariffId')}>
                  {mapping.ocpiTariffId}
                </DescriptionItem>
                <DescriptionItem label={t('roaming.tariffs.partner')}>
                  {mapping.partnerName ?? t('roaming.tariffs.allPartners')}
                </DescriptionItem>
              </DescriptionList>
              <p className="text-xs text-muted-foreground">{t('roaming.tariffs.generatedHint')}</p>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('common.delete')}
        description={t('roaming.tariffs.confirmDeleteMapping')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      />
    </DetailPage>
  );
}
