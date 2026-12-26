// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SaveButton } from '@/components/save-button';
import { SavedMessage } from '@/components/saved-message';
import { Input } from '@/components/ui/input';
import { useLoadedValues, useSavedBaseline } from '@/hooks/use-loaded-values';
import { useSettingsSave, type SettingEntries } from '@/hooks/use-settings-save';
import { getErrorMessage } from '@/lib/error-message';
import {
  LIST_PAGE_SIZE_DEFAULT,
  LIST_PAGE_SIZE_DEVICES,
  LIST_PAGE_SIZE_MAX,
  LIST_PAGE_SIZE_MIN,
  LIST_PAGE_SIZE_SETTING_KEYS,
  isListPageSize,
  type ListPageSizeDevice,
} from '@evtivity/lib/list-page-size';
import { CardSection } from '@/components/ui/card-section';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';

type Values = Record<ListPageSizeDevice, string>;

interface Props {
  settings: Record<string, unknown> | undefined;
  /** settings.system:write: without it the fields are read-only. */
  canWrite: boolean;
}

const LABEL_KEYS = {
  desktop: { label: 'settings.listPageSize.desktop', help: 'settings.listPageSize.desktopHelp' },
  tablet: { label: 'settings.listPageSize.tablet', help: 'settings.listPageSize.tabletHelp' },
  mobile: { label: 'settings.listPageSize.mobile', help: 'settings.listPageSize.mobileHelp' },
} as const satisfies Record<ListPageSizeDevice, { label: string; help: string }>;

function sizeOf(value: string): number {
  return value.trim() === '' ? Number.NaN : Number(value);
}

/**
 * Rows per page of every paged list in the CSMS and the driver portal, one
 * whole number from 5 to 100 per device class (10 by default). One Save
 * writes each changed value.
 */
export function ListPageSizeSettings({ settings, canWrite }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const loaded = useMemo(() => {
    const values = {} as Values;
    for (const device of LIST_PAGE_SIZE_DEVICES) {
      const stored = settings?.[LIST_PAGE_SIZE_SETTING_KEYS[device]];
      values[device] = String(isListPageSize(stored) ? stored : LIST_PAGE_SIZE_DEFAULT);
    }
    return values;
  }, [settings]);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // A settings reload replaces the values only while they are unedited.
  const [values, setValues, takeNextLoad, taken] = useLoadedValues(loaded, () => {
    setHasSubmitted(false);
  });
  const saveSettings = useSettingsSave(taken);
  const entriesOf = (sizes: Record<ListPageSizeDevice, string>): SettingEntries =>
    Object.fromEntries(
      LIST_PAGE_SIZE_DEVICES.map((device) => [
        LIST_PAGE_SIZE_SETTING_KEYS[device],
        sizeOf(sizes[device]),
      ]),
    );
  // The values stored now: the loaded ones, or what this card saved since.
  const [base, setSavedBase] = useSavedBaseline(loaded);

  const mutation = useMutation({
    mutationFn: (sent: Record<ListPageSizeDevice, string>) =>
      saveSettings(entriesOf(sent), entriesOf(taken)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  const errors: Partial<Record<ListPageSizeDevice, string>> = {};
  for (const device of LIST_PAGE_SIZE_DEVICES) {
    if (!isListPageSize(sizeOf(values[device]))) {
      errors[device] = t('settings.listPageSize.invalid', {
        min: LIST_PAGE_SIZE_MIN,
        max: LIST_PAGE_SIZE_MAX,
      });
    }
  }
  const hasUnsavedChanges = LIST_PAGE_SIZE_DEVICES.some(
    (device) => values[device] !== base[device],
  );

  function handleSave(): void {
    setHasSubmitted(true);
    if (Object.keys(errors).length > 0) return;
    const sent = { ...values };
    mutation.mutate(sent, {
      onSuccess: () => {
        takeNextLoad(sent);
        setSavedBase(sent);
      },
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.listPageSize.title')}</CardTitle>
        <CardDescription>{t('settings.listPageSize.description')}</CardDescription>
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
            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-3">
              {LIST_PAGE_SIZE_DEVICES.map((device) => {
                const id = `list-page-size-${device}`;
                return (
                  <FormField
                    key={device}
                    id={id}
                    label={t(LABEL_KEYS[device].label)}
                    help={t(LABEL_KEYS[device].help)}
                    error={hasSubmitted ? errors[device] : undefined}
                  >
                    <Input
                      id={id}
                      type="number"
                      min={LIST_PAGE_SIZE_MIN}
                      max={LIST_PAGE_SIZE_MAX}
                      step={1}
                      value={values[device]}
                      disabled={!canWrite}
                      onChange={(e) => {
                        const next = e.target.value;
                        setValues((prev) => ({ ...prev, [device]: next }));
                        mutation.reset();
                      }}
                    />
                  </FormField>
                );
              })}
            </div>

            {canWrite && (
              <div className="flex flex-wrap items-center gap-3">
                <SaveButton access={canWrite} isPending={mutation.isPending} />
                {hasUnsavedChanges && (
                  <p className="text-sm text-muted-foreground">{t('settings.unsavedChanges')}</p>
                )}
                {mutation.isSuccess && !hasUnsavedChanges && (
                  <SavedMessage>{t('common.saved')}</SavedMessage>
                )}
              </div>
            )}
            {mutation.isError && (
              <SaveError>
                {getErrorMessage(mutation.error, t, 'settings.listPageSize.saveFailed')}
              </SaveError>
            )}
          </CardSection>
        </form>
      </CardContent>
    </Card>
  );
}
