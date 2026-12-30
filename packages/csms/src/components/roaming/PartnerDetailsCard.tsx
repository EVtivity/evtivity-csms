// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CancelButton } from '@/components/cancel-button';
import { EditButton } from '@/components/edit-button';
import { SaveButton } from '@/components/save-button';
import { useSavedToast } from '@/components/saved-message';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { DescriptionItem, DescriptionList } from '@/components/ui/description-list';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useFormErrors } from '@/hooks/use-form-errors';
import { changedFields, useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';

interface PartnerDetails {
  id: string;
  name: string;
  versionUrl: string | null;
  status: string;
  /** The partner exchanged credentials with us once: its versions URL can no longer be removed. */
  hasRegistered: boolean;
}

interface DetailsForm {
  name: string;
  versionUrl: string;
}

function trimmed(form: DetailsForm): DetailsForm {
  return { name: form.name.trim(), versionUrl: form.versionUrl.trim() };
}

/** The name and versions URL of a roaming partner, with Edit. */
export function PartnerDetailsCard({ partner }: { partner: PartnerDetails }): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const savedToast = useSavedToast();
  const [editing, setEditing] = useState(false);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [form, setForm, , base] = useLoadedValues<DetailsForm>(
    { name: partner.name, versionUrl: partner.versionUrl ?? '' },
    undefined,
    { recordId: editing ? partner.id : 'closed' },
  );
  const body = trimmed(form);

  const saveMutation = useMutation({
    mutationFn: (changes: { name?: string; versionUrl?: string | null }) =>
      api.patch(`/v1/ocpi/partners/${partner.id}`, changes),
    onSuccess: () => {
      savedToast();
      setEditing(false);
      setHasSubmitted(false);
      void queryClient.invalidateQueries({ queryKey: ['ocpi-partners'] });
    },
  });

  const clientErrors: Record<string, string> = {};
  if (body.name === '') clientErrors.name = t('validation.required');
  if (body.versionUrl === '') {
    if (base.versionUrl !== '' && partner.hasRegistered)
      clientErrors.versionUrl = t('validation.required');
  } else if (!URL.canParse(body.versionUrl)) {
    clientErrors.versionUrl = t('validation.invalidUrl');
  }
  const { errors, saveError } = useFormErrors(saveMutation, clientErrors, { ...body });

  function handleSave(e: React.SyntheticEvent): void {
    e.preventDefault();
    setHasSubmitted(true);
    if (Object.keys(clientErrors).length > 0) return;
    const { versionUrl, ...changes } = changedFields(body, trimmed(base));
    saveMutation.mutate({
      ...changes,
      ...(versionUrl === undefined ? {} : { versionUrl: versionUrl === '' ? null : versionUrl }),
    });
  }

  return (
    <Card>
      <CardHeader
        variant="actions"
        title={t('common.details')}
        actions={
          !editing && (
            <EditButton
              access="roaming:write"
              label={t('common.edit')}
              onClick={() => {
                saveMutation.reset();
                setHasSubmitted(false);
                setEditing(true);
              }}
            />
          )
        }
      />
      <CardContent>
        {editing ? (
          <form onSubmit={handleSave} noValidate className="space-y-4">
            <FormField
              id="partner-edit-name"
              label={t('common.name')}
              error={hasSubmitted && errors.name}
            >
              <Input
                id="partner-edit-name"
                value={form.name}
                maxLength={255}
                invalid={hasSubmitted && errors.name != null}
                onChange={(e) => {
                  setForm((current) => ({ ...current, name: e.target.value }));
                }}
              />
            </FormField>
            <FormField
              id="partner-edit-versions-url"
              label={t('roaming.partners.versionsUrl')}
              help={[
                t('roaming.partners.versionsUrlChangeHint'),
                ...(partner.status === 'connected'
                  ? [t('roaming.partners.versionsUrlConnectedHint')]
                  : []),
                ...(partner.hasRegistered ? [] : [t('roaming.partners.versionsUrlHubHint')]),
              ].join(' ')}
              error={hasSubmitted && errors.versionUrl}
            >
              <Input
                id="partner-edit-versions-url"
                value={form.versionUrl}
                maxLength={2048}
                invalid={hasSubmitted && errors.versionUrl != null}
                onChange={(e) => {
                  setForm((current) => ({ ...current, versionUrl: e.target.value }));
                }}
              />
            </FormField>
            {saveMutation.isError && <SaveError error={saveError} />}
            <div className="flex justify-end gap-2">
              <CancelButton
                onClick={() => {
                  setEditing(false);
                }}
              />
              <SaveButton access="roaming:write" isPending={saveMutation.isPending} />
            </div>
          </form>
        ) : (
          <DescriptionList layout="grid">
            <DescriptionItem label={t('common.name')}>{partner.name}</DescriptionItem>
            <DescriptionItem label={t('roaming.partners.versionsUrl')}>
              <span className="break-all">{partner.versionUrl ?? '-'}</span>
            </DescriptionItem>
          </DescriptionList>
        )}
      </CardContent>
    </Card>
  );
}
