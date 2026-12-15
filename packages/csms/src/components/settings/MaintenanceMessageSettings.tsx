// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { api } from '@/lib/api';
import { useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';

const KEY = 'maintenance.defaultMessageTemplate';
/** The longest template the API stores, the length of a maintenance event's own message. */
export const MAINTENANCE_MESSAGE_MAX_LENGTH = 2000;

// The variables the server fills in, written as an operator types them.
const PLACEHOLDERS = ['companyName', 'siteName', 'endTime', 'durationMinutes', 'reason']
  .map((name) => `{{${name}}}`)
  .join(', ');

interface Props {
  settings: Record<string, unknown> | undefined;
}

/**
 * The message stations show during a site maintenance window that has no
 * message of its own.
 */
export function MaintenanceMessageSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const stored = settings?.[KEY];
  const loaded = { template: typeof stored === 'string' ? stored : '' };
  const [values, setValues, takeNextLoad] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
  });
  const [baseline, setBaseline] = useSavedBaseline(loaded.template);
  const template = values.template;
  const hasUnsavedChanges = template !== baseline;

  const mutation = useMutation({
    mutationFn: (value: string) => api.put(`/v1/settings/${KEY}`, { value }),
    onSuccess: (_data, value) => {
      takeNextLoad({ template: value });
      setBaseline(value);
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  let error: string | null = null;
  if (template.trim() === '') error = t('validation.required');
  else if (template.length > MAINTENANCE_MESSAGE_MAX_LENGTH) {
    error = t('settings.maintenanceMessage.tooLong', { max: MAINTENANCE_MESSAGE_MAX_LENGTH });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.maintenanceMessage.title')}</CardTitle>
        <CardDescription>{t('settings.maintenanceMessage.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setHasSubmitted(true);
            if (error != null) return;
            mutation.mutate(template);
          }}
        >
          <FormField
            id="maintenance-message-template"
            label={t('settings.maintenanceMessage.template')}
            help={t('settings.maintenanceMessage.templateHelp', { placeholders: PLACEHOLDERS })}
            error={hasSubmitted && error != null ? error : undefined}
          >
            <Textarea
              id="maintenance-message-template"
              rows={3}
              value={template}
              invalid={hasSubmitted && error != null}
              onChange={(e) => {
                setValues({ template: e.target.value });
                mutation.reset();
              }}
            />
          </FormField>
          <div className="flex items-center gap-3">
            <SaveButton
              access={canWriteSystem}
              isPending={mutation.isPending}
              disabled={!hasUnsavedChanges}
            />
            {hasUnsavedChanges && (
              <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
            )}
            {mutation.isSuccess && !hasUnsavedChanges && <SavedMessage />}
          </div>
          {mutation.isError && <SaveError error={mutation.error} />}
        </form>
      </CardContent>
    </Card>
  );
}
