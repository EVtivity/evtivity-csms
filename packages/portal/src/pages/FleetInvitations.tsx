// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import { PageHeader } from '@/components/PageHeader';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/content-state';
import { FleetInvitationSummary } from '@/components/fleet/FleetInvitationSummary';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { FLEET_INVITATIONS_QUERY_KEY } from '@/lib/fleet-invitations';
import type { FleetInvitationView } from '@/lib/fleet-invitations';

type Answer = { id: string; action: 'accept' | 'decline' };

/** The fleet invitations addressed to the driver: accept or decline each. */
export function FleetInvitations(): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [answer, setAnswer] = useState<Answer | null>(null);

  const {
    data,
    isLoading,
    isLoadingError: isError,
    refetch,
  } = useQuery({
    queryKey: FLEET_INVITATIONS_QUERY_KEY,
    queryFn: () => api.get<FleetInvitationView[]>('/v1/portal/fleet-invitations'),
    staleTime: 30_000,
  });
  const invitations = data ?? [];

  const mutation = useMutation({
    mutationFn: (a: Answer) => api.post(`/v1/portal/fleet-invitations/${a.id}/${a.action}`, {}),
    onSuccess: (_result, a) => {
      toast({
        variant: 'success',
        title:
          a.action === 'accept' ? t('fleetInvitations.accepted') : t('fleetInvitations.declined'),
      });
      void queryClient.invalidateQueries({ queryKey: FLEET_INVITATIONS_QUERY_KEY });
      // Joining a fleet can change how the driver pays.
      if (a.action === 'accept')
        void queryClient.invalidateQueries({ queryKey: ['portal-driver-billing'] });
      setAnswer(null);
    },
    onError: (err) => {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'fleetInvitations.answerFailed'),
      });
      void queryClient.invalidateQueries({ queryKey: FLEET_INVITATIONS_QUERY_KEY });
      setAnswer(null);
    },
  });

  return (
    <div className="space-y-4">
      <PageHeader title={t('fleetInvitations.title')} backTo="/account" />

      {isLoading && <LoadingState />}

      {isError && (
        <ErrorState
          message={t('fleetInvitations.loadFailed')}
          onRetry={() => {
            void refetch();
          }}
        />
      )}

      {!isLoading && !isError && invitations.length === 0 && (
        <EmptyState>{t('fleetInvitations.empty')}</EmptyState>
      )}

      {invitations.map((invitation) => (
        <Card key={invitation.id} data-testid={`fleet-invitation-${invitation.id}`}>
          <CardContent className="space-y-4 pt-6">
            <FleetInvitationSummary invitation={invitation} />
            <div className="flex gap-2">
              <Button
                className="flex-1"
                onClick={() => {
                  setAnswer({ id: invitation.id, action: 'accept' });
                }}
              >
                {t('fleetInvitations.accept')}
              </Button>
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => {
                  setAnswer({ id: invitation.id, action: 'decline' });
                }}
              >
                {t('fleetInvitations.decline')}
              </Button>
            </div>
          </CardContent>
        </Card>
      ))}

      <ConfirmDialog
        open={answer != null}
        onOpenChange={(open) => {
          if (!open) setAnswer(null);
        }}
        title={
          answer?.action === 'decline'
            ? t('fleetInvitations.declineTitle')
            : t('fleetInvitations.acceptTitle')
        }
        description={
          answer?.action === 'decline'
            ? t('fleetInvitations.declineConfirm')
            : t('fleetInvitations.acceptConfirm')
        }
        confirmLabel={
          answer?.action === 'decline'
            ? t('fleetInvitations.decline')
            : t('fleetInvitations.accept')
        }
        variant={answer?.action === 'decline' ? 'destructive' : 'default'}
        isPending={mutation.isPending}
        onConfirm={() => {
          if (answer != null) mutation.mutate(answer);
          return false;
        }}
      />
    </div>
  );
}
