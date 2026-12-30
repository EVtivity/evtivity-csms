// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { EMAIL_ADDRESS_MAX, isEmailAddress } from '@evtivity/lib/email-address';
import { maxLengthError } from '@/lib/field-checks';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { inviteRateLimitDetails } from './invite-rate-limit';
import { CancelButton } from '@/components/cancel-button';
import { FormField } from '@/components/ui/form-field';

interface FleetInviteDriverDialogProps {
  fleetId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Invites a driver by email into the fleet (fleet users and operators). */
export function FleetInviteDriverDialog({
  fleetId,
  open,
  onOpenChange,
}: FleetInviteDriverDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const timezone = useUserTimezone();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: (address: string) =>
      api.post<{ success: true; expiresAt: string }>(`/v1/fleets/${fleetId}/invitations`, {
        email: address,
      }),
    onSuccess: () => {
      toast({ title: t('fleets.invitations.sent'), variant: 'success' });
      void queryClient.invalidateQueries({ queryKey: ['fleets', fleetId, 'invitations'] });
      setEmail('');
      onOpenChange(false);
    },
    onError: (err) => {
      const limited = inviteRateLimitDetails(err);
      setError(
        limited != null
          ? t(`fleets.invitations.rateLimited.${limited.limit}`, {
              max: limited.max,
              time: formatDateTime(limited.freeAt, timezone, {
                dateStyle: 'medium',
                timeStyle: 'short',
              }),
            })
          : getErrorMessage(err, t, 'fleets.invitations.sendFailed'),
      );
    },
  });

  function close(): void {
    setEmail('');
    setError(null);
    onOpenChange(false);
  }

  function submit(): void {
    const address = email.trim();
    if (!isEmailAddress(address)) {
      setError(
        maxLengthError(t, address, EMAIL_ADDRESS_MAX) ?? t('fleets.invitations.invalidEmail'),
      );
      return;
    }
    setError(null);
    mutation.mutate(address);
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      dismissible={!mutation.isPending}
    >
      <DialogContent className="max-w-[95vw] md:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('fleets.invitations.inviteTitle')}</DialogTitle>
          <DialogDescription>{t('fleets.invitations.inviteDescription')}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <FormField
            id="fleet-invite-email"
            label={t('common.email')}
            error={error != null ? error : undefined}
          >
            <Input
              id="fleet-invite-email"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              data-testid="fleet-invite-email"
            />
          </FormField>
          <DialogFooter>
            <CancelButton onClick={close} />
            <Button type="submit" disabled={mutation.isPending} data-testid="fleet-invite-submit">
              {t('fleets.invitations.send')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
