// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { EmailButton } from '@/components/email-button';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { formatDateTime } from '@/lib/timezone';
import { DisabledWithReason } from '@/components/ui/disabled-with-reason';

export interface PortalAccess {
  status: 'active' | 'invited' | 'none';
  inviteExpiresAt: string | null;
}

export interface DriverPortalAccessCardProps {
  driver: { id: string; email: string | null; isActive: boolean; portalAccess?: PortalAccess };
  timezone: string;
}

const STATUS_VARIANT = { active: 'success', invited: 'warning', none: 'outline' } as const;

export function DriverPortalAccessCard({
  driver,
  timezone,
}: DriverPortalAccessCardProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('drivers:write');
  const [confirmOpen, setConfirmOpen] = useState(false);

  const access = driver.portalAccess ?? { status: 'none', inviteExpiresAt: null };

  const inviteMutation = useMutation({
    mutationFn: () => api.post<{ expiresAt: string }>(`/v1/drivers/${driver.id}/portal-invite`, {}),
    onSuccess: () => {
      toast({ title: t('drivers.portalInviteSent'), variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['drivers', driver.id] });
      setConfirmOpen(false);
    },
    // Somebody else changed the driver: the page behind the dialog shows it too.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers', driver.id] });
    },
  });

  const hasEmail = driver.email != null && driver.email !== '';
  const disabledReason = !driver.isActive
    ? t('drivers.portalInviteInactive')
    : !hasEmail
      ? t('drivers.portalInviteNoEmail')
      : null;
  const inviteLabel =
    access.status === 'invited' ? t('drivers.resendInvite') : t('drivers.invitePortal');

  const inviteButton = (
    <EmailButton
      access={canWrite}
      label={inviteLabel}
      disabled={disabledReason != null}
      onClick={() => {
        setConfirmOpen(true);
      }}
    />
  );

  return (
    <TabPanel
      data-testid="driver-portal-access"
      title={t('drivers.portalAccess')}
      actions={
        canWrite && access.status !== 'active' ? (
          disabledReason != null ? (
            <DisabledWithReason reason={disabledReason}>{inviteButton}</DisabledWithReason>
          ) : (
            inviteButton
          )
        ) : undefined
      }
      bodyClassName="space-y-2 text-sm"
    >
      <div>
        <Badge variant={STATUS_VARIANT[access.status]}>
          {t(`drivers.portalStatus.${access.status}`)}
        </Badge>
      </div>
      {access.status === 'invited' && access.inviteExpiresAt != null && (
        <p className="text-muted-foreground">
          {t('drivers.portalInviteExpires', {
            date: formatDateTime(access.inviteExpiresAt, timezone),
          })}
        </p>
      )}
      <p className="text-muted-foreground">{t(`drivers.portalStatusHelp.${access.status}`)}</p>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open);
          if (!open) inviteMutation.reset();
        }}
        title={inviteLabel}
        description={t('drivers.portalInviteConfirm', { email: driver.email ?? '' })}
        confirmLabel={t('drivers.sendInvite')}
        variant="default"
        isPending={inviteMutation.isPending}
        onConfirm={() => {
          inviteMutation.mutate();
          return false;
        }}
      >
        <SaveError error={inviteMutation.error} />
      </ConfirmDialog>
    </TabPanel>
  );
}
