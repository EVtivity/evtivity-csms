// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { randomUuidV4 } from '@evtivity/lib/uuid';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/formatting';
import {
  invalidateLedgerViews,
  isLedgerConflict,
  REASON_MAX,
  type PaymentAllocation,
} from '@/components/payments/received-payment-types';
import { ledgerErrorMessage } from '@/components/payments/use-ledger-try';
import { FormField } from '@/components/ui/form-field';

interface ReleaseAllocationDialogProps {
  paymentId: string;
  currency: string;
  /** The active allocations; the first is picked. */
  allocations: PaymentAllocation[];
  onOpenChange: (open: boolean) => void;
}

/**
 * Releases one allocation: its money goes back to the payment and the invoice owes it
 * again. The ledger keeps the reason. Mount only while open.
 */
export function ReleaseAllocationDialog({
  paymentId,
  currency,
  allocations,
  onOpenChange,
}: ReleaseAllocationDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [allocationId, setAllocationId] = useState(() => String(allocations[0]?.id ?? ''));
  const [reason, setReason] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // One id per opened dialog: a retry after a lost reply repeats it, so nothing is recorded twice.
  const [requestId] = useState(() => randomUuidV4());

  const trimmed = reason.trim();
  const reasonError =
    trimmed === ''
      ? t('validation.required')
      : trimmed.length > REASON_MAX
        ? t('validation.maxLength', { max: REASON_MAX })
        : null;
  const allocationError = allocationId === '' ? t('validation.selectRequired') : null;

  const mutation = useMutation({
    mutationFn: () =>
      api.post(
        `/v1/received-payments/${encodeURIComponent(paymentId)}/allocations/${allocationId}/release`,
        { requestId, reason: trimmed },
      ),
    onSuccess: () => {
      toast({ variant: 'success', title: t('finance.payments.releaseSuccess') });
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
      title={t('finance.payments.releaseTitle')}
      description={t('finance.payments.releaseDescription')}
      confirmLabel={t('finance.payments.release')}
      isPending={mutation.isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if (reasonError == null && allocationError == null && !mutation.isPending) {
          mutation.mutate();
        }
        return false;
      }}
    >
      <div className="space-y-4">
        <FormField
          id="release-allocation"
          label={t('finance.payments.releaseAllocation')}
          error={hasSubmitted && allocationError != null ? allocationError : undefined}
        >
          <Select
            id="release-allocation"
            value={allocationId}
            onChange={(e) => {
              setAllocationId(e.target.value);
            }}
          >
            {allocations.map((allocation) => (
              <option key={allocation.id} value={String(allocation.id)}>
                {`${allocation.invoiceNumber} (${formatCents(allocation.amountCents, currency)})`}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          id="release-reason"
          label={t('finance.payments.reason')}
          error={hasSubmitted && reasonError != null ? reasonError : undefined}
        >
          <Textarea
            id="release-reason"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
}
