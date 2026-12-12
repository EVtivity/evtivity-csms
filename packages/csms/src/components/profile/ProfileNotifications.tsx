// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { SettingToggleRow } from '@/components/ui/setting-toggle-row';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { SaveError } from '@/components/ui/field-error';

interface NotificationPreferences {
  smsEnabled: boolean;
  /** Daily AI insight action digest opt-in (roadmap v0.1.44, default off). */
  aiDigestEmail: boolean;
}

export function ProfileNotifications(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const { data: prefs } = useQuery({
    queryKey: ['user-notification-preferences'],
    queryFn: () => api.get<NotificationPreferences>('/v1/users/me/notification-preferences'),
  });

  const canDecideActions = useHasPermission('aiInsights:write');

  const updateMutation = useMutation({
    // Either field alone: the API keeps the other one.
    mutationFn: (body: Partial<NotificationPreferences>) =>
      api.put<NotificationPreferences>('/v1/users/me/notification-preferences', body),
    onSuccess: (saved) => {
      queryClient.setQueryData(['user-notification-preferences'], saved);
    },
  });

  // The switch shows the new value while it saves and the stored one after a
  // failure (the error shows inline).
  const saving = updateMutation.isPending ? updateMutation.variables : undefined;
  const smsEnabled = saving?.smsEnabled ?? prefs?.smsEnabled ?? true;
  // The digest goes only to users who can decide insight actions.
  const aiDigest = saving?.aiDigestEmail ?? prefs?.aiDigestEmail ?? false;
  const save = (change: Partial<NotificationPreferences>): void => {
    updateMutation.mutate(change);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('profile.notifications')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('profile.notificationsDescription')}</p>
        <SettingToggleRow
          id="sms-toggle"
          confirm={false}
          label={t('profile.receiveSms')}
          checked={smsEnabled}
          onCheckedChange={(checked) => {
            save({ smsEnabled: checked });
          }}
        />
        {canDecideActions && prefs != null && (
          <SettingToggleRow
            id="ai-digest-toggle"
            confirm={false}
            label={t('profile.aiDigestEmail')}
            description={t('profile.aiDigestEmailDescription')}
            checked={aiDigest}
            disabled={updateMutation.isPending}
            onCheckedChange={(checked) => {
              save({ aiDigestEmail: checked });
            }}
          />
        )}
        {updateMutation.isError && <SaveError>{t('profile.notificationsSaveFailed')}</SaveError>}
      </CardContent>
    </Card>
  );
}
