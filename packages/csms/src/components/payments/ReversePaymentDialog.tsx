// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { randomUuidV4 } from '@evtivity/lib/uuid';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import {
  invalidateLedgerViews,
  isLedgerConflict,
  REASON_MAX,
} from '@/components/payments/received-payment-types';
import { ledgerErrorMessage } from '@/components/payments/use-ledger-try';
import { FormField } from '@/components/ui/form-field';

interface ReversePaymentDialogProps {
  paymentId: string;
  onOpenChange: (open: boolean) => void;
}

/** Reverses a payment recorded by mistake, with the reason the ledger keeps. Mount only while open. */
export function ReversePaymentDialog({
  paymentId,
  onOpenChange,
}: ReversePaymentDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // One id per opened dialog: a retry after a lost reply repeats it, so nothing is recorded twice.
  const [requestId] = useState(() => randomUuidV4());

  const trimmed = reason.trim();
  const error =
    trimmed === ''
      ? t('validation.required')
      : trimmed.length > REASON_MAX
        ? t('validation.maxLength', { max: REASON_MAX })
        : null;

  const mutation = useMutation({
    mutationFn: () =>
      api.post(`/v1/received-payments/${encodeURIComponent(paymentId)}/reverse`, {
        requestId,
        reason: trimmed,
      }),
    onSuccess: () => {
      toast({ variant: 'success', title: t('finance.payments.reverseSuccess') });
      invalidateLedgerViews(queryClient);
      onOpenChange(false);
    },
    onError: (err: unknown) => {
      // Somebody else was first: the page then shows what they did.
      if (isLedgerConflict(err)) {
        invalidateLedgerViews(queryClient);
        onOpenChange(false);
      }
      toast({ variant: 'destructive', title: ledgerErrorMessage(err, t) });
    },
  });

  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      asForm
      title={t('finance.payments.reverseTitle')}
      description={t('finance.payments.reverseDescription')}
      confirmLabel={t('finance.payments.reverse')}
      isPending={mutation.isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if (error == null && !mutation.isPending) mutation.mutate();
        return false;
      }}
    >
      <FormField
        id="reverse-reason"
        label={t('finance.payments.reason')}
        error={hasSubmitted && error != null ? error : undefined}
      >
        <Textarea
          id="reverse-reason"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
      </FormField>
    </ConfirmDialog>
  );
}
