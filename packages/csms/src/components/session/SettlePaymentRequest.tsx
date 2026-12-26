// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { useHasPermission } from '@/lib/auth';
import { formatCents } from '@/lib/formatting';

/** The references the API takes. */
const REFERENCE = /^[A-Za-z0-9_.:-]{1,64}$/;

/**
 * The two answers to a request the payment provider can no longer be asked about: an operator
 * looked the payment up there. Nothing is charged by either of them.
 */
export function SettlePaymentRequest({
  paymentId,
  currency,
  requestedAt,
  amountCents,
  notInAccount = false,
  recorded = false,
  refreshKey = ['sessions'],
}: {
  paymentId: number;
  currency: string;
  /** Names the request, so an answer that arrived meanwhile refuses this one. */
  requestedAt: string;
  amountCents: number;
  /** The account saved now does not have this payment. */
  notInAccount?: boolean;
  /** It is recorded as taken, and the payment provider refused it: "taken" leaves it so. */
  recorded?: boolean;
  refreshKey?: readonly unknown[] | undefined;
}): React.JSX.Element | null {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = useHasPermission('payments:write');
  const [asked, setAsked] = useState<'taken' | 'not_taken' | null>(null);
  const [reference, setReference] = useState('');
  const [referenceError, setReferenceError] = useState(false);
  const amount = formatCents(amountCents, currency);

  const settle = useMutation({
    mutationFn: (outcome: 'taken' | 'not_taken') =>
      api.post(`/v1/payments/${String(paymentId)}/settle-request`, {
        outcome,
        requestedAt,
        ...(outcome === 'taken' && !recorded ? { amountCents, reference: reference.trim() } : {}),
      }),
    onSuccess: (_, outcome) => {
      setAsked(null);
      toast({
        variant: 'success',
        title:
          outcome === 'taken'
            ? t('sessions.paymentAttention.takenDone', { amount })
            : t('sessions.paymentAttention.notTakenDone', { amount }),
      });
    },
    // After a refusal too: an answer may have arrived meanwhile.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: refreshKey });
      void queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
  });

  if (!canWrite) return null;
  const open = (outcome: 'taken' | 'not_taken'): void => {
    settle.reset();
    setReference('');
    setReferenceError(false);
    setAsked(outcome);
  };
  const taken = asked === 'taken';
  const needsReference = taken && !recorded;
  const label = taken
    ? t('sessions.paymentAttention.taken')
    : t('sessions.paymentAttention.notTaken');

  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => {
            open('taken');
          }}
        >
          {t('sessions.paymentAttention.taken')}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            open('not_taken');
          }}
        >
          {t('sessions.paymentAttention.notTaken')}
        </Button>
      </div>
      {/* The dialog keeps its own text color inside the colored notice. */}
      <div className="text-foreground">
        <ConfirmDialog
          open={asked != null}
          onOpenChange={(isOpen) => {
            if (!isOpen && !settle.isPending) setAsked(null);
          }}
          variant="default"
          asForm
          title={label}
          description={
            taken
              ? t(`sessions.paymentAttention.${recorded ? 'takenStays' : 'takenConfirm'}`, {
                  amount,
                })
              : t('sessions.paymentAttention.notTakenConfirm', { amount })
          }
          confirmLabel={label}
          isPending={settle.isPending}
          onConfirm={() => {
            if (asked == null) return false;
            const wrong = needsReference && !REFERENCE.test(reference.trim());
            setReferenceError(wrong);
            if (!wrong) settle.mutate(asked);
            return false;
          }}
        >
          {notInAccount && <p className="text-sm">{t('sessions.paymentAttention.notInAccount')}</p>}
          {needsReference && (
            <FormField
              id="payment-reference"
              label={t('sessions.paymentAttention.reference')}
              help={t('sessions.paymentAttention.referenceHelp')}
              error={referenceError ? t('sessions.paymentAttention.referenceInvalid') : undefined}
            >
              <Input
                id="payment-reference"
                value={reference}
                autoComplete="off"
                onChange={(e) => {
                  setReference(e.target.value);
                  setReferenceError(false);
                }}
              />
            </FormField>
          )}
          {settle.isError && <SaveError error={settle.error} />}
        </ConfirmDialog>
      </div>
    </>
  );
}
