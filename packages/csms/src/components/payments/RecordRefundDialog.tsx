// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DateInput } from '@/components/ui/date-input';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { paymentDayError, usePaymentDay, usePaymentSubmission } from '@/lib/payment-day';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/formatting';
import { NothingLeftDialog } from '@/components/payments/NothingLeftDialog';
import {
  invalidateLedgerViews,
  isLedgerConflict,
  REFERENCE_MAX,
} from '@/components/payments/received-payment-types';
import {
  ledgerErrorMessage,
  useLedgerTries,
  type LedgerTry,
} from '@/components/payments/use-ledger-try';
import { FormField } from '@/components/ui/form-field';

interface RecordRefundDialogProps {
  paymentId: string;
  currency: string;
  /** When the payment arrived: a refund is never earlier. */
  receivedAt: string;
  /** Money still to assign: the most that can be refunded. */
  remainderCents: number;
  onOpenChange: (open: boolean) => void;
}

/** Records money of the payment paid back outside EVtivity. Mount only while open. */
export function RecordRefundDialog({
  paymentId,
  currency,
  receivedAt,
  remainderCents,
  onOpenChange,
}: RecordRefundDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useCompanyTimezone();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(() => centsToMajorInput(remainderCents));
  const [refundedAt, setRefundedAt] = usePaymentDay(timezone);
  const [reference, setReference] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // One id per opened dialog: a retry after a lost reply repeats it, so nothing is recorded twice.
  const submission = usePaymentSubmission();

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
  const dayError = paymentDayError(refundedAt, timezone, t, {
    at: receivedAt,
    message: t('finance.payments.refundBeforePayment'),
  });
  if (dayError != null) errors['refundedAt'] = dayError;
  if (reference.trim().length > REFERENCE_MAX) {
    errors['reference'] = t('validation.maxLength', { max: REFERENCE_MAX });
  }
  const tries = useLedgerTries<object>([amount, refundedAt, reference]);
  const shown = hasSubmitted && !tries.repeats ? errors : {};

  const mutation = useMutation({
    mutationFn: (sent: LedgerTry<object>) =>
      api.post(`/v1/received-payments/${encodeURIComponent(paymentId)}/refund`, sent.body),
    onSuccess: () => {
      toast({ variant: 'success', title: t('finance.payments.refundSuccess') });
      invalidateLedgerViews(queryClient);
      onOpenChange(false);
    },
    onError: (err: unknown, sent) => {
      tries.failed(err, sent);
      // Somebody else was first: show what the payment has left now.
      if (isLedgerConflict(err)) invalidateLedgerViews(queryClient);
      toast({ variant: 'destructive', title: ledgerErrorMessage(err, t) });
    },
  });

  if (remainderCents <= 0 && !mutation.isPending && !mutation.isSuccess) {
    return (
      <NothingLeftDialog
        title={t('finance.payments.refundTitle')}
        maybeSaved={tries.maybeSaved}
        onOpenChange={onOpenChange}
      />
    );
  }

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
        if ((tries.repeats || Object.keys(errors).length === 0) && !mutation.isPending) {
          const trimmed = reference.trim();
          setRefundedAt(refundedAt);
          mutation.mutate(
            tries.next(() => ({
              requestId: submission.requestId,
              amountCents: cents,
              refundedAt: submission.instantOf(refundedAt, timezone, receivedAt),
              ...(trimmed !== '' ? { reference: trimmed } : {}),
            })),
          );
        }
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
          <DateInput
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
