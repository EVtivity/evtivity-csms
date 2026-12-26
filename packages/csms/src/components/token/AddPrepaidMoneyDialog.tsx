// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { randomUuidV4 } from '@evtivity/lib/uuid';
import { parseMajorInputToCents } from '@evtivity/lib/currency';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DecimalInput } from '@/components/ui/decimal-input';
import { SaveError } from '@/components/ui/field-error';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { formatCents } from '@/lib/formatting';

const MAX_CENTS = 100_000_000;

/**
 * Adds money to the balance of a prepaid RFID card. Mount it only while open.
 * Each amount has its own request id, so a retry after a lost answer adds it
 * once, and another amount is a new request.
 */
export function AddPrepaidMoneyDialog({
  tokenId,
  balanceCents,
  currency,
  onOpenChange,
}: {
  tokenId: string;
  balanceCents: number;
  currency: string;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [requestId, setRequestId] = useState(() => randomUuidV4());
  const [amount, setAmount] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const amountCents = parseMajorInputToCents(amount);
  const error =
    amount === ''
      ? t('validation.required')
      : amountCents == null || amountCents < 1
        ? t('validation.min', { min: formatCents(1, currency) })
        : amountCents > MAX_CENTS
          ? t('validation.invalidNumber')
          : undefined;

  const mutation = useMutation({
    mutationFn: (cents: number) =>
      api.post<{ prepaidBalanceCents: number }>(`/v1/tokens/${tokenId}/prepaid-money`, {
        amountCents: cents,
        requestId,
      }),
    onSuccess: (result) => {
      toast({
        variant: 'success',
        title: t('tokens.addMoneyDone', {
          balance: formatCents(result.prepaidBalanceCents, currency),
        }),
      });
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
      onOpenChange(false);
    },
    // The amount may have been added without an answer: show the balance as it is.
    onError: () => queryClient.invalidateQueries({ queryKey: ['tokens'] }),
  });

  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      variant="default"
      asForm
      title={t('tokens.addMoney')}
      description={t('tokens.addMoneyDescription', {
        balance: formatCents(balanceCents, currency),
      })}
      confirmLabel={t('tokens.addMoney')}
      isPending={mutation.isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if (error == null && amountCents != null) mutation.mutate(amountCents);
        return false;
      }}
    >
      <FormField
        id="add-money-amount"
        label={t('tokens.addMoneyAmount', { currency })}
        error={hasSubmitted ? error : undefined}
      >
        <DecimalInput
          id="add-money-amount"
          value={amount}
          decimalScale={2}
          onChange={(value) => {
            if (value === amount) return;
            setAmount(value);
            setRequestId(randomUuidV4());
          }}
        />
      </FormField>
      {mutation.isError && <SaveError error={mutation.error} />}
    </ConfirmDialog>
  );
}
