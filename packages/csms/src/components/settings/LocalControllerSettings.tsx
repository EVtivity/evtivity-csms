// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { useHasCompanyWidePermission } from '@/lib/auth';

const KEY = 'localController.enabled';

interface Props {
  settings: Record<string, unknown> | undefined;
}

/**
 * The Local Controllers switch of the Station tab. Off by default (a missing
 * row reads off). Off: the Local Controllers page leaves the menu, the station
 * page hides the controller actions, and the CSMS does no controller work.
 */
export function LocalControllerSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  const [values, setValues, takeNextLoad] = useLoadedValues({
    enabled: settings?.[KEY] === true,
  });

  const mutation = useMutation({
    mutationFn: (value: boolean) => api.put(`/v1/settings/${KEY}`, { value }),
    onSuccess: (_data, value) => {
      takeNextLoad({ enabled: value });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err, value) => {
      setValues({ enabled: !value });
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.localController.title')}</CardTitle>
        <CardDescription>{t('settings.localController.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <SettingToggleRow
          label={t('settings.localController.enabled')}
          description={t('settings.localController.enabledDesc')}
          offDescription={t('settings.localController.offEffect')}
          checked={values.enabled}
          disabled={!canWriteSystem || mutation.isPending}
          onCheckedChange={
            canWriteSystem
              ? (checked) => {
                  setValues({ enabled: checked });
                  mutation.mutate(checked);
                }
              : undefined
          }
        />
      </CardContent>
    </Card>
  );
}
