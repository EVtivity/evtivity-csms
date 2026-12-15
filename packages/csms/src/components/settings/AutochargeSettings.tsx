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

const KEY = 'autocharge.enabled';

interface Props {
  settings: Record<string, unknown> | undefined;
}

/**
 * Autocharge (charge by plugging in), company-wide. A site can turn it on or
 * off for its own stations (Site > Details). Off by default.
 */
export function AutochargeSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    setEnabled(settings?.[KEY] === true);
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
        <CardTitle>{t('settings.autocharge')}</CardTitle>
        <CardDescription>{t('settings.autochargeDescription')}</CardDescription>
      </CardHeader>
      <CardContent>
        <SettingToggleRow
          label={t('settings.autochargeEnabled')}
          description={t('settings.autochargeEnabledDesc')}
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
