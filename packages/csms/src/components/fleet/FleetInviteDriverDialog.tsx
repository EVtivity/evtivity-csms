// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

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
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatDateTime, useUserTimezone } from '@/lib/timezone';
import { inviteRateLimitDetails } from './invite-rate-limit';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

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
    if (!EMAIL_PATTERN.test(address)) {
      setError(t('fleets.invitations.invalidEmail'));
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
          <div className="grid gap-2">
            <Label htmlFor="fleet-invite-email">{t('common.email')}</Label>
            <Input
              id="fleet-invite-email"
              type="email"
              autoComplete="off"
              value={email}
              maxLength={255}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
              aria-invalid={error != null}
              data-testid="fleet-invite-email"
            />
            {error != null && <p className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={mutation.isPending} data-testid="fleet-invite-submit">
              {t('fleets.invitations.send')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
