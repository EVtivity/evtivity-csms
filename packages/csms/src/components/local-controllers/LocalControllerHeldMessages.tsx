// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { SendButton } from '@/components/send-button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { LOCAL_CONTROLLERS_KEY, type LocalControllerDetail } from './local-controller-types';

type CommandDelivery = 'accepted' | 'rejected' | 'unreachable';

/**
 * TransactionEvents the controller holds after repeated CSMS refusals
 * (controller E13), per member, with a retry. Shown only while it holds any.
 */
export function LocalControllerHeldMessages({
  controller,
}: {
  controller: LocalControllerDetail;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const timezone = useUserTimezone();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [confirmRetry, setConfirmRetry] = useState(false);

  const retry = useMutation({
    mutationFn: () =>
      api.post<{ delivery: CommandDelivery; released: number | null }>(
        `/v1/local-controllers/${controller.id}/held-messages/retry`,
        {},
      ),
    onSuccess: (result) => {
      setConfirmRetry(false);
      void queryClient.invalidateQueries({ queryKey: LOCAL_CONTROLLERS_KEY });
      toast({
        title:
          result.delivery === 'accepted'
            ? t('localControllers.held.accepted', { count: result.released ?? 0 })
            : t(`localControllers.held.${result.delivery}`),
        variant: result.delivery === 'accepted' ? 'success' : 'destructive',
      });
    },
  });

  if (controller.heldMessages.length === 0) return null;
  const total = controller.heldMessages.reduce((sum, entry) => sum + entry.count, 0);
  const memberId = new Map(controller.members.map((m) => [m.stationId, m.id]));

  return (
    <>
      <Alert variant="destructive" data-testid="lc-held-messages">
        <AlertCircle className="h-4 w-4" />
        <AlertDescription>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <p className="font-medium">{t('localControllers.held.title', { count: total })}</p>
              <p>{t('localControllers.held.description')}</p>
              <ul className="list-disc pl-5">
                {controller.heldMessages.map((entry) => (
                  <li key={entry.stationId}>
                    {t('localControllers.held.entry', {
                      station: entry.stationId,
                      count: entry.count,
                      time: formatDateTime(entry.oldestAt, timezone),
                    })}
                    {memberId.get(entry.stationId) == null && (
                      <span className="text-muted-foreground">
                        {' '}
                        {t('localControllers.held.notMember')}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            <SendButton
              access={['stations:write', 'settings.stationConfig:write']}
              variant="outline"
              label={t('localControllers.held.retry')}
              onClick={() => {
                retry.reset();
                setConfirmRetry(true);
              }}
            />
          </div>
        </AlertDescription>
      </Alert>
      <ConfirmDialog
        open={confirmRetry}
        onOpenChange={setConfirmRetry}
        title={t('localControllers.held.retryTitle')}
        description={t('localControllers.held.retryDescription')}
        confirmLabel={t('localControllers.held.retry')}
        variant="default"
        isPending={retry.isPending}
        onConfirm={() => {
          retry.mutate();
          return false;
        }}
      >
        {retry.isError && <SaveError error={retry.error} />}
      </ConfirmDialog>
    </>
  );
}
