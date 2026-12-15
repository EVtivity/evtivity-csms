// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { Input } from '@/components/ui/input';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { api } from '@/lib/api';
import { useHasCompanyWidePermission } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { SESSIONS_AT_ONCE_MAX, isSessionsAtOnceValue } from '@evtivity/lib/sessions-at-once';
import { CardSection } from '@/components/ui/card-section';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

const KEY = 'rfid.sessionsAtOncePerCard';

interface Props {
  settings: Record<string, unknown> | undefined;
}

/**
 * How many charging sessions one RFID card may run at the same time when the
 * card has no value of its own (1 by default). A prepaid card always runs one.
 */
export function SessionsAtOnceSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const canWrite = useHasCompanyWidePermission('settings.system:write');
  const stored = settings?.[KEY];
  const loaded = useMemo(
    () => ({ count: String(isSessionsAtOnceValue(stored) ? stored : 1) }),
    [stored],
  );
  const [error, setError] = useState<string | null>(null);
  // A settings reload replaces the value only while it is unedited.
  const [values, setValues, takeNextLoad] = useLoadedValues(loaded, () => {
    setError(null);
  });
  const { count } = values;

  const mutation = useMutation({
    mutationFn: (value: number) => api.put(`/v1/settings/${KEY}`, { value }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  function handleSave(): void {
    const value = count.trim() === '' ? Number.NaN : Number(count);
    if (!isSessionsAtOnceValue(value)) {
      setError(t('settings.sessionsAtOnceInvalid', { max: SESSIONS_AT_ONCE_MAX }));
      return;
    }
    setError(null);
    const sent = { count };
    mutation.mutate(value, {
      onSuccess: () => {
        takeNextLoad(sent);
      },
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.sessionsAtOnce')}</CardTitle>
        <CardDescription>{t('settings.sessionsAtOnceDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSave();
          }}
          noValidate
        >
          <CardSection className="space-y-4">
            <FormField
              id="sessions-at-once"
              label={t('settings.sessionsAtOncePerCard')}
              help={t('settings.sessionsAtOnceHelp', { max: SESSIONS_AT_ONCE_MAX })}
              error={error != null ? error : undefined}
              className="sm:max-w-sm"
            >
              <Input
                id="sessions-at-once"
                type="number"
                min={1}
                max={SESSIONS_AT_ONCE_MAX}
                step={1}
                value={count}
                disabled={!canWrite}
                onChange={(e) => {
                  setValues({ count: e.target.value });
                }}
              />
            </FormField>

            {canWrite && <SaveButton access={canWrite} isPending={mutation.isPending} />}

            {mutation.isSuccess && <SavedMessage>{t('common.saved')}</SavedMessage>}
            {mutation.isError && (
              <SaveError>
                {getErrorMessage(mutation.error, t, 'settings.sessionsAtOnceSaveFailed')}
              </SaveError>
            )}
          </CardSection>
        </form>
      </CardContent>
    </Card>
  );
}
