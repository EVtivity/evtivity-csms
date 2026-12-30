// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { useTargetNames } from '@/hooks/use-target-names';
import { Upload } from 'lucide-react';
import { CancelButton } from '@/components/cancel-button';
import { EditButton } from '@/components/edit-button';
import { PushButton } from '@/components/push-button';
import { RemoveButton } from '@/components/remove-button';
import { SaveButton } from '@/components/save-button';
import { TargetFilterFields, type TargetFilterValue } from '@/components/TargetFilterFields';
import { DuplicateButton } from '@/components/duplicate-button';
import { CreateButton } from '@/components/create-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { isDataPlan } from '@evtivity/lib/station-data-plan';
import { configTemplateManageable } from '@/lib/config-template-access';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { TEMPLATE_NAME_MAX_LENGTH } from '@evtivity/lib/template-limits';
import { usePushNotSentToast } from '@/hooks/use-push-not-sent-toast';
import { api } from '@/lib/api';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { useHasAllSiteAccess } from '@/lib/auth';
import {
  TemplateVariableRows,
  duplicateVariableIndexes,
  isBootOwnedRefusal,
  templateVariablesForSave,
  tooLongVariableFields,
  unfinishedVariableIndexes,
} from '@/components/config-template/TemplateVariableRows';
import { useSavedToast } from '@/components/saved-message';
import type { TemplateVariable } from '@/components/config-template/TemplateVariableRows';
import { EmptyState } from '@/components/ui/content-state';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { OCPP_VERSION_OPTIONS } from '@/lib/ocpp-version-options';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SectionHeading } from '@/components/ui/section-heading';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

export interface TemplateDetail {
  id: string;
  name: string;
  description: string | null;
  ocppVersion: string;
  variables: TemplateVariable[];
  targetFilter: Record<string, string> | null;
  stationId: string | null;
  createdAt: string;
  updatedAt: string;
}

type OcppVersion = '2.1' | '1.6';

interface Props {
  template: TemplateDetail;
}

function templateForm(template: TemplateDetail) {
  return {
    editName: template.name,
    editDescription: template.description ?? '',
    editOcppVersion: template.ocppVersion as OcppVersion,
    editVariables: [...template.variables],
    editFilter: {
      ...(template.targetFilter?.siteId != null ? { siteId: template.targetFilter.siteId } : {}),
      ...(template.targetFilter?.vendorId != null
        ? { vendorId: template.targetFilter.vendorId }
        : {}),
      ...(template.targetFilter?.model != null ? { model: template.targetFilter.model } : {}),
      ...(template.targetFilter?.stationId != null
        ? { stationId: template.targetFilter.stationId }
        : {}),
      ...(isDataPlan(template.targetFilter?.dataPlan)
        ? { dataPlan: template.targetFilter.dataPlan }
        : {}),
    },
  };
}

function templateBody(form: ReturnType<typeof templateForm>) {
  return {
    name: form.editName,
    ocppVersion: form.editOcppVersion,
    variables: templateVariablesForSave(form.editVariables, form.editOcppVersion),
    description: form.editDescription !== '' ? form.editDescription : null,
    targetFilter: Object.keys(form.editFilter).length > 0 ? form.editFilter : null,
  };
}

export function ConfigTemplateDetailsTab({ template }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const notSentToast = usePushNotSentToast();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const timezone = useUserTimezone();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const id = template.id;

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(templateForm(template), undefined, {
    recordId: editing ? id : 'closed',
  });
  const { editName, editDescription, editOcppVersion, editVariables, editFilter } = form;
  const setField = fieldSetter(setForm);
  const setEditName = setField('editName');
  const setEditDescription = setField('editDescription');
  const setEditOcppVersion = setField('editOcppVersion');
  const setEditVariables = setField('editVariables');
  const setEditFilter = setField('editFilter');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // A template bound to a station targets that station only: its target
  // filter is not editable (the API refuses it).
  const isStationTemplate = template.stationId != null;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);

  const names = useTargetNames(
    '/v1/config-templates/filter-options',
    ['config-template-filter-options'],
    template.targetFilter?.stationId,
  );

  // Count online matching stations to gate the Push Config button. Push only
  // succeeds against online stations, so an empty online set should disable
  // the action up front instead of letting the operator fire a no-op push.
  const { data: matchingOnline } = useQuery({
    queryKey: ['config-templates', id, 'matching-stations', 'online-count'],
    queryFn: () =>
      api.get<{ total: number }>(
        `/v1/config-templates/${id}/matching-stations?status=online&page=1&limit=1`,
      ),
  });

  const updateMutation = useMutation({
    mutationFn: (body: {
      name?: string;
      description?: string | null;
      ocppVersion?: OcppVersion;
      variables?: TemplateVariable[];
      targetFilter?: TargetFilterValue | null;
    }) => api.patch(`/v1/config-templates/${id}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['config-templates', id] });
      void queryClient.invalidateQueries({
        queryKey: ['config-templates', id, 'matching-stations'],
      });
      setEditing(false);
    },
  });

  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () => api.delete(`/v1/config-templates/${id}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['config-templates'] });
      void navigate('/settings?tab=configuration');
    },
  });

  const duplicateMutation = useCreateMutation({
    meta: { errorToast: true },
    mutationFn: () => api.post<TemplateDetail>(`/v1/config-templates/${id}/duplicate`, {}),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: ['config-templates'] });
      void navigate(`/station-configurations/${data.id}`);
    },
  });

  const pushMutation = useMutation({
    mutationFn: () =>
      api.post<{ success: boolean; pushId: string }>(`/v1/config-templates/${id}/push`, {}),
    onSuccess: (data) => {
      setPushOpen(false);
      void queryClient.invalidateQueries({ queryKey: ['config-templates', id, 'pushes'] });
      if (data.pushId === '') {
        // The last station went offline since the page counted them: count again.
        void queryClient.invalidateQueries({
          queryKey: ['config-templates', id, 'matching-stations'],
        });
        notSentToast();
        return;
      }
      void navigate(`/station-configuration-pushes/${data.pushId}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!editName.trim()) errors.editName = t('validation.required');
    else if (editName.length > TEMPLATE_NAME_MAX_LENGTH) {
      errors.editName = t('validation.maxLength', { max: TEMPLATE_NAME_MAX_LENGTH });
    }
    // A template without a site or station targets every site.
    if (
      !hasAllSiteAccess &&
      !isStationTemplate &&
      editFilter.siteId == null &&
      editFilter.stationId == null
    ) {
      errors.targetFilter = t('validation.selectRequired');
    }
    if (duplicateVariableIndexes(editVariables, editOcppVersion).size > 0) {
      errors.variables = t('configTemplates.duplicateVariable');
    }
    if (editVariables.some((v) => tooLongVariableFields(v).length > 0)) {
      errors.variables = t('validation.invalidValue');
    }
    if (unfinishedVariableIndexes(editVariables, editOcppVersion).size > 0) {
      errors.variables = t('configTemplates.unfinishedVariable');
    }
    return errors;
  }

  const validationErrors = getValidationErrors();

  function startEdit(): void {
    setHasSubmitted(false);
    updateMutation.reset();
    setEditing(true);
  }

  function addVariable(): void {
    setEditVariables([...editVariables, { component: '', variable: '', value: '' }]);
  }

  function handleEditVersionChange(version: OcppVersion): void {
    if (version === editOcppVersion) return;
    setEditOcppVersion(version);
    setEditVariables([]);
  }

  const variables = template.variables;
  const templateVersion = template.ocppVersion;
  const hasFilter =
    template.targetFilter != null &&
    (template.targetFilter.siteId != null ||
      template.targetFilter.vendorId != null ||
      template.targetFilter.model != null ||
      template.targetFilter.stationId != null ||
      isDataPlan(template.targetFilter.dataPlan));
  const hasInstances = variables.some(
    (v) => v.variableInstance != null && v.variableInstance !== '',
  );
  const canManageTemplate = configTemplateManageable(template, hasAllSiteAccess);

  return (
    <>
      <TabPanel
        title={t('common.details')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {!editing && canManageTemplate && (
              <EditButton
                access="settings.stationConfig:write"
                label={t('common.edit')}
                onClick={startEdit}
              />
            )}
            {!editing && canManageTemplate && (
              <DuplicateButton
                access="settings.stationConfig:write"
                label={t('common.duplicate')}
                disabled={duplicateMutation.isPending}
                onClick={() => {
                  setDuplicateOpen(true);
                }}
              />
            )}
            {!editing && canManageTemplate && (
              <PushButton
                access="settings.stationConfig:write"
                label={t('configTemplates.pushConfig')}
                disabled={variables.length === 0 || (matchingOnline?.total ?? 0) === 0}
                onClick={() => {
                  setPushOpen(true);
                }}
              />
            )}
            {!editing && canManageTemplate && (
              <RemoveButton
                access="settings.stationConfig:write"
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
              const { targetFilter, ...edited } = changedFields(
                templateBody(form),
                templateBody(base),
              );
              updateMutation.mutate({
                ...edited,
                ...(!isStationTemplate && targetFilter !== undefined ? { targetFilter } : {}),
              });
            }}
          >
            <FormField
              id="ctd-edit-name"
              label={t('common.name')}
              error={hasSubmitted && validationErrors.editName}
            >
              <Input
                id="ctd-edit-name"
                value={editName}
                onChange={(e) => {
                  setEditName(e.target.value);
                }}
              />
            </FormField>
            <FormField id="ctd-edit-description" label={t('common.description')}>
              <Input
                id="ctd-edit-description"
                value={editDescription}
                onChange={(e) => {
                  setEditDescription(e.target.value);
                }}
              />
            </FormField>

            <FormField
              id="field-config-templates-ocpp-version"
              label={t('configTemplates.ocppVersion')}
              as="group"
            >
              <SegmentedControl
                aria-label={t('configTemplates.ocppVersion')}
                value={editOcppVersion}
                onValueChange={handleEditVersionChange}
                options={OCPP_VERSION_OPTIONS}
              />
              {editVariables.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('configTemplates.versionSwitchWarning')}
                </p>
              )}
            </FormField>

            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <Label className="whitespace-nowrap">{t('configTemplates.variables')}</Label>
                <CreateButton
                  access="local"
                  label={t('configTemplates.addVariable')}
                  variant="outline"
                  size="sm"
                  onClick={addVariable}
                />
              </div>
              <TemplateVariableRows
                ocppVersion={editOcppVersion}
                variables={editVariables}
                onChange={setEditVariables}
                bootOwnedRefused={isBootOwnedRefusal(updateMutation.error)}
                showErrors={hasSubmitted}
              />
            </div>

            {!isStationTemplate && (
              <TargetFilterFields
                siteError={hasSubmitted && validationErrors.targetFilter}
                endpoint="/v1/config-templates/filter-options"
                queryKeyPrefix={['config-template-filter-options']}
                value={editFilter}
                onChange={setEditFilter}
                idPrefix="ct-edit-filter"
                showDataPlan
              />
            )}

            {updateMutation.isError && <SaveError error={updateMutation.error} />}

            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                  setHasSubmitted(false);
                }}
              />
              <SaveButton
                access="settings.stationConfig:write"
                isPending={updateMutation.isPending}
              />
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <DescriptionList layout="grid">
              <DescriptionItem label={t('common.description')}>
                {template.description ?? '-'}
              </DescriptionItem>
              <DescriptionItem label={t('configTemplates.ocppVersion')}>
                OCPP {templateVersion}
              </DescriptionItem>
              <DescriptionItem label={t('common.created')}>
                {formatDateTime(template.createdAt, timezone)}
              </DescriptionItem>
              {hasFilter && (
                <>
                  {template.targetFilter?.siteId != null && (
                    <DescriptionItem label={t('configTemplates.site')}>
                      {names.siteName(template.targetFilter.siteId)}
                    </DescriptionItem>
                  )}
                  {template.targetFilter?.vendorId != null && (
                    <DescriptionItem label={t('configTemplates.vendor')}>
                      {names.vendorName(template.targetFilter.vendorId)}
                    </DescriptionItem>
                  )}
                  {template.targetFilter?.model != null && (
                    <DescriptionItem label={t('configTemplates.model')}>
                      {template.targetFilter.model}
                    </DescriptionItem>
                  )}
                  {template.targetFilter?.stationId != null && (
                    <DescriptionItem label={t('configTemplates.station')}>
                      {names.stationName(template.targetFilter.stationId)}
                    </DescriptionItem>
                  )}
                  {isDataPlan(template.targetFilter?.dataPlan) && (
                    <DescriptionItem label={t('dataPlan.title')}>
                      {t(`dataPlan.plans.${template.targetFilter.dataPlan}`)}
                    </DescriptionItem>
                  )}
                </>
              )}
            </DescriptionList>

            <div>
              <SectionHeading
                className="mb-2"
                title={
                  <>
                    {t('configTemplates.variables')} ({variables.length})
                  </>
                }
              />
              {variables.length === 0 ? (
                <EmptyState>{t('configTemplates.noVariables')}</EmptyState>
              ) : (
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        {templateVersion !== '1.6' && (
                          <TableHead>{t('configTemplates.component')}</TableHead>
                        )}
                        <TableHead>
                          {templateVersion === '1.6'
                            ? t('configTemplates.configKey')
                            : t('configTemplates.variable')}
                        </TableHead>
                        {templateVersion !== '1.6' && hasInstances && (
                          <TableHead>{t('configTemplates.variableInstance')}</TableHead>
                        )}
                        <TableHead>{t('common.value')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {variables.map((v, i) => (
                        <TableRow key={i}>
                          {templateVersion !== '1.6' && (
                            <TableCell className="text-xs">{v.component}</TableCell>
                          )}
                          <TableCell className="text-xs">{v.variable}</TableCell>
                          {templateVersion !== '1.6' && hasInstances && (
                            <TableCell className="text-xs">{v.variableInstance ?? ''}</TableCell>
                          )}
                          <TableCell className="text-xs">{v.value}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </div>
        )}
      </TabPanel>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('configTemplates.confirmDelete')}
        description={t('configTemplates.confirmDeleteDescription')}
        confirmLabel={t('common.delete')}
        variant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      />

      <ConfirmDialog
        open={pushOpen}
        onOpenChange={setPushOpen}
        title={t('configTemplates.confirmPush')}
        description={t('configTemplates.confirmPushDescription')}
        confirmLabel={t('configTemplates.pushConfig')}
        confirmIcon={<Upload className="h-4 w-4" />}
        variant="default"
        isPending={pushMutation.isPending}
        onConfirm={() => {
          pushMutation.mutate();
          return false;
        }}
      >
        {pushMutation.isError && <SaveError error={pushMutation.error} />}
      </ConfirmDialog>
      <ConfirmDialog
        open={duplicateOpen}
        onOpenChange={setDuplicateOpen}
        title={t('common.confirmDuplicate')}
        description={t('common.confirmDuplicateDescription')}
        confirmLabel={t('common.duplicate')}
        isPending={duplicateMutation.isPending}
        onConfirm={() => {
          duplicateMutation.mutate();
        }}
      />
    </>
  );
}
