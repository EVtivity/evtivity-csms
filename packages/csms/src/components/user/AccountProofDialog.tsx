// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useToast } from '@/components/ui/toast';
import {
  FactorProofField,
  proofRejection,
  type FactorProof,
  type ProofRejection,
} from '@/components/FactorProofField';
import { useMfaStatus } from '@/components/profile/mfa-status';
import { api } from '@/lib/api';
import { explainUserRefusal } from '@/lib/user-write';
import { getErrorMessage } from '@/lib/error-message';

interface AccountProofDialogProps {
  /** The POST route of the action; it takes `{ proof }`. */
  path: string;
  idPrefix: string;
  title: string;
  description: string;
  proofHint: string;
  success: string;
  variant?: 'destructive' | 'default';
  /** The detail query of the account, read again after the action. */
  queryKey: readonly string[];
  onClose: () => void;
}

/**
 * Confirms an action on another account with a fresh proof of the signed-in one, so a
 * stolen session cannot do it. Mounted while open: a proof never carries over.
 */
export function AccountProofDialog({
  path,
  idPrefix,
  title,
  description,
  proofHint,
  success,
  variant = 'destructive',
  queryKey,
  onClose,
}: AccountProofDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: mfaStatus } = useMfaStatus();
  const proofKinds = mfaStatus?.factorProofKinds ?? [];
  const [proof, setProof] = useState<FactorProof | null>(null);
  const [rejection, setRejection] = useState<ProofRejection | null>(null);
  const [asked, setAsked] = useState(false);

  const mutation = useMutation({
    mutationFn: (sent: FactorProof | null) =>
      api
        .post<{ success: boolean }>(path, sent != null ? { proof: sent } : {})
        .catch(explainUserRefusal(path)),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey });
      toast({ title: success, variant: 'success' });
      onClose();
    },
    onError: (err: unknown) => {
      setRejection(proofRejection(err));
      toast({ title: getErrorMessage(err, t), variant: 'destructive' });
    },
  });

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={title}
      description={description}
      confirmLabel={title}
      variant={variant}
      isPending={mutation.isPending}
      asForm
      onConfirm={() => {
        if (proofKinds.length > 0 && proof == null) setAsked(true);
        else mutation.mutate(proof);
        // The dialog stays open until the reply: a refused proof is shown in it.
        return false;
      }}
    >
      {proofKinds.length > 0 && (
        <FactorProofField
          idPrefix={idPrefix}
          kinds={proofKinds}
          codeMethod={mfaStatus?.mfaMethod ?? null}
          description={proofHint}
          onChange={setProof}
          rejection={rejection}
          showMissing={asked}
        />
      )}
    </ConfirmDialog>
  );
}
