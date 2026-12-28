// Copyright (c) 2024-2027 EVtivity. All rights reserved.
// SPDX-License-Identifier: BUSL-1.1

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { getErrorMessage } from '@/lib/error-message';
import { formatCents } from '@/lib/utils';
import type { GuestPaymentProps } from '../types';
import { readTestCards, refusedMessage } from './cards';
import { SimulatedCardFields, useCardForm } from './SimulatedCardFields';
import { GuestAccountPrompt } from '@/components/GuestAccountPrompt';
import { ButtonPendingLabel } from '@/components/ButtonPendingLabel';
import { SaveError } from '@/components/ui/field-error';

/**
 * Guest payment of the test provider: the one-time card is a test card number.
 * It sends no browser context, so a card that requires authentication is declined
 * by the API (a 3DS action needs one); the API message is shown.
 */
export function SimulatedGuestPayment({
  config,
  amountCents,
  currency,
  disabled,
  pay,
  canPay,
}: GuestPaymentProps): React.JSX.Element {
  const { t } = useTranslation();
  const cards = readTestCards(config);
  const form = useCardForm(cards);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.SyntheticEvent): Promise<void> {
    e.preventDefault();
    if (loading || disabled) return;
    setError('');
    // Both checks run, so the page's fields and the card fields show their errors together.
    const ready = canPay?.() ?? true;
    const card = form.check();
    if (!ready || card.status === 'invalid') return;
    if (card.status === 'declined') {
      setError(refusedMessage('card_declined', t));
      return;
    }
    setLoading(true);
    try {
      await pay({ testCard: card.testCard });
    } catch (err: unknown) {
      setError(getErrorMessage(err, t, 'guest.paymentFailed'));
    } finally {
      setLoading(false);
    }
  }

  if (cards.length === 0) {
    // Guest payment is not offered here: the guest charges with an account.
    return <GuestAccountPrompt />;
  }

  return (
    <form noValidate onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      {error !== '' && <SaveError>{error}</SaveError>}
      <SimulatedCardFields form={form} disabled={loading} />
      <p className="text-xs text-muted-foreground">
        {t('guest.preAuthHold', { amount: formatCents(amountCents, currency) })}
      </p>
      <Button type="submit" className="relative w-full" size="lg" disabled={loading || disabled}>
        <ButtonPendingLabel pending={loading}>{t('guest.startCharging')}</ButtonPendingLabel>
      </Button>
    </form>
  );
}
