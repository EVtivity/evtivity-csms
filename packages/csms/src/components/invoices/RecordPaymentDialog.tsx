// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { PAYMENT_MAX_CENTS } from '@evtivity/lib/finance-lists';
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { centsToMajorInput, parseMajorInputToCents } from '@evtivity/lib/currency';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { isRecordedAlready, PaymentAgainDialog } from '@/components/payments/PaymentAgainDialog';
import { DateInput } from '@/components/ui/date-input';
import { DecimalInput } from '@/components/ui/decimal-input';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/toast';
import { useCompanyTimezone } from '@/hooks/use-company-timezone';
import { paymentDayError, usePaymentDay, usePaymentSubmission } from '@/lib/payment-day';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/formatting';
import {
  invalidateLedgerViews,
  isLedgerConflict,
} from '@/components/payments/received-payment-types';
import {
  ledgerErrorMessage,
  useLedgerTries,
  type LedgerTry,
} from '@/components/payments/use-ledger-try';
import { RECORDABLE_PAYMENT_METHODS } from '@/components/invoices/payment-labels';
import { FormField } from '@/components/ui/form-field';

const REFERENCE_MAX = 200;
const NOTE_MAX = 500;

export interface RecordPaymentInvoice {
  id: string;
  currency: string;
  outstandingCents: number;
  driverId: string | null;
  fleetId?: string | null;
  memberBilled?: boolean;
}

interface RecordPaymentDialogProps {
  invoice: RecordPaymentInvoice;
  onOpenChange: (open: boolean) => void;
}

/**
 * Records money that arrived for one invoice and assigns it there. The part
 * above what the invoice still owes stays on the payment as credit. Mount it
 * only while open: each opening is one submission with its own request id, and
 * a retry after a lost answer sends the same request, so the payment is recorded once.
 */
export function RecordPaymentDialog({
  invoice,
  onOpenChange,
}: RecordPaymentDialogProps): React.JSX.Element {
  const { t } = useTranslation();
  const timezone = useCompanyTimezone();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const submission = usePaymentSubmission();
  const [amount, setAmount] = useState(() =>
    centsToMajorInput(Math.max(invoice.outstandingCents, 0)),
  );
  const [receivedAt, setReceivedAt] = usePaymentDay(timezone);
  const [method, setMethod] = useState<string>('bank_transfer');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [askOverpaid, setAskOverpaid] = useState(false);

  // Null for an empty or unreadable amount; parsed from the text, so no float rounding.
  const amountCents = parseMajorInputToCents(amount);

  function getValidationErrors(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (amount === '') errors['amount'] = t('validation.required');
    else if (amountCents == null) errors['amount'] = t('validation.invalidNumber');
    else if (amountCents < 1) {
      errors['amount'] = t('validation.min', { min: formatCents(1, invoice.currency) });
    } else if (amountCents > PAYMENT_MAX_CENTS) {
      errors['amount'] = t('validation.max', {
        max: formatCents(PAYMENT_MAX_CENTS, invoice.currency),
      });
    }
    const dayError = paymentDayError(receivedAt, timezone, t);
    if (dayError != null) errors['receivedAt'] = dayError;
    if (reference.trim().length > REFERENCE_MAX) {
      errors['reference'] = t('validation.maxLength', { max: REFERENCE_MAX });
    }
    if (note.trim().length > NOTE_MAX) {
      errors['note'] = t('validation.maxLength', { max: NOTE_MAX });
    }
    return errors;
  }
  const errors = getValidationErrors();

  // A fleet invoice is paid by the fleet; a driver or member invoice by its driver.
  const payer =
    invoice.fleetId != null && invoice.memberBilled !== true
      ? { payerFleetId: invoice.fleetId }
      : invoice.driverId != null
        ? { payerDriverId: invoice.driverId }
        : {};

  const tries = useLedgerTries<Record<string, unknown>>([
    amount,
    receivedAt,
    method,
    reference,
    note,
  ]);
  function bodyOf(cents: number): Record<string, unknown> {
    const trimmedReference = reference.trim();
    const trimmedNote = note.trim();
    return {
      requestId: submission.requestId,
      amountCents: cents,
      currency: invoice.currency,
      receivedAt: submission.instantOf(receivedAt, timezone),
      method,
      ...(trimmedReference !== '' ? { reference: trimmedReference } : {}),
      ...(trimmedNote !== '' ? { note: trimmedNote } : {}),
      ...payer,
      allocations: [
        { invoiceId: invoice.id, amountCents: Math.min(cents, invoice.outstandingCents) },
      ],
    };
  }
  const mutation = useMutation({
    mutationFn: ({ sent, again }: { sent: LedgerTry<Record<string, unknown>>; again: boolean }) =>
      api.post('/v1/received-payments', {
        ...sent.body,
        // The first one may have been saved while its answer was lost: ask before a second.
        ...(again ? {} : { refuseSimilar: true }),
      }),
    onSuccess: () => {
      toast({ variant: 'success', title: t('invoices.recordPaymentSuccess') });
      void queryClient.invalidateQueries({ queryKey: ['invoices'] });
      void queryClient.invalidateQueries({ queryKey: ['received-payments'] });
      // ['invoices'] also covers the driver and fleet invoice tabs.
      void queryClient.invalidateQueries({ queryKey: ['finance'] });
      onOpenChange(false);
    },
    onError: (err: unknown, { sent }) => {
      tries.failed(err, sent);
      if (isRecordedAlready(err)) return;
      // Somebody else was first: show what the invoice owes now.
      if (isLedgerConflict(err)) invalidateLedgerViews(queryClient);
      toast({ variant: 'destructive', title: ledgerErrorMessage(err, t) });
    },
  });
  function send(cents: number, again = false): void {
    setReceivedAt(receivedAt);
    mutation.mutate({ sent: tries.next(() => bodyOf(cents)), again });
  }

  // Paid or credited meanwhile, also by a first try whose answer was lost: nothing can be assigned.
  if (invoice.outstandingCents <= 0 && !mutation.isPending && !mutation.isSuccess) {
    return (
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        variant="default"
        closeOnly
        title={t('invoices.recordPayment')}
        description={t(
          // After a try the answer was lost, or it was paid by it: never claim that nothing was saved.
          tries.maybeSaved ? 'invoices.maybeRecorded' : 'invoices.nothingOutstanding',
        )}
        confirmLabel={t('invoices.recordPayment')}
        onConfirm={() => false}
      />
    );
  }

  if (amountCents != null && isRecordedAlready(mutation.error)) {
    return (
      <PaymentAgainDialog
        isPending={mutation.isPending}
        onCancel={() => {
          mutation.reset();
        }}
        onConfirm={() => {
          send(amountCents, true);
        }}
      />
    );
  }

  const overpaid = amountCents != null && amountCents > invoice.outstandingCents;

  if (askOverpaid && amountCents != null) {
    return (
      <ConfirmDialog
        open
        onOpenChange={setAskOverpaid}
        variant="default"
        title={t('invoices.paymentOverTitle')}
        description={t('invoices.paymentOverDescription', {
          amount: formatCents(amountCents, invoice.currency),
          outstanding: formatCents(invoice.outstandingCents, invoice.currency),
        })}
        confirmLabel={t('invoices.paymentOverConfirm')}
        isPending={mutation.isPending}
        onConfirm={() => {
          send(amountCents);
          return false;
        }}
      />
    );
  }

  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      variant="default"
      asForm
      title={t('invoices.recordPayment')}
      description={t('invoices.recordPaymentDescription', {
        amount: formatCents(invoice.outstandingCents, invoice.currency),
      })}
      confirmLabel={t('invoices.recordPayment')}
      isPending={mutation.isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if (Object.keys(errors).length > 0 || amountCents == null || mutation.isPending) {
          return false;
        }
        if (overpaid && !tries.repeats) {
          setAskOverpaid(true);
          return false;
        }
        send(amountCents);
        return false;
      }}
    >
      <div className="space-y-4">
        <FormField
          id="record-payment-amount"
          label={t('invoices.paymentAmount', { currency: invoice.currency })}
          help={overpaid ? t('invoices.paymentAmountOverHelp') : t('invoices.paymentAmountHelp')}
          error={hasSubmitted && errors['amount'] != null ? errors['amount'] : undefined}
        >
          <DecimalInput
            id="record-payment-amount"
            value={amount}
            decimalScale={2}
            onChange={setAmount}
          />
        </FormField>
        <FormField
          id="record-payment-date"
          label={t('invoices.paymentDate')}
          error={hasSubmitted && errors['receivedAt'] != null ? errors['receivedAt'] : undefined}
        >
          <DateInput
            id="record-payment-date"
            value={receivedAt}
            onChange={setReceivedAt}
            invalid={hasSubmitted && errors['receivedAt'] != null}
          />
        </FormField>
        <FormField id="record-payment-method" label={t('invoices.paymentMethod')}>
          <Select
            id="record-payment-method"
            value={method}
            onChange={(e) => {
              setMethod(e.target.value);
            }}
          >
            {RECORDABLE_PAYMENT_METHODS.map((value) => (
              <option key={value} value={value}>
                {t(`finance.paymentMethods.${value}`)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          id="record-payment-reference"
          label={t('invoices.paymentReference')}
          error={hasSubmitted && errors['reference'] != null ? errors['reference'] : undefined}
        >
          <Input
            id="record-payment-reference"
            value={reference}
            onChange={(e) => {
              setReference(e.target.value);
            }}
          />
        </FormField>
        <FormField
          id="record-payment-note"
          label={t('invoices.paymentNote')}
          error={hasSubmitted && errors['note'] != null ? errors['note'] : undefined}
        >
          <Textarea
            id="record-payment-note"
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
            }}
          />
        </FormField>
      </div>
    </ConfirmDialog>
  );
}
