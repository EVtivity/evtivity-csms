// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useMemo, useState } from 'react';
import { checkedTextSetting } from '@evtivity/lib/text-settings';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SaveButton } from '@/components/save-button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { useSettingsSave } from '@/hooks/use-settings-save';
import { SavedMessage } from '@/components/saved-message';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useHasCompanyWidePermission } from '@/lib/auth';

interface MarketingSettingsProps {
  settings: Record<string, unknown> | undefined;
}

function isValidText(key: string, text: string): boolean {
  return checkedTextSetting(key)?.valid(text) !== false;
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
  const [values, setValues, takeNextLoad, base] = useLoadedValues(loaded);
  const saveSettings = useSettingsSave(base);
  const { gtagPortal, gtagCsms } = values;
  const setGtagPortal = (gtagPortal: string): void => {
    setValues((v) => ({ ...v, gtagPortal }));
  };
  const setGtagCsms = (gtagCsms: string): void => {
    setValues((v) => ({ ...v, gtagCsms }));
  };

  const [submitted, setSubmitted] = useState(false);
  // A stored ID of another Google product (from an earlier version) is not used: say so at once.
  const wrong = (key: string, text: string, stored: string): string | undefined =>
    isValidText(key, text.trim())
      ? undefined
      : text === stored
        ? t('settings.gtagNotUsed')
        : submitted
          ? t('settings.gtagInvalid')
          : undefined;

  const marketingMutation = useMutation({
    mutationFn: (vals: { gtagPortal: string; gtagCsms: string }) =>
      saveSettings(
        { 'marketing.gtagPortal': vals.gtagPortal, 'marketing.gtagCsms': vals.gtagCsms },
        { 'marketing.gtagPortal': base.gtagPortal, 'marketing.gtagCsms': base.gtagCsms },
      ),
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
            help={t('settings.gtagPortalHint')}
            error={wrong('marketing.gtagPortal', gtagPortal, loaded.gtagPortal)}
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

          <FormField
            id="gtag-csms"
            label={t('settings.gtagCsms')}
            help={t('settings.gtagHint')}
            error={wrong('marketing.gtagCsms', gtagCsms, loaded.gtagCsms)}
          >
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
            const sent = { gtagPortal: gtagPortal.trim(), gtagCsms: gtagCsms.trim() };
            setSubmitted(true);
            if (
              !isValidText('marketing.gtagPortal', sent.gtagPortal) ||
              !isValidText('marketing.gtagCsms', sent.gtagCsms)
            ) {
              marketingMutation.reset();
              return;
            }
            setValues(sent);
            marketingMutation.mutate(sent, {
              onSuccess: () => {
                takeNextLoad(sent);
              },
            });
          }}
        />
        {marketingMutation.isSuccess && <SavedMessage>{t('settings.marketingSaved')}</SavedMessage>}
        {marketingMutation.isError && <SaveError error={marketingMutation.error} />}
      </CardContent>
    </Card>
  );
}
