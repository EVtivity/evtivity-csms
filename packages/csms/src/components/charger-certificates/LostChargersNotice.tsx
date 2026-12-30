// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { api } from '@/lib/api';
import { CHARGER_CERTIFICATES_KEY } from './authority';
import { useCanChangeCertificates } from './batches';

/** A charger counts as lost after 15 minutes, so a minute is soon enough. */
const REFRESH_MS = 60_000;

interface LostChargers {
  /** At sites of the user. */
  lost: number;
  elsewhere: number;
}

/**
 * Chargers that did not come back online in a batch or an automatic renewal. Until somebody goes on
 * without them, the CSMS changes no other charger by itself.
 */
export function LostChargersNotice(): React.JSX.Element | null {
  const { t } = useTranslation();
  const canChange = useCanChangeCertificates();
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: [...CHARGER_CERTIFICATES_KEY, 'lost'],
    queryFn: () => api.get<LostChargers>('/v1/certificates/lost-chargers'),
    refetchInterval: REFRESH_MS,
  });
  const [open, setOpen] = useState(false);
  const count = data?.lost ?? 0;
  const goOn = useMutation({
    // The number the dialog names: with another one the server changes nothing.
    mutationFn: () => api.post('/v1/certificates/continue-without-lost', { lost: count }),
    onSuccess: () => {
      setOpen(false);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: CHARGER_CERTIFICATES_KEY }),
  });
  if (data == null || count + data.elsewhere === 0) return null;
  return (
    <>
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <div className="space-y-3">
          <div>
            <AlertTitle>
              {count > 0
                ? t('chargerCertificates.lost.title', { count })
                : t('chargerCertificates.batch.stoppedTitleHidden')}
            </AlertTitle>
            <AlertDescription>
              {t('chargerCertificates.lost.text', { count: count + data.elsewhere })}
              {count === 0 && ` ${t('chargerCertificates.lost.elsewhere')}`}
            </AlertDescription>
          </div>
          {canChange && count > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                goOn.reset();
                setOpen(true);
              }}
            >
              {t('chargerCertificates.batch.continueAnyway')}
            </Button>
          )}
        </div>
      </Alert>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t('chargerCertificates.batch.continueTitle', { count })}
        description={t('chargerCertificates.batch.continueDescription', { count })}
        confirmLabel={t('chargerCertificates.batch.continueAnyway')}
        isPending={goOn.isPending}
        onConfirm={() => {
          goOn.mutate();
          return false;
        }}
      >
        {goOn.isError && <SaveError error={goOn.error} />}
      </ConfirmDialog>
    </>
  );
}
