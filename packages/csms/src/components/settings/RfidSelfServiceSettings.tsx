// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { useHasCompanyWidePermission } from '@/lib/auth';

const KEY = 'portal.rfidSelfServiceEnabled';

interface Props {
  settings: Record<string, unknown> | undefined;
}

/**
 * Whether drivers manage their own RFID cards in the portal and the mobile
 * app. On by default (a missing row reads on). Off: drivers only see their
 * cards, and operators manage them on the Tokens page.
 */
export function RfidSelfServiceSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    setEnabled(settings?.[KEY] !== false);
  }, [settings]);

  const mutation = useMutation({
    mutationFn: (value: boolean) => api.put(`/v1/settings/${KEY}`, { value }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err, value) => {
      setEnabled(!value);
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.rfidCards')}</CardTitle>
        <CardDescription>{t('settings.rfidCardsDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        <SettingToggleRow
          label={t('settings.rfidSelfServiceEnabled')}
          description={t('settings.rfidSelfServiceEnabledDesc')}
          offDescription={t('settings.rfidSelfServiceOffEffect')}
          checked={enabled}
          disabled={!canWriteSystem || mutation.isPending}
          onCheckedChange={
            canWriteSystem
              ? (checked) => {
                  setEnabled(checked);
                  mutation.mutate(checked);
                }
              : undefined
          }
        />
      </CardContent>
    </Card>
  );
}
