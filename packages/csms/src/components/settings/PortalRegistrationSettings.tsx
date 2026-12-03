// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { ConfirmToggle } from '@/components/ui/confirm-toggle';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { useSavedToast } from '@/components/saved-message';
import { useLoadedValues } from '@/hooks/use-loaded-values';

const KEY = 'portal.registrationEnabled';

interface Props {
  settings: Record<string, unknown> | undefined;
}

/**
 * Whether drivers create their own account in the driver portal and the mobile
 * app. On by default (a missing row reads on, as the API reads it).
 */
export function PortalRegistrationSettings({ settings }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const savedToast = useSavedToast();
  const queryClient = useQueryClient();
  const stored = settings?.[KEY];
  const [values, setValues, takeNextLoad] = useLoadedValues({
    enabled: stored == null || stored === true,
  });
  const enabled = values.enabled;

  const mutation = useMutation({
    mutationFn: (value: boolean) => api.put(`/v1/settings/${KEY}`, { value }),
    onSuccess: (_data, value) => {
      takeNextLoad({ enabled: value });
      void queryClient.invalidateQueries({ queryKey: ['settings'] });
      savedToast();
    },
    onError: (err, value) => {
      setValues({ enabled: !value });
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('settings.portalRegistration.title')}</CardTitle>
        <CardDescription>{t('settings.portalRegistration.description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between rounded-lg border p-4">
          <div className="space-y-0.5">
            <Label className="leading-6">{t('settings.portalRegistration.enabled')}</Label>
            <p className="text-xs text-muted-foreground">
              {t('settings.portalRegistration.enabledDesc')}
            </p>
          </div>
          <ConfirmToggle
            aria-label={t('settings.portalRegistration.enabled')}
            label={t('settings.portalRegistration.enabled')}
            offDescription={t('settings.portalRegistration.offEffect')}
            size="lg"
            checked={enabled}
            disabled={mutation.isPending}
            onCheckedChange={(checked) => {
              setValues({ enabled: checked });
              mutation.mutate(checked);
            }}
          />
        </div>
      </CardContent>
    </Card>
  );
}
