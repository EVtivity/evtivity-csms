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
import { useLedgerTries, type LedgerTry } from '@/components/payments/use-ledger-try';
import { api, getApiErrorCode } from '@/lib/api';
import { formatCents } from '@/lib/formatting';
import { MAX_PREPAID_CENTS } from '@evtivity/lib/prepaid-balance';

interface PrepaidMoneyBody {
  amountCents: number;
  requestId: string;
}

/**
 * Adds money to the balance of a prepaid RFID card. Mount it only while open.
 * Each amount has its own request id (`useLedgerTries`), so an amount whose
 * answer was lost is added once, also when it is typed again.
 */
export function AddPrepaidMoneyDialog({
  tokenId,
  balanceCents,
  currency,
  onOpenChange,
}: {
  tokenId: string;
  /** Null once somebody made the RFID card not prepaid while the dialog is open. */
  balanceCents: number | null;
  currency: string;
  onOpenChange: (open: boolean) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState('');
  const [hasSubmitted, setHasSubmitted] = useState(false);

  const amountCents = parseMajorInputToCents(amount);
  const error =
    amount === ''
      ? t('validation.required')
      : amountCents == null || amountCents < 1
        ? t('validation.min', { min: formatCents(1, currency) })
        : amountCents > MAX_PREPAID_CENTS
          ? t('validation.max', { max: formatCents(MAX_PREPAID_CENTS, currency) })
          : undefined;

  const tries = useLedgerTries<PrepaidMoneyBody>([amountCents ?? amount]);
  // The amount of the lost try may be in already, so only the API can say whether it still fits.
  const notPrepaid = balanceCents == null && !tries.repeats;

  const mutation = useMutation({
    mutationFn: (sent: LedgerTry<PrepaidMoneyBody>) =>
      api.post<{ prepaidBalanceCents: number | null }>(
        `/v1/tokens/${tokenId}/prepaid-money`,
        sent.body,
      ),
    onSuccess: (result) => {
      toast({
        variant: 'success',
        title:
          result.prepaidBalanceCents == null
            ? t('tokens.addMoneyDoneNotPrepaid')
            : t('tokens.addMoneyDone', {
                balance: formatCents(result.prepaidBalanceCents, currency),
              }),
      });
      void queryClient.invalidateQueries({ queryKey: ['tokens'] });
      onOpenChange(false);
    },
    // The amount may have been added without an answer: show the balance as it is.
    onError: (err: unknown, sent) => {
      tries.failed(err, sent);
      return queryClient.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  const aboveLimit = getApiErrorCode(mutation.error) === 'PREPAID_BALANCE_LIMIT';
  const limitError =
    aboveLimit && mutation.variables?.body.amountCents === amountCents
      ? t('tokens.addMoneyAboveLimit', { max: formatCents(MAX_PREPAID_CENTS, currency) })
      : undefined;

  return (
    <ConfirmDialog
      open
      onOpenChange={onOpenChange}
      variant="default"
      asForm
      title={t('tokens.addMoney')}
      description={
        balanceCents == null
          ? t('errors.TOKEN_NOT_PREPAID')
          : t('tokens.addMoneyDescription', { balance: formatCents(balanceCents, currency) })
      }
      confirmDisabledReason={notPrepaid ? t('errors.TOKEN_NOT_PREPAID') : null}
      confirmLabel={t('tokens.addMoney')}
      isPending={mutation.isPending}
      onConfirm={() => {
        setHasSubmitted(true);
        if (error == null && amountCents != null && !mutation.isPending) {
          mutation.mutate(tries.next(() => ({ amountCents, requestId: randomUuidV4() })));
        }
        return false;
      }}
    >
      <FormField
        id="add-money-amount"
        label={t('tokens.addMoneyAmount', { currency })}
        error={hasSubmitted ? (error ?? limitError) : undefined}
      >
        <DecimalInput id="add-money-amount" value={amount} decimalScale={2} onChange={setAmount} />
      </FormField>
      {mutation.isError && !aboveLimit && (
        <SaveError error={mutation.error}>
          {getApiErrorCode(mutation.error) === 'TOKEN_NOT_PREPAID'
            ? t('tokens.addMoneyNotPrepaid')
            : undefined}
        </SaveError>
      )}
    </ConfirmDialog>
  );
}
