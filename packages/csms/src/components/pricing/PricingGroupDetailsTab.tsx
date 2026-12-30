// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';
import { EditButton } from '@/components/edit-button';
import { RemoveButton } from '@/components/remove-button';
import { CancelButton } from '@/components/cancel-button';
import { SaveButton } from '@/components/save-button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { useFormErrors } from '@/hooks/use-form-errors';
import { changedFields, fieldSetter, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { formatDateTime } from '@/lib/timezone';
import { useSavedToast } from '@/components/saved-message';
import type { PricingGroup } from '@/lib/types';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { FormField } from '@/components/ui/form-field';

interface PricingGroupDetailsTabProps {
  group: PricingGroup;
  timezone: string;
  onDeleted: () => void;
}

function groupForm(group: PricingGroup) {
  return {
    name: group.name,
    description: group.description ?? '',
  };
}

function groupBody({ name, description }: ReturnType<typeof groupForm>) {
  return { name, description: description.trim() !== '' ? description : null };
}

/** The counts the question showed: the API refuses the delete when more use the group by then. */
function confirmedUsage({ usage }: PricingGroup): string {
  if (usage == null) return '';
  const query = new URLSearchParams();
  if (usage.stations > 0) query.set('confirmedStations', String(usage.stations));
  if (usage.sites > 0) query.set('confirmedSites', String(usage.sites));
  if (usage.drivers > 0) query.set('confirmedDrivers', String(usage.drivers));
  if (usage.fleets > 0) query.set('confirmedFleets', String(usage.fleets));
  if (usage.roamingTariffs > 0) {
    query.set('confirmedRoamingTariffs', String(usage.roamingTariffs));
  }
  return query.size > 0 ? `?${query.toString()}` : '';
}

/** Who uses the group, such as "2 stations". Nobody for a group that is free to go. */
function groupUsers(group: PricingGroup, t: TFunction): string[] {
  const { usage } = group;
  if (usage == null) return [];
  return (['stations', 'sites', 'drivers', 'fleets', 'roamingTariffs'] as const)
    .filter((kind) => usage[kind] > 0)
    .map((kind) => t(`pricing.groupUsers.${kind}`, { count: usage[kind] }));
}

export function PricingGroupDetailsTab({
  group,
  timezone,
  onDeleted,
}: PricingGroupDetailsTabProps): React.JSX.Element {
  const { t } = useTranslation();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();
  // Pricing writes are company-wide: the API answers 404 to a site-restricted user.
  const canWrite = useHasCompanyWidePermission('pricing:write');

  const [editing, setEditing] = useState(false);
  const [form, setForm, , base] = useLoadedValues(groupForm(group), undefined, {
    recordId: editing ? group.id : 'closed',
  });
  const { name, description } = form;
  const setField = fieldSetter(setForm);
  const setName = setField('name');
  const setDescription = setField('description');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const updateMutation = useMutation({
    mutationFn: (body: { name?: string; description?: string | null }) =>
      api.patch<PricingGroup>(`/v1/pricing-groups/${group.id}`, body),
    onSuccess: () => {
      savedToast();
      void queryClient.invalidateQueries({ queryKey: ['pricing-groups', group.id] });
      void queryClient.invalidateQueries({ queryKey: ['pricing-groups'] });
      setEditing(false);
      setHasSubmitted(false);
    },
  });

  const users = groupUsers(group, t);
  const deleteMutation = useMutation({
    meta: { errorToast: true },
    mutationFn: () =>
      api.delete<undefined>(`/v1/pricing-groups/${group.id}${confirmedUsage(group)}`),
    onError: () => {
      // Someone assigned the group meanwhile: the next question names who.
      void queryClient.invalidateQueries({ queryKey: ['pricing-groups', group.id] });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['pricing-groups'] });
      onDeleted();
    },
  });

  function startEdit(): void {
    setHasSubmitted(false);
    updateMutation.reset();
    setEditing(true);
  }

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = t('validation.required');
    return errors;
  }

  const validationErrors = getValidationErrors();
  // A refusal of the server, such as a name that is too long, shows at its field.
  const { errors, saveError } = useFormErrors(updateMutation, validationErrors, {
    name,
    description,
  });

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(validationErrors).length > 0) return;
    updateMutation.mutate(changedFields(groupBody(form), groupBody(base)));
  }

  return (
    <>
      <TabPanel
        title={t('common.details')}
        actions={
          <div className="flex flex-wrap gap-2 *:grow sm:*:grow-0">
            {canWrite && !editing && (
              <EditButton access={canWrite} label={t('common.edit')} onClick={startEdit} />
            )}
            {canWrite && (
              <DisabledWithReason
                reason={t('pricing.defaultGroupNoDelete')}
                active={group.isDefault}
              >
                <RemoveButton
                  access={canWrite}
                  label={t('common.delete')}
                  disabled={group.isDefault}
                  onClick={() => {
                    setDeleteOpen(true);
                  }}
                />
              </DisabledWithReason>
            )}
          </div>
        }
      >
        {editing ? (
          <form onSubmit={handleSave} noValidate className="space-y-4">
            <FormField id="edit-name" label={t('common.name')} error={hasSubmitted && errors.name}>
              <Input
                id="edit-name"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </FormField>
            <FormField
              id="edit-description"
              label={t('common.description')}
              error={hasSubmitted && errors.description}
            >
              <Input
                id="edit-description"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                }}
              />
            </FormField>
            <SaveError error={saveError} />
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                  setHasSubmitted(false);
                }}
              />
              <SaveButton access={canWrite} isPending={updateMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('common.name')}>{group.name}</DescriptionItem>
            <DescriptionItem label={t('common.description')}>
              {group.description ?? '-'}
            </DescriptionItem>
            <DescriptionItem label={t('common.default')} valueClassName="font-normal">
              {group.isDefault ? (
                <Badge variant="default">{t('common.default')}</Badge>
              ) : (
                t('common.no')
              )}
            </DescriptionItem>
            <DescriptionItem label={t('common.created')}>
              {formatDateTime(group.createdAt, timezone)}
            </DescriptionItem>
            <DescriptionItem label={t('common.lastUpdated')}>
              {formatDateTime(group.updatedAt, timezone)}
            </DescriptionItem>
          </DescriptionList>
        )}
      </TabPanel>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={t('common.delete')}
        description={t('pricing.confirmDeleteGroupDesc')}
        confirmLabel={t('common.delete')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          deleteMutation.mutate();
        }}
      >
        {users.length > 0 && (
          <Alert variant="warning" data-testid="pricing-group-in-use">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              <p>{t('pricing.groupInUse', { users: users.join(', ') })}</p>
              <p>
                {group.usage?.defaultGroupName != null
                  ? t('pricing.groupInUseNextPrice', { group: group.usage.defaultGroupName })
                  : t('pricing.groupInUseNoDefault')}
              </p>
              {(group.usage?.roamingTariffs ?? 0) > 0 && <p>{t('pricing.groupInUseRoaming')}</p>}
            </AlertDescription>
          </Alert>
        )}
      </ConfirmDialog>
    </>
  );
}
