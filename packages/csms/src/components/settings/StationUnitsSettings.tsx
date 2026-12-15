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

const KEY = 'stationUnits.enabled';

interface Props {
  settings: Record<string, unknown> | undefined;
}

/**
 * The Station section of Integrations & Features: Enable Station Units. Off
 * by default (a missing row reads off). Off: no station shows the Uses Station
 * Units switch or any unit control. The server refuses turning it off while a
 * station still uses units.
 */
export function StationUnitsSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const canWriteSystem = useHasCompanyWidePermission('settings.system:write');
  const queryClient = useQueryClient();
  // A settings reload replaces the shown value only while no save is pending.
  const [values, setValues, takeNextLoad] = useLoadedValues({
    enabled: settings?.[KEY] === true,
  });
  const enabled = values.enabled;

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
        <CardTitle>{t('settings.station.title')}</CardTitle>
        <CardDescription>{t('settings.station.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <SettingToggleRow
          label={t('settings.station.unitsEnabled')}
          description={t('settings.station.unitsEnabledDesc')}
          offDescription={t('settings.station.unitsOffEffect')}
          checked={enabled}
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
