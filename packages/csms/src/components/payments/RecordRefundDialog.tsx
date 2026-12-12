// Copyright (c) 2024-2026 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { randomUuidV4 } from '@evtivity/lib/uuid';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DateTimeInput } from '@/components/ui/date-time-input';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { toDatetimeLocal } from '@/components/invoices/RecordPaymentDialog';
import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/formatting';
import { invalidateLedgerViews, REFERENCE_MAX } from '@/components/payments/received-payment-types';
import { FormField } from '@/components/ui/form-field';

interface RecordRefundDialogProps {
  paymentId: string;
  currency: string;
  /** Money still to assign: the most that can be refunded. */
  remainderCents: number;
  onOpenChange: (open: boolean) => void;
}

/** Records money of the payment paid back outside EVtivity. Mount only while open. */
export function RecordRefundDialog({
  paymentId,
  currency,
  remainderCents,
  onOpenChange,
}: RecordRefundDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(() => centsToMajorInput(remainderCents));
  const [refundedAt, setRefundedAt] = useState(() => toDatetimeLocal(new Date()));
  const [reference, setReference] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // One id per opened dialog: a retry after a lost reply repeats it, so nothing is recorded twice.
  const [requestId] = useState(() => randomUuidV4());

  const cents = parseMajorInputToCents(amount);
  const errors: Record<string, string> = {};
  if (amount === '') errors['amount'] = t('validation.required');
  else if (cents == null || cents < 1) {
    errors['amount'] = t('validation.min', { min: formatCents(1, currency) });
  } else if (cents > remainderCents) {
    errors['amount'] = t('finance.payments.refundOver', {
      amount: formatCents(remainderCents, currency),
    });
  }
  if (refundedAt === '' || Number.isNaN(new Date(refundedAt).getTime())) {
    errors['refundedAt'] = t('validation.required');
  }
  if (reference.trim().length > REFERENCE_MAX) {
    errors['reference'] = t('validation.maxLength', { max: REFERENCE_MAX });
  }
  const shown = hasSubmitted ? errors : {};

  const mutation = useMutation({
    mutationFn: () => {
      const trimmed = reference.trim();
      return api.post(`/v1/received-payments/${encodeURIComponent(paymentId)}/refund`, {
        requestId,
        amountCents: cents,
        refundedAt: new Date(refundedAt).toISOString(),
        ...(trimmed !== '' ? { reference: trimmed } : {}),
      });
    },
    onSuccess: () => {
      toast({ variant: 'success', title: t('finance.payments.refundSuccess') });
      invalidateLedgerViews(queryClient);
      onOpenChange(false);
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', title: getErrorMessage(err, t) });
    },
  });

  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      asForm
      title={t('finance.payments.refundTitle')}
      description={t('finance.payments.refundDescription', {
        amount: formatCents(remainderCents, currency),
      })}
      confirmLabel={t('finance.payments.refund')}
      isPending={mutation.isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if (Object.keys(errors).length === 0 && !mutation.isPending) mutation.mutate();
        return false;
      }}
    >
      <div className="space-y-4">
        <FormField
          id="refund-amount"
          label={t('finance.payments.refundAmount', { currency })}
          error={shown['amount'] != null ? shown['amount'] : undefined}
        >
          <DecimalInput id="refund-amount" value={amount} decimalScale={2} onChange={setAmount} />
        </FormField>
        <FormField
          id="refund-date"
          label={t('finance.payments.refundDate')}
          error={shown['refundedAt'] != null ? shown['refundedAt'] : undefined}
        >
          <DateTimeInput
            id="refund-date"
            value={refundedAt}
            onChange={setRefundedAt}
            invalid={shown['refundedAt'] != null}
          />
        </FormField>
        <FormField
          id="refund-reference"
          label={t('finance.payments.refundReference')}
          error={shown['reference'] != null ? shown['reference'] : undefined}
        >
          <Input
            id="refund-reference"
            value={reference}
            onChange={(e) => {
              setReference(e.target.value);
            }}
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
}
