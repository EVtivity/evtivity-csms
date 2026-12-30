// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { randomUuidV4 } from '@evtivity/lib/uuid';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DecimalInput } from '@/components/ui/decimal-input';
import { useToast } from '@/components/ui/toast';
import { InvoiceCombobox, type PayableInvoice } from '@/components/payments/invoice-combobox';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/formatting';
import { NothingLeftDialog } from '@/components/payments/NothingLeftDialog';
import {
  invalidateLedgerViews,
  isLedgerConflict,
  isPayerMismatch,
  readOutstandingCents,
} from '@/components/payments/received-payment-types';
import { CheckboxField } from '@/components/ui/checkbox-field';
import {
  ledgerErrorMessage,
  useLedgerTries,
  type LedgerTry,
} from '@/components/payments/use-ledger-try';
import { FormField } from '@/components/ui/form-field';

interface AllocatePaymentDialogProps {
  paymentId: string;
  currency: string;
  /** Money still to assign. */
  remainderCents: number;
  /** Invoices the payment already pays, left out of the search. */
  excludeInvoiceIds: readonly string[];
  onOpenChange: (open: boolean) => void;
}

/** Assigns part of the money still to assign to one open invoice. Mount only while open. */
export function AllocatePaymentDialog({
  paymentId,
  currency,
  remainderCents,
  excludeInvoiceIds,
  onOpenChange,
}: AllocatePaymentDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [invoice, setInvoice] = useState<PayableInvoice | null>(null);
  const [amount, setAmount] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  // One id per opened dialog: a retry after a lost reply repeats it, so nothing is recorded twice.
  const [requestId] = useState(() => randomUuidV4());
  // Shown once the API answered that the invoice is billed to another payer.
  const [otherPayer, setOtherPayer] = useState(false);
  const [confirmOtherPayer, setConfirmOtherPayer] = useState(false);

  const cents = parseMajorInputToCents(amount);
  const errors: Record<string, string> = {};
  if (invoice == null) errors['invoice'] = t('finance.payments.allocationInvoiceRequired');
  else if (excludeInvoiceIds.includes(invoice.id)) {
    errors['invoice'] = t('errors.PAYMENT_ALLOCATION_EXISTS');
  } else if (invoice.outstandingCents <= 0) {
    errors['invoice'] = t('finance.payments.invoiceChanged');
  }
  if (amount === '') errors['amount'] = t('validation.required');
  else if (cents == null || cents < 1) {
    errors['amount'] = t('validation.min', { min: formatCents(1, currency) });
  } else if (cents > remainderCents) {
    errors['amount'] = t('finance.payments.allocationOverRemainder', {
      amount: formatCents(remainderCents, currency),
    });
  } else if (invoice != null && invoice.outstandingCents > 0 && cents > invoice.outstandingCents) {
    errors['amount'] = t('finance.payments.allocationOverOutstanding', {
      amount: formatCents(invoice.outstandingCents, currency),
    });
  }
  const confirmed = otherPayer && confirmOtherPayer && invoice != null;
  const tries = useLedgerTries<object>([invoice?.id, amount, confirmed]);
  const shown = hasSubmitted && !tries.repeats ? errors : {};

  const mutation = useMutation({
    mutationFn: (sent: LedgerTry<object>) =>
      api.post(`/v1/received-payments/${encodeURIComponent(paymentId)}/allocations`, sent.body),
    onSuccess: () => {
      toast({ variant: 'success', title: t('finance.payments.allocateSuccess') });
      invalidateLedgerViews(queryClient);
      onOpenChange(false);
    },
    onError: (err: unknown, sent) => {
      tries.failed(err, sent);
      if (isPayerMismatch(err)) setOtherPayer(true);
      else if (isLedgerConflict(err)) {
        // Somebody else was first: show what the payment and the invoice have left now.
        invalidateLedgerViews(queryClient);
        if (invoice != null) {
          void readOutstandingCents(invoice.id).then((outstandingCents) => {
            if (outstandingCents == null) return;
            setInvoice((now) => (now?.id === invoice.id ? { ...now, outstandingCents } : now));
          });
        }
      }
      toast({ variant: 'destructive', title: ledgerErrorMessage(err, t) });
    },
  });

  if (remainderCents <= 0 && !mutation.isPending && !mutation.isSuccess) {
    return (
      <NothingLeftDialog
        title={t('finance.payments.allocateTitle')}
        maybeSaved={tries.maybeSaved}
        onOpenChange={onOpenChange}
      />
    );
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      variant="default"
      asForm
      title={t('finance.payments.allocateTitle')}
      description={t('finance.payments.allocateDescription', {
        amount: formatCents(remainderCents, currency),
        currency,
      })}
      confirmLabel={t('finance.payments.allocate')}
      isPending={mutation.isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if ((tries.repeats || Object.keys(errors).length === 0) && !mutation.isPending) {
          mutation.mutate(
            tries.next(() => ({
              requestId,
              allocations: [{ invoiceId: invoice?.id ?? '', amountCents: cents }],
              ...(confirmed ? { confirmOtherPayerInvoiceIds: [invoice.id] } : {}),
            })),
          );
        }
        return false;
      }}
    >
      <div className="space-y-4">
        <FormField
          id="allocate-invoice"
          label={t('finance.payments.invoice')}
          help={
            invoice != null
              ? t('finance.payments.outstanding', {
                  amount: formatCents(invoice.outstandingCents, currency),
                })
              : undefined
          }
          error={shown['invoice']}
        >
          <InvoiceCombobox
            id="allocate-invoice"
            currency={currency}
            value={invoice?.id ?? ''}
            valueLabel={invoice?.invoiceNumber ?? null}
            excludeIds={excludeInvoiceIds}
            onChange={(_id, item) => {
              setInvoice(item);
              setOtherPayer(false);
              setConfirmOtherPayer(false);
              // The most this invoice can take from this payment.
              if (item != null && amount === '') {
                setAmount(centsToMajorInput(Math.min(item.outstandingCents, remainderCents)));
              }
            }}
          />
        </FormField>
        <FormField
          id="allocate-amount"
          label={t('finance.payments.allocationAmount')}
          error={shown['amount'] != null ? shown['amount'] : undefined}
        >
          <DecimalInput id="allocate-amount" value={amount} decimalScale={2} onChange={setAmount} />
        </FormField>
        {otherPayer && (
          <CheckboxField
            id="allocate-other-payer"
            label={t('finance.payments.confirmOtherPayer')}
            help={t('finance.payments.confirmOtherPayerHelp')}
            checked={confirmOtherPayer}
            onChange={(e) => {
              setConfirmOtherPayer(e.target.checked);
            }}
          />
        )}
      </div>
    </ConfirmDialog>
  );
}
