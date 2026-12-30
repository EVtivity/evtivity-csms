// Copyright (c) 2024-2027 EVtivity. All rights reserved.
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

const KEYS = {
  enabled: 'localController.enabled',
  installCertificates: 'localController.installCertificates',
} as const;
type Name = keyof typeof KEYS;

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
    enabled: settings?.[KEYS.enabled] === true,
    // On without a row.
    installCertificates: settings?.[KEYS.installCertificates] !== false,
  });

  const mutation = useMutation({
    mutationFn: ({ name, value }: { name: Name; value: boolean }) =>
      api.put(`/v1/settings/${KEYS[name]}`, { value }),
    onSuccess: (_data, { name, value }) => {
      takeNextLoad({ ...values, [name]: value });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err, { name, value }) => {
      setValues((now) => ({ ...now, [name]: !value }));
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  const change =
    (name: Name) =>
    (value: boolean): void => {
      setValues((now) => ({ ...now, [name]: value }));
      mutation.mutate({ name, value });
    };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.localController.title')}</CardTitle>
        <CardDescription>{t('settings.localController.description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <SettingToggleRow
          label={t('settings.localController.enabled')}
          description={t('settings.localController.enabledDesc')}
          offDescription={t('settings.localController.offEffect')}
          checked={values.enabled}
          disabled={!canWriteSystem || mutation.isPending}
          onCheckedChange={canWriteSystem ? change('enabled') : undefined}
        />
        {values.enabled && (
          <SettingToggleRow
            label={t('settings.localController.installCertificates')}
            description={t('settings.localController.installCertificatesDesc')}
            offDescription={t('settings.localController.installCertificatesOff')}
            checked={values.installCertificates}
            disabled={!canWriteSystem || mutation.isPending}
            onCheckedChange={canWriteSystem ? change('installCertificates') : undefined}
          />
        )}
      </CardContent>
    </Card>
  );
}
