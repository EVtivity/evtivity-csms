// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { TabPanel } from '@/components/ui/tab-panel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/ui/form-field';
import { RemoveButton } from '@/components/remove-button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useHasAllSiteAccess, useHasPermission } from '@/lib/auth';
import { formatDateTime } from '@/lib/timezone';
import { FieldError, SaveError } from '@/components/ui/field-error';

export interface DriverEraseCardProps {
  driver: { id: string; erasedAt?: string | null };
  timezone: string;
}

/**
 * Erasure of the driver's personal data (POST /v1/drivers/:id/erase).
 * Irreversible, so the operator types the driver id to confirm. Shown to
 * users with drivers:write and access to every site (the API refuses others).
 */
export function DriverEraseCard({
  driver,
  timezone,
}: DriverEraseCardProps): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('drivers:write');
  const hasAllSiteAccess = useHasAllSiteAccess();
  const [open, setOpen] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [mismatch, setMismatch] = useState(false);

  const eraseMutation = useMutation({
    mutationFn: () => api.post(`/v1/drivers/${driver.id}/erase`, { confirm: driver.id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['drivers'] });
      void queryClient.invalidateQueries({ queryKey: ['audit', 'driver'] });
      setOpen(false);
      toast({ title: t('drivers.eraseSuccess'), variant: 'success' });
    },
  });

  if (driver.erasedAt != null) {
    return (
      <TabPanel title={t('drivers.eraseTitle')}>
        <p className="text-sm text-muted-foreground">
          {t('drivers.erasedOn', { date: formatDateTime(driver.erasedAt, timezone) })}
        </p>
      </TabPanel>
    );
  }

  if (!canWrite || !hasAllSiteAccess) return null;

  return (
    <TabPanel
      title={t('drivers.eraseTitle')}
      actions={
        <RemoveButton
          access="drivers:write"
          label={t('drivers.erase')}
          onClick={() => {
            setConfirmText('');
            setMismatch(false);
            eraseMutation.reset();
            setOpen(true);
          }}
        />
      }
    >
      <p className="text-sm text-muted-foreground">{t('drivers.eraseHelp')}</p>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('drivers.eraseConfirmTitle')}
        description={t('drivers.eraseConfirmDescription')}
        confirmLabel={t('drivers.erase')}
        confirmIcon={<Trash2 className="h-4 w-4" />}
        isPending={eraseMutation.isPending}
        onConfirm={() => {
          if (confirmText.trim() !== driver.id) {
            setMismatch(true);
            return false;
          }
          eraseMutation.mutate();
          return false;
        }}
      >
        <FormField
          id="erase-confirm"
          label={t('drivers.eraseConfirmLabel', { id: driver.id })}
          as="custom"
        >
          <Input
            id="erase-confirm"
            autoComplete="off"
            value={confirmText}
            onChange={(e) => {
              setConfirmText(e.target.value);
              setMismatch(false);
            }}
            invalid={mismatch}
          />
          {mismatch && <FieldError>{t('drivers.eraseConfirmMismatch')}</FieldError>}
          {eraseMutation.isError && <SaveError error={eraseMutation.error} />}
        </FormField>
      </ConfirmDialog>
    </TabPanel>
  );
}
