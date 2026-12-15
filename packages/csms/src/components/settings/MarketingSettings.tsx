// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { SavedMessage } from '@/components/saved-message';
import { api } from '@/lib/api';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';

interface MarketingSettingsProps {
  settings: Record<string, unknown> | undefined;
}

export function MarketingSettings({ settings }: MarketingSettingsProps): React.JSX.Element {
  const { t } = useTranslation();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();

  const loaded = useMemo(() => {
    const s = (key: string): string => {
      const v = settings?.[key];
      return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
    };
    return { gtagPortal: s('marketing.gtagPortal'), gtagCsms: s('marketing.gtagCsms') };
  }, [settings]);
  // A settings reload replaces the values only while they are unedited.
  const [values, setValues, takeNextLoad] = useLoadedValues(loaded);
  const { gtagPortal, gtagCsms } = values;
  const setGtagPortal = (gtagPortal: string): void => {
    setValues((v) => ({ ...v, gtagPortal }));
  };
  const setGtagCsms = (gtagCsms: string): void => {
    setValues((v) => ({ ...v, gtagCsms }));
  };

  const marketingMutation = useMutation({
    mutationFn: (vals: { gtagPortal: string; gtagCsms: string }) =>
      Promise.all([
        api.put('/v1/settings/marketing.gtagPortal', { value: vals.gtagPortal }),
        api.put('/v1/settings/marketing.gtagCsms', { value: vals.gtagCsms }),
      ]),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.marketing')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('settings.marketingDescription')}</p>

        <div className="grid gap-4 sm:grid-cols-2 items-start">
          <FormField
            id="gtag-portal"
            label={t('settings.gtagPortal')}
            help={t('settings.gtagHint')}
          >
            <Input
              id="gtag-portal"
              value={gtagPortal}
              onChange={(e) => {
                setGtagPortal(e.target.value);
              }}
              placeholder="G-XXXXXXXXXX"
            />
          </FormField>

          <FormField id="gtag-csms" label={t('settings.gtagCsms')} help={t('settings.gtagHint')}>
            <Input
              id="gtag-csms"
              value={gtagCsms}
              onChange={(e) => {
                setGtagCsms(e.target.value);
              }}
              placeholder="G-XXXXXXXXXX"
            />
          </FormField>
        </div>

        <SaveButton
          access={canWriteSystem}
          isPending={marketingMutation.isPending}
          type="button"
          onClick={() => {
            const sent = { gtagPortal, gtagCsms };
            marketingMutation.mutate(sent, {
              onSuccess: () => {
                takeNextLoad(sent);
              },
            });
          }}
        />
        {marketingMutation.isSuccess && <SavedMessage>{t('settings.marketingSaved')}</SavedMessage>}
        {marketingMutation.isError && <SaveError>{t('settings.marketingSaveFailed')}</SaveError>}
      </CardContent>
    </Card>
  );
}
