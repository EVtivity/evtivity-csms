// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateMutation } from '@/hooks/use-create-mutation';
import { useTranslation } from 'react-i18next';
import { CancelButton } from '@/components/cancel-button';
import { CreateButton } from '@/components/create-button';
import { TargetFilterFields, type TargetFilterValue } from '@/components/TargetFilterFields';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { DetailPage } from '@/components/ui/detail-page';
import { useFormErrors } from '@/hooks/use-form-errors';
import { TEMPLATE_NAME_MAX_LENGTH } from '@evtivity/lib/template-limits';
import { api } from '@/lib/api';
import { useHasAllSiteAccess } from '@/lib/auth';
import {
  TemplateVariableRows,
  duplicateVariableIndexes,
  isBootOwnedRefusal,
  templateVariablesForSave,
  tooLongVariableFields,
  unfinishedVariableIndexes,
} from '@/components/config-template/TemplateVariableRows';
import { useCreatedToast } from '@/components/saved-message';
import type { TemplateVariable } from '@/components/config-template/TemplateVariableRows';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { OCPP_VERSION_OPTIONS } from '@/lib/ocpp-version-options';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

interface ConfigTemplate {
  id: string;
  name: string;
  description: string | null;
  ocppVersion: string;
  variables: TemplateVariable[];
  targetFilter: Record<string, string> | null;
  createdAt: string;
}

type OcppVersion = '2.1' | '1.6';

export function ConfigTemplateCreate(): React.JSX.Element {
  const { t } = useTranslation();
  const createdToast = useCreatedToast();
  const hasAllSiteAccess = useHasAllSiteAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [ocppVersion, setOcppVersion] = useState<OcppVersion>('2.1');
  const [variables, setVariables] = useState<TemplateVariable[]>([]);
  const [filter, setFilter] = useState<TargetFilterValue>({});
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const createMutation = useCreateMutation({
    mutationFn: (body: {
      name: string;
      description?: string;
      ocppVersion: OcppVersion;
      variables: TemplateVariable[];
      targetFilter?: TargetFilterValue;
    }) => api.post<ConfigTemplate>('/v1/config-templates', body),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: ['config-templates'] });
      createdToast();
      void navigate(`/station-configurations/${created.id}`);
    },
  });

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = t('validation.required');
    else if (name.length > TEMPLATE_NAME_MAX_LENGTH) {
      errors.name = t('validation.maxLength', { max: TEMPLATE_NAME_MAX_LENGTH });
    }
    // A template without a site or station targets every site.
    if (!hasAllSiteAccess && filter.siteId == null && filter.stationId == null) {
      errors.targetFilter = t('validation.selectRequired');
    }
    if (duplicateVariableIndexes(variables, ocppVersion).size > 0) {
      errors.variables = t('configTemplates.duplicateVariable');
    }
    if (variables.some((v) => tooLongVariableFields(v).length > 0)) {
      errors.variables = t('validation.invalidValue');
    }
    if (unfinishedVariableIndexes(variables, ocppVersion).size > 0) {
      errors.variables = t('configTemplates.unfinishedVariable');
    }
    return errors;
  }

  const clientErrors = getValidationErrors();
  // Access to every site can end while the form is open: the API answers like for an unknown record.
  const { errors, saveError } = useFormErrors(
    createMutation,
    clientErrors,
    {
      name,
      description,
      ocppVersion,
      variables,
      targetFilter: filter,
    },
    { TEMPLATE_NOT_FOUND: ['targetFilter', t('configTemplates.siteNeeded')] },
  );

  function addVariable(): void {
    setVariables((prev) => [...prev, { component: '', variable: '', value: '' }]);
  }

  function handleVersionChange(version: OcppVersion): void {
    if (version === ocppVersion) return;
    setOcppVersion(version);
    setVariables([]);
  }

  function handleSubmit(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const body: {
      name: string;
      description?: string;
      ocppVersion: OcppVersion;
      variables: TemplateVariable[];
      targetFilter?: TargetFilterValue;
    } = {
      name,
      ocppVersion,
      variables: templateVariablesForSave(variables, ocppVersion),
    };
    if (description.trim() !== '') body.description = description;
    if (Object.keys(filter).length > 0) body.targetFilter = filter;
    createMutation.mutate(body);
  }

  return (
    <DetailPage backTo="/settings?tab=configuration" title={t('configTemplates.createTitle')}>
      <Card>
        <CardContent className="pt-6">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <FormField
              id="template-name"
              label={t('common.name')}
              error={hasSubmitted && errors.name}
            >
              <Input
                id="template-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="template-description"
              label={t('common.description')}
              error={hasSubmitted && errors.description}
            >
              <Input
                id="template-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
              />
            </FormField>

            <FormField
              id="field-config-templates-ocpp-version"
              label={t('configTemplates.ocppVersion')}
              as="group"
              error={hasSubmitted && errors.ocppVersion}
            >
              <SegmentedControl
                aria-label={t('configTemplates.ocppVersion')}
                value={ocppVersion}
                onValueChange={handleVersionChange}
                options={OCPP_VERSION_OPTIONS}
              />
              {variables.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  {t('configTemplates.versionSwitchWarning')}
                </p>
              )}
            </FormField>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label className="whitespace-nowrap">{t('configTemplates.variables')}</Label>
                <CreateButton
                  label={t('configTemplates.addVariable')}
                  variant="outline"
                  size="sm"
                  access="local"
                  onClick={addVariable}
                />
              </div>
              <TemplateVariableRows
                ocppVersion={ocppVersion}
                variables={variables}
                onChange={setVariables}
                bootOwnedRefused={isBootOwnedRefusal(createMutation.error)}
                showErrors={hasSubmitted}
              />
            </div>

            <TargetFilterFields
              siteError={hasSubmitted && errors.targetFilter}
              endpoint="/v1/config-templates/filter-options"
              queryKeyPrefix={['config-template-filter-options']}
              value={filter}
              onChange={setFilter}
              idPrefix="ct-create-filter"
              showDataPlan
            />

            {createMutation.isError && <SaveError error={saveError} />}

            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  void navigate('/settings?tab=configuration');
                }}
              />
              <CreateButton
                label={t('common.create')}
                access="settings.stationConfig:write"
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
