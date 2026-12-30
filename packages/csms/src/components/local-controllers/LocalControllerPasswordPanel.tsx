// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import type { ParseKeys } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { TabPanel } from '@/components/ui/tab-panel';
import { useToast } from '@/components/ui/toast';
import { SendButton } from '@/components/send-button';
import { api, getApiErrorCode } from '@/lib/api';
import type { LocalControllerDetail } from './local-controller-types';

const REFUSALS: Record<string, ParseKeys> = {
  STATION_SECURITY_CHANGE_REJECTED: 'localControllers.password.refused',
  STATION_OFFLINE: 'localControllers.password.wentOffline',
};

/**
 * Rotates the password of the controller's own connection (security profile 2) with the station
 * rotation: stored only after the controller accepted it, so a failed change keeps the old one.
 */
export function LocalControllerPasswordPanel({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [confirming, setConfirming] = useState(false);
  const rotate = useMutation({
    mutationFn: () =>
      api.post<{ restartNeeded?: boolean }>(`/v1/stations/${controller.id}/rotate-credentials`, {}),
    onSuccess: (result) => {
      setConfirming(false);
      toast({
        title: t(
          result.restartNeeded === true
            ? 'localControllers.password.afterRestart'
            : 'localControllers.password.changed',
        ),
        variant: 'success',
      });
    },
  });

  // The texts of these codes speak of a station and its move to TLS.
  const refusal = REFUSALS[getApiErrorCode(rotate.error) ?? ''];

  return (
    <TabPanel
      title={t('localControllers.password.title')}
      description={t('localControllers.password.description')}
      actions={
        <SendButton
          access="stations:write"
          variant="outline"
          label={t('stations.rotateCredentials')}
          disabled={!controller.isOnline}
          onClick={() => {
            rotate.reset();
            setConfirming(true);
          }}
        />
      }
    >
      {!controller.isOnline && (
        <p className="text-sm text-muted-foreground">{t('localControllers.password.offline')}</p>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('stations.rotateCredentials')}
        description={t('localControllers.password.confirm', { name: controller.stationId })}
        confirmLabel={t('stations.rotateCredentials')}
        isPending={rotate.isPending}
        onConfirm={() => {
          rotate.mutate();
          return false;
        }}
      >
        {rotate.isError && (
          <SaveError error={rotate.error}>{refusal == null ? undefined : t(refusal)}</SaveError>
        )}
      </ConfirmDialog>
    </TabPanel>
  );
}
