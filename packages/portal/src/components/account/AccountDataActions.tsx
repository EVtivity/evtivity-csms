// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Download, Trash2 } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/utils';
import {
  ACCOUNT_DELETION_KEY,
  downloadAccountData,
  type AccountDeletionStatus,
} from '@/lib/account-data';

/**
 * Download My Data and Delete Account (GDPR Articles 20 and 17), on the
 * Account > Your Data page and on the legal acceptance step, so a driver who
 * does not accept can still take their data and leave.
 */
export function AccountDataActions(): React.JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const endLocalSession = useAuth((s) => s.endLocalSession);
  const [downloading, setDownloading] = useState(false);
  const [open, setOpen] = useState(false);
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [rejection, setRejection] = useState<ProofRejection | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  // Read when the section renders, so a blocker disables Delete Account before
  // the dialog opens; read again when the dialog opens.
  const status = useQuery({
    queryKey: ACCOUNT_DELETION_KEY,
    queryFn: () => api.get<AccountDeletionStatus>('/v1/portal/driver/account/deletion'),
    staleTime: 0,
  });
  const blockers = status.data?.blockers ?? [];
  // The button enables only once the status says nothing blocks the deletion.
  // A failed read keeps it enabled: the dialog shows the error and reads again.
  const deleteDisabled = status.isPending || blockers.length > 0;
  // Prepaid credit does not stop the deletion (owner decision), but the driver is told it is lost.
  const prepaid = status.data?.prepaidBalance ?? null;

  async function download(): Promise<void> {
    setDownloading(true);
    try {
      await downloadAccountData();
    } catch (err: unknown) {
      toast({
        variant: 'destructive',
        title: getErrorMessage(err, t, 'accountData.downloadFailed'),
      });
    } finally {
      setDownloading(false);
    }
  }

  async function confirmDelete(): Promise<boolean> {
    setSubmitted(true);
    if (proof == null || blockers.length > 0) return false;
    setDeleting(true);
    setError('');
    try {
      await api.post('/v1/portal/driver/account/delete', { proof });
    } catch (err: unknown) {
      setError(getErrorMessage(err, t, 'accountData.deleteFailed'));
      setRejection(proofRejection(err));
      void status.refetch();
      setDeleting(false);
      return false;
    }
    setDeleting(false);
    setOpen(false);
    endLocalSession();
    toast({ variant: 'success', title: t('accountData.deleted') });
    void navigate('/login', { replace: true });
    return true;
  }

  function changeOpen(next: boolean): void {
    setOpen(next);
    if (next) void status.refetch();
    if (!next) {
      setProof(null);
      setRejection(null);
      setSubmitted(false);
      setError('');
    }
  }

  return (
    <div className="space-y-4" data-testid="account-data-actions">
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t('accountData.downloadDescription')}</p>
        <Button
          variant="outline"
          className="relative w-full sm:w-auto"
          disabled={downloading}
          onClick={() => {
            void download();
          }}
        >
          <ButtonPendingLabel pending={downloading}>
            <span className="flex items-center">
              <Download className="mr-2 h-4 w-4" />
              {t('accountData.download')}
            </span>
          </ButtonPendingLabel>
        </Button>
      </div>
      <div className="space-y-2">
        <p className="text-sm text-muted-foreground">{t('accountData.deleteDescription')}</p>
        <Button
          variant="destructive"
          className="w-full sm:w-auto"
          disabled={deleteDisabled}
          aria-describedby={blockers.length > 0 ? 'account-delete-blocked' : undefined}
          onClick={() => {
            changeOpen(true);
          }}
        >
          <Trash2 className="mr-2 h-4 w-4" />
          {t('accountData.delete')}
        </Button>
        {blockers.length > 0 && (
          <div
            id="account-delete-blocked"
            className="space-y-1"
            data-testid="account-delete-blocked-inline"
          >
            <p className="text-sm font-medium text-destructive">{t('accountData.deleteBlocked')}</p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
              {blockers.map((b) => (
                <li key={b}>{t(`accountData.blockers.${b}`)}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <ConfirmDialog
        open={open}
        onOpenChange={changeOpen}
        title={t('accountData.deleteTitle')}
        description={t('accountData.deleteIrreversible')}
        confirmLabel={t('accountData.deleteConfirm')}
        variant="destructive"
        isPending={deleting}
        asForm
        onConfirm={confirmDelete}
      >
        <p className="text-sm">{t('accountData.deleteConsequences')}</p>
        {status.isError && (
          <p className="text-sm text-destructive" role="alert">
            {getErrorMessage(status.error, t, 'accountData.loadFailed')}
          </p>
        )}
        {blockers.length > 0 && (
          <div className="space-y-1" role="alert" data-testid="account-delete-blockers">
            <p className="text-sm font-medium text-destructive">{t('accountData.deleteBlocked')}</p>
            <ul className="list-disc space-y-1 pl-5 text-sm text-destructive">
              {blockers.map((b) => (
                <li key={b}>{t(`accountData.blockers.${b}`)}</li>
              ))}
            </ul>
          </div>
        )}
        {blockers.length === 0 && prepaid != null && prepaid.cents > 0 && (
          <Alert variant="warning" data-testid="account-delete-prepaid">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>
              {t('accountData.prepaidBalanceLost', {
                amount: formatCents(prepaid.cents, prepaid.currency),
              })}
            </AlertDescription>
          </Alert>
        )}
        {status.data != null && blockers.length === 0 && (
          <FactorProofField
            idPrefix="account-delete-proof"
            purpose="delete_account"
            kinds={status.data.proofKinds}
            codeMethod={status.data.codeMethod}
            description={t('accountData.deleteProof')}
            onChange={setProof}
            rejection={rejection}
            showMissing={submitted}
          />
        )}
        {error !== '' && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
